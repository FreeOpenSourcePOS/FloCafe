import type BetterSqlite3 from 'better-sqlite3';

export type StaffAuditCounts = { discounts: number; voids: number; cancellations: number };

/** Discounts, item voids and cancellations each person performed in a UTC window, from the order audit log. */
export function countStaffAuditEvents(
  db: BetterSqlite3.Database,
  startUtc: string,
  endUtc: string,
  staffId?: string,
): Map<string, StaffAuditCounts> {
  const rows = db
    .prepare(
      `SELECT actor_user_id AS actor, action,
              CASE WHEN json_valid(details_json) THEN json_extract(details_json, '$.to') END AS to_status,
              COUNT(*) AS n
       FROM order_audit_log
       WHERE created_at >= ? AND created_at < ? AND actor_user_id IS NOT NULL
         AND (? IS NULL OR actor_user_id = ?)
         AND action IN ('item_discount_applied', 'order_discount_applied', 'item_voided',
                        'item_cancelled', 'status_changed')
       GROUP BY actor_user_id, action, to_status`,
    )
    .all(startUtc, endUtc, staffId ?? null, staffId ?? null) as Array<{
    actor: string;
    action: string;
    to_status: string | null;
    n: number;
  }>;
  const out = new Map<string, StaffAuditCounts>();
  for (const row of rows) {
    const entry = out.get(row.actor) ?? { discounts: 0, voids: 0, cancellations: 0 };
    if (row.action === 'item_voided') entry.voids += row.n;
    else if (row.action === 'item_cancelled') entry.cancellations += row.n;
    else if (row.action === 'status_changed') {
      if (row.to_status === 'cancelled') entry.cancellations += row.n;
    } else entry.discounts += row.n;
    out.set(row.actor, entry);
  }
  return out;
}
