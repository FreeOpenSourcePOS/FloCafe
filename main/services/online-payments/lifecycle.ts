import type { Request } from 'express';
import { PAYMENT_PROVIDERS } from '../../../shared/payment-providers';
import { getDatabase, now, withTxn } from '../../db';
import { billRoutes } from '../../routes/bills';
import { recordAudit } from '../audit-log';
import { runAsChannel } from '../change-context';
import { acceptChannelOrder, readChannelSettings } from '../channel-orders';
import { quoteChannelOrder } from '../gateway/quote';
import { readGatewaySettings } from '../gateway/settings';
import { accountableUserId } from '../integrations/keys';
import { expectSuccess, invokeRoute, routeHandler } from '../integrations/invoke';
import { fromMinorUnits, toMinorUnits } from './money';
import { paymentProvider } from './providers';
import { readOnlinePaymentSettings } from './settings';
import type { PaymentProvider, PaymentStatus } from './types';

type AttemptRow = {
  id: string;
  channel_order_id: string;
  provider_id: string;
  provider_reference: string;
  provider_event_id: string | null;
  amount_minor: string;
  currency: string;
  status: PaymentStatus['state'] | 'needs_attention';
  checkout_url: string | null;
  expires_at: string;
  refund_reference: string | null;
  last_error: string | null;
  customer_reference: string | null;
};

type ChannelRow = {
  id: string;
  gateway_order_id: string;
  order_type: 'dine_in' | 'takeaway' | 'delivery';
  payload_json: string;
  status: string;
  payment_state: string;
  order_id: number | null;
  display_number: string;
};

const utc = (value: string) => `${value.replace(' ', 'T')}Z`;
const sqliteTime = (value: Date) => value.toISOString().slice(0, 19).replace('T', ' ');

function channel(id: string): ChannelRow {
  const row = getDatabase().prepare('SELECT * FROM channel_orders WHERE id = ?').get(id) as
    | ChannelRow
    | undefined;
  if (!row) throw Object.assign(new Error('channel_order_not_found'), { statusCode: 404 });
  return row;
}

function attemptForChannel(id: string): AttemptRow | null {
  return (
    (getDatabase()
      .prepare(
        'SELECT * FROM online_payment_attempts WHERE channel_order_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1',
      )
      .get(id) as AttemptRow | undefined) ?? null
  );
}

function paidAttempt(id: string): AttemptRow | null {
  return (
    (getDatabase()
      .prepare(
        "SELECT * FROM online_payment_attempts WHERE channel_order_id = ? AND status = 'succeeded' ORDER BY created_at DESC, rowid DESC LIMIT 1",
      )
      .get(id) as AttemptRow | undefined) ?? null
  );
}

export function paidAttemptId(channelOrderId: string): string | null {
  return paidAttempt(channelOrderId)?.id ?? null;
}

export function hasPaidAttempt(channelOrderId: string): boolean {
  return paidAttempt(channelOrderId) !== null;
}

export function hasAttentionAttempt(channelOrderId: string, excludeAttemptId?: string): boolean {
  return Boolean(
    excludeAttemptId
      ? getDatabase()
          .prepare(
            "SELECT 1 FROM online_payment_attempts WHERE channel_order_id = ? AND id != ? AND status = 'needs_attention' LIMIT 1",
          )
          .get(channelOrderId, excludeAttemptId)
      : getDatabase()
          .prepare(
            "SELECT 1 FROM online_payment_attempts WHERE channel_order_id = ? AND status = 'needs_attention' LIMIT 1",
          )
          .get(channelOrderId),
  );
}

export function hasBlockingPaymentAttempt(
  channelOrderId: string,
  options?: { excludeAttemptId?: string; includePending?: boolean },
): boolean {
  const statuses =
    options?.includePending === false
      ? "('succeeded', 'refunded', 'needs_attention')"
      : "('pending', 'succeeded', 'refunded', 'needs_attention')";
  return Boolean(
    options?.excludeAttemptId
      ? getDatabase()
          .prepare(
            `SELECT 1 FROM online_payment_attempts WHERE channel_order_id = ? AND id != ? AND status IN ${statuses} LIMIT 1`,
          )
          .get(channelOrderId, options.excludeAttemptId)
      : getDatabase()
          .prepare(
            `SELECT 1 FROM online_payment_attempts WHERE channel_order_id = ? AND status IN ${statuses} LIMIT 1`,
          )
          .get(channelOrderId),
  );
}

