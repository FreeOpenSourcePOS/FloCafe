/** Query parsing, filtering and paging for GET /reports/topProducts. Without the paging params it behaves as the original top-N list. */
export type TopProductsSortBy = 'quantity' | 'revenue' | 'orders' | 'profit';

export interface TopProductsQuery {
  limit: number;
  offset: number;
  sortBy: TopProductsSortBy;
  sortDir: 'asc' | 'desc';
  /** True when the caller asked for a searchable, sortable, paged list. */
  paged: boolean;
  /** Money per waiter needs financial access. */
  staffFiltered: boolean;
  /** Extra AND conditions on order_items `oi`, with their bound params. */
  filterSql: string;
  /** The original top-N list is cut in SQL; a paged list is cut after sorting. */
  limitSql: string;
  /** Bound params for `filterSql` followed by `limitSql`. */
  params: Array<string | number>;
}

export interface ItemFilters {
  /** Extra AND conditions on order_items `oi`. */
  sql: string;
  params: Array<string | number>;
  /** A user id, "unassigned", or "" when not filtered by staff. */
  staffId: string;
}

interface Row {
  product_name: string;
  total_quantity: number;
  total_revenue: number;
  order_count: number;
  profit?: number | null;
}

const SORT_KEYS: readonly TopProductsSortBy[] = ['quantity', 'revenue', 'orders', 'profit'];
const MAX_LIMIT = 100;
const DEFAULT_LIMIT = 10;
const MAX_SEARCH_LENGTH = 100;
const MAX_PRODUCT_IDS = 100;

/** The sold lines of a window, shared so every item report reconciles. Binds start and end. */
export const SOLD_WINDOW_CTE = `WITH win AS MATERIALIZED (
  SELECT o.id FROM orders o
  WHERE o.created_at >= ? AND o.created_at < ? AND o.status != 'cancelled'
)`;
export const SOLD_LINES_WHERE = `WHERE COALESCE(oi.status, 'active') NOT IN ('cancelled', 'voided', 'void_adjustment', 'refunded')`;

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

const badFilter = (message: string) => Object.assign(new Error(message), { statusCode: 400 });

function single(query: Record<string, unknown>, key: string): string {
  const value = query[key];
  if (value !== undefined && typeof value !== 'string')
    throw badFilter(`${key} must be a single value`);
  return text(value);
}

export function parseItemFilters(query: Record<string, unknown>): ItemFilters {
  const search = text(query.search).slice(0, MAX_SEARCH_LENGTH);
  const categoryId = text(query.category_id);
  const staffId = single(query, 'staff_id');
  const minPrice = single(query, 'min_price');
  const productIds = single(query, 'product_ids')
    .split(',')
    .map((id) => id.trim())
    .filter(Boolean);

  const conditions: string[] = [];
  const params: Array<string | number> = [];
  if (search) {
    conditions.push(`AND oi.product_name LIKE ? ESCAPE '\\'`);
    params.push(`%${search.replace(/[\\%_]/g, '\\$&')}%`);
  }
  if (categoryId) {
    conditions.push('AND oi.product_id IN (SELECT id FROM products WHERE category_id = ?)');
    params.push(categoryId);
  }
  if (staffId === 'unassigned') {
    conditions.push('AND oi.added_by IS NULL');
  } else if (staffId) {
    conditions.push('AND oi.added_by = ?');
    params.push(staffId);
  }
  if (minPrice) {
    const price = Number(minPrice);
    if (!Number.isFinite(price) || price < 0)
      throw badFilter('min_price must be a number of 0 or more');
    conditions.push('AND oi.unit_price >= ?');
    params.push(price);
  }
  if (productIds.length > MAX_PRODUCT_IDS)
    throw badFilter(`product_ids accepts at most ${MAX_PRODUCT_IDS} ids`);
  if (productIds.length) {
    conditions.push(`AND oi.product_id IN (${productIds.map(() => '?').join(', ')})`);
    params.push(...productIds);
  }
  return { sql: conditions.join(' '), params, staffId };
}

export function parseTopProductsQuery(query: Record<string, unknown>): TopProductsQuery {
  const requestedLimit = Number(query.limit);
  const limit = Number.isInteger(requestedLimit)
    ? Math.min(Math.max(requestedLimit, 1), MAX_LIMIT)
    : DEFAULT_LIMIT;
  const requestedOffset = Number(query.offset);
  const offset = Number.isInteger(requestedOffset) && requestedOffset > 0 ? requestedOffset : 0;
  const sortBy = SORT_KEYS.find((key) => key === query.sort_by) ?? 'quantity';
  const filters = parseItemFilters(query);
  const paged = [
    'offset',
    'search',
    'category_id',
    'staff_id',
    'min_price',
    'product_ids',
    'sort_by',
    'sort_dir',
  ].some((key) => query[key] !== undefined);
  return {
    limit,
    offset,
    sortBy,
    sortDir: query.sort_dir === 'asc' ? 'asc' : 'desc',
    paged,
    staffFiltered: filters.staffId !== '',
    filterSql: filters.sql,
    limitSql: paged ? '' : 'LIMIT ?',
    params: paged ? filters.params : [...filters.params, limit],
  };
}

const SORT_VALUE: Record<TopProductsSortBy, (row: Row) => number | null> = {
  quantity: (row) => row.total_quantity,
  revenue: (row) => row.total_revenue,
  orders: (row) => row.order_count,
  profit: (row) => row.profit ?? null,
};

/** Sorts, slices and masks the full aggregate. Ordering never follows money the caller cannot see. */
export function pageTopProducts<T extends Row>(
  rows: T[],
  query: TopProductsQuery,
  canViewFinancials: boolean,
): {
  topProducts: Array<Omit<T, 'total_revenue'> & { total_revenue: number | null }>;
  total_count: number;
  money_masked: boolean;
} {
  const masked = query.staffFiltered && !canViewFinancials;
  const hidden =
    (query.sortBy === 'profit' && !canViewFinancials) || (query.sortBy === 'revenue' && masked);
  const value = SORT_VALUE[hidden ? 'quantity' : query.sortBy];
  const direction = query.sortDir === 'asc' ? 1 : -1;
  let page = rows;
  if (query.paged) {
    const sorted = [...rows].sort((a, b) => {
      const left = value(a);
      const right = value(b);
      if (left === null || right === null) {
        if (left === right) return a.product_name.localeCompare(b.product_name);
        return left === null ? 1 : -1;
      }
      return (left - right) * direction || a.product_name.localeCompare(b.product_name);
    });
    page = sorted.slice(query.offset, query.offset + query.limit);
  }
  return {
    topProducts: masked ? page.map((row) => ({ ...row, total_revenue: null })) : page,
    total_count: rows.length,
    money_masked: masked,
  };
}
