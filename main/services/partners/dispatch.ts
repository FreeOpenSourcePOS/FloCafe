import { randomUUID } from 'node:crypto';
import { getDatabase, now, withTxn } from '../../db';
import { getCurrencyMinorUnitFactor } from '../../countries';
import { getTenantCurrency } from '../refund';
import { recordAudit } from '../audit-log';
import { adapterFor } from './adapters';
import { PartnerError } from './credentials';
import { getConnection, requireCapability } from './connections';
import { readDispatchSettings } from './dispatch-settings';
import { UNCONFIRMED, failUnconfirmedJob, unconfirmedReason } from './job-state';
import type { PartnerDispatchRequest, PartnerJobUpdate, PartnerQuote } from './types';

type Db = ReturnType<typeof getDatabase>;
type Row = Record<string, any>;

const TERMINAL = new Set(['delivered', 'cancelled', 'failed']);
const ORDER: Record<string, number> = {
  requested: 0,
  assigned: 1,
  picked_up: 2,
  delivered: 3,
};

function deliveryOrder(db: Db, orderId: number): Row {
  const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId) as Row | undefined;
  if (!order) throw new PartnerError(404, 'Order not found', 'not_found');
  if (order.type !== 'delivery') {
    throw new PartnerError(409, 'Only delivery orders can be dispatched', 'not_delivery');
  }
  return order;
}

function requestFor(order: Row): PartnerDispatchRequest {
  return {
    order_id: Number(order.id),
    pickup_address: '',
    dropoff_address: String(order.delivery_address ?? ''),
    dropoff_phone: null,
  };
}

/** Side-by-side quotes from every connected logistics partner that can quote. */
export async function quoteDelivery(db: Db, orderId: number): Promise<PartnerQuote[]> {
  const order = deliveryOrder(db, orderId);
  if (!String(order.delivery_address ?? '').trim()) {
    throw new PartnerError(409, 'The order has no delivery address', 'no_address');
  }
  const rows = db
    .prepare('SELECT provider FROM partner_connections WHERE enabled = 1')
    .all() as Row[];
  const quotes: PartnerQuote[] = [];
  for (const { provider } of rows) {
    const connection = getConnection(db, provider);
    const adapter = adapterFor(provider);
    if (!connection?.capabilities.quote || !adapter?.quote) continue;
    try {
      quotes.push(await adapter.quote(requestFor(order)));
    } catch {
      /* one partner failing must not hide the others */
    }
  }
  return quotes.sort((a, b) => a.fee_minor - b.fee_minor);
}

function activeJob(db: Db, orderId: number): Row | undefined {
  return db
    .prepare(
      "SELECT * FROM delivery_jobs WHERE order_id = ? AND status NOT IN ('delivered', 'cancelled', 'failed')",
    )
    .get(orderId) as Row | undefined;
}

