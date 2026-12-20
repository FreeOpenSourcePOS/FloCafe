import type Database from 'better-sqlite3';
import {
  effectiveStationRoutingMode,
  parseStationCategoryIds,
  parseStationProductIds,
  type StationRoutingRow,
} from './station-routing-mode';
import { backupProductIdsByStation } from './station-routing';

export function expandCategoryIdsWithSubcategories(
  dbInstance: Database.Database,
  categoryIds: string[],
  excludedChildCategoryIds?: Set<string>,
): string[] {
  const normalized = [
    ...new Set(categoryIds.filter((id) => id != null && String(id).trim() !== '').map(String)),
  ];
  if (normalized.length === 0) return [];
  try {
    const placeholders = normalized.map(() => '?').join(',');
    const childRows = dbInstance
      .prepare(
        `SELECT id FROM categories WHERE deleted_at IS NULL AND parent_id IN (${placeholders})`,
      )
      .all(...normalized) as { id: string }[];
    const expanded = new Set<string>(normalized);
    for (const row of childRows) {
      if (row.id != null) {
        const childId = String(row.id);
        if (!excludedChildCategoryIds?.has(childId)) {
          expanded.add(childId);
        }
      }
    }
    return [...expanded];
  } catch {
    return normalized;
  }
}

// Categories other stations pick explicitly keep their own routing (subcategory beats parent).
function getOtherActiveStationExplicitCategories(
  dbInstance: Database.Database,
  stationId: string,
): Set<string> {
  const claimed = new Set<string>();
  try {
    const rows = dbInstance
      .prepare(
        'SELECT routing_mode, category_ids FROM kitchen_stations WHERE is_active = 1 AND id != ?',
      )
      .all(stationId) as { routing_mode: string | null; category_ids: string | null }[];
    for (const row of rows) {
      if (effectiveStationRoutingMode(row) !== 'selected') continue;
      for (const categoryId of parseStationCategoryIds(row) ?? []) claimed.add(categoryId);
    }
  } catch {}
  return claimed;
}

export function getKdsStationCategoryIds(
  dbInstance: Database.Database,
  stationIds: string[],
): string[] | null {
  if (stationIds.length === 0) return [];
  try {
    const placeholders = stationIds.map(() => '?').join(',');
    const rows = dbInstance
      .prepare(
        `SELECT id, routing_mode, category_ids FROM kitchen_stations WHERE is_active = 1 AND id IN (${placeholders})`,
      )
      .all(...stationIds) as {
      id: string;
      routing_mode: string | null;
      category_ids: string | null;
    }[];
    const categories = new Set<string>();
    const backups = backupProductIdsByStation(dbInstance, stationIds);
    for (const row of rows) {
      if (effectiveStationRoutingMode(row) !== 'selected') continue;
      categoryIdsOfProducts(dbInstance, backups[String(row.id)] ?? []).forEach((id) =>
        categories.add(id),
      );
      const rawIds = parseStationCategoryIds(row);
      if (!rawIds) continue;
      const excludedChildren = getOtherActiveStationExplicitCategories(dbInstance, String(row.id));
      for (const categoryId of expandCategoryIdsWithSubcategories(
        dbInstance,
        rawIds,
        excludedChildren,
      )) {
        categories.add(categoryId);
      }
    }
    return [...categories];
  } catch {
    return null;
  }
}

/** What an "everything else" station leaves to the stations that picked it. */
export type KdsRestScope = {
  pickedCategoryIds: string[];
  pickedProductIds: string[];
  /** Picked items that print here because the station that picked them cannot print. */
  backupProductIds: string[];
  /** The chef's own category limit, or null when there is none. */
  withinCategoryIds: string[] | null;
};

export type KdsStationRoutingScope = {
  tablelessCategoryIds: string[];
  /** null = the station is not limited by category; [] = nothing by category. */
  categoryIdsByStation: Record<string, string[] | null>;
  tablelessProductIds: string[];
  /** Single menu items a station picked; only meaningful when its category list is a list. */
  productIdsByStation: Record<string, string[]>;
  /** A station that shows every order without a station table. */
  hasUnrestrictedStation: boolean;
  rest: KdsRestScope | null;
};

