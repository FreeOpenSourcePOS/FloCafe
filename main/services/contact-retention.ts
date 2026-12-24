import { CHANNEL_LIMITS } from '../../shared/channel-orders';
import { getDatabase } from '../db';

/** Erases customer name and phone from decided inbox orders and from old held partner orders. */
export function eraseOldOrderContacts(db: ReturnType<typeof getDatabase>): void {
  const age = `-${CHANNEL_LIMITS.contactRetentionDays} days`;
  db.prepare(
    `UPDATE channel_orders SET customer_name = NULL, customer_phone = NULL
     WHERE status != 'pending_review' AND (customer_name IS NOT NULL OR customer_phone IS NOT NULL)
       AND decided_at < datetime('now', ?)`,
  ).run(age);
  // A held order has no decision yet, so its age counts from when it arrived.
  db.prepare(
    `UPDATE partner_pending_orders SET payload_json = json_remove(payload_json, '$.customer')
     WHERE CASE WHEN json_valid(payload_json) THEN json_type(payload_json, '$.customer') END IS NOT NULL
       AND COALESCE(released_at, created_at) < datetime('now', ?)`,
  ).run(age);
}
