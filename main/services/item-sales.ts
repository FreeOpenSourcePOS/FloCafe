import type Database from 'better-sqlite3';
import { type ItemFilters, SOLD_LINES_WHERE, SOLD_WINDOW_CTE } from './top-products-query';

export type ItemSalesGroup = 'staff' | 'category';

interface Totals {
  total_quantity: number;
  total_revenue: number | null;
  order_count: number;
}

const GROUPS: Record<ItemSalesGroup, { columns: string; join: string }> = {
  staff: {
    columns: "COALESCE(oi.added_by, 'unassigned') AS id, COALESCE(u.name, '') AS name",
    join: 'LEFT JOIN users u ON u.id = oi.added_by',
  },
  category: {
    columns: "COALESCE(c.id, 'uncategorized') AS id, COALESCE(c.name, '') AS name",
    join: `LEFT JOIN products p ON p.id = oi.product_id
      LEFT JOIN categories c ON c.id = p.category_id AND c.deleted_at IS NULL`,
  },
};

const SUMS = `SUM(oi.quantity) AS total_quantity, SUM(oi.subtotal) AS total_revenue,
  COUNT(DISTINCT oi.order_id) AS order_count`;

/** Sold lines grouped by who added them or by category, on the Product Sales basis. */
export function itemSales(
  db: Database.Database,
  options: {
    groupBy: ItemSalesGroup;
    window: [string, string];
    filters: ItemFilters;
    maskMoney: boolean;
  },
) {
  const { groupBy, window, filters, maskMoney } = options;
  const group = GROUPS[groupBy];
  const sql = (columns: string, join: string, tail: string) => `
    ${SOLD_WINDOW_CTE}
    SELECT ${columns} FROM win JOIN order_items oi ON oi.order_id = win.id ${join}
    ${SOLD_LINES_WHERE} ${filters.sql} ${tail}`;
  const params = [...window, ...filters.params];
  const amounts = (row: Totals): Totals => ({
    total_quantity: Number(row.total_quantity || 0),
    total_revenue: maskMoney ? null : Number(row.total_revenue || 0),
    order_count: Number(row.order_count || 0),
  });

  const grouped = db
    .prepare(sql(`${group.columns}, ${SUMS}`, group.join, 'GROUP BY 1'))
    .all(...params) as Array<Totals & { id: string; name: string }>;
  const rows = grouped
    .map((row) => ({ id: row.id, name: row.name, ...amounts(row) }))
    .sort((a, b) => b.total_quantity - a.total_quantity || a.name.localeCompare(b.name));
  const totals = amounts(db.prepare(sql(SUMS, '', '')).get(...params) as Totals);

  return { group_by: groupBy, money_masked: maskMoney, rows, totals };
}

/** Everyone credited with any line, plus active staff. Names only. */
export function itemSalesStaff(db: Database.Database): Array<{ id: string; name: string }> {
  return db
    .prepare(
      `SELECT id, name FROM users
       WHERE is_active = 1
         OR id IN (SELECT added_by FROM order_items WHERE added_by IS NOT NULL)
       ORDER BY name COLLATE NOCASE, id`,
    )
    .all() as Array<{ id: string; name: string }>;
}