const EMPTY_SCOPE: KdsStationRoutingScope = {
  tablelessCategoryIds: [],
  categoryIdsByStation: {},
  tablelessProductIds: [],
  productIdsByStation: {},
  hasUnrestrictedStation: false,
  rest: null,
};

function loadRestScope(
  dbInstance: Database.Database,
  withinCategoryIds: string[] | null,
  backupProductIds: string[],
): KdsRestScope {
  const rows = dbInstance
    .prepare(
      'SELECT routing_mode, category_ids, product_ids FROM kitchen_stations WHERE is_active = 1',
    )
    .all() as StationRoutingRow[];
  const categories: string[] = [];
  const products = new Set<string>();
  for (const row of rows) {
    if (effectiveStationRoutingMode(row) !== 'selected') continue;
    const picked = parseStationCategoryIds(row);
    if (!picked) continue;
    categories.push(...picked);
    parseStationProductIds(row).forEach((id) => products.add(id));
  }
  return {
    pickedCategoryIds: expandCategoryIdsWithSubcategories(dbInstance, categories),
    pickedProductIds: [...products],
    backupProductIds,
    withinCategoryIds,
  };
}

function isRestItem(
  rest: KdsRestScope,
  categoryId: string | null | undefined,
  productId: string | null,
): boolean {
  const category = categoryId ? String(categoryId) : null;
  const backup = !!productId && rest.backupProductIds.includes(productId);
  if (!backup && category && rest.pickedCategoryIds.includes(category)) return false;
  if (!backup && productId && rest.pickedProductIds.includes(productId)) return false;
  return !rest.withinCategoryIds || (!!category && rest.withinCategoryIds.includes(category));
}

function productsInCategories(
  dbInstance: Database.Database,
  productIds: string[],
  categoryIds: string[],
): string[] {
  if (productIds.length === 0 || categoryIds.length === 0) return productIds;
  const allowed = new Set(categoryIds);
  const kept: string[] = [];
  for (let i = 0; i < productIds.length; i += 500) {
    const chunk = productIds.slice(i, i + 500);
    const rows = dbInstance
      .prepare(
        `SELECT id, category_id FROM products WHERE id IN (${chunk.map(() => '?').join(',')})`,
      )
      .all(...chunk) as { id: string; category_id: string | null }[];
    for (const row of rows) {
      if (row.category_id != null && allowed.has(String(row.category_id)))
        kept.push(String(row.id));
    }
  }
  return kept;
}

