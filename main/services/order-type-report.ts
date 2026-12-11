import { getDatabase } from '../db';

export interface OrderTypeRow {
  type: string;
  orders: number;
  total: number;
}

/** Orders and sales by order type for a half-open UTC range; cancelled orders are excluded. */
export function orderTypeBreakdown(
  db: ReturnType<typeof getDatabase>,
  start: string,
  end: string,
): OrderTypeRow[] {
  return db
    .prepare(
      `SELECT COALESCE(NULLIF(type, ''), 'takeaway') AS type, COUNT(*) AS orders,
              COALESCE(SUM(total), 0) AS total
       FROM orders
       WHERE created_at >= ? AND created_at < ? AND status != 'cancelled'
       GROUP BY 1 ORDER BY total DESC, type ASC`,
    )
    .all(start, end) as OrderTypeRow[];
}
