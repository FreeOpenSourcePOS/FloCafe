import { isTerminalItemStatus } from '../order-item-status';

/** Whether an order item belongs on a new kitchen ticket. */
export function isKotItemPending(status: unknown): boolean {
  return status !== 'served' && status !== 'ready' && !isTerminalItemStatus(status);
}

/**
 * Whether an item prints on a kitchen ticket. A reprint chosen by staff may also carry items the
 * kitchen already finished, but never a cancelled or voided one.
 */
export function isKotItemPrintable(status: unknown, isReprint = false): boolean {
  return isReprint ? !isTerminalItemStatus(status) : isKotItemPending(status);
}
