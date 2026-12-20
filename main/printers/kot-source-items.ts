import { isKotItemPending } from '../../shared/print';
import { isKitchenItem } from '../../shared/order-item-status';

/**
 * Items for a /print-kot request: the client's list (or every stored item), kept to pending kitchen
 * lines. A stored row is authoritative for kitchen routing and for created_at, which the ticket time uses.
 */
export function selectKotSourceItems(requested: unknown, storedItems: any[]): any[] {
  const storedById = new Map<string, any>(
    storedItems
      .filter((row) => row?.id !== undefined && row?.id !== null)
      .map((row) => [String(row.id), row]),
  );
  return (Array.isArray(requested) ? requested : storedItems)
    .map((item: any) => {
      const stored =
        item?.id !== undefined && item?.id !== null ? storedById.get(String(item.id)) : undefined;
      return { item, stored };
    })
    .filter(({ item, stored }) => isKitchenItem(stored ?? item) && isKotItemPending(item?.status))
    .map(({ item, stored }) => (stored ? { ...item, created_at: stored.created_at } : item));
}
