import type Database from 'better-sqlite3';

/** What the partner told us about a POS order: who delivers it, the pickup code and how it was paid. */
export function partnerOrderMetaFor(db: Database.Database, orderId: number) {
  return (
    (db
      .prepare(
        `SELECT m.provider, m.external_order_id, m.fulfilled_by, m.pickup_code, m.payment
         FROM partner_order_meta m JOIN channel_orders c ON c.id = m.channel_order_id
         WHERE c.order_id = ?`,
      )
      .get(orderId) as Record<string, unknown> | undefined) ?? null
  );
}
/** `partnerOrderMetaFor` for many orders in one query. */
export function partnerOrderMetaByOrder(db: Database.Database, orderIds: number[]) {
  const rows = db
    .prepare(
      `SELECT c.order_id, m.fulfilled_by, m.pickup_code, m.payment
       FROM partner_order_meta m JOIN channel_orders c ON c.id = m.channel_order_id
       WHERE c.order_id IN (SELECT value FROM json_each(?))`,
    )
    .all(JSON.stringify(orderIds)) as Array<Record<string, unknown> & { order_id: number }>;
  return new Map(rows.map((row) => [row.order_id, row]));
}