export function getKdsStationRoutingScope(
  dbInstance: Database.Database,
  stationIds: string[],
  userCategoryIds: string[],
): KdsStationRoutingScope | null {
  const expandedUserCategoryIds = expandCategoryIdsWithSubcategories(dbInstance, userCategoryIds);
  if (stationIds.length === 0) return { ...EMPTY_SCOPE };
  try {
    const placeholders = stationIds.map(() => '?').join(',');
    const rows = dbInstance
      .prepare(`
      SELECT id, routing_mode, category_ids, product_ids FROM kitchen_stations
      WHERE is_active = 1 AND id IN (${placeholders})
    `)
      .all(...stationIds) as {
      id: string;
      routing_mode: string | null;
      category_ids: string | null;
      product_ids: string | null;
    }[];
    const byStation: Record<string, string[] | null> = {};
    const productsByStation: Record<string, string[]> = {};
    const tableless = new Set<string>();
    const tablelessProducts = new Set<string>();
    let hasUnrestrictedStation = false;
    let rest: KdsRestScope | null = null;
    const backups = backupProductIdsByStation(dbInstance, stationIds);
    const restBackups: string[] = [];
    for (const stationId of stationIds) {
      const row = rows.find((candidate) => String(candidate.id) === String(stationId));
      const selected = !!row && effectiveStationRoutingMode(row) === 'selected';
      let stationCategories: string[] = [];
      let stationProducts: string[] = [];
      if (row && selected) {
        const parsed = parseStationCategoryIds(row);
        if (!parsed) return null;
        stationCategories = expandCategoryIdsWithSubcategories(
          dbInstance,
          parsed,
          getOtherActiveStationExplicitCategories(dbInstance, String(stationId)),
        );
        stationProducts = [
          ...new Set([...parseStationProductIds(row), ...(backups[String(stationId)] ?? [])]),
        ];
      }
      let allowed: string[] | null;
      if (selected) {
        // A selected station is always limited, even with only single items picked.
        allowed = stationCategories.filter(
          (id) => expandedUserCategoryIds.length === 0 || expandedUserCategoryIds.includes(id),
        );
        stationProducts = productsInCategories(
          dbInstance,
          stationProducts,
          expandedUserCategoryIds,
        );
      } else {
        allowed = expandedUserCategoryIds.length > 0 ? [...expandedUserCategoryIds] : null;
      }
      byStation[String(stationId)] = allowed;
      productsByStation[String(stationId)] = stationProducts;
      // Only a saved "everything else" leaves picked items out; a derived one keeps showing all.
      if (row?.routing_mode === 'rest') {
        restBackups.push(...(backups[String(stationId)] ?? []));
        rest = loadRestScope(dbInstance, allowed, restBackups);
      } else if (allowed === null) hasUnrestrictedStation = true;
      else allowed.forEach((id) => tableless.add(id));
      stationProducts.forEach((id) => tablelessProducts.add(id));
    }
    return {
      tablelessCategoryIds: [...tableless],
      categoryIdsByStation: byStation,
      tablelessProductIds: [...tablelessProducts],
      productIdsByStation: productsByStation,
      hasUnrestrictedStation,
      rest,
    };
  } catch {
    return null;
  }
}

export function getKdsStationRoutingCategoryIds(
  dbInstance: Database.Database,
  stationIds: string[],
  userCategoryIds: string[],
): string[] | null {
  return (
    getKdsStationRoutingScope(dbInstance, stationIds, userCategoryIds)?.tablelessCategoryIds ?? null
  );
}

export type KdsItemProductScope = {
  itemProductId: string | null | undefined;
  stationProductIds: string[];
  orderStationProductIds: string[] | undefined;
  rest: KdsRestScope | null;
};

/** Product facts for isKdsStationItemAllowed, taken from the same scope as the category lists. */
export function kdsItemProductScope(
  scope: KdsStationRoutingScope,
  itemProductId: string | number | null | undefined,
  orderStationId: string | null | undefined,
): KdsItemProductScope {
  return {
    itemProductId: itemProductId == null ? null : String(itemProductId),
    stationProductIds: scope.tablelessProductIds,
    orderStationProductIds: orderStationId
      ? scope.productIdsByStation[String(orderStationId)]
      : undefined,
    rest: scope.rest,
  };
}

export function isKdsStationItemAllowed(
  stationIds: string[],
  stationCategoryIds: string[],
  orderStationId: string | null | undefined,
  itemCategoryId: string | null | undefined,
  orderStationCategoryIds?: string[] | null,
  hasUnrestrictedStation = false,
  productScope?: KdsItemProductScope,
): boolean {
  if (stationIds.length === 0) return true;
  const productId = productScope?.itemProductId ?? null;
  if (orderStationId) {
    if (!stationIds.includes(String(orderStationId))) return false;
    if (orderStationCategoryIds === undefined) return true;
    if (orderStationCategoryIds === null) return true;
    return (
      (!!itemCategoryId && orderStationCategoryIds.includes(String(itemCategoryId))) ||
      (!!productId && !!productScope?.orderStationProductIds?.includes(productId))
    );
  }
  return (
    hasUnrestrictedStation ||
    (!!itemCategoryId && stationCategoryIds.includes(String(itemCategoryId))) ||
    (!!productId && !!productScope?.stationProductIds.includes(productId)) ||
    (!!productScope?.rest && isRestItem(productScope.rest, itemCategoryId, productId))
  );
}

