import type Database from 'better-sqlite3';
import type { Request, Response } from 'express';
import { isKitchenItem } from '../../shared/order-item-status';
import { isKotItemPrintable } from '../../shared/print';
import { getDatabase, getSettingValue } from '../db';
import { routeItemsToStations, type KotGroup } from './station-routing';

type StoredItem = {
  id: number;
  product_id?: string | null;
  status?: string | null;
  requires_kitchen?: unknown;
};

const isReprintable = (item: StoredItem): boolean =>
  isKitchenItem(item) && isKotItemPrintable(item.status, true);

type KotReprint<T extends StoredItem> = {
  error?: string;
  status?: number;
  items?: T[];
  groups?: KotGroup<T>[];
};

/**
 * Reads the reprint fields of a /print-kot body: `itemIds`, and optionally `stationId` (absent for
 * every station, null for the default kitchen route). Undefined when the request is no reprint.
 * Items come from stored rows, so a stale screen cannot print a cancelled one.
 */
export function prepareKotReprint<T extends StoredItem>(
  db: Database.Database,
  body: Record<string, unknown>,
  order: { status?: unknown; is_kot_reprint?: boolean } | undefined,
  storedItems: T[],
): KotReprint<T> | undefined {
  if (body.reprint !== true || !order) return undefined;
  const { itemIds, stationId } = body;
  const validItems =
    Array.isArray(itemIds) && itemIds.length > 0 && itemIds.every((id) => Number.isSafeInteger(id));
  const validStation =
    stationId === undefined || stationId === null || typeof stationId === 'string';
  if (!validItems || !validStation) {
    return { error: 'itemIds or stationId is not valid', status: 400 };
  }
  const wanted = new Set(itemIds as number[]);
  const items =
    order.status === 'cancelled'
      ? []
      : storedItems.filter((item) => wanted.has(Number(item.id)) && isReprintable(item));
  const groups = (items.length > 0 ? routeItemsToStations(db, items) : []).filter(
    (group) => stationId === undefined || group.stationId === stationId,
  );
  if (groups.length === 0) return { error: 'There are no items to reprint', status: 409 };
  order.is_kot_reprint = true;
  return { items, groups };
}

/** GET /api/printers/kot-stations/:orderId: an order's reprintable items and where each prints. */
export function kotStationsHandler(req: Request, res: Response): void {
  try {
    const db = getDatabase();
    const orderId = String(req.params.orderId);
    if (!db.prepare('SELECT 1 FROM orders WHERE id = ?').get(orderId)) {
      res.status(404).json({ error: 'Order not found' });
      return;
    }
    const items = (
      db
        .prepare(
          `SELECT id, product_id, product_name, variant_selection, quantity, status, requires_kitchen,
             created_at
           FROM order_items WHERE order_id = ? ORDER BY id`,
        )
        .all(orderId) as StoredItem[]
    ).filter(isReprintable);
    const stations = routeItemsToStations(db, items)
      .filter((group) => group.items.length > 0)
      .map((group) => ({
        id: group.stationId,
        name: group.stationName,
        item_ids: group.items.map((item) => item.id),
      }));
    res.json({
      stations,
      items,
      country: getSettingValue('country') ?? null,
      timezone: getSettingValue('timezone') ?? null,
    });
  } catch (error) {
    res.locals.postHogError = error;
    console.error('[API] Internal error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
}