function refundCapableProvider(providerId: string): PaymentProvider | null {
  if (providerId.startsWith('manual:')) return null;
  try {
    const provider = paymentProvider(providerId);
    return provider.capabilities().refunds ? provider : null;
  } catch {
    return null;
  }
}

/**
 * Records the intent to refund verified money before any provider call. The caller owns the
 * transaction; `refund_pending` is retried by the sweep, `manual_refund_required` is shown to staff.
 */
export function requestRefund(channelOrderId: string, reason: string): string | null {
  const attempt = paidAttempt(channelOrderId);
  if (!attempt) return null;
  const automatic = refundCapableProvider(attempt.provider_id) !== null;
  const db = getDatabase();
  const changed = db
    .prepare(
      "UPDATE online_payment_attempts SET status = 'needs_attention', last_error = ?, updated_at = ? WHERE id = ? AND status = 'succeeded'",
    )
    .run(automatic ? 'refund_pending' : 'manual_refund_required', now(), attempt.id).changes;
  if (changed !== 1) return null;
  if (!automatic) {
    db.prepare("UPDATE channel_orders SET payment_state = 'needs_attention' WHERE id = ?").run(
      channelOrderId,
    );
  }
  const details = { channel_order_id: channelOrderId, provider_id: attempt.provider_id, reason };
  recordAudit({
    action: automatic ? 'online_payment.refund_requested' : 'online_payment.manual_refund_required',
    entityId: attempt.id,
    details,
    eventData: details,
  });
  return automatic ? attempt.id : null;
}

type RefundOutcome = 'refunded' | 'manual_required' | 'pending' | 'none';

const refundsRunning = new Map<string, Promise<RefundOutcome>>();

/** One provider refund per attempt at a time; a provider that already refunded it is not called again. */
function executeRefund(attemptId: string): Promise<RefundOutcome> {
  const running = refundsRunning.get(attemptId);
  if (running) return running;
  const started = runRefund(attemptId).finally(() => refundsRunning.delete(attemptId));
  refundsRunning.set(attemptId, started);
  return started;
}

async function runRefund(attemptId: string): Promise<RefundOutcome> {
  const attempt = getDatabase()
    .prepare('SELECT * FROM online_payment_attempts WHERE id = ?')
    .get(attemptId) as AttemptRow | undefined;
  if (!attempt || attempt.status !== 'needs_attention' || attempt.last_error !== 'refund_pending') {
    return 'none';
  }
  const provider = refundCapableProvider(attempt.provider_id);
  if (!provider) {
    withTxn(() => {
      getDatabase()
        .prepare(
          "UPDATE online_payment_attempts SET last_error = 'manual_refund_required', updated_at = ? WHERE id = ?",
        )
        .run(now(), attempt.id);
      getDatabase()
        .prepare("UPDATE channel_orders SET payment_state = 'needs_attention' WHERE id = ?")
        .run(attempt.channel_order_id);
    });
    return 'manual_required';
  }
  try {
    const current = await provider.fetchStatus(attempt.provider_reference);
    const refundReference =
      current.state === 'refunded'
        ? null
        : (await provider.refund(attempt.provider_reference)).refundReference;
    withTxn(() => {
      getDatabase()
        .prepare(
          "UPDATE online_payment_attempts SET status = 'refunded', refund_reference = ?, last_error = NULL, updated_at = ? WHERE id = ? AND status = 'needs_attention'",
        )
        .run(refundReference, now(), attempt.id);
      if (!hasAttentionAttempt(attempt.channel_order_id)) {
        getDatabase()
          .prepare(
            "UPDATE channel_orders SET payment_state = 'paid' WHERE id = ? AND payment_state = 'needs_attention'",
          )
          .run(attempt.channel_order_id);
      }
      recordAudit({
        action: 'online_payment.refunded',
        entityId: attempt.id,
        details: { channel_order_id: attempt.channel_order_id, provider_id: attempt.provider_id },
        eventData: {
          channel_order_id: attempt.channel_order_id,
          provider_id: attempt.provider_id,
        },
      });
    });
    return 'refunded';
  } catch {
    withTxn(() => {
      const db = getDatabase();
      const alreadyAudited = Boolean(
        db
          .prepare(
            "SELECT 1 FROM audit_log WHERE action = 'online_payment.refund_failed' AND entity_id = ? LIMIT 1",
          )
          .get(attempt.id),
      );
      db.prepare(
        "UPDATE channel_orders SET payment_state = 'needs_attention' WHERE id = ? AND payment_state != 'needs_attention'",
      ).run(attempt.channel_order_id);
      db.prepare('UPDATE online_payment_attempts SET updated_at = ? WHERE id = ?').run(
        now(),
        attempt.id,
      );
      if (!alreadyAudited) {
        recordAudit({
          action: 'online_payment.refund_failed',
          entityId: attempt.id,
          details: { channel_order_id: attempt.channel_order_id, provider_id: attempt.provider_id },
          eventData: {
            channel_order_id: attempt.channel_order_id,
            provider_id: attempt.provider_id,
          },
        });
      }
    });
    return 'pending';
  }
}

