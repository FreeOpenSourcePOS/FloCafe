import type { DomainEvent } from '../../../shared/domain-events';
import { getDatabase, withTxn } from '../../db';
import { recordAudit } from '../audit-log';
import { subscribeDomainEvents } from '../domain-events';
import { dispatchWithFallback } from './dispatch';
import { readDispatchSettings, type DispatchPolicy } from './dispatch-settings';
import { partnerOrderMetaFor } from './meta';

type Db = ReturnType<typeof getDatabase>;
interface OrderRow {
  type: string;
  status: string;
  release_status: string | null;
  delivery_address: string | null;
  fulfilled_by: string | null;
}

/** The order an event makes due for a rider under `policy`, or null. */
function dueOrderId(db: Db, event: DomainEvent, policy: DispatchPolicy): number | null {
  const data = event.data as { entity_id?: string; order_id?: string; to?: string };
  if (policy === 'when_ready') {
    return event.type === 'order.status_changed' && data.to === 'ready'
      ? Number(data.entity_id)
      : null;
  }
  if (event.type === 'channel_order.accepted') return Number(data.order_id);
  if (event.type === 'order.released') return Number(data.entity_id);
  if (event.type !== 'order.created') return null;
  // An inbox order is not linked to its channel row yet; its accepted event covers it.
  const fromInbox = db
    .prepare(
      `SELECT 1 FROM orders o JOIN channel_orders c ON c.display_number = o.external_order_id
       WHERE o.id = ?`,
    )
    .get(Number(data.entity_id));
  return fromInbox ? null : Number(data.entity_id);
}

function isPaid(db: Db, orderId: number): boolean {
  if (partnerOrderMetaFor(db, orderId)?.payment === 'prepaid') return true;
  const bills = db
    .prepare(
      `SELECT COUNT(*) AS n, SUM(payment_status = 'paid') AS paid FROM bills WHERE order_id = ?`,
    )
    .get(orderId) as { n: number; paid: number | null };
  return bills.n > 0 && bills.n === bills.paid;
}

/** Sends the default partner's rider for an own delivery order, at most once per order. */
export async function autoDispatch(
  db: Db,
  event: DomainEvent,
): Promise<{ id: string; provider: string } | null> {
  const settings = readDispatchSettings();
  if (settings.policy === 'manual' || !settings.default_provider) return null;
  const orderId = dueOrderId(db, event, settings.policy);
  if (!orderId) return null;
  const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId) as
    | OrderRow
    | undefined;
  if (
    !order ||
    order.type !== 'delivery' ||
    ['completed', 'cancelled'].includes(order.status) ||
    (order.release_status && order.release_status !== 'released') ||
    !String(order.delivery_address ?? '').trim()
  ) {
    return null;
  }
  const fulfilledBy = partnerOrderMetaFor(db, orderId)?.fulfilled_by ?? order.fulfilled_by;
  if (fulfilledBy === 'platform' || fulfilledBy === 'customer_pickup') return null;
  if (!settings.auto_dispatch_unpaid && !isPaid(db, orderId)) return null;
  // A cancelled or failed rider is the staff's to retry, never sent again on its own.
  if (db.prepare('SELECT 1 FROM delivery_jobs WHERE order_id = ?').get(orderId)) return null;
  const job = await dispatchWithFallback(db, orderId, settings.default_provider);
  withTxn(() =>
    recordAudit({
      action: 'delivery_job.created',
      entityId: String(job.id),
      entityName: `delivery:${job.provider}`,
      details: { order_id: orderId, provider: job.provider },
    }),
  );
  return { id: String(job.id), provider: String(job.provider) };
}

/** Runs after commit, so a slow or unreachable partner never blocks the POS. */
export function startPartnerAutoDispatch(): () => void {
  return subscribeDomainEvents(async (event) => {
    await autoDispatch(getDatabase(), event);
  });
}
