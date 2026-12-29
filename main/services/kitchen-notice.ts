import type Database from 'better-sqlite3';
import { isKitchenItem } from '../../shared/order-item-status';
import { isKotItemPending } from '../../shared/print';
import { getSettingValue, isKotPrintingEnabled } from '../db';
import { isUnreleasedOrderRow } from './scheduled-orders';

type NoticeItem = { id: number; status?: string | null; requires_kitchen?: unknown };

/** Items on a ticket that never reached the printer: the kitchen has not heard of them. */
function unsentItemIds(db: Database.Database, orderId: number | string): Set<number> {
  const rows = db
    .prepare('SELECT item_ids FROM kot_print_failures WHERE order_id = ? AND not_sent = 1')
    .all(orderId) as { item_ids: string }[];
  return new Set(rows.flatMap((row) => (JSON.parse(row.item_ids) as unknown[]).map(Number)));
}

/**
 * Of the given items, those whose cancellation or restoration needs a kitchen ticket: the store
 * prints tickets automatically and the kitchen still has the item to make. Pass the rows as they are
 * while live, which is before a cancellation and after a restoration.
 */
export function kitchenNoticeItemIds(
  db: Database.Database,
  order: { id: number | string; release_status?: unknown },
  items: readonly NoticeItem[],
): number[] {
  if (!isKotPrintingEnabled() || getSettingValue('auto_print_kot') !== 'true') return [];
  if (isUnreleasedOrderRow(order)) return [];
  const unsent = unsentItemIds(db, order.id);
  return items
    .filter((item) => isKitchenItem(item) && isKotItemPending(item.status) && !unsent.has(item.id))
    .map((item) => item.id);
}
