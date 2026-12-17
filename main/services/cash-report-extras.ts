import type { getDatabase } from '../db';
import { getCurrencyMinorUnitFactor } from '../countries';
import { getTenantCurrency } from './refund';
import type { CashCloseExtrasExport } from './cash-close-export';
import { channelMoneyBreakdown, type ChannelMoneyRow } from './partners/money';

type Db = ReturnType<typeof getDatabase>;

export interface CashReportExtras {
  discountCents: number;
  voidCount: number;
  voidedCents: number;
  cancellationCount: number;
  cancelledCents: number;
  salesByOrderType: { type: string; count: number; total_cents: number }[];
  /** Partner orders settled in the window; absent on closes made before it was stored. */
  partnerSales?: ChannelMoneyRow[];
}

export interface OpenOrderExposure {
  orderCount: number;
  amountCents: number;
}

const LIVE_ITEM_FILTER = "oi.status NOT IN ('cancelled', 'voided', 'void_adjustment', 'refunded')";

const cents = (value: unknown, factor: number): number => Math.round(Number(value || 0) * factor);

/**
 * Z-only figures for one raw timestamp window, keyed like the rest of the snapshot:
 * discounts and sales by order type follow bills settled in the window (`paid_at`),
 * voids follow `voided_at`, cancellations follow `cancelled_at`.
 */
export function computeCashReportExtras(db: Db, start: string, end: string): CashReportExtras {
  const factor = getCurrencyMinorUnitFactor(getTenantCurrency(db));
  const paidOrders = `SELECT b.order_id FROM bills b WHERE b.paid_at >= ? AND b.paid_at < ?`;

  const orderDiscount = db
    .prepare(
      `SELECT COALESCE(SUM(o.discount_amount), 0) AS v FROM orders o WHERE o.id IN (${paidOrders})`,
    )
    .get(start, end) as { v: number };
  const itemDiscount = db
    .prepare(
      `SELECT COALESCE(SUM(oi.discount_amount), 0) AS v FROM order_items oi
       WHERE oi.order_id IN (${paidOrders}) AND ${LIVE_ITEM_FILTER} AND oi.discount_amount > 0`,
    )
    .get(start, end) as { v: number };
  const voids = db
    .prepare(
      `SELECT COUNT(*) AS c, COALESCE(SUM(total), 0) AS t FROM order_items
       WHERE status = 'voided' AND voided_at >= ? AND voided_at < ?`,
    )
    .get(start, end) as { c: number; t: number };
  const cancelled = db
    .prepare(
      `SELECT COUNT(*) AS c, COALESCE(SUM(total), 0) AS t FROM orders
       WHERE status = 'cancelled' AND cancelled_at >= ? AND cancelled_at < ?`,
    )
    .get(start, end) as { c: number; t: number };
  const byType = db
    .prepare(
      `SELECT COALESCE(NULLIF(o.type, ''), 'takeaway') AS type, COUNT(*) AS c,
              COALESCE(SUM(b.paid_amount), 0) AS t
       FROM bills b JOIN orders o ON o.id = b.order_id
       WHERE b.paid_at >= ? AND b.paid_at < ?
       GROUP BY 1 ORDER BY t DESC, type ASC`,
    )
    .all(start, end) as { type: string; c: number; t: number }[];

  return {
    discountCents: cents(Number(orderDiscount.v) + Number(itemDiscount.v), factor),
    voidCount: Number(voids.c),
    voidedCents: cents(voids.t, factor),
    cancellationCount: Number(cancelled.c),
    cancelledCents: cents(cancelled.t, factor),
    salesByOrderType: byType.map((row) => ({
      type: row.type,
      count: Number(row.c),
      total_cents: cents(row.t, factor),
    })),
    partnerSales: channelMoneyBreakdown(db, paidOrders, [start, end], true),
  };
}

/** Released orders still open with money owed right now; the X report's exposure figure. */
export function computeOpenOrderExposure(db: Db): OpenOrderExposure {
  const factor = getCurrencyMinorUnitFactor(getTenantCurrency(db));
  const row = db
    .prepare(
      `SELECT COUNT(*) AS c, COALESCE(SUM(due), 0) AS t FROM (
         SELECT o.total - COALESCE((SELECT SUM(b.paid_amount) FROM bills b WHERE b.order_id = o.id), 0) AS due
         FROM orders o
         WHERE o.status NOT IN ('completed', 'cancelled')
           AND COALESCE(o.release_status, 'released') = 'released'
       ) WHERE due > 0`,
    )
    .get() as { c: number; t: number };
  return { orderCount: Number(row.c), amountCents: cents(row.t, factor) };
}

/** Fields the live X report adds: an interim marker, open-order exposure, and Z-style extras. */
export function xReportExtraFields(db: Db, start: string, end: string) {
  return {
    interim: true as const,
    openExposure: computeOpenOrderExposure(db),
    extras: computeCashReportExtras(db, start, end),
  };
}

/** Parses a stored `extras_json`; null for closes made before the column existed. */
export function parseStoredExtras(raw: unknown): CashReportExtras | null {
  if (typeof raw !== 'string' || raw === '') return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** Parses a stored JSON array column; a malformed snapshot fails the caller instead of dropping a section. */
export function parseStoredJsonArray(raw: string | null | undefined, field: string): any[] {
  if (typeof raw !== 'string') throw new Error(`Stored cash closure ${field} is missing`);
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) throw new Error('expected an array');
    return parsed;
  } catch (err) {
    const detail = err instanceof Error ? err.message : 'invalid JSON';
    console.error(`[CashClosures] Invalid stored ${field}:`, detail);
    throw new Error(`Stored cash closure ${field} is invalid`);
  }
}

function toExportExtras(
  extras: CashReportExtras | null,
  factor: number,
): CashCloseExtrasExport | null {
  if (!extras) return null;
  return {
    discounts: extras.discountCents / factor,
    voidCount: extras.voidCount,
    voided: extras.voidedCents / factor,
    cancellationCount: extras.cancellationCount,
    cancelled: extras.cancelledCents / factor,
    salesByOrderType: extras.salesByOrderType.map((row) => ({
      type: row.type,
      count: row.count,
      total: row.total_cents / factor,
    })),
    partnerSales: (extras.partnerSales ?? []).map((row) => ({
      partner: row.provider ?? row.channel,
      orders: row.orders,
      sales: row.sales_minor / factor,
      commission: row.commission_minor / factor,
      deliveryCost: row.delivery_cost_minor / factor,
      riderCash: row.rider_cash_returned_minor / factor,
      net: row.net_minor / factor,
      payout: row.payout_expected_minor / factor,
    })),
  };
}

/** X export fields (display major units) for a live window. */
export function xExportExtras(db: Db, start: string, end: string) {
  const factor = getCurrencyMinorUnitFactor(getTenantCurrency(db));
  const exposure = computeOpenOrderExposure(db);
  return {
    extras: toExportExtras(computeCashReportExtras(db, start, end), factor),
    openExposure: { orderCount: exposure.orderCount, amount: exposure.amountCents / factor },
  };
}

/** Z export fields from a stored close; extras are null for closes made before they were stored. */
export function zExportExtras(rawExtras: unknown, factor: number) {
  return { extras: toExportExtras(parseStoredExtras(rawExtras), factor) };
}
