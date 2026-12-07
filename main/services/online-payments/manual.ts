/**
 * Manual-confirm payment methods: the customer is shown instructions, a link or a standard QR,
 * pays outside FloCafe and enters a reference. Nothing here marks an order paid; only a cashier's
 * confirmation does, and the money is then recorded through the normal payment path.
 */
import { randomUUID } from 'node:crypto';
import type { Request } from 'express';
import QRCode from 'qrcode';
import {
  MANUAL_QR_KINDS,
  MANUAL_REFERENCE_PATTERN,
  type ChannelOrderManualPayment,
  type ManualPaymentInstructions,
  type ManualQrKind,
} from '../../../shared/channel-orders';
import { upiPayload, pixPayload, promptPayPayload } from '../../../shared/payment-qr';
import { getDatabase, now, withTxn } from '../../db';
import { isDemoMode } from '../../demo/runtime';
import type { AuditActionId } from '../../../shared/audit';
import { recordAudit } from '../audit-log';
import { hasPermission } from '../authorization';
import {
  ChannelOrderError,
  isChannelOrderDecisionInProgress,
  notifyChannelSettingsChanged,
} from '../channel-orders';
import { quoteChannelOrder } from '../gateway/quote';
import { getTenantCurrency } from '../refund';
import { fromMinorUnits, toMinorUnits } from './money';
import { readOnlinePaymentSettings } from './settings';
import {
  hasAttentionAttempt,
  hasBlockingPaymentAttempt,
  hasPaidAttempt,
  settleAcceptedOnlinePayment,
} from './lifecycle';

export const MANUAL_PROVIDER_PREFIX = 'manual:';
export const isManualProvider = (providerId: string) =>
  providerId.startsWith(MANUAL_PROVIDER_PREFIX);

const QR_CURRENCY: Record<Exclude<ManualQrKind, 'none'>, string> = {
  upi: 'INR',
  pix: 'BRL',
  promptpay: 'THB',
};

export type ManualMethod = {
  id: string;
  name: string;
  instructions: string;
  paymentUrl: string | null;
  enabled: boolean;
  qrKind: ManualQrKind;
  qrAccount: string | null;
  qrPayeeName: string | null;
  sortOrder: number;
};

type MethodRow = {
  id: string;
  name: string;
  instructions: string;
  payment_url: string | null;
  enabled: number;
  qr_kind: ManualQrKind;
  qr_account: string | null;
  qr_payee_name: string | null;
  sort_order: number;
};

type AttemptRow = {
  id: string;
  channel_order_id: string;
  provider_id: string;
  provider_reference: string;
  amount_minor: string;
  currency: string;
  status: string;
  expires_at: string;
  customer_reference: string | null;
  claimed_at: string | null;
};

const fail = (statusCode: number, code: string, message = code) =>
  new ChannelOrderError(statusCode, code, message);
const utc = (value: string | null) => (value ? `${value.replace(' ', 'T')}Z` : null);
const sqliteTime = (value: Date) => value.toISOString().slice(0, 19).replace('T', ' ');
const db = () => getDatabase();

const toMethod = (row: MethodRow): ManualMethod => ({
  id: row.id,
  name: row.name,
  instructions: row.instructions,
  paymentUrl: row.payment_url,
  enabled: row.enabled === 1,
  qrKind: row.qr_kind,
  qrAccount: row.qr_account,
  qrPayeeName: row.qr_payee_name,
  sortOrder: row.sort_order,
});

export function listManualMethods(): ManualMethod[] {
  return (
    db()
      .prepare('SELECT * FROM manual_payment_methods ORDER BY sort_order, created_at')
      .all() as MethodRow[]
  ).map(toMethod);
}

function methodRow(id: string): MethodRow | undefined {
  return db().prepare('SELECT * FROM manual_payment_methods WHERE id = ?').get(id) as
    | MethodRow
    | undefined;
}

/** What a customer may choose. Empty in Demo mode, which offers the simulator only. */
export function publicManualMethods(): { id: string; name: string }[] {
  if (isDemoMode()) return [];
  return listManualMethods()
    .filter((method) => method.enabled)
    .map(({ id, name }) => ({ id, name }));
}