/** Retries every recorded refund intent; an offline provider leaves it for the next sweep. */
export async function retryPendingRefunds(): Promise<number> {
  const ids = getDatabase()
    .prepare(
      "SELECT id FROM online_payment_attempts WHERE status = 'needs_attention' AND last_error = 'refund_pending' ORDER BY updated_at LIMIT 100",
    )
    .all() as { id: string }[];
  const outcomes = await Promise.all(ids.map((row) => executeRefund(row.id)));
  return outcomes.filter((outcome) => outcome === 'refunded').length;
}

/** Moves verified money to `needs_attention`; the caller owns the transaction. */
function flagVerifiedPayment(channelOrderId: string, reason: string): boolean {
  const flagged = getDatabase()
    .prepare(
      "UPDATE online_payment_attempts SET status = 'needs_attention', last_error = ?, updated_at = ? WHERE channel_order_id = ? AND status = 'succeeded'",
    )
    .run(reason, now(), channelOrderId).changes;
  if (flagged > 0) {
    getDatabase()
      .prepare("UPDATE channel_orders SET payment_state = 'needs_attention' WHERE id = ?")
      .run(channelOrderId);
    recordAudit({
      action: 'online_payment.mismatch',
      entityId: channelOrderId,
      details: { channel_order_id: channelOrderId, reason },
    });
  }
  return flagged > 0;
}

/** Flags a paid attempt invalidated between checkout verification and final channel acceptance. */
export function flagInvalidatedPaidAttempt(
  channelOrderId: string,
  expectedAttemptId: string,
): void {
  const db = getDatabase();
  const attempt = db
    .prepare('SELECT id, status FROM online_payment_attempts WHERE id = ? AND channel_order_id = ?')
    .get(expectedAttemptId, channelOrderId) as
    | { id: string; status: AttemptRow['status'] }
    | undefined;
  if (attempt?.status === 'succeeded') return;
  db.prepare("UPDATE channel_orders SET payment_state = 'needs_attention' WHERE id = ?").run(
    channelOrderId,
  );
  if (!attempt || attempt.status === 'needs_attention') return;
  const reason = attempt.status === 'refunded' ? 'refunded_after_accept' : 'unsettled_after_accept';
  const changed = db
    .prepare(
      "UPDATE online_payment_attempts SET status = 'needs_attention', last_error = ?, updated_at = ? WHERE id = ? AND status != 'needs_attention'",
    )
    .run(reason, now(), attempt.id).changes;
  if (changed === 1) {
    recordAudit({
      action: 'online_payment.mismatch',
      entityId: attempt.id,
      details: { channel_order_id: channelOrderId, reason },
    });
  }
}

/** Verified money that accept did not settle is flagged, never left on a bill that ignores it. */
export function flagUnsettledPayment(
  channelOrderId: string,
  expectedAttemptId?: string | null,
): void {
  const flaggedVerified = flagVerifiedPayment(channelOrderId, 'paid_after_accept');
  if (flaggedVerified || !expectedAttemptId) return;
  flagInvalidatedPaidAttempt(channelOrderId, expectedAttemptId);
}

