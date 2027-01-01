import type { OrderItem } from '@/lib/types';
import { isKitchenItem } from '@shared/order-item-status';
import { isKotItemPrintable } from '@print/kot-items';

/** Where an order's items print, from GET /printers/kot-stations/:orderId. */
export interface KotStation {
  /** null is the default kitchen route. */
  id: string | null;
  name: string;
  item_ids: number[];
}

/** What the reprint dialog needs of an item; the kot-stations route returns exactly this. */
export type KotReprintItem = Pick<
  OrderItem,
  'id' | 'product_name' | 'variant_selection' | 'quantity' | 'status' | 'created_at'
>;

export interface KotReprintOptions {
  items?: OrderItem[];
  /** Prints a reprint at this station only; undefined prints it at every station. */
  stationId?: string | null;
}

/** Items of one order that reached the kitchen together. */
export interface KotBatch<T> {
  sentAt?: string;
  items: T[];
}

const BATCH_GAP_MS = 5_000;

export function selectKotItems(
  items: OrderItem[] | undefined,
  isReprint?: boolean,
  isCancellation?: boolean,
): OrderItem[] | undefined {
  if (!Array.isArray(items)) return undefined;
  return items.filter(
    (item) => isKitchenItem(item) && isKotItemPrintable(item?.status, isReprint, isCancellation),
  );
}

/** Item fields of a /printers/print-kot request; a reprint or cancellation names stored items by id. */
export function kotRequestItems(
  items: OrderItem[] | undefined,
  opts?: KotReprintOptions & {
    stationName?: string;
    isReprint?: boolean;
    isCancellation?: boolean;
  },
) {
  if (opts?.isCancellation) {
    return { cancellation: true, itemIds: (items ?? []).map((item) => item.id) };
  }
  if (!opts?.isReprint) return { items, stationName: opts?.stationName };
  return {
    reprint: true,
    itemIds: (items ?? []).map((item) => item.id),
    stationId: opts.stationId,
  };
}

/** Groups items by when they were added; one request stamps its items moments apart. */
export function groupKotBatches<T extends Pick<OrderItem, 'id' | 'created_at'>>(
  items: T[],
  toMs: (value: string) => number,
): KotBatch<T>[] {
  const timed = items
    .map((item) => ({ item, ms: item.created_at ? toMs(item.created_at) : Number.NaN }))
    .sort((a, b) => (a.ms || 0) - (b.ms || 0) || a.item.id - b.item.id);
  const batches: KotBatch<T>[] = [];
  let lastMs = Number.NaN;
  for (const { item, ms } of timed) {
    const current = batches.at(-1);
    const sameBatch = Number.isNaN(ms) ? Number.isNaN(lastMs) : ms - lastMs <= BATCH_GAP_MS;
    if (current && sameBatch) current.items.push(item);
    else batches.push({ sentAt: item.created_at, items: [item] });
    lastMs = ms;
  }
  return batches;
}