/** Records a partner update once per (provider, event id) and moves the job forward only. */
export function applyJobUpdate(db: Db, provider: string, jobId: string, update: PartnerJobUpdate) {
  return withTxn(() => {
    const job = db
      .prepare('SELECT * FROM delivery_jobs WHERE id = ? AND provider = ?')
      .get(jobId, provider) as Row | undefined;
    if (!job) throw new PartnerError(404, 'Delivery job not found', 'not_found');
    const inserted = db
      .prepare(
        `INSERT OR IGNORE INTO delivery_job_events (job_id, provider, event_id, status, payload_json, occurred_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(jobId, provider, update.event_id, update.status, JSON.stringify(update), now());
    if (inserted.changes === 0) return { applied: false, job };
    // A partner that reports after all overrides a failure the hub could not confirm.
    const reopen =
      job.status === 'failed' &&
      String(job.failure_reason).startsWith(UNCONFIRMED) &&
      update.status !== 'requested';
    const stale =
      (TERMINAL.has(job.status) && !reopen) ||
      (update.status in ORDER && job.status in ORDER && ORDER[update.status] < ORDER[job.status]);
    if (stale) return { applied: false, job };
    const ts = now();
    db.prepare(
      `UPDATE delivery_jobs SET status = ?, rider_name = COALESCE(?, rider_name),
         rider_phone = COALESCE(?, rider_phone), rider_vehicle = COALESCE(?, rider_vehicle),
         tracking_url = COALESCE(?, tracking_url), proof_code = COALESCE(?, proof_code),
         failure_reason = ${reopen ? '?' : 'COALESCE(?, failure_reason)'},
         eta_at = CASE WHEN ? IS NULL THEN eta_at ELSE datetime('now', '+' || ? || ' minutes') END,
         picked_up_at = CASE WHEN ? = 'picked_up' THEN ? ELSE picked_up_at END,
         delivered_at = CASE WHEN ? = 'delivered' THEN ? ELSE delivered_at END,
         updated_at = ? WHERE id = ?`,
    ).run(
      update.status,
      update.rider_name ?? null,
      update.rider_phone ?? null,
      update.rider_vehicle ?? null,
      update.tracking_url ?? null,
      update.proof_code ?? null,
      update.failure_reason ?? null,
      update.eta_minutes ?? null,
      update.eta_minutes ?? null,
      update.status,
      ts,
      update.status,
      ts,
      ts,
      jobId,
    );
    recordAudit({
      action: 'delivery_job.updated',
      entityId: jobId,
      entityName: `delivery:${provider}`,
      details: { delivery_status: update.status, order_id: job.order_id },
    });
    return {
      applied: true,
      job: db.prepare('SELECT * FROM delivery_jobs WHERE id = ?').get(jobId) as Row,
    };
  });
}

/** The customer fee given at dispatch, else what the order already charges for delivery. */
function customerFeeMinor(db: Db, order: Row, given: unknown): number {
  if (given === undefined || given === null) {
    const factor = getCurrencyMinorUnitFactor(getTenantCurrency(db));
    return Math.max(0, Math.round(Number(order.delivery_charge || 0) * factor));
  }
  if (!Number.isSafeInteger(given) || (given as number) < 0) {
    throw new PartnerError(
      400,
      'customer_fee_minor must be a non-negative integer',
      'invalid_input',
    );
  }
  return given as number;
}

function assertNoActiveJob(db: Db, orderId: number): void {
  if (activeJob(db, orderId)) {
    throw new PartnerError(
      409,
      'A rider is already requested for this order',
      'already_dispatched',
    );
  }
}

/** Jobs whose request is on its way out of this process right now. */
const sending = new Set<string>();

/** `refused`: the adapter said no, so no rider is coming from this partner. */
async function attemptDispatch(
  db: Db,
  orderId: number,
  provider: string,
  options: { customer_fee_minor?: unknown },
): Promise<{ job: Row; refused: boolean }> {
  const order = deliveryOrder(db, orderId);
  requireCapability(db, provider, 'outboundDispatch');
  const adapter = adapterFor(provider);
  if (!adapter?.dispatch)
    throw new PartnerError(409, 'This partner cannot dispatch', 'unsupported');
  assertNoActiveJob(db, orderId);
  const customerFee = customerFeeMinor(db, order, options.customer_fee_minor);
  const request = requestFor(order);
  const quote = adapter.quote ? await adapter.quote(request) : null;
  // Checked again because another dispatch may have started while the quote was awaited.
  assertNoActiveJob(db, orderId);
  const jobId = randomUUID();
  const ts = now();
  db.prepare(
    `INSERT INTO delivery_jobs (id, order_id, provider, status, quote_minor, customer_fee_minor,
       partner_fee_minor, requested_at, created_at, updated_at)
     VALUES (?, ?, ?, 'requested', ?, ?, ?, ?, ?, ?)`,
  ).run(
    jobId,
    orderId,
    provider,
    quote?.fee_minor ?? null,
    customerFee,
    quote?.fee_minor ?? 0,
    ts,
    ts,
    ts,
  );
  let sent = false;
  let refused = false;
  sending.add(jobId);
  try {
    const update = await adapter.dispatch({ ...request, job_id: jobId });
    sent = true;
    db.prepare('UPDATE delivery_jobs SET external_id = ? WHERE id = ?').run(
      update.external_id,
      jobId,
    );
    applyJobUpdate(db, provider, jobId, update);
  } catch (error) {
    // A PartnerError is the adapter's explicit refusal; anything else may have reached the partner.
    refused = !sent && error instanceof PartnerError;
    const message = error instanceof Error ? error.message : 'Dispatch failed';
    db.prepare(
      "UPDATE delivery_jobs SET status = 'failed', failure_reason = ?, updated_at = ? WHERE id = ?",
    ).run(refused ? message.slice(0, 300) : unconfirmedReason(message), now(), jobId);
  }
  sending.delete(jobId);
  return {
    job: db.prepare('SELECT * FROM delivery_jobs WHERE id = ?').get(jobId) as Row,
    refused,
  };
}

/** Dispatches an order to a logistics partner. Fees are integer minor units. */
export async function dispatchDelivery(
  db: Db,
  orderId: number,
  provider: string,
  options: { customer_fee_minor?: unknown } = {},
): Promise<Row> {
  return (await attemptDispatch(db, orderId, provider, options)).job;
}

/** Errors about the order or the request itself, which another partner cannot fix. */
const NOT_PARTNER_FAULTS = new Set([
  'not_found',
  'not_delivery',
  'already_dispatched',
  'invalid_input',
]);

/** Dispatches to `provider`; a failed request to the default partner goes to the fallback. */
export async function dispatchWithFallback(
  db: Db,
  orderId: number,
  provider: string,
  options: { customer_fee_minor?: unknown } = {},
): Promise<Row> {
  const { default_provider, fallback_provider } = readDispatchSettings();
  const fallback =
    provider === default_provider && fallback_provider !== provider ? fallback_provider : '';
  if (!fallback) return dispatchDelivery(db, orderId, provider, options);
  let failed: Row | undefined;
  try {
    const { job, refused } = await attemptDispatch(db, orderId, provider, options);
    if (!refused) return job;
    failed = job;
  } catch (error) {
    if (error instanceof PartnerError && NOT_PARTNER_FAULTS.has(error.code ?? '')) throw error;
    console.warn('[Partners] Default delivery partner failed, using the fallback:', error);
  }
  try {
    return await dispatchDelivery(db, orderId, fallback, options);
  } catch (error) {
    if (failed) return failed;
    throw error;
  }
}

export async function cancelDelivery(db: Db, jobId: string) {
  const job = db.prepare('SELECT * FROM delivery_jobs WHERE id = ?').get(jobId) as Row | undefined;
  if (!job) throw new PartnerError(404, 'Delivery job not found', 'not_found');
  if (TERMINAL.has(job.status))
    throw new PartnerError(409, 'The delivery is already finished', 'finished');
  const adapter = adapterFor(job.provider);
  if (!adapter?.cancel || !job.external_id) {
    throw new PartnerError(409, 'This partner cannot cancel', 'unsupported');
  }
  applyJobUpdate(db, job.provider, jobId, await adapter.cancel(job.external_id));
  return db.prepare('SELECT * FROM delivery_jobs WHERE id = ?').get(jobId) as Row;
}

export function deliveryJobsForOrder(db: Db, orderId: number) {
  // A request cut off by a restart has no partner reference and could never be cancelled.
  const unsent = db
    .prepare(
      "SELECT id FROM delivery_jobs WHERE order_id = ? AND status = 'requested' AND external_id IS NULL",
    )
    .all(orderId) as { id: string }[];
  for (const { id } of unsent) {
    if (!sending.has(id)) failUnconfirmedJob(db, id, 'the app stopped while sending');
  }
  return db
    .prepare('SELECT * FROM delivery_jobs WHERE order_id = ? ORDER BY created_at DESC')
    .all(orderId);
}