function buildQrPayload(
  method: Pick<ManualMethod, 'qrKind' | 'qrAccount' | 'qrPayeeName'>,
  amount: string,
  currency: string,
  reference: string,
): string | null {
  if (method.qrKind === 'none' || !method.qrAccount) return null;
  if (QR_CURRENCY[method.qrKind] !== currency.toUpperCase()) return null;
  const payee = method.qrPayeeName || 'Store';
  const result =
    method.qrKind === 'upi'
      ? upiPayload({ payeeAddress: method.qrAccount, payeeName: payee, amount, reference })
      : method.qrKind === 'pix'
        ? pixPayload({
            key: method.qrAccount,
            merchantName: payee,
            merchantCity: 'BRASIL',
            amount,
            transactionId: reference,
          })
        : promptPayPayload({ target: method.qrAccount, amount });
  return result.ok ? result.payload : null;
}

function parseMethodInput(input: Record<string, unknown>, current?: MethodRow) {
  const text = (value: unknown, max: number) =>
    typeof value === 'string' ? value.trim().slice(0, max) : '';
  const name = text(input.name ?? current?.name, 60);
  if (!name) throw fail(400, 'name_required', 'A name is required');
  const instructions = text(input.instructions ?? current?.instructions ?? '', 1000);
  const rawUrl = text(input.paymentUrl ?? current?.payment_url ?? '', 500);
  let paymentUrl: string | null = null;
  if (rawUrl) {
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      throw fail(400, 'invalid_payment_url', 'The payment link is not a valid address');
    }
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) {
      throw fail(400, 'invalid_payment_url', 'The payment link must be an https address');
    }
    paymentUrl = parsed.toString();
  }
  const qrKind = (input.qrKind ?? current?.qr_kind ?? 'none') as ManualQrKind;
  if (!(MANUAL_QR_KINDS as readonly unknown[]).includes(qrKind)) {
    throw fail(400, 'invalid_qr_kind', 'The QR format is not supported');
  }
  const qrAccount = text(input.qrAccount ?? current?.qr_account ?? '', 100) || null;
  const qrPayeeName = text(input.qrPayeeName ?? current?.qr_payee_name ?? '', 60) || null;
  if (qrKind !== 'none') {
    if (getTenantCurrency() !== QR_CURRENCY[qrKind]) {
      throw fail(
        400,
        'qr_currency_mismatch',
        `This QR format needs the store currency ${QR_CURRENCY[qrKind]}`,
      );
    }
    if (!qrAccount) throw fail(400, 'qr_account_required', 'The QR account is required');
    if (qrKind !== 'promptpay' && !qrPayeeName) {
      throw fail(400, 'qr_payee_required', 'The payee name is required');
    }
    const probe = buildQrPayload(
      { qrKind, qrAccount, qrPayeeName },
      '1.00',
      QR_CURRENCY[qrKind],
      'PROBE',
    );
    if (!probe)
      throw fail(400, 'invalid_qr_account', 'The QR account is not valid for this format');
  }
  if (!instructions && !paymentUrl && qrKind === 'none') {
    throw fail(400, 'nothing_to_show', 'Add instructions, a payment link or a QR code');
  }
  return {
    name,
    instructions,
    paymentUrl,
    qrKind,
    qrAccount: qrKind === 'none' ? null : qrAccount,
    qrPayeeName: qrKind === 'none' ? null : qrPayeeName,
    enabled:
      input.enabled === undefined
        ? current
          ? current.enabled === 1
          : true
        : input.enabled === true,
    sortOrder: Number.isInteger(input.sortOrder)
      ? Number(input.sortOrder)
      : (current?.sort_order ?? 0),
  };
}

function guardConfigurable() {
  if (isDemoMode()) throw fail(403, 'demo_mode', 'Demo mode uses the simulator');
}

export function saveManualMethod(input: Record<string, unknown>, id?: string): ManualMethod {
  guardConfigurable();
  const current = id ? methodRow(id) : undefined;
  if (id && !current) throw fail(404, 'method_not_found', 'The payment method was not found');
  const value = parseMethodInput(input, current);
  const methodId = id ?? randomUUID();
  withTxn(() => {
    const timestamp = now();
    db()
      .prepare(
        `INSERT INTO manual_payment_methods
           (id, name, instructions, payment_url, enabled, qr_kind, qr_account, qr_payee_name,
            sort_order, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET name = excluded.name, instructions = excluded.instructions,
           payment_url = excluded.payment_url, enabled = excluded.enabled, qr_kind = excluded.qr_kind,
           qr_account = excluded.qr_account, qr_payee_name = excluded.qr_payee_name,
           sort_order = excluded.sort_order, updated_at = excluded.updated_at`,
      )
      .run(
        methodId,
        value.name,
        value.instructions,
        value.paymentUrl,
        value.enabled ? 1 : 0,
        value.qrKind,
        value.qrAccount,
        value.qrPayeeName,
        value.sortOrder,
        timestamp,
        timestamp,
      );
    recordAudit({
      action: 'online_payment.settings_updated',
      entityId: methodId,
      entityName: value.name,
      details: {
        manual_method: true,
        created: !current,
        enabled: value.enabled,
        qr_kind: value.qrKind,
      },
    });
  });
  notifyChannelSettingsChanged();
  return toMethod(methodRow(methodId) as MethodRow);
}

