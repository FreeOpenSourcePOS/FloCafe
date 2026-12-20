import type BetterSqlite3 from 'better-sqlite3';
import { dayBoundsInTimezone } from '../db';
import { systemClosedSql } from './cash-variance';
import { countStaffAuditEvents } from './staff-audit-counts';
import { buildStaffSales } from './staff-sales-report';

export type StaffComparisonRow = {
  staff_id: string;
  name: string;
  /** Money fields are null when the caller may not see financial figures. */
  collected_cents: number | null;
  refunded_cents: number | null;
  refund_rate: number | null;
  avg_ticket_cents: number | null;
  variance_cents: number | null;
  bill_count: number;
  orders_taken: number;
  discounts_applied: number;
  voids: number;
  cancellations: number;
  shifts_worked: number;
  flagged_shifts: number;
  unreviewed_flagged_shifts: number;
  /** Stale auto-closes: reported apart, never part of the variance total. */
  system_closed_shifts: number;
  estimated: boolean;
};

/** One row per staff member with activity in the range, using collector attribution. No row cap. */
export function buildStaffComparison(
  db: BetterSqlite3.Database,
  opts: {
    from: string;
    to: string;
    timezone: string;
    businessDayStart: string;
    minorFactor: number;
    includeMoney: boolean;
  },
): StaffComparisonRow[] {
  const [startUtc] = dayBoundsInTimezone(opts.from, opts.timezone, opts.businessDayStart);
  const [, endUtc] = dayBoundsInTimezone(opts.to, opts.timezone, opts.businessDayStart);
  const sales = buildStaffSales(db, opts);
  const audit = countStaffAuditEvents(db, startUtc, endUtc);
  const shifts = db
    .prepare(
      `SELECT s.opened_by AS staff_id, COUNT(*) AS shifts,
              SUM(CASE WHEN c.id IS NOT NULL AND NOT ${systemClosedSql('c')} THEN c.variance_cents ELSE 0 END) AS variance,
              SUM(CASE WHEN c.id IS NOT NULL AND NOT ${systemClosedSql('c')} AND c.variance_flag IS NOT NULL THEN 1 ELSE 0 END) AS flagged,
              SUM(CASE WHEN c.id IS NOT NULL AND NOT ${systemClosedSql('c')} AND c.variance_flag IS NOT NULL
                        AND r.closure_id IS NULL THEN 1 ELSE 0 END) AS unreviewed,
              SUM(CASE WHEN c.id IS NOT NULL AND ${systemClosedSql('c')} THEN 1 ELSE 0 END) AS system_closed
       FROM cash_sessions s
       LEFT JOIN cash_closures c ON c.id = s.closure_id
       LEFT JOIN cash_closure_reviews r ON r.closure_id = c.id
       WHERE s.opened_at >= ? AND s.opened_at < ?
       GROUP BY s.opened_by`,
    )
    .all(startUtc, endUtc) as Array<{
    staff_id: string;
    shifts: number;
    variance: number | null;
    flagged: number | null;
    unreviewed: number | null;
    system_closed: number | null;
  }>;
  const shiftById = new Map(shifts.map((s) => [s.staff_id, s]));
  const names = new Map(
    (db.prepare('SELECT id, name FROM users').all() as Array<{ id: string; name: string }>).map(
      (u) => [u.id, u.name],
    ),
  );
  const salesById = new Map(sales.staff.map((r) => [r.staff_id, r]));
  const ids = new Set<string>([...salesById.keys(), ...audit.keys(), ...shiftById.keys()]);

  const rows: StaffComparisonRow[] = [];
  for (const id of ids) {
    const sale = salesById.get(id);
    const counts = audit.get(id);
    const shift = shiftById.get(id);
    const collected = sale?.collected_cents ?? 0;
    const refunded = sale?.refunded_cents ?? 0;
    const bills = sale?.bill_count ?? 0;
    const money = opts.includeMoney;
    rows.push({
      staff_id: id,
      name: sale?.name || names.get(id) || '',
      collected_cents: money ? collected : null,
      refunded_cents: money ? refunded : null,
      refund_rate: money && collected > 0 ? refunded / collected : money ? 0 : null,
      avg_ticket_cents: money ? (bills > 0 ? Math.round(collected / bills) : 0) : null,
      variance_cents: money ? Number(shift?.variance ?? 0) : null,
      bill_count: bills,
      orders_taken: sale?.orders_taken ?? 0,
      discounts_applied: counts?.discounts ?? 0,
      voids: counts?.voids ?? 0,
      cancellations: counts?.cancellations ?? 0,
      shifts_worked: shift?.shifts ?? 0,
      flagged_shifts: Number(shift?.flagged ?? 0),
      unreviewed_flagged_shifts: Number(shift?.unreviewed ?? 0),
      system_closed_shifts: Number(shift?.system_closed ?? 0),
      estimated: sale?.estimated ?? false,
    });
  }
  return rows.sort(
    (a, b) =>
      (b.collected_cents ?? b.bill_count) - (a.collected_cents ?? a.bill_count) ||
      a.name.localeCompare(b.name) ||
      a.staff_id.localeCompare(b.staff_id),
  );
}
