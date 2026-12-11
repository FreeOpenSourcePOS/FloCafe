import type Database from 'better-sqlite3';
import { printLabel } from '../../print/print-labels.generated';
import { normalizePrintLanguage } from '../../printers/formatting-helpers';
import { partnerOrderMetaFor } from './inbound';

type Db = Database.Database;

/**
 * Extra KOT / delivery-slip fields for a partner order: one line each for the pickup code, who
 * delivers and cash on delivery, appended to the order note. Orders without partner metadata are
 * left untouched.
 */
function partnerFactLines(db: Db, orderId: unknown, codLabel: string): string[] {
  if (typeof orderId !== 'number') return [];
  const meta = partnerOrderMetaFor(db, orderId) as Record<string, string | null> | null;
  if (!meta) return [];
  const lines: string[] = [];
  if (meta.pickup_code) lines.push(`Pickup code: ${meta.pickup_code}`);
  if (meta.fulfilled_by === 'platform') lines.push('Delivered by partner rider');
  else if (meta.fulfilled_by === 'own') lines.push('Delivered by us');
  else if (meta.fulfilled_by === 'customer_pickup') lines.push('Customer pickup');
  if (meta.payment === 'cod') lines.push(codLabel);
  return lines;
}

export function partnerTicketFields(
  db: Db,
  order: { id?: number; special_instructions?: string | null },
  codLabel: string,
): Record<string, string> {
  const lines = partnerFactLines(db, order?.id, codLabel);
  if (lines.length === 0) return {};
  return {
    special_instructions: [order.special_instructions?.trim(), lines.join(' · ')]
      .filter(Boolean)
      .join('\n'),
  };
}

/** Bill/receipt lines for a partner order, one fact per line; empty for any other order. */
export function partnerReceiptLines(db: Db, order: { id?: number }, language: string): string[] {
  return partnerFactLines(
    db,
    order?.id,
    printLabel(normalizePrintLanguage(language), 'print.deliverySlip.cashOnDelivery'),
  );
}