export function deleteManualMethod(id: string): void {
  guardConfigurable();
  const current = methodRow(id);
  if (!current) throw fail(404, 'method_not_found', 'The payment method was not found');
  const open = db()
    .prepare(
      "SELECT COUNT(*) AS n FROM online_payment_attempts WHERE provider_id = ? AND status = 'pending'",
    )
    .get(`${MANUAL_PROVIDER_PREFIX}${id}`) as { n: number };
  if (open.n > 0)
    throw fail(409, 'method_in_use', 'Orders are still waiting on this method; disable it instead');
  withTxn(() => {
    db().prepare('DELETE FROM manual_payment_methods WHERE id = ?').run(id);
    recordAudit({
      action: 'online_payment.settings_updated',
      entityId: id,
      entityName: current.name,
      details: { manual_method: true, deleted: true },
    });
  });
  notifyChannelSettingsChanged();
}

// ── Customer side ───────────────────────────────────────────────────────────

function channel(id: string) {
  const row = db().prepare('SELECT * FROM channel_orders WHERE id = ?').get(id) as
    | {
        id: string;
        gateway_order_id: string;
        order_type: 'dine_in' | 'takeaway' | 'delivery';
        payload_json: string;
        status: string;
        payment_state: string;
        order_id: number | null;
        display_number: string;
        expires_at: string;
      }
    | undefined;
  if (!row) throw fail(404, 'channel_order_not_found');
  return row;
}

function manualAttempt(channelOrderId: string): AttemptRow | null {
  const row = db()
    .prepare(
      `SELECT * FROM online_payment_attempts
       WHERE channel_order_id = ? AND provider_id LIKE 'manual:%' ORDER BY created_at DESC LIMIT 1`,
    )
    .get(channelOrderId) as AttemptRow | undefined;
  return row ?? null;
}

async function instructionsFor(attempt: AttemptRow): Promise<ManualPaymentInstructions> {
  const method = methodRow(attempt.provider_id.slice(MANUAL_PROVIDER_PREFIX.length));
  const amount = fromMinorUnits(attempt.amount_minor, attempt.currency);
  const payload = method
    ? buildQrPayload(toMethod(method), amount, attempt.currency, attempt.id.slice(-20))
    : null;
  const svg = payload
    ? await QRCode.toString(payload, { type: 'svg', errorCorrectionLevel: 'M', margin: 2 })
    : null;
  return {
    method_id: method?.id ?? '',
    name: method?.name ?? '',
    instructions: method?.instructions ?? '',
    payment_url: method?.payment_url ?? null,
    qr_svg_base64: svg ? Buffer.from(svg, 'utf8').toString('base64') : null,
    amount,
    currency: attempt.currency,
    expires_at: utc(attempt.expires_at) as string,
    claimed_reference: attempt.customer_reference,
  };
}

