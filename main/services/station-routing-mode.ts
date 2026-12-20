export type StationRoutingMode = 'all' | 'selected' | 'rest';

export const STATION_ROUTING_MODES: readonly StationRoutingMode[] = ['all', 'selected', 'rest'];

export type StationRoutingRow = {
  routing_mode?: string | null;
  category_ids?: string | null;
  product_ids?: string | null;
};

function parseIdList(value: unknown): string[] | null {
  if (value == null || (typeof value === 'string' && value.trim() === '')) return [];
  if (typeof value !== 'string') return null;
  try {
    const parsed = JSON.parse(value);
    if (!Array.isArray(parsed)) return null;
    return [...new Set(parsed.filter((id) => id != null && String(id).trim() !== '').map(String))];
  } catch {
    return null;
  }
}

/** Stored category ids, or null when the stored JSON is malformed. */
export function parseStationCategoryIds(row: StationRoutingRow): string[] | null {
  return parseIdList(row.category_ids);
}

/** Stored product ids; malformed values read as no picks. */
export function parseStationProductIds(row: StationRoutingRow): string[] {
  return parseIdList(row.product_ids) ?? [];
}

/** Explicit mode when valid, otherwise derived from the category list (empty = rest). */
export function effectiveStationRoutingMode(row: StationRoutingRow): StationRoutingMode {
  const mode = row.routing_mode;
  if (mode === 'all' || mode === 'selected' || mode === 'rest') return mode;
  const categories = parseStationCategoryIds(row);
  return categories === null || categories.length > 0 ? 'selected' : 'rest';
}
