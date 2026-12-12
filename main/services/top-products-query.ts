/** Query parsing, filtering and paging for GET /reports/topProducts. Without the paging params it behaves as the original top-N list. */
export type TopProductsSortBy = 'quantity' | 'revenue' | 'orders' | 'profit';

export interface TopProductsQuery {
  limit: number;
  offset: number;
  sortBy: TopProductsSortBy;
  sortDir: 'asc' | 'desc';
  /** True when the caller asked for a searchable, sortable, paged list. */
  paged: boolean;
  /** Extra AND conditions on order_items `oi`, with their bound params. */
  filterSql: string;
  /** The original top-N list is cut in SQL; a paged list is cut after sorting. */
  limitSql: string;
  /** Bound params for `filterSql` followed by `limitSql`. */
  params: Array<string | number>;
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

const text = (value: unknown): string => (typeof value === 'string' ? value.trim() : '');

export function parseTopProductsQuery(query: Record<string, unknown>): TopProductsQuery {
  const requestedLimit = Number(query.limit);
  const limit = Number.isInteger(requestedLimit)
    ? Math.min(Math.max(requestedLimit, 1), MAX_LIMIT)
    : DEFAULT_LIMIT;
  const requestedOffset = Number(query.offset);
  const offset = Number.isInteger(requestedOffset) && requestedOffset > 0 ? requestedOffset : 0;
  const sortBy = SORT_KEYS.find((key) => key === query.sort_by) ?? 'quantity';
  const search = text(query.search).slice(0, MAX_SEARCH_LENGTH);
  const categoryId = text(query.category_id);

  const conditions: string[] = [];
  const filterParams: string[] = [];
  if (search) {
    conditions.push(`AND oi.product_name LIKE ? ESCAPE '\\'`);
    filterParams.push(`%${search.replace(/[\\%_]/g, '\\$&')}%`);
  }
  if (categoryId) {
    conditions.push('AND oi.product_id IN (SELECT id FROM products WHERE category_id = ?)');
    filterParams.push(categoryId);
  }
  const paged = ['offset', 'search', 'category_id', 'sort_by', 'sort_dir'].some(
    (key) => query[key] !== undefined,
  );
  return {
    limit,
    offset,
    sortBy,
    sortDir: query.sort_dir === 'asc' ? 'asc' : 'desc',
    paged,
    filterSql: conditions.join(' '),
    limitSql: paged ? '' : 'LIMIT ?',
    params: paged ? filterParams : [...filterParams, limit],
  };
}

const SORT_VALUE: Record<TopProductsSortBy, (row: Row) => number | null> = {
  quantity: (row) => row.total_quantity,
  revenue: (row) => row.total_revenue,
  orders: (row) => row.order_count,
  profit: (row) => row.profit ?? null,
};

/** Sorts and slices the full aggregate. Profit ordering is ignored for callers without financial access. */
export function pageTopProducts<T extends Row>(
  rows: T[],
  query: TopProductsQuery,
  canViewFinancials: boolean,
): { rows: T[]; total: number } {
  if (!query.paged) return { rows, total: rows.length };
  const sortBy = query.sortBy === 'profit' && !canViewFinancials ? 'quantity' : query.sortBy;
  const value = SORT_VALUE[sortBy];
  const direction = query.sortDir === 'asc' ? 1 : -1;
  const sorted = [...rows].sort((a, b) => {
    const left = value(a);
    const right = value(b);
    if (left === null || right === null) {
      if (left === right) return a.product_name.localeCompare(b.product_name);
      return left === null ? 1 : -1;
    }
    return (left - right) * direction || a.product_name.localeCompare(b.product_name);
  });
  return { rows: sorted.slice(query.offset, query.offset + query.limit), total: sorted.length };
}