/** Opens (or resumes) the manual payment for an inbox order. Never charges or marks anything paid. */
export async function startManualPayment(
  channelOrderId: string,
  methodId: string,
): Promise<ManualPaymentInstructions> {
  if (isDemoMode()) throw fail(409, 'pay_now_unavailable', 'Manual payments are off in Demo mode');
  const order = channel(channelOrderId);
  const previous = manualAttempt(channelOrderId);
  if (previous && previous.status === 'pending') {
    if (
      !['pending_review', 'accepted'].includes(order.status) ||
      hasBlockingPaymentAttempt(channelOrderId, {
        excludeAttemptId: previous.id,
        includePending: false,
      })
    ) {
      throw fail(409, 'payment_not_open', 'This payment is no longer open');
    }
    return instructionsFor(previous);
  }
  if (previous || order.status !== 'pending_review' || hasBlockingPaymentAttempt(channelOrderId))
    throw fail(409, 'payment_not_open', 'This payment is no longer open');
  const method = methodRow(methodId);
  if (!method || method.enabled !== 1)
    throw fail(409, 'pay_now_unavailable', 'This payment method is not available');
  const quote = await quoteChannelOrder({
    order_type: order.order_type,
    items: JSON.parse(order.payload_json),
  });
  const reference = `flo-manual-${channelOrderId}`;
  const amountMinor = toMinorUnits(String(quote.total), quote.currency);
  const created = withTxn(() => {
    // The quote was awaited: another request may have opened the payment, or the order closed.
    if (manualAttempt(order.id)) return false;
    if (channel(order.id).status !== 'pending_review' || hasBlockingPaymentAttempt(order.id))
      throw fail(409, 'payment_not_open', 'This payment is no longer open');
    const timestamp = now();
    db()
      .prepare(
        `INSERT INTO online_payment_attempts
           (id, channel_order_id, provider_id, provider_reference, amount_minor, currency, status,
            expires_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
      )
      .run(
        reference,
        order.id,
        `${MANUAL_PROVIDER_PREFIX}${method.id}`,
        reference,
        amountMinor,
        quote.currency,
        order.expires_at,
        timestamp,
        timestamp,
      );
    db()
      .prepare(
        "UPDATE channel_orders SET payment_state = 'pay_now_pending' WHERE id = ? AND payment_state IN ('pay_later', 'pay_now_pending')",
      )
      .run(order.id);
    recordAudit({
      action: 'online_payment.manual_started',
      entityId: reference,
      entityName: method.name,
      details: { channel_order_id: order.id, method_id: method.id, amount_minor: amountMinor },
      eventData: { channel_order_id: order.id, provider_id: 'manual' },
    });
    return true;
  });
  const attempt = manualAttempt(channelOrderId) as AttemptRow;
  if (
    !created &&
    (attempt.status !== 'pending' ||
      !['pending_review', 'accepted'].includes(channel(channelOrderId).status) ||
      hasBlockingPaymentAttempt(channelOrderId, {
        excludeAttemptId: attempt.id,
        includePending: false,
      }))
  )
    throw fail(409, 'payment_not_open', 'This payment is no longer open');
  return instructionsFor(attempt);
}

export function manualPaymentInstructions(
  channelOrderId: string,
): Promise<ManualPaymentInstructions> | null {
  const attempt = manualAttempt(channelOrderId);
  if (
    !attempt ||
    attempt.status !== 'pending' ||
    hasBlockingPaymentAttempt(channelOrderId, {
      excludeAttemptId: attempt.id,
      includePending: false,
    })
  )
    return null;
  return instructionsFor(attempt);
}

/** The customer says they paid. It is a claim for staff to verify, never a payment. */
export function claimManualPayment(gatewayOrderId: string, rawReference: unknown) {
  const reference =
    typeof rawReference === 'string' ? rawReference.trim().replace(/\s+/g, ' ') : '';
  if (!MANUAL_REFERENCE_PATTERN.test(reference)) {
    throw fail(400, 'invalid_reference', 'The payment reference is not valid');
  }
  const order = db()
    .prepare('SELECT id FROM channel_orders WHERE gateway_order_id = ?')
    .get(gatewayOrderId) as { id: string } | undefined;
  if (!order) throw fail(404, 'unknown_order');
  const attempt = manualAttempt(order.id);
  const row = channel(order.id);
  if (
    !attempt ||
    attempt.status !== 'pending' ||
    !['pending_review', 'accepted'].includes(row.status) ||
    hasBlockingPaymentAttempt(order.id, {
      excludeAttemptId: attempt.id,
      includePending: false,
    })
  ) {
    throw fail(409, 'payment_not_open', 'This payment is no longer open');
  }
  if (attempt.customer_reference) {
    if (attempt.customer_reference.toLowerCase() !== reference.toLowerCase()) {
      throw fail(409, 'reference_already_sent', 'A reference was already sent for this order');
    }
    return {
      claimed: true as const,
      reference: attempt.customer_reference,
      expires_at: utc(attempt.expires_at) as string,
    };
  }
  const used = db()
    .prepare('SELECT 1 FROM payment_transaction_refs WHERE transaction_id = ? COLLATE NOCASE')
    .get(reference);
  const claimed = db()
    .prepare(
      `SELECT 1 FROM online_payment_attempts
       WHERE customer_reference = ? COLLATE NOCASE AND id != ? AND status IN ('pending', 'succeeded')`,
    )
    .get(reference, attempt.id);
  if (used || claimed) throw fail(409, 'reference_in_use', 'This reference was already used');
  const expiryMinutes = readOnlinePaymentSettings().expiryMinutes;
  const expires = new Date(Date.now() + expiryMinutes * 60_000);
  withTxn(() => {
    const timestamp = now();
    db()
      .prepare(
        `UPDATE online_payment_attempts SET customer_reference = ?, claimed_at = COALESCE(claimed_at, ?),
           expires_at = ?, updated_at = ? WHERE id = ?`,
      )
      .run(reference, timestamp, sqliteTime(expires), timestamp, attempt.id);
    if (row.status === 'pending_review') {
      db()
        .prepare('UPDATE channel_orders SET expires_at = ? WHERE id = ? AND expires_at < ?')
        .run(sqliteTime(expires), row.id, sqliteTime(expires));
    }
    recordAudit({
      action: 'online_payment.manual_claimed',
      entityId: attempt.id,
      entityName: reference,
      details: { channel_order_id: row.id, reference },
      eventData: { channel_order_id: row.id, provider_id: 'manual' },
    });
  });
  return { claimed: true as const, reference, expires_at: expires.toISOString() };
}

// ── Cashier side ────────────────────────────────────────────────────────────

function openClaim(channelOrderId: string): AttemptRow {
  const attempt = manualAttempt(channelOrderId);
  if (!attempt || attempt.status !== 'pending')
    throw fail(409, 'payment_not_open', 'There is no manual payment to verify');
  if (!attempt.customer_reference)
    throw fail(409, 'no_claim', 'The customer has not sent a reference yet');
  return attempt;
}

/** The cashier saw the money arrive. Records it through the normal path once the order exists. */
export async function confirmManualPayment(
  channelOrderId: string,
  actor: { userId: string; request: Request },
): Promise<void> {
  if (!hasPermission(actor.userId, 'payments.take')) {
    throw fail(403, 'permission_denied', 'You may not take payments');
  }
  if (isChannelOrderDecisionInProgress(channelOrderId)) {
    throw fail(409, 'in_progress', 'This order is currently being decided');
  }
  const { attempt, order } = withTxn(() => {
    const currentAttempt = openClaim(channelOrderId);
    const currentOrder = channel(channelOrderId);
    if (
      currentOrder.status === 'rejected' ||
      currentOrder.status === 'expired' ||
      hasBlockingPaymentAttempt(channelOrderId, {
        excludeAttemptId: currentAttempt.id,
        includePending: false,
      })
    )
      throw fail(409, 'payment_not_open', 'This payment is no longer open');
    if (
      currentOrder.order_id !== null &&
      !db().prepare('SELECT 1 FROM bills WHERE order_id = ?').get(currentOrder.order_id)
    ) {
      throw fail(409, 'bill_not_ready', 'Generate the bill for this order first');
    }
    const timestamp = now();
    const confirmed = db()
      .prepare(
        "UPDATE online_payment_attempts SET status = 'succeeded', updated_at = ?, last_checked_at = ? WHERE id = ? AND status = 'pending'",
      )
      .run(timestamp, timestamp, currentAttempt.id).changes;
    if (confirmed !== 1) throw fail(409, 'payment_not_open', 'This payment is no longer open');
    db()
      .prepare("UPDATE channel_orders SET payment_state = 'paid' WHERE id = ?")
      .run(currentOrder.id);
    if (currentOrder.status === 'pending_review') {
      const holdUntil = sqliteTime(
        new Date(Date.now() + readOnlinePaymentSettings().expiryMinutes * 60_000),
      );
      db()
        .prepare('UPDATE channel_orders SET expires_at = ? WHERE id = ? AND expires_at < ?')
        .run(holdUntil, currentOrder.id, holdUntil);
    }
    recordAudit({
      action: 'online_payment.manual_confirmed',
      entityId: currentAttempt.id,
      entityName: currentAttempt.customer_reference,
      details: {
        channel_order_id: currentOrder.id,
        reference: currentAttempt.customer_reference,
        confirmed_by: actor.userId,
      },
      eventData: { channel_order_id: currentOrder.id, provider_id: 'manual' },
    });
    return { attempt: currentAttempt, order: currentOrder };
  });
  if (order.order_id !== null) {
    try {
      await settleAcceptedOnlinePayment(order.id, order.order_id, actor.request, actor.userId);
    } catch (error) {
      // A payment flagged as a mismatch stays flagged; only a merely confirmed one reopens.
      withTxn(() => {
        const reopened = db()
          .prepare(
            "UPDATE online_payment_attempts SET status = 'pending', updated_at = ? WHERE id = ? AND status = 'succeeded'",
          )
          .run(now(), attempt.id).changes;
        if (reopened === 1) {
          const restoredPaymentState = hasAttentionAttempt(order.id)
            ? 'needs_attention'
            : hasPaidAttempt(order.id)
              ? 'paid'
              : order.payment_state;
          db()
            .prepare('UPDATE channel_orders SET payment_state = ? WHERE id = ?')
            .run(restoredPaymentState, order.id);
        }
      });
      throw error;
    }
  }
}

function closeAttempt(
  attempt: AttemptRow,
  status: 'failed' | 'expired',
  action: AuditActionId,
  userId: string | null,
) {
  withTxn(() => {
    const order = channel(attempt.channel_order_id);
    const closed = db()
      .prepare(
        "UPDATE online_payment_attempts SET status = ?, updated_at = ? WHERE id = ? AND status = 'pending'",
      )
      .run(status, now(), attempt.id).changes;
    if (closed !== 1) return;
    db()
      .prepare(
        "UPDATE channel_orders SET payment_state = 'pay_later' WHERE id = ? AND payment_state = 'pay_now_pending'",
      )
      .run(order.id);
    recordAudit({
      action,
      entityId: attempt.id,
      entityName: attempt.customer_reference,
      details: { channel_order_id: order.id, declined_by: userId },
      eventData: { channel_order_id: order.id, provider_id: 'manual' },
    });
  });
}

/** The money did not arrive. Nothing is charged; the order carries on as pay later. */
export function declineManualPayment(channelOrderId: string, userId: string): void {
  if (!hasPermission(userId, 'payments.take')) {
    throw fail(403, 'permission_denied', 'You may not take payments');
  }
  if (isChannelOrderDecisionInProgress(channelOrderId)) {
    throw fail(409, 'in_progress', 'This order is currently being decided');
  }
  const attempt = openClaim(channelOrderId);
  const order = channel(channelOrderId);
  if (order.status === 'rejected' || order.status === 'expired') {
    throw fail(409, 'payment_not_open');
  }
  closeAttempt(attempt, 'failed', 'online_payment.manual_declined', userId);
}

/** Closes an open manual payment when its order is rejected or expires. Never charges. */
export function closeManualPaymentFor(channelOrderId: string): void {
  const attempt = manualAttempt(channelOrderId);
  if (attempt?.status === 'pending')
    closeAttempt(attempt, 'expired', 'online_payment.expired', null);
}

/** An accepted order keeps its manual payment open for a fresh window so the customer can still send a reference. */
export function extendManualPaymentOnAccept(channelOrderId: string): void {
  const minutes = readOnlinePaymentSettings().expiryMinutes;
  const until = sqliteTime(new Date(Date.now() + minutes * 60_000));
  db()
    .prepare(
      "UPDATE online_payment_attempts SET expires_at = ? WHERE channel_order_id = ? AND provider_id LIKE 'manual:%' AND status = 'pending' AND expires_at < ?",
    )
    .run(until, channelOrderId, until);
}

/** Expires manual payments nobody confirmed in time. */
export function sweepManualPayments(): number {
  const due = db()
    .prepare(
      "SELECT * FROM online_payment_attempts WHERE provider_id LIKE 'manual:%' AND status = 'pending' AND expires_at <= ?",
    )
    .all(now()) as AttemptRow[];
  for (const attempt of due) closeAttempt(attempt, 'expired', 'online_payment.expired', null);
  return due.length;
}

export function manualPaymentSummary(channelOrderId: string): ChannelOrderManualPayment | null {
  const attempt = manualAttempt(channelOrderId);
  if (!attempt) return null;
  const method = methodRow(attempt.provider_id.slice(MANUAL_PROVIDER_PREFIX.length));
  const state: ChannelOrderManualPayment['state'] =
    attempt.status === 'succeeded' ||
    attempt.status === 'refunded' ||
    attempt.status === 'needs_attention'
      ? 'confirmed'
      : attempt.status === 'failed'
        ? 'declined'
        : attempt.status === 'expired'
          ? 'expired'
          : attempt.customer_reference
            ? 'customer_says_paid'
            : 'awaiting_customer';
  return {
    method_name: method?.name ?? '',
    amount: fromMinorUnits(attempt.amount_minor, attempt.currency),
    currency: attempt.currency,
    reference: attempt.customer_reference,
    claimed_at: utc(attempt.claimed_at),
    state,
  };
}
