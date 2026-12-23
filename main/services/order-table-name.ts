import type Database from 'better-sqlite3';

type OrderTableRef = { table_id?: unknown; table_name?: unknown };

/** An order's table name. Deleting a table saves its name on the order, so history keeps it. */
export function orderTableName(db: Database.Database, order: OrderTableRef): string | null {
  if (!order.table_id) return null;
  const table = db.prepare('SELECT number FROM tables WHERE id = ?').get(order.table_id) as
    | { number: string }
    | undefined;
  return table?.number ?? deletedTable(order)?.number ?? null;
}

/** What is left of a deleted table on an order; null when the order has no such table. */
export function deletedTable(
  order: OrderTableRef,
): { id: string; number: string; name: string } | null {
  if (!order.table_id || typeof order.table_name !== 'string' || !order.table_name) return null;
  return { id: String(order.table_id), number: order.table_name, name: order.table_name };
}

/** Order totals of deleted tables, in the shape of the table report's rows. */
export function deletedTableStats(db: Database.Database, start: string, end: string): unknown[] {
  return db
    .prepare(
      `SELECT o.table_id AS id, o.table_name AS number, 0 AS is_active,
         COUNT(*) AS total_orders, COALESCE(SUM(o.total), 0) AS total_revenue,
         MAX(o.created_at) AS last_order_at
       FROM orders o
       WHERE o.table_name IS NOT NULL AND o.created_at >= ? AND o.created_at < ?
         AND o.status != 'cancelled'
       GROUP BY o.table_id, o.table_name`,
    )
    .all(start, end);
}

/** Writes the name of a table that is about to be deleted onto everything that points to it. */
export function saveTableNameOnHistory(db: Database.Database, id: string, name: string): void {
  for (const table of ['orders', 'channel_orders']) {
    db.prepare(`UPDATE ${table} SET table_name = ? WHERE table_id = ?`).run(name, id);
  }
}
