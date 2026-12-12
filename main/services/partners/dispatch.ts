import { randomUUID } from 'node:crypto';
import { getDatabase, now, withTxn } from '../../db';
import { recordAudit } from '../audit-log';
import { adapterFor } from './adapters';
import { PartnerError } from './credentials';
import { getConnection, requireCapability } from './connections';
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
    const stale =
      TERMINAL.has(job.status) ||
      (update.status in ORDER && job.status in ORDER && ORDER[update.status] < ORDER[job.status]);
    if (stale) return { applied: false, job };
    const ts = now();
    db.prepare(
      `UPDATE delivery_jobs SET status = ?, rider_name = COALESCE(?, rider_name),
         rider_phone = COALESCE(?, rider_phone), rider_vehicle = COALESCE(?, rider_vehicle),
         tracking_url = COALESCE(?, tracking_url), proof_code = COALESCE(?, proof_code),
         failure_reason = COALESCE(?, failure_reason),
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

/** Dispatches an order to a logistics partner. Fees are integer minor units. */
export async function dispatchDelivery(
  db: Db,
  orderId: number,
  provider: string,
  options: { customer_fee_minor?: number } = {},
) {
  const order = deliveryOrder(db, orderId);
  requireCapability(db, provider, 'outboundDispatch');
  const adapter = adapterFor(provider);
  if (!adapter?.dispatch)
    throw new PartnerError(409, 'This partner cannot dispatch', 'unsupported');
  if (activeJob(db, orderId)) {
    throw new PartnerError(
      409,
      'A rider is already requested for this order',
      'already_dispatched',
    );
  }
  const request = requestFor(order);
  const quote = adapter.quote ? await adapter.quote(request) : null;
  const jobId = randomUUID();
  const customerFee = Math.max(0, Math.trunc(Number(options.customer_fee_minor ?? 0)));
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
  try {
    const update = await adapter.dispatch({ ...request, job_id: jobId });
    db.prepare('UPDATE delivery_jobs SET external_id = ? WHERE id = ?').run(
      update.external_id,
      jobId,
    );
    applyJobUpdate(db, provider, jobId, update);
  } catch (error) {
    db.prepare(
      "UPDATE delivery_jobs SET status = 'failed', failure_reason = ?, updated_at = ? WHERE id = ?",
    ).run((error instanceof Error ? error.message : 'Dispatch failed').slice(0, 300), now(), jobId);
  }
  return db.prepare('SELECT * FROM delivery_jobs WHERE id = ?').get(jobId) as Row;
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
  return db
    .prepare('SELECT * FROM delivery_jobs WHERE order_id = ? ORDER BY created_at DESC')
    .all(orderId);
}
