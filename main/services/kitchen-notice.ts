import { isKitchenItem } from '../../shared/order-item-status';
import { isKotItemPending } from '../../shared/print';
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
