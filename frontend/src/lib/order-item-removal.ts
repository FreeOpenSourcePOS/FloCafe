import type { Order, OrderItem } from '@/lib/types';
import { isOrderItemEditLocked, orderHasCollectedFunds } from '@/lib/order-payment-state';

export type ItemRemovalAction = 'cancel' | 'void';
export type ItemRemovalState =
  | { kind: 'action'; action: ItemRemovalAction }
  | { kind: 'locked' }
  | { kind: 'none' };

type RemovalOrder = Pick<Order, 'status' | 'scheduled_for' | 'release_status' | 'bill' | 'bills'>;

const TERMINAL_ITEM_STATUSES = ['cancelled', 'voided', 'void_adjustment'];

/** Ready-made lines (requires_kitchen = 0) are created served and were never prepared. */
export function isReadyMadeItem(item: Pick<OrderItem, 'requires_kitchen'>): boolean {
  return item.requires_kitchen !== undefined && !Boolean(Number(item.requires_kitchen));
}

/**
 * Whether the kitchen has started this line, so an edit wastes units and cannot replace it.
 * A served ready-made line was never prepared; it stays freely editable until a payment is taken.
 */
export function isItemStarted(
  item: Pick<OrderItem, 'status' | 'requires_kitchen'>,
  hasCollectedFunds: boolean,
): boolean {
  if (item.status === 'pending') return false;
  return !(item.status === 'served' && isReadyMadeItem(item) && !hasCollectedFunds);
}

/** Whether cancelling the whole order needs an approver PIN. The server still decides. */
export function orderCancelRequiresPin(
  order: RemovalOrder & Pick<Order, 'items'>,
  canCancelItems: boolean,
): boolean {
  if (order.status !== 'pending' || orderHasCollectedFunds(order)) return true;
  const unreleased = order.release_status === 'scheduled' || order.release_status === 'blocked';
  if (unreleased) return false;
  return Boolean(
    order.items?.some(
      (item) =>
        ['preparing', 'ready', 'served', 'completed'].includes(item.status) &&
        !(canCancelItems && !isItemStarted(item, false)),
    ),
  );
}

/**
 * Decides which removal control a line gets. The server still decides: not-started lines and
 * served ready-made lines are cancelled (stock restored); other started lines are voided with
 * an approver PIN. A line on an order that has collected money is shown locked, not hidden.
 */
export function getItemRemovalState(
  order: RemovalOrder,
  item: Pick<OrderItem, 'status' | 'requires_kitchen'>,
  perms: { canCancel: boolean; canVoid: boolean },
): ItemRemovalState {
  if (TERMINAL_ITEM_STATUSES.includes(item.status) || item.status === ('refunded' as string)) {
    return { kind: 'none' };
  }
  if (order.status === 'completed' || order.status === 'cancelled') return { kind: 'none' };

  let action: ItemRemovalAction | null = null;
  if (item.status === 'pending') {
    action = perms.canCancel ? 'cancel' : null;
  } else if (item.status === 'served' && isReadyMadeItem(item) && perms.canCancel) {
    action = 'cancel';
  } else if (['preparing', 'ready', 'served'].includes(item.status)) {
    action = perms.canVoid ? 'void' : null;
  }
  if (!action) return { kind: 'none' };

  if (isOrderItemEditLocked(order) || orderHasCollectedFunds(order)) return { kind: 'locked' };
  return { kind: 'action', action };
}
