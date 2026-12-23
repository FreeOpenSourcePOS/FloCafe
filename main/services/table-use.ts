import type Database from 'better-sqlite3';
import { ACTIVE_RELEASED_KDS_ORDER_IDS_SQL, isKdsEnabled } from '../db';

/**
 * Orders that still need the table: open ones, online orders waiting for review, and, with kitchen
 * screens on, paid ones still being prepared, because the table decides which screen shows them.
 */
export function countOpenTableOrders(db: Database.Database, tableId: string): number {
  const cooking = isKdsEnabled() ? `OR id IN (${ACTIVE_RELEASED_KDS_ORDER_IDS_SQL})` : '';
  const row = db
    .prepare(
      `SELECT (SELECT COUNT(*) FROM orders
               WHERE table_id = ? AND (status NOT IN ('completed', 'cancelled') ${cooking})) +
         (SELECT COUNT(*) FROM channel_orders
          WHERE table_id = ? AND status = 'pending_review') AS n`,
    )
    .get(tableId, tableId) as { n: number };
  return row.n;
}
