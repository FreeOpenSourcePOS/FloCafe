import { isTerminalItemStatus } from '../order-item-status';
import { isKotItemPending } from './document';

/**
 * Whether an item prints on a kitchen ticket. A reprint chosen by staff may also carry items the
 * kitchen already finished, but never a cancelled or voided one.
 */
export function isKotItemPrintable(status: unknown, isReprint = false): boolean {
  return isReprint ? !isTerminalItemStatus(status) : isKotItemPending(status);
}
