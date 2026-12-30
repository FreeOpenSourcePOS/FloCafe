import { isTerminalItemStatus } from '../order-item-status';

/** Whether an order item belongs on a new kitchen ticket. */
export function isKotItemPending(status: unknown): boolean {
  return status !== 'served' && status !== 'ready' && !isTerminalItemStatus(status);
}

/** Whether staff took the item off an order after it was placed. */
export function isKotItemCancelled(status: unknown): boolean {
  return status === 'cancelled' || status === 'voided';
}

/**
 * Whether an item prints on a kitchen ticket. A reprint chosen by staff may also carry items the
 * kitchen already finished, but never a cancelled or voided one. A cancellation ticket carries only
 * those.
 */
export function isKotItemPrintable(
  status: unknown,
  isReprint = false,
  isCancellation = false,
): boolean {
  if (isCancellation) return isKotItemCancelled(status);
  return isReprint ? !isTerminalItemStatus(status) : isKotItemPending(status);
}

/** What makes a ticket other than a first ticket. A cancellation outranks a reprint. */
export interface KotTicketMarks {
  readonly isReprint?: boolean;
  readonly isCancellation?: boolean;
}

/** Label printed large on a ticket that is not a first ticket. */
export function kotStatusConcept(
  ticket: KotTicketMarks,
): 'print.kot.cancelled' | 'receipt.reprint' | null {
  if (ticket.isCancellation) return 'print.kot.cancelled';
  return ticket.isReprint ? 'receipt.reprint' : null;
}

/** ASCII text for a printer that cannot print that label. */
export function kotStatusFallback(conceptId: string | undefined): string {
  return conceptId === 'print.kot.cancelled' ? 'CANCELLED' : 'REPRINT';
}
