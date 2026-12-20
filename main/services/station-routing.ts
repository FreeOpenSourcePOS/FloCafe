import {
  effectiveStationRoutingMode,
  parseStationCategoryIds,
  parseStationProductIds,
  type StationRoutingMode,
} from './station-routing-mode';

import type Database from 'better-sqlite3';

type PrinterRow = Record<string, unknown> & { id: string; name: string };
type RoutedItem = { product_id?: string | number | null };
export type KotGroup<T extends RoutedItem = RoutedItem> = {
  stationName: string;
  printer: PrinterRow | null;
  items: T[];
};

type RoutingStation = {
  id: string;
  name: string;
  mode: StationRoutingMode;
  categoryIds: Set<string>;
  productIds: Set<string>;
  printer: PrinterRow | null;
};

const DEFAULT_STATION_NAME = 'Kitchen';

function loadStations(db: Database.Database): RoutingStation[] {
  const rows = db.prepare('SELECT * FROM kitchen_stations WHERE is_active = 1').all() as Record<
    string,
    string | null
  >[];
  const stations: RoutingStation[] = [];
  for (const row of rows) {
    const mode = effectiveStationRoutingMode(row);
    const categories = parseStationCategoryIds(row);
    // Malformed category lists keep the station out of routing entirely.
    if (mode === 'selected' && categories === null) continue;
    const printer = row.printer_id
      ? ((db
          .prepare(`SELECT * FROM printers WHERE id = ? AND connection_type != 'webusb'`)
          .get(row.printer_id) as PrinterRow | undefined) ?? null)
      : null;
    stations.push({
      id: String(row.id),
      name: String(row.name),
      mode,
      categoryIds: new Set(mode === 'selected' ? (categories ?? []) : []),
      productIds: new Set(mode === 'selected' ? parseStationProductIds(row) : []),
      printer,
    });
  }
  return stations;
}

// Product matches add to category matches; an exact category beats the parent category.
function matchSelected(
  stations: RoutingStation[],
  productId: string | null,
  categoryId: string | null,
  parentId: string | null,
): RoutingStation[] {
  const byProduct = productId ? stations.filter((s) => s.productIds.has(productId)) : [];
  let byCategory = categoryId ? stations.filter((s) => s.categoryIds.has(categoryId)) : [];
  if (byCategory.length === 0 && parentId) {
    byCategory = stations.filter((s) => s.categoryIds.has(parentId));
  }
  return [...new Set([...byProduct, ...byCategory])];
}

/**
 * Routes order items to kitchen stations. An item can go to several stations; each station gets
 * it at most once. Items nobody picked fall to the "everything else" station, then the default.
 */
export function routeItemsToStations<T extends RoutedItem>(
  db: Database.Database,
  orderItems: T[],
): KotGroup<T>[] {
  const stations = loadStations(db);
  const usable = stations.filter((s) => s.printer);
  const unusableAll = stations.filter((s) => !s.printer && s.mode === 'all');
  if (usable.length === 0 && unusableAll.length === 0) {
    return [{ stationName: DEFAULT_STATION_NAME, printer: null, items: orderItems }];
  }

  const allStations = usable.filter((s) => s.mode === 'all');
  const usableSelected = usable.filter((s) => s.mode === 'selected');
  const everySelected = stations.filter((s) => s.mode === 'selected');
  const restStation = usable.find((s) => s.mode === 'rest');

  const groups = new Map<string, KotGroup<T>>();
  const added = new Map<string, Set<T>>();
  const add = (key: string, stationName: string, printer: PrinterRow | null, item: T) => {
    if (!groups.has(key)) {
      groups.set(key, { stationName, printer, items: [] });
      added.set(key, new Set());
    }
    if (added.get(key)!.has(item)) return;
    added.get(key)!.add(item);
    groups.get(key)!.items.push(item);
  };
  const addToStation = (s: RoutingStation, item: T) => add(s.id, s.name, s.printer, item);
  const addToFallback = (item: T) =>
    restStation ? addToStation(restStation, item) : add('', DEFAULT_STATION_NAME, null, item);

  type ProductRow = { category_id: string | null; parent_id: string | null } | null;
  const productCache = new Map<string, ProductRow>();
  const lookupProduct = (productId: string): ProductRow => {
    if (!productCache.has(productId)) {
      productCache.set(
        productId,
        (db
          .prepare(
            'SELECT p.category_id, c.parent_id FROM products p LEFT JOIN categories c ON c.id = p.category_id WHERE p.id = ?',
          )
          .get(productId) as ProductRow | undefined) ?? null,
      );
    }
    return productCache.get(productId) ?? null;
  };

  for (const item of orderItems) {
    const product = item.product_id ? lookupProduct(String(item.product_id)) : null;
    const productId = item.product_id != null ? String(item.product_id) : null;
    const categoryId = product?.category_id != null ? String(product.category_id) : null;
    const parentId = product?.parent_id != null ? String(product.parent_id) : null;

    let hasDestination = false;
    for (const s of allStations) {
      addToStation(s, item);
      hasDestination = true;
    }
    for (const s of unusableAll) {
      add(`all:${s.id}`, s.name, null, item);
      hasDestination = true;
    }

    const matchedUsable = matchSelected(usableSelected, productId, categoryId, parentId);
    const matchedAll = matchSelected(everySelected, productId, categoryId, parentId);
    const lostCopy = matchedAll.some((s) => !s.printer);
    for (const s of matchedUsable) addToStation(s, item);
    // A station that cannot print hands its copy to the fallback, unless a usable station
    // already took the item through a weaker (parent) match.
    const handOff = lostCopy && (matchedUsable.length === 0 || matchedAll.some((s) => s.printer));
    if (handOff) {
      addToFallback(item);
      hasDestination = true;
    } else if (matchedUsable.length > 0) {
      hasDestination = true;
    } else if (restStation) {
      addToStation(restStation, item);
      hasDestination = true;
    }
    if (!hasDestination) addToFallback(item);
  }

  const ordered = Array.from(groups.entries());
  const isDefault = (key: string) => key === '' || key.startsWith('all:');
  const result = ordered.filter(([key]) => !isDefault(key));
  result.push(...ordered.filter(([key]) => key.startsWith('all:')));
  result.push(...ordered.filter(([key]) => key === ''));
  return result.map(([, group]) => group);
}