/** SQL condition (and params) matching items by category or by picked menu item; null when neither is set. */
export function kdsItemRouteSql(
  productAlias: string,
  itemAlias: string,
  categoryIds: string[],
  productIds: string[],
): { sql: string; params: string[] } | null {
  const parts: string[] = [];
  const params: string[] = [];
  if (categoryIds.length > 0) {
    parts.push(`${productAlias}.category_id IN (${categoryIds.map(() => '?').join(',')})`);
    params.push(...categoryIds);
  }
  if (productIds.length > 0) {
    parts.push(`${itemAlias}.product_id IN (${productIds.map(() => '?').join(',')})`);
    params.push(...productIds);
  }
  return parts.length > 0 ? { sql: `(${parts.join(' OR ')})`, params } : null;
}

/** Matches the items of orders without a station table that the scope routes by pick or as the rest. */
export function kdsTablelessItemSql(
  productAlias: string,
  itemAlias: string,
  scope: KdsStationRoutingScope,
): { sql: string; params: string[] } | null {
  const picked = kdsItemRouteSql(
    productAlias,
    itemAlias,
    scope.tablelessCategoryIds,
    scope.tablelessProductIds,
  );
  if (!scope.rest) return picked;
  const { pickedCategoryIds, pickedProductIds, backupProductIds, withinCategoryIds } = scope.rest;
  const parts: string[] = [];
  const params: string[] = [];
  const claimed = kdsItemRouteSql(productAlias, itemAlias, pickedCategoryIds, pickedProductIds);
  if (claimed) {
    const backup = kdsItemRouteSql(productAlias, itemAlias, [], backupProductIds);
    const unclaimed = `NOT COALESCE(${claimed.sql}, 0)`;
    parts.push(backup ? `(${unclaimed} OR ${backup.sql})` : unclaimed);
    params.push(...claimed.params, ...(backup?.params ?? []));
  }
  if (withinCategoryIds) {
    parts.push(`${productAlias}.category_id IN (${withinCategoryIds.map(() => '?').join(',')})`);
    params.push(...withinCategoryIds);
  }
  const rest = parts.length > 0 ? `(${parts.join(' AND ')})` : '1';
  return {
    sql: picked ? `(${picked.sql} OR ${rest})` : rest,
    params: [...(picked?.params ?? []), ...params],
  };
}

export function categoryIdsOfProducts(
  dbInstance: Database.Database,
  productIds: string[],
): string[] {
  const categories = new Set<string>();
  for (let i = 0; i < productIds.length; i += 500) {
    const chunk = productIds.slice(i, i + 500);
    const rows = dbInstance
      .prepare(
        `SELECT DISTINCT category_id FROM products WHERE category_id IS NOT NULL AND id IN (${chunk.map(() => '?').join(',')})`,
      )
      .all(...chunk) as { category_id: string }[];
    for (const row of rows) categories.add(String(row.category_id));
  }
  return [...categories];
}

/** Fingerprint of everything a station limits, so a live client notices when it changes. */
export function getKdsStationScopeKey(
  dbInstance: Database.Database,
  stationIds: string[],
): string[] | null {
  const categories = getKdsStationCategoryIds(dbInstance, stationIds);
  if (!categories || stationIds.length === 0) return categories;
  try {
    const rows = dbInstance
      .prepare(
        `SELECT id, routing_mode, category_ids, product_ids FROM kitchen_stations WHERE is_active = 1 AND id IN (${stationIds.map(() => '?').join(',')})`,
      )
      .all(...stationIds) as {
      id: string;
      routing_mode: string | null;
      category_ids: string | null;
      product_ids: string | null;
    }[];
    const rest = rows.some((row) => row.routing_mode === 'rest')
      ? loadRestScope(dbInstance, null, [])
      : null;
    const backups = Object.entries(backupProductIdsByStation(dbInstance, stationIds));
    return [
      ...categories,
      ...backups.flatMap(([id, products]) => products.map((p) => `backup:${id}:${p}`)),
      ...(rest?.pickedCategoryIds ?? []).map((id) => `not-category:${id}`),
      ...(rest?.pickedProductIds ?? []).map((id) => `not-product:${id}`),
      ...rows.map((row) => `mode:${row.id}:${effectiveStationRoutingMode(row)}`),
      ...rows.flatMap((row) => parseStationProductIds(row).map((id) => `product:${row.id}:${id}`)),
    ];
  } catch {
    return null;
  }
}