/** Closes an open hosted checkout of an order that is rejected or expires; a late payment is flagged. */
export function closeHostedPaymentFor(channelOrderId: string): void {
  const db = getDatabase();
  const closed = db
    .prepare(
      "UPDATE online_payment_attempts SET status = 'expired', updated_at = ? WHERE channel_order_id = ? AND status = 'pending' AND provider_id NOT LIKE 'manual:%'",
    )
    .run(now(), channelOrderId).changes;
  if (closed > 0) {
    db.prepare(
      "UPDATE channel_orders SET payment_state = 'pay_later' WHERE id = ? AND payment_state = 'pay_now_pending'",
    ).run(channelOrderId);
  }
}

export function assertHostedCheckoutAvailable(): string {
  const settings = readOnlinePaymentSettings();
  const registered = PAYMENT_PROVIDERS.find((entry) => entry.id === settings.providerId);
  if (
    !settings.allowPayNow ||
    !settings.providerId ||
    (registered && !registered.capabilities.hostedCheckout)
  ) {
    throw Object.assign(new Error('pay_now_unavailable'), { statusCode: 409 });
  }
  paymentProvider(settings.providerId);
  return settings.providerId;
}

const checkoutsInFlight = new Map<string, Promise<{ checkoutUrl: string; expiresAt: string }>>();

/** Concurrent requests for one order share a single provider checkout. */
export function createOnlineCheckout(
  channelOrderId: string,
  urls?: { returnUrl: string; cancelUrl: string },
): Promise<{ checkoutUrl: string; expiresAt: string }> {
  const running = checkoutsInFlight.get(channelOrderId);
  if (running) return running;
  const started = openCheckout(channelOrderId, urls).finally(() =>
    checkoutsInFlight.delete(channelOrderId),
  );
  checkoutsInFlight.set(channelOrderId, started);
  return started;
}

