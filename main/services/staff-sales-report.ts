import type BetterSqlite3 from 'better-sqlite3';
import { dayBoundsInTimezone } from '../db';

/**
 * Staff-wise sales for a business-date range. Money is credited to whoever collected the payment;
 * "orders taken" is credited to the order creator. All sums are integer minor units.
 */

export type CollectorSource = 'recorded' | 'shift_opener' | 'order_creator' | 'unknown';

export type StaffSalesRow = {
  staff_id: string;
  name: string;
  collected_cents: number;
  refunded_cents: number;
  bill_count: number;
  orders_taken: number;
  methods: Record<string, number>;
  /** True when any of this person's collected lines had no recorded collector. */
  estimated: boolean;
};

export type StaffSalesResult = {
  staff: StaffSalesRow[];
  collected_cents: number;
  refunded_cents: number;
  bill_count: number;
};

export const UNASSIGNED_STAFF_ID = 'unassigned';

type PaymentLine = {
  amount?: unknown;
  method?: unknown;
  payment_method_id?: unknown;
  collected_by?: unknown;
  cash_session_id?: unknown;
};

function parseLines(raw: unknown): PaymentLine[] {
  if (typeof raw !== 'string' || raw.trim() === '') return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    const list = Array.isArray(parsed) ? parsed : [parsed];
    return list.filter((l): l is PaymentLine => !!l && typeof l === 'object');
  } catch {
    return [];
  }
}

/** Collector for one payment line: recorded id, else the shift opener, else the order creator. */
export function resolveLineCollector(
  line: PaymentLine,
  sessionOpeners: ReadonlyMap<number, string>,
  orderCreator: string | null,
): { staffId: string | null; source: CollectorSource } {
  if (typeof line.collected_by === 'string' && line.collected_by.trim()) {
    return { staffId: line.collected_by.trim(), source: 'recorded' };
  }
  const sessionId = Number(line.cash_session_id);
  if (Number.isInteger(sessionId) && sessionId > 0) {
    const opener = sessionOpeners.get(sessionId);
    if (opener) return { staffId: opener, source: 'shift_opener' };
  }
  if (orderCreator) return { staffId: orderCreator, source: 'order_creator' };
  return { staffId: null, source: 'unknown' };
}

export function buildStaffSales(
  db: BetterSqlite3.Database,
  opts: {
    from: string;
    to: string;
    timezone: string;
    businessDayStart: string;
    minorFactor: number;
    /** Overrides the business-date bounds with an explicit UTC window (used for one shift). */
    window?: { startUtc: string; endUtc: string };
  },
): StaffSalesResult {
  const startUtc =
    opts.window?.startUtc ??
    dayBoundsInTimezone(opts.from, opts.timezone, opts.businessDayStart)[0];
  const endUtc =
    opts.window?.endUtc ?? dayBoundsInTimezone(opts.to, opts.timezone, opts.businessDayStart)[1];

  const openers = new Map<number, string>();
  for (const row of db.prepare('SELECT id, opened_by FROM cash_sessions').all() as Array<{
    id: number;
    opened_by: string;
  }>) {
    openers.set(row.id, row.opened_by);
  }
  const methodNames = new Map<number, string>();
  for (const row of db.prepare('SELECT id, name FROM payment_methods').all() as Array<{
    id: number;
    name: string;
  }>) {
    methodNames.set(row.id, row.name);
  }
  const userNames = new Map<string, string>();
  for (const row of db.prepare('SELECT id, name FROM users').all() as Array<{
    id: string;
    name: string;
  }>) {
    userNames.set(row.id, row.name);
  }

  const rows = new Map<string, StaffSalesRow>();
  const rowFor = (id: string): StaffSalesRow => {
    let row = rows.get(id);
    if (!row) {
      row = {
        staff_id: id,
        name: id === UNASSIGNED_STAFF_ID ? '' : (userNames.get(id) ?? ''),
        collected_cents: 0,
        refunded_cents: 0,
        bill_count: 0,
        orders_taken: 0,
        methods: {},
        estimated: false,
      };
      rows.set(id, row);
    }
    return row;
  };

  const bills = db
    .prepare(
      `SELECT b.id, b.order_id, b.payment_details, o.user_id AS order_user_id
       FROM bills b LEFT JOIN orders o ON o.id = b.order_id
       WHERE b.paid_at >= ? AND b.paid_at < ?`,
    )
    .all(startUtc, endUtc) as Array<{
    id: number;
    order_id: number | null;
    payment_details: string | null;
    order_user_id: string | null;
  }>;

  const takenOrders = new Set<number>();
  let totalCollected = 0;
  let billCount = 0;
  for (const bill of bills) {
    billCount += 1;
    if (bill.order_id != null && bill.order_user_id && !takenOrders.has(bill.order_id)) {
      takenOrders.add(bill.order_id);
      rowFor(bill.order_user_id).orders_taken += 1;
    }
    const touched = new Set<string>();
    for (const line of parseLines(bill.payment_details)) {
      const cents = Math.round(Number(line.amount) * opts.minorFactor);
      if (!Number.isFinite(cents) || cents === 0) continue;
      const { staffId, source } = resolveLineCollector(line, openers, bill.order_user_id);
      const row = rowFor(staffId ?? UNASSIGNED_STAFF_ID);
      const methodId = Number(line.payment_method_id);
      const method =
        (Number.isInteger(methodId) ? methodNames.get(methodId) : undefined) ??
        (typeof line.method === 'string' && line.method.trim() ? line.method.trim() : 'unknown');
      row.collected_cents += cents;
      row.methods[method] = (row.methods[method] ?? 0) + cents;
      if (source !== 'recorded') row.estimated = true;
      totalCollected += cents;
      touched.add(row.staff_id);
    }
    for (const id of touched) rowFor(id).bill_count += 1;
  }

  const refunds = db
    .prepare(
      `SELECT created_by, amount_cents FROM refunds WHERE created_at >= ? AND created_at < ?`,
    )
    .all(startUtc, endUtc) as Array<{
    created_by: string | null;
    amount_cents: number;
  }>;
  let totalRefunded = 0;
  for (const refund of refunds) {
    const cents = Math.round(Number(refund.amount_cents) || 0);
    rowFor(refund.created_by || UNASSIGNED_STAFF_ID).refunded_cents += cents;
    totalRefunded += cents;
  }

  const staff = [...rows.values()].sort(
    (a, b) =>
      b.collected_cents - b.refunded_cents - (a.collected_cents - a.refunded_cents) ||
      a.name.localeCompare(b.name) ||
      a.staff_id.localeCompare(b.staff_id),
  );
  return {
    staff,
    collected_cents: totalCollected,
    refunded_cents: totalRefunded,
    bill_count: billCount,
  };
}