/** Trailing arguments of isKdsStationItemAllowed that depend on the scope and the item. */
export function kdsScopeArgs(
  scope: KdsStationRoutingScope,
  itemProductId: string | number | null | undefined,
  orderStationId: string | null | undefined,
): [string[] | null | undefined, boolean, KdsItemProductScope] {
  return [
    orderStationId ? scope.categoryIdsByStation[String(orderStationId)] : undefined,
    scope.hasUnrestrictedStation,
    kdsItemProductScope(scope, itemProductId, orderStationId),
  ];
}

/** " OR EXISTS (...)" for orders with no station table that hold an item the scope routes. */
export function kdsTablelessOrderRoute(scope: KdsStationRoutingScope): {
  sql: string;
  params: string[];
} {
  const routed = kdsTablelessItemSql('routed_p', 'routed_oi', scope);
  if (!routed) return { sql: '', params: [] };
  return {
    sql: ` OR EXISTS (SELECT 1 FROM order_items routed_oi LEFT JOIN products routed_p ON routed_p.id = routed_oi.product_id WHERE routed_oi.order_id = o.id AND routed_oi.requires_kitchen = 1 AND t.kitchen_station_id IS NULL AND ${routed.sql})`,
    params: routed.params,
  };
}

/** Category ids a KDS user may filter by, or null when every category is visible. */
export function getKdsVisibleCategoryIds(
  dbInstance: Database.Database,
  scope: KdsStationRoutingScope,
  stationIds: string[],
  userCategoryIds: string[],
): string[] | null {
  const unrestricted = stationIds.some((id) => scope.categoryIdsByStation[String(id)] === null);
  if (unrestricted) return null;
  const stationCategories = [
    ...scope.tablelessCategoryIds,
    ...(scope.rest?.withinCategoryIds ?? []),
    ...(stationIds.length > 0 ? categoryIdsOfProducts(dbInstance, scope.tablelessProductIds) : []),
  ].filter((id) => userCategoryIds.length === 0 || userCategoryIds.includes(id));
  const ids = stationIds.length === 0 ? userCategoryIds : [...new Set(stationCategories)];
  return ids.length > 0 || userCategoryIds.length > 0 || scope.tablelessProductIds.length > 0
    ? ids
    : null;
}

/** Item conditions per station for the KDS counts and station display (OR-ed by the caller). */
export function kdsItemRoutes(
  scope: KdsStationRoutingScope,
  stationIds: string[],
): { routes: string[]; params: string[] } {
  const routes: string[] = [];
  const params: string[] = [];
  for (const stationId of stationIds) {
    const categories = scope.categoryIdsByStation[String(stationId)];
    if (categories === null) {
      routes.push('t.kitchen_station_id = ?');
      params.push(stationId);
      continue;
    }
    const route = kdsItemRouteSql(
      'p',
      'oi',
      categories ?? [],
      scope.productIdsByStation[String(stationId)] ?? [],
    );
    if (route) {
      routes.push(`(t.kitchen_station_id = ? AND ${route.sql})`);
      params.push(stationId, ...route.params);
    }
  }
  const tableless = kdsTablelessItemSql('p', 'oi', scope);
  if (tableless) {
    routes.push(`(t.kitchen_station_id IS NULL AND ${tableless.sql})`);
    params.push(...tableless.params);
  }
  if (scope.hasUnrestrictedStation) routes.push('t.kitchen_station_id IS NULL');
  return { routes, params };
}