async function openCheckout(
  channelOrderId: string,
  urls?: { returnUrl: string; cancelUrl: string },
): Promise<{ checkoutUrl: string; expiresAt: string }> {
  const order = channel(channelOrderId);
  const previous = attemptForChannel(channelOrderId);
  if (
    previous?.checkout_url &&
    previous.status === 'pending' &&
    !previous.provider_id.startsWith('manual:')
  ) {
    if (
      hasBlockingPaymentAttempt(channelOrderId, {
        excludeAttemptId: previous.id,
        includePending: false,
      })
    ) {
      throw Object.assign(new Error('payment_not_open'), { statusCode: 409 });
    }
    return { checkoutUrl: previous.checkout_url, expiresAt: utc(previous.expires_at) };
  }
  if (order.status !== 'pending_review') {
    throw Object.assign(new Error('channel_order_not_pending'), { statusCode: 409 });
  }
  if (hasBlockingPaymentAttempt(channelOrderId)) {
    throw Object.assign(new Error('payment_not_open'), { statusCode: 409 });
  }
  const settings = readOnlinePaymentSettings();
  const provider = paymentProvider(assertHostedCheckoutAvailable());
  const quote = await quoteChannelOrder({
    order_type: order.order_type,
    items: JSON.parse(order.payload_json),
  });
  const amountMinor = toMinorUnits(String(quote.total), quote.currency);
  const priorAttempts = (
    getDatabase()
      .prepare('SELECT COUNT(*) AS n FROM online_payment_attempts WHERE channel_order_id = ?')
      .get(channelOrderId) as { n: number }
  ).n;
  const reference =
    priorAttempts === 0 ? `flo-${channelOrderId}` : `flo-${channelOrderId}-${priorAttempts + 1}`;
  const expires = new Date(Date.now() + settings.expiryMinutes * 60_000);
  const domain = readGatewaySettings().domain;
  const fallback = domain ? `https://${domain}/o/${order.gateway_order_id}` : 'https://localhost/';
  const checkout = await provider.createCheckout({
    reference,
    amountMinor,
    currency: quote.currency,
    description: `Order ${order.display_number}`,
    returnUrl: urls?.returnUrl ?? fallback,
    cancelUrl: urls?.cancelUrl ?? fallback,
    expiresAt: expires.toISOString(),
    metadata: { channel_order_id: order.id },
  });
  const outcome = withTxn(() => {
    const timestamp = now();
    const latestOrder = channel(order.id);
    const blocking = hasBlockingPaymentAttempt(order.id);
    const stillOpen = latestOrder.status === 'pending_review' && !blocking;
    getDatabase()
      .prepare(
        `INSERT INTO online_payment_attempts
           (id, channel_order_id, provider_id, provider_reference, amount_minor, currency,
            status, checkout_url, expires_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        reference,
        order.id,
        provider.id,
        checkout.providerReference,
        amountMinor,
        quote.currency,
        stillOpen ? 'pending' : 'expired',
        checkout.url,
        sqliteTime(expires),
        timestamp,
        timestamp,
      );
    if (stillOpen) {
      getDatabase()
        .prepare(
          "UPDATE channel_orders SET payment_state = 'pay_now_pending' WHERE id = ? AND payment_state IN ('pay_later', 'pay_now_pending')",
        )
        .run(order.id);
    }
    recordAudit({
      action: 'online_payment.checkout_created',
      entityId: reference,
      details: { channel_order_id: order.id, provider_id: provider.id },
      eventData: { channel_order_id: order.id, provider_id: provider.id },
    });
    return { stillOpen, orderStatus: latestOrder.status };
  });
  if (!outcome.stillOpen) {
    throw Object.assign(
      new Error(
        outcome.orderStatus !== 'pending_review' ? 'channel_order_not_pending' : 'payment_not_open',
      ),
      { statusCode: 409 },
    );
  }
  return { checkoutUrl: checkout.url, expiresAt: expires.toISOString() };
}

/** Applies a provider status once, comparing against the stored row. Returns the transition outcome. */
function applyProviderStatus(
  attempt: AttemptRow,
  status: PaymentStatus,
  eventId?: string,
): { settleOrderId: number | null; transitionedToSucceeded: boolean } {
  return withTxn(() => {
    const db = getDatabase();
    const timestamp = now();
    const markProcessed = () => {
      if (eventId) {
        db.prepare(
          'UPDATE online_payment_events SET processed_at = ? WHERE provider_id = ? AND event_id = ?',
        ).run(timestamp, attempt.provider_id, eventId);
      }
    };
    const current = db
      .prepare('SELECT status FROM online_payment_attempts WHERE id = ?')
      .get(attempt.id) as { status: AttemptRow['status'] } | undefined;
    const closed = current?.status === 'failed' || current?.status === 'expired';
    if (
      !current ||
      current.status === 'refunded' ||
      current.status === 'needs_attention' ||
      (current.status === 'succeeded' && status.state !== 'refunded') ||
      (closed && status.state !== 'succeeded')
    ) {
      markProcessed();
      return { settleOrderId: null, transitionedToSucceeded: false };
    }
    const order = channel(attempt.channel_order_id);
    let next: AttemptRow['status'] = status.state;
    let reason: string | null = null;
    if (status.state === 'succeeded') {
      if (status.amountMinor !== attempt.amount_minor || status.currency !== attempt.currency) {
        reason = 'amount_or_currency_mismatch';
      } else if (
        order.status !== 'pending_review' &&
        !(order.status === 'accepted' && order.order_id !== null)
      ) {
        reason = 'order_closed_before_payment';
      } else if (
        hasBlockingPaymentAttempt(attempt.channel_order_id, {
          excludeAttemptId: attempt.id,
          includePending: false,
        })
      ) {
        reason = 'duplicate_payment';
      }
      if (reason) next = 'needs_attention';
    } else if (
      current.status === 'succeeded' &&
      status.state === 'refunded' &&
      order.status === 'accepted'
    ) {
      reason = 'refunded_after_accept';
      next = 'needs_attention';
    }
    const closedOrder = reason === 'order_closed_before_payment';
    const automaticRefund = closedOrder && refundCapableProvider(attempt.provider_id) !== null;
    const storedError = closedOrder
      ? automaticRefund
        ? 'refund_pending'
        : 'manual_refund_required'
      : reason;
    db.prepare(
      `UPDATE online_payment_attempts SET status = ?, provider_event_id = COALESCE(?, provider_event_id),
         last_checked_at = ?, updated_at = ?, last_error = ? WHERE id = ?`,
    ).run(next, eventId ?? null, timestamp, timestamp, storedError, attempt.id);
    if (next === 'succeeded' || next === 'needs_attention') {
      const nextPaymentState =
        next === 'needs_attention' && !automaticRefund
          ? 'needs_attention'
          : hasAttentionAttempt(attempt.channel_order_id, attempt.id)
            ? 'needs_attention'
            : 'paid';
      db.prepare('UPDATE channel_orders SET payment_state = ? WHERE id = ?').run(
        nextPaymentState,
        attempt.channel_order_id,
      );
    } else if (next === 'refunded' && !hasAttentionAttempt(attempt.channel_order_id)) {
      if (order.status === 'pending_review') {
        const nextPaymentState = paidAttempt(attempt.channel_order_id) ? 'paid' : 'pay_later';
        db.prepare('UPDATE channel_orders SET payment_state = ? WHERE id = ?').run(
          nextPaymentState,
          attempt.channel_order_id,
        );
      } else {
        db.prepare(
          "UPDATE channel_orders SET payment_state = 'paid' WHERE id = ? AND payment_state = 'needs_attention'",
        ).run(attempt.channel_order_id);
      }
    }
    markProcessed();
    const action = reason
      ? closedOrder
        ? automaticRefund
          ? 'online_payment.refund_requested'
          : 'online_payment.manual_refund_required'
        : 'online_payment.mismatch'
      : next === 'succeeded'
        ? 'online_payment.verified'
        : next === 'refunded'
          ? 'online_payment.refunded'
          : next === 'failed'
            ? 'online_payment.failed'
            : next === 'expired'
              ? 'online_payment.expired'
              : null;
    if (action) {
      recordAudit({
        action,
        entityId: attempt.id,
        details: { channel_order_id: attempt.channel_order_id, provider_id: attempt.provider_id },
        eventData: { channel_order_id: attempt.channel_order_id, provider_id: attempt.provider_id },
      });
    }
    return {
      settleOrderId: next === 'succeeded' && order.status === 'accepted' ? order.order_id : null,
      transitionedToSucceeded: next === 'succeeded',
    };
  });
}

/** Records a payment that arrived after acceptance; a failure leaves it flagged for staff. */
async function settleLatePayment(channelOrderId: string, orderId: number): Promise<void> {
  try {
    await settleAcceptedOnlinePayment(
      channelOrderId,
      orderId,
      { ip: '', socket: {} } as unknown as Request,
      null,
    );
  } catch {
    withTxn(() => flagVerifiedPayment(channelOrderId, 'settlement_failed'));
  }
}

/** Accepts a paid inbox order when the owner chose to, or the acceptance mode would accept it. */
async function autoAcceptPaidOrder(attempt: AttemptRow): Promise<void> {
  const order = channel(attempt.channel_order_id);
  if (order.status !== 'pending_review' || order.payment_state !== 'paid') return;
  const channelSettings = readChannelSettings();
  const automatic =
    channelSettings.acceptance_mode === 'auto' &&
    channelSettings.auto_accept_types.includes(order.order_type);
  if (!readOnlinePaymentSettings().autoAcceptPaid && !automatic) return;
  try {
    await runAsChannel(attempt.provider_id, 'Online payment', () =>
      acceptChannelOrder(order.id, { userId: null }),
    );
  } catch (error) {
    if ((error as { code?: string })?.code === 'in_progress') return;
    getDatabase()
      .prepare(
        "UPDATE channel_orders SET last_error = ? WHERE id = ? AND status = 'pending_review'",
      )
      .run(
        (error instanceof Error ? error.message : 'Automatic acceptance failed').slice(0, 300),
        order.id,
      );
  }
}

async function applyAndSettle(
  attempt: AttemptRow,
  status: PaymentStatus,
  eventId?: string,
): Promise<void> {
  const outcome = applyProviderStatus(attempt, status, eventId);
  if (outcome.settleOrderId !== null) {
    await settleLatePayment(attempt.channel_order_id, outcome.settleOrderId);
  } else if (outcome.transitionedToSucceeded) {
    await autoAcceptPaidOrder(attempt);
  }
}

export async function processOnlinePaymentWebhook(input: {
  providerId: string;
  rawBody: Buffer;
  headers: Record<string, string | string[] | undefined>;
}): Promise<{ duplicate: boolean; status: string }> {
  const provider = paymentProvider(input.providerId);
  const verified = await provider.verifyWebhook(input.rawBody, input.headers).catch((error) => {
    throw Object.assign(error instanceof Error ? error : new Error('invalid_webhook'), {
      statusCode: 400,
    });
  });
  const inserted = withTxn(
    () =>
      getDatabase()
        .prepare(
          'INSERT OR IGNORE INTO online_payment_events (provider_id, event_id, received_at) VALUES (?, ?, ?)',
        )
        .run(input.providerId, verified.eventId, now()).changes,
  );
  const attempt = getDatabase()
    .prepare(
      'SELECT * FROM online_payment_attempts WHERE provider_id = ? AND (provider_reference = ? OR id = ?)',
    )
    .get(input.providerId, verified.reference, verified.reference) as AttemptRow | undefined;
  if (!attempt) throw Object.assign(new Error('payment_reference_not_found'), { statusCode: 404 });
  if (!inserted) {
    const prior = getDatabase()
      .prepare(
        'SELECT processed_at FROM online_payment_events WHERE provider_id = ? AND event_id = ?',
      )
      .get(input.providerId, verified.eventId) as { processed_at: string | null };
    if (prior.processed_at) return { duplicate: true, status: attempt.status };
  }
  const status = await provider.fetchStatus(attempt.provider_reference);
  await applyAndSettle(attempt, status, verified.eventId);
  await retryPendingRefunds();
  return { duplicate: inserted === 0, status: status.state };
}

const SWEEP_SLICE = 50;
let reconciling: Promise<number> | null = null;

/**
 * The one reconciliation pass: open checkouts and recently closed ones, each oldest-checked first
 * so a busy store cannot starve newer attempts, then recorded refunds. Overlapping calls share it.
 */
export function reconcileOnlinePayments(): Promise<number> {
  reconciling ??= sweepOnlinePayments().finally(() => {
    reconciling = null;
  });
  return reconciling;
}

async function sweepOnlinePayments(): Promise<number> {
  const db = getDatabase();
  const slice = (condition: string) =>
    db
      .prepare(
        `SELECT * FROM online_payment_attempts WHERE ${condition} AND provider_id NOT LIKE 'manual:%'
         ORDER BY last_checked_at IS NOT NULL, last_checked_at, created_at LIMIT ${SWEEP_SLICE}`,
      )
      .all() as AttemptRow[];
  const rows = [
    ...slice("status = 'pending'"),
    ...slice("status = 'expired' AND updated_at > datetime('now', '-1 day')"),
  ];
  let checked = 0;
  for (const attempt of rows) {
    db.prepare('UPDATE online_payment_attempts SET last_checked_at = ? WHERE id = ?').run(
      now(),
      attempt.id,
    );
    if (attempt.status === 'pending' && attempt.expires_at <= now()) {
      applyProviderStatus(attempt, {
        reference: attempt.provider_reference,
        state: 'expired',
        amountMinor: attempt.amount_minor,
        currency: attempt.currency,
      });
      checked += 1;
      continue;
    }
    try {
      const status = await paymentProvider(attempt.provider_id).fetchStatus(
        attempt.provider_reference,
      );
      await applyAndSettle(attempt, status);
      checked += 1;
    } catch {
      // A transient provider failure leaves the attempt open for the next sweep.
    }
  }
  await retryPendingRefunds();
  return checked;
}

function onlinePaymentMethodId(): number {
  const db = getDatabase();
  db.prepare(
    `INSERT INTO payment_methods (name, is_active, sort_order, created_at, updated_at)
     VALUES ('Online payment', 1, 900, ?, ?)
     ON CONFLICT(name) DO UPDATE SET is_active = 1, updated_at = excluded.updated_at`,
  ).run(now(), now());
  return Number(
    (
      db
        .prepare("SELECT id FROM payment_methods WHERE name = 'Online payment' COLLATE NOCASE")
        .get() as { id: number }
    ).id,
  );
}

export const TOTAL_MISMATCH = 'online_payment_total_mismatch';

/** Before an order is created for a paid inbox entry: whether today's quote still equals what was paid. */
export async function paidQuoteStillHolds(channelOrderId: string): Promise<boolean> {
  const attempt = paidAttempt(channelOrderId);
  if (!attempt) return true;
  const order = channel(channelOrderId);
  const quote = await quoteChannelOrder({
    order_type: order.order_type,
    items: JSON.parse(order.payload_json),
  });
  return (
    quote.currency === attempt.currency &&
    toMinorUnits(String(quote.total), quote.currency) === attempt.amount_minor
  );
}

export async function settleAcceptedOnlinePayment(
  channelOrderId: string,
  orderId: number,
  sourceRequest: Request,
  actorUserId: string | null,
  expectedAttemptId?: string | null,
): Promise<boolean> {
  const attempt = expectedAttemptId
    ? ((getDatabase()
        .prepare(
          "SELECT * FROM online_payment_attempts WHERE id = ? AND channel_order_id = ? AND status = 'succeeded'",
        )
        .get(expectedAttemptId, channelOrderId) as AttemptRow | undefined) ?? null)
    : paidAttempt(channelOrderId);
  if (!attempt) return false;
  const bill = getDatabase()
    .prepare('SELECT id, total FROM bills WHERE order_id = ? ORDER BY created_at LIMIT 1')
    .get(orderId) as { id: string; total: number } | undefined;
  if (!bill) throw Object.assign(new Error('online_payment_bill_not_found'), { statusCode: 409 });
  if (toMinorUnits(String(bill.total), attempt.currency) !== attempt.amount_minor) {
    withTxn(() => {
      const flagged = getDatabase()
        .prepare(
          "UPDATE online_payment_attempts SET status = 'needs_attention', last_error = 'accepted_total_mismatch', updated_at = ? WHERE id = ? AND status = 'succeeded'",
        )
        .run(now(), attempt.id).changes;
      if (flagged !== 1) return;
      getDatabase()
        .prepare("UPDATE channel_orders SET payment_state = 'needs_attention' WHERE id = ?")
        .run(channelOrderId);
      recordAudit({
        action: 'online_payment.mismatch',
        entityId: attempt.id,
        details: { channel_order_id: channelOrderId, order_id: orderId },
      });
    });
    throw Object.assign(new Error(TOTAL_MISMATCH), { statusCode: 409 });
  }
  const userId = actorUserId ?? accountableUserId(null);
  if (!userId)
    throw Object.assign(new Error('online_payment_actor_unavailable'), { statusCode: 409 });
  const manual = attempt.provider_id.startsWith('manual:');
  const result = await runAsChannel(
    manual ? 'manual' : attempt.provider_id,
    `Online payment: ${manual ? 'manual' : attempt.provider_id}`,
    () =>
      invokeRoute(routeHandler(billRoutes, 'post', '/:id/payment'), sourceRequest, {
        method: 'post',
        path: `/${bill.id}/payment`,
        params: { id: String(bill.id) },
        body: {
          method: 'custom',
          payment_method_id: onlinePaymentMethodId(),
          amount: fromMinorUnits(attempt.amount_minor, attempt.currency),
          transaction_id: attempt.customer_reference ?? attempt.provider_reference,
        },
        headers: { 'Idempotency-Key': attempt.provider_event_id ?? `online-${attempt.id}` },
        userId,
      }),
  );
  expectSuccess(result, 'online_payment_recording_failed');
  return true;
}

/** Runs the refund recorded for a decided order; a provider failure is retried, never thrown. */
export async function refundOnlinePayment(channelOrderId: string): Promise<RefundOutcome> {
  const attempt = getDatabase()
    .prepare(
      "SELECT id, last_error FROM online_payment_attempts WHERE channel_order_id = ? AND status = 'needs_attention' ORDER BY created_at DESC, rowid DESC LIMIT 1",
    )
    .get(channelOrderId) as { id: string; last_error: string | null } | undefined;
  if (attempt?.last_error === 'manual_refund_required') return 'manual_required';
  return attempt?.last_error === 'refund_pending' ? executeRefund(attempt.id) : 'none';
}

export function onlinePaymentSummary(channelOrderId: string) {
  const attempt = attemptForChannel(channelOrderId);
  return attempt
    ? {
        providerId: attempt.provider_id,
        status: attempt.status,
        amount: fromMinorUnits(attempt.amount_minor, attempt.currency),
        currency: attempt.currency,
        checkoutUrl: attempt.checkout_url,
        expiresAt: utc(attempt.expires_at),
        lastError: attempt.last_error,
      }
    : null;
}
