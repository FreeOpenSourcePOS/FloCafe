import { isTerminalItemStatus } from '../order-item-status';
import { resolveValueDirection } from './direction';
import type { DirectionalText, SemanticLabel } from './document';
import type { TextDirection } from './types';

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

/** Who cancelled the items on a cancellation ticket, and when (stored timestamp). */
export interface KotCancellation {
  readonly at: string;
  readonly by: string;
}

/** What makes a ticket other than a first ticket. A cancellation outranks a reprint. */
export interface KotTicketMarks {
  readonly isReprint?: boolean;
  readonly isCancellation?: boolean;
  /** Name of the person who cancelled; only a cancellation ticket prints it. */
  readonly cancelledBy?: string;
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

export interface PrintedCanceller {
  readonly label: SemanticLabel;
  readonly name: DirectionalText;
}

/** `{ cancelledBy }` for a cancellation ticket that names someone, else nothing. */
export function cancelledByField(
  ticket: KotTicketMarks,
  label: SemanticLabel,
  base: TextDirection,
): { cancelledBy?: PrintedCanceller } {
  const text = ticket.isCancellation ? (ticket.cancelledBy ?? '').trim() : '';
  if (!text) return {};
  const name = Object.freeze({ text, direction: resolveValueDirection(text, base) });
  return { cancelledBy: Object.freeze({ label, name }) };
}
