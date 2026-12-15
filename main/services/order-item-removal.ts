import { isUnreleasedOrderRow } from './scheduled-orders';
import { hasPermission } from './authorization';

// A served ready-made line (requires_kitchen = 0) was never prepared, so an actor who may cancel
// removes it as a cancel (stock restored) instead of a PIN-gated void.
export function itemRemovalIsVoid(
  order: { release_status?: unknown } | null | undefined,
  item: { status: string; requires_kitchen?: number | null },
  actorId: string,
): boolean {
  if (isUnreleasedOrderRow(order)) return false;
  if (!['preparing', 'ready', 'served'].includes(item.status)) return false;
  const readyMadeServed = item.status === 'served' && Number(item.requires_kitchen) === 0;
  return !(readyMadeServed && hasPermission(actorId, 'orders.item.cancel'));
}
