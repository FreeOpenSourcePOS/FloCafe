import type { getDatabase } from '../db';
import { isUnreleasedOrderRow } from './scheduled-orders';
import { hasPermission } from './authorization';

type RemovalOrder = { release_status?: unknown } | null | undefined;
type RemovalItem = { status: string; requires_kitchen?: number | null };

/** Ready-made lines (requires_kitchen = 0) are created `served` and were never prepared. */
export function isServedReadyMadeLine(item: RemovalItem): boolean {
  return item.status === 'served' && Number(item.requires_kitchen ?? 1) === 0;
}

/** Whether any bill on the order has a payment recorded, including one refunded since. */
export function orderHasRecordedPayment(
  db: ReturnType<typeof getDatabase>,
  orderId: string | number,
): boolean {
  return (
    db
      .prepare(`
        SELECT 1
        FROM bills
        WHERE order_id = ?
          AND NOT (COALESCE(payment_status, '') = 'paid' AND COALESCE(paid_amount, 0) = 0)
          AND (
            COALESCE(payment_status, 'unpaid') <> 'unpaid'
            OR COALESCE(paid_amount, 0) > 0
            OR (payment_details IS NOT NULL AND TRIM(payment_details) NOT IN ('', '[]', '{}', 'null'))
          )
        LIMIT 1
      `)
      .get(orderId) !== undefined
  );
}

// An actor who may cancel removes a served ready-made line as a cancel (stock restored)
// instead of a PIN-gated void.
export function itemRemovalIsVoid(
  order: RemovalOrder,
  item: RemovalItem,
  actorId: string,
): boolean {
  if (isUnreleasedOrderRow(order)) return false;
  if (!['preparing', 'ready', 'served'].includes(item.status)) return false;
  return !(isServedReadyMadeLine(item) && hasPermission(actorId, 'orders.item.cancel'));
}

/** Whether a line makes cancelling the whole order need an approver PIN. */
export function itemBlocksOrderCancel(
  order: RemovalOrder,
  item: RemovalItem,
  actorId: string,
  hasRecordedPayment: boolean,
): boolean {
  if (isUnreleasedOrderRow(order)) return false;
  if (item.status === 'completed') return true;
  if (hasRecordedPayment && isServedReadyMadeLine(item)) return true;
  return itemRemovalIsVoid(order, item, actorId);
}
