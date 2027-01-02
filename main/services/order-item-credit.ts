import { getDatabase } from '../db';

/** For orders no staff member took: credits nobody, for the given lines or every line. */
export function uncreditLines(orderId: number, lineIds?: Set<number>): void {
  const ids = lineIds ? JSON.stringify([...lineIds]) : null;
  getDatabase()
    .prepare(
      `UPDATE order_items SET added_by = NULL
       WHERE order_id = ? AND (? IS NULL OR id IN (SELECT value FROM json_each(?)))`,
    )
    .run(orderId, ids, ids);
}
