import { isKotItemPending } from '../../shared/print';
import { isKitchenItem, isTerminalItemStatus } from '../../shared/order-item-status';

interface KotSourceItem {
  id?: unknown;
  status?: string | null;
  created_at?: unknown;
  requires_kitchen?: unknown;
}

/**
 * Items for a /print-kot request: the client's list (or every stored item), kept to pending kitchen
 * lines. A stored row is authoritative for kitchen routing and for cancellation. created_at, which the ticket time uses, only
 * ever comes from a stored row: a line that matches none carries no time.
 */
export function selectKotSourceItems<T extends KotSourceItem>(
  requested: unknown,
  storedItems: T[],
): T[] {
  const storedById = new Map<string, T>(
    storedItems
      .filter((row) => row?.id !== undefined && row?.id !== null)
      .map((row) => [String(row.id), row]),
  );
  return (Array.isArray(requested) ? (requested as T[]) : storedItems)
    .map((item) => {
      const stored =
        item?.id !== undefined && item?.id !== null ? storedById.get(String(item.id)) : undefined;
      return { item, stored };
    })
    .filter(
      ({ item, stored }) =>
        isKitchenItem(stored ?? item) &&
        isKotItemPending(item?.status) &&
        !isTerminalItemStatus(stored?.status),
    )
    .map(({ item, stored }) => ({ ...item, created_at: stored?.created_at }));
}
