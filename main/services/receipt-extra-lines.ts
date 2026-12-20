import { getDatabase } from '../db';
import { printLabel } from '../print/print-labels.generated';
import { driveThroughBillLines } from './drive-through';
import { partnerReceiptLines } from './partners/ticket';
import { normalizePrintLanguage } from '../printers/formatting-helpers';

/** Order-type facts printed under the customer on a bill: partner details, or lane and car. */
export function receiptExtraLines(
  db: ReturnType<typeof getDatabase>,
  order: { id?: number; type?: string },
  language: string,
): string[] {
  const partner = partnerReceiptLines(db, order, language);
  if (order.type !== 'drive_through' || typeof order.id !== 'number') return partner;
  const lane = printLabel(normalizePrintLanguage(language), 'pos.dtLane');
  const plate = printLabel(normalizePrintLanguage(language), 'pos.dtPlate');
  return [...partner, ...driveThroughBillLines(db, order.id, lane, plate)];
}
