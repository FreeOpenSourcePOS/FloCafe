import type Database from 'better-sqlite3';
import {
  STATION_ROUTING_MODES,
  effectiveStationRoutingMode,
  parseStationCategoryIds,
  parseStationProductIds,
  type StationRoutingMode,
  type StationRoutingRow,
} from './station-routing-mode';

export type StationRoutingValues = {
  routing_mode: StationRoutingMode;
  category_ids: string | null;
  product_ids: string | null;
};

export type StationRoutingResult = { error: string } | { values: StationRoutingValues | null };

function normalizeIdList(value: unknown): string[] | null {
  if (
    !Array.isArray(value) ||
    value.some((id) => typeof id !== 'string' || id.trim().length === 0)
  ) {
    return null;
  }
  return [...new Set(value.map((id) => id.trim()))];
}

/** Name of another active station already using "everything else", or null. */
export function otherRestStationName(
  db: Database.Database,
  stationId: string | null,
): string | null {
  const rows = db
    .prepare('SELECT * FROM kitchen_stations WHERE is_active = 1 AND id IS NOT ?')
    .all(stationId) as (StationRoutingRow & { name: string })[];
  return rows.find((row) => effectiveStationRoutingMode(row) === 'rest')?.name ?? null;
}

function allExist(db: Database.Database, sql: string, ids: string[]): boolean {
  if (ids.length === 0) return true;
  const rows = db.prepare(`${sql} IN (${ids.map(() => '?').join(',')})`).all(...ids);
  return rows.length === ids.length;
}

// Null values mean routing is untouched. Stored ids are not re-checked, so a station keeps
// working after a picked category or item is archived.
export function resolveStationRoutingInput(
  db: Database.Database,
  body: Record<string, unknown>,
  existing?: StationRoutingRow,
): StationRoutingResult {
  const { routing_mode: modeInput, category_ids: categoryInput, product_ids: productInput } = body;
  if (modeInput === undefined && categoryInput === undefined && productInput === undefined) {
    return {
      values: existing ? null : { routing_mode: 'rest', category_ids: null, product_ids: null },
    };
  }
  if (modeInput !== undefined && !STATION_ROUTING_MODES.includes(modeInput as StationRoutingMode)) {
    return { error: 'routing_mode must be one of all, selected or rest' };
  }
  const categories = categoryInput === undefined ? undefined : normalizeIdList(categoryInput);
  if (categories === null) {
    return { error: 'category_ids must be an array of valid category IDs' };
  }
  const products = productInput === undefined ? undefined : normalizeIdList(productInput);
  if (products === null) {
    return { error: 'product_ids must be an array of valid product IDs' };
  }

  const storedCategories = new Set(existing ? (parseStationCategoryIds(existing) ?? []) : []);
  const storedProducts = new Set(existing ? parseStationProductIds(existing) : []);
  const newCategories = (categories ?? []).filter((id) => !storedCategories.has(id));
  const newProducts = (products ?? []).filter((id) => !storedProducts.has(id));
  if (
    !allExist(
      db,
      'SELECT id FROM categories WHERE deleted_at IS NULL AND is_active = 1 AND id',
      newCategories,
    )
  ) {
    return { error: 'One or more category_ids do not match an existing category' };
  }
  if (!allExist(db, 'SELECT id FROM products WHERE deleted_at IS NULL AND id', newProducts)) {
    return { error: 'One or more product_ids do not match an existing menu item' };
  }

  const finalCategories = categories ?? (existing ? (parseStationCategoryIds(existing) ?? []) : []);
  const finalProducts = products ?? (existing ? parseStationProductIds(existing) : []);
  let mode: StationRoutingMode;
  if (modeInput !== undefined) mode = modeInput as StationRoutingMode;
  else if (finalCategories.length > 0 || finalProducts.length > 0) mode = 'selected';
  else if (categories !== undefined) mode = 'rest';
  else mode = existing ? effectiveStationRoutingMode(existing) : 'rest';

  if (mode === 'selected' && finalCategories.length === 0 && finalProducts.length === 0) {
    return { error: 'Choose at least one category or menu item for this station.' };
  }
  const selected = mode === 'selected';
  return {
    values: {
      routing_mode: mode,
      category_ids: selected && finalCategories.length > 0 ? JSON.stringify(finalCategories) : null,
      product_ids: selected && finalProducts.length > 0 ? JSON.stringify(finalProducts) : null,
    },
  };
}
