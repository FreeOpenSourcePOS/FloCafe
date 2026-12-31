import type Database from 'better-sqlite3';
import { isKitchenItem } from '../../shared/order-item-status';
import { isKotItemPending, type KotCancellation } from '../../shared/print';
import { getSettingValue, isKotPrintingEnabled } from '../db';
import { isUnreleasedOrderRow } from './scheduled-orders';

type NoticeItem = { id: number; status?: string | null; requires_kitchen?: unknown };

/**
 * Of the given items, those whose cancellation or restoration needs a kitchen ticket: the store
 * prints tickets automatically and the kitchen still has the item to make. Pass the rows as they are
 * while live, which is before a cancellation and after a restoration. A missed first ticket does not
 * matter: another station may have it, or it may be printing now, and a spare slip does no harm.
 */
export function kitchenNoticeItemIds(
  order: { release_status?: unknown },
  items: readonly NoticeItem[],
): number[] {
  if (!isKotPrintingEnabled() || getSettingValue('auto_print_kot') !== 'true') return [];
  if (isUnreleasedOrderRow(order)) return [];
  return items
    .filter((item) => isKitchenItem(item) && isKotItemPending(item.status))
    .map((item) => item.id);
}

/** Who last cancelled any of these items, alone or with the whole order, and when. */
export function kotCancellation(
  db: Database.Database,
  orderId: string | number,
  itemIds: readonly number[],
): KotCancellation | null {
  if (itemIds.length === 0) return null;
  const row = db
    .prepare(
      `SELECT log.created_at AS at, users.name AS by
       FROM order_audit_log log LEFT JOIN users ON users.id = log.actor_user_id
       WHERE log.order_id = ? AND (
         (log.action IN ('item_cancelled', 'item_voided')
           AND log.order_item_id IN (SELECT value FROM json_each(?)))
         OR (log.action = 'status_changed' AND json_extract(log.details_json, '$.to') = 'cancelled')
       )
       ORDER BY log.id DESC LIMIT 1`,
    )
    .get(orderId, JSON.stringify(itemIds)) as { at: string; by: string | null } | undefined;
  return row ? { at: row.at, by: row.by ?? '' } : null;
}

/** Reply fields that tell the client which cancelled items need a ticket and what it says. */
export function kitchenCancellationFields(
  db: Database.Database,
  orderId: string | number,
  itemIds: number[],
): { kitchen_ticket_item_ids: number[]; kot_cancellation: KotCancellation | null } {
  return {
    kitchen_ticket_item_ids: itemIds,
    kot_cancellation: kotCancellation(db, orderId, itemIds),
  };
}
