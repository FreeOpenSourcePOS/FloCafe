import Decimal from 'decimal.js';
import type BetterSqlite3 from 'better-sqlite3';
import { businessDateForInstant } from '../../shared/business-date';
import { getCurrencyMinorUnitFactor, resolveRegionalSnapshot } from '../countries';
import {
  dayBoundsInTimezone,
  getDatabase,
  parseDbTimestamp,
  tenantBusinessDayStartTime,
} from '../db';
import { buildDailySalesExportDataset, type DailySalesExportItemRow } from './daily-sales-export';
import { buildStaffSales } from './staff-sales-report';

const LIVE_REPORT_CONTRACT_VERSION = 1;
const LIVE_REPORT_BASIS = 'daily-sales-export' as const;
const LIVE_REPORT_DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const LIVE_REPORT_UNSAFE_SYMBOL_RE = /[<>'"&\u0000-\u001f\u007f]/;
const LIVE_REPORT_MAX_SYMBOL_LENGTH = 6;
const LIVE_REPORT_DEFAULT_ITEMS_LIMIT = 50;
const LIVE_REPORT_MIN_ITEMS_LIMIT = 1;
const LIVE_REPORT_MAX_ITEMS_LIMIT = 100;
const LIVE_REPORT_DAY_MS = 86_400_000;
const LIVE_REPORT_MAX_RANGE_DAYS = 370;

type LiveReportSingleDayView = 'dashboard' | 'hourly';
type LiveReportRangeView = 'sales' | 'items' | 'payments' | 'staff';
type LiveReportView = LiveReportSingleDayView | LiveReportRangeView;
type LiveSalesGroupBy = 'day' | 'week' | 'month';
type LiveItemsSortBy = 'revenue' | 'qty';

type LiveReportContext = {
  currency: string;
  currencySymbol?: string;
  fractionDigits: number;
  timezone: string;
  businessDayStart: string;
  currentBusinessDate: string;
  currentBusinessDayEndsAt: string;
  generatedAt: string;
};

type LiveReportBaseMeta = {
  report_contract_version: typeof LIVE_REPORT_CONTRACT_VERSION;
  basis: typeof LIVE_REPORT_BASIS;
  view: LiveReportView;
  currency: string;
  currency_symbol?: string;
  fraction_digits: number;
  timezone: string;
  business_day_start: string;
  current_business_date: string;
  current_business_day_ends_at: string;
  from: string;
  to: string;
  generated_at: string;
};

function reportDaysInMonth(year: number, month: number): number {
  if (month === 2) {
    const isLeap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
    return isLeap ? 29 : 28;
  }
  if (month === 4 || month === 6 || month === 9 || month === 11) return 30;
  return 31;
}

function isValidReportCalendarDate(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const match = LIVE_REPORT_DATE_RE.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 1970 || year > 9999) return false;
  if (month < 1 || month > 12) return false;
  if (day < 1 || day > reportDaysInMonth(year, month)) return false;
  return true;
}

function reportDateToUtcMs(dateStr: string): number {
  const match = LIVE_REPORT_DATE_RE.exec(dateStr)!;
  return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
}

function addReportCalendarDays(dateStr: string, days: number): string {
  return new Date(reportDateToUtcMs(dateStr) + days * LIVE_REPORT_DAY_MS)
    .toISOString()
    .slice(0, 10);
}

function inclusiveReportDayCount(fromStr: string, toStr: string): number {
  return (
    Math.round((reportDateToUtcMs(toStr) - reportDateToUtcMs(fromStr)) / LIVE_REPORT_DAY_MS) + 1
  );
}

function sanitizeReportCurrencySymbol(symbol: unknown): string | undefined {
  if (typeof symbol !== 'string') return undefined;
  const trimmed = symbol.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > LIVE_REPORT_MAX_SYMBOL_LENGTH ||
    LIVE_REPORT_UNSAFE_SYMBOL_RE.test(trimmed)
  ) {
    return undefined;
  }
  return trimmed;
}

export function resolveLiveReportContext(
  db: BetterSqlite3.Database,
  settings: Record<string, string>,
  nowInstant: Date = new Date(),
): LiveReportContext {
  const snapshot = resolveRegionalSnapshot({
    country: settings.country,
    currency: settings.currency,
    timezone: settings.timezone?.trim(),
  });
  const currency = snapshot.currency.trim().toUpperCase();
  const timezone = snapshot.timezone;
  const currencySymbol = sanitizeReportCurrencySymbol(snapshot.currencySymbol);
  const fractionDigits = Number.isInteger(snapshot.currencyFractionDigits)
    ? Math.min(4, Math.max(0, snapshot.currencyFractionDigits))
    : 2;
  const businessDayStart = tenantBusinessDayStartTime(db);
  const currentBusinessDate = businessDateForInstant({
    instant: nowInstant,
    timezone,
    startTime: businessDayStart,
  });
  const currentBusinessDayEndsAt = parseDbTimestamp(
    dayBoundsInTimezone(currentBusinessDate, timezone, businessDayStart)[1],
  ).toISOString();
  return {
    currency,
    ...(currencySymbol !== undefined ? { currencySymbol } : {}),
    fractionDigits,
    timezone,
    businessDayStart,
    currentBusinessDate,
    currentBusinessDayEndsAt,
    generatedAt: nowInstant.toISOString(),
  };
}

export function buildLiveReportBaseMeta(
  view: LiveReportView,
  from: string,
  to: string,
  ctx: LiveReportContext,
): LiveReportBaseMeta {
  return {
    report_contract_version: LIVE_REPORT_CONTRACT_VERSION,
    basis: LIVE_REPORT_BASIS,
    view,
    currency: ctx.currency,
    ...(ctx.currencySymbol !== undefined ? { currency_symbol: ctx.currencySymbol } : {}),
    fraction_digits: ctx.fractionDigits,
    timezone: ctx.timezone,
    business_day_start: ctx.businessDayStart,
    current_business_date: ctx.currentBusinessDate,
    current_business_day_ends_at: ctx.currentBusinessDayEndsAt,
    from,
    to,
    generated_at: ctx.generatedAt,
  };
}

function assertReportPayloadObject(
  view: LiveReportView,
  payload: unknown,
): Record<string, unknown> {
  if (payload === undefined || payload === null) return {};
  if (typeof payload !== 'object' || Array.isArray(payload)) {
    throw new Error(`Invalid report payload for ${view}`);
  }
  const record = payload as Record<string, unknown>;
  if (!isOmittedParam(record.view) && record.view !== view) {
    throw new Error(`Report view mismatch: expected ${view}, received ${String(record.view)}`);
  }
  return record;
}

function isOmittedParam(value: unknown): boolean {
  return value === undefined || value === null || value === '';
}

function resolveSingleDayReportMeta(
  view: LiveReportSingleDayView,
  payload: unknown,
  ctx: LiveReportContext,
): LiveReportBaseMeta {
  const opts = assertReportPayloadObject(view, payload);
  if (
    !isOmittedParam(opts.from) ||
    !isOmittedParam(opts.to) ||
    !isOmittedParam(opts.group_by) ||
    !isOmittedParam(opts.sort_by) ||
    !isOmittedParam(opts.limit)
  ) {
    throw new Error(`Disallowed range or sort parameters for single-day ${view} report`);
  }
  const hasDate = !isOmittedParam(opts.date);
  const hasRange = !isOmittedParam(opts.range);
  if (hasDate && hasRange) {
    throw new Error('Cannot combine range with explicit date parameter');
  }

  let targetDate: string;
  if (hasDate) {
    if (!isValidReportCalendarDate(opts.date)) {
      throw new Error('Invalid date; expected a valid YYYY-MM-DD calendar date');
    }
    targetDate = opts.date;
  } else if (hasRange) {
    if (opts.range !== 'today' && opts.range !== 'yesterday') {
      throw new Error(`Single-day ${view} report only supports today or yesterday range`);
    }
    targetDate =
      opts.range === 'yesterday'
        ? addReportCalendarDays(ctx.currentBusinessDate, -1)
        : ctx.currentBusinessDate;
  } else {
    targetDate = ctx.currentBusinessDate;
  }

  return buildLiveReportBaseMeta(view, targetDate, targetDate, ctx);
}

function resolveRangeReportBounds(
  view: LiveReportRangeView,
  opts: Record<string, unknown>,
  ctx: LiveReportContext,
): { from: string; to: string } {
  if (!isOmittedParam(opts.date)) {
    throw new Error(`Parameter date is not allowed on range view ${view}`);
  }
  const hasFrom = !isOmittedParam(opts.from);
  const hasTo = !isOmittedParam(opts.to);
  const hasRange = !isOmittedParam(opts.range);

  if (hasRange && (hasFrom || hasTo)) {
    throw new Error('Cannot combine range with explicit from/to dates');
  }

  if (hasFrom || hasTo) {
    if (!hasFrom || !hasTo) {
      throw new Error('Both from and to dates (YYYY-MM-DD) are required');
    }
    if (!isValidReportCalendarDate(opts.from) || !isValidReportCalendarDate(opts.to)) {
      throw new Error('Invalid from or to date; expected valid YYYY-MM-DD calendar dates');
    }
    if (opts.from > opts.to) {
      throw new Error('Invalid date range: from must not be after to');
    }
    const daySpan = inclusiveReportDayCount(opts.from, opts.to);
    if (daySpan > LIVE_REPORT_MAX_RANGE_DAYS) {
      throw new Error(`Report range cannot exceed ${LIVE_REPORT_MAX_RANGE_DAYS} days`);
    }
    return { from: opts.from, to: opts.to };
  }

  const preset = hasRange ? opts.range : 'last7';
  if (preset === 'today') {
    return { from: ctx.currentBusinessDate, to: ctx.currentBusinessDate };
  }
  if (preset === 'yesterday') {
    const yesterday = addReportCalendarDays(ctx.currentBusinessDate, -1);
    return { from: yesterday, to: yesterday };
  }
  if (preset === 'last7') {
    return {
      from: addReportCalendarDays(ctx.currentBusinessDate, -6),
      to: ctx.currentBusinessDate,
    };
  }
  if (preset === 'last30') {
    return {
      from: addReportCalendarDays(ctx.currentBusinessDate, -29),
      to: ctx.currentBusinessDate,
    };
  }
  throw new Error(`Unsupported report range: ${String(preset)}`);
}

function parseReportItemsLimit(value: unknown): number {
  if (isOmittedParam(value)) return LIVE_REPORT_DEFAULT_ITEMS_LIMIT;
  let parsed: number;
  if (typeof value === 'number') {
    parsed = value;
  } else if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    parsed = Number(value.trim());
  } else {
    throw new Error('Items limit must be an integer between 1 and 100');
  }
  if (
    !Number.isInteger(parsed) ||
    parsed < LIVE_REPORT_MIN_ITEMS_LIMIT ||
    parsed > LIVE_REPORT_MAX_ITEMS_LIMIT
  ) {
    throw new Error('Items limit must be an integer between 1 and 100');
  }
  return parsed;
}

function compareStringsCodePoint(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function sortDailySalesItems(
  items: DailySalesExportItemRow[],
  sortBy: LiveItemsSortBy,
): DailySalesExportItemRow[] {
  return [...items].sort((a, b) => {
    const primary =
      sortBy === 'qty' ? b.quantity - a.quantity : b.net_item_sales - a.net_item_sales;
    if (primary !== 0) return primary;
    const secondary =
      sortBy === 'qty' ? b.net_item_sales - a.net_item_sales : b.quantity - a.quantity;
    if (secondary !== 0) return secondary;
    const nameA = String(a.product_name || 'Unknown').trim() || 'Unknown';
    const nameB = String(b.product_name || 'Unknown').trim() || 'Unknown';
    const byName = compareStringsCodePoint(nameA, nameB);
    if (byName !== 0) return byName;
    const byId = compareStringsCodePoint(String(a.product_id || ''), String(b.product_id || ''));
    if (byId !== 0) return byId;
    return compareStringsCodePoint(String(a.product_sku ?? ''), String(b.product_sku ?? ''));
  });
}

function isoWeekMonday(dateStr: string): string {
  const utcDay = new Date(reportDateToUtcMs(dateStr)).getUTCDay();
  const offsetToMonday = utcDay === 0 ? -6 : 1 - utcDay;
  return addReportCalendarDays(dateStr, offsetToMonday);
}

export function salesReport(payload?: Record<string, unknown>, nowInstant: Date = new Date()) {
  const db = getDatabase();
  const ctx = resolveLiveReportContext(db, readAllSettings(db), nowInstant);
  const opts = assertReportPayloadObject('sales', payload);
  if (!isOmittedParam(opts.sort_by) || !isOmittedParam(opts.limit)) {
    throw new Error('Parameters sort_by and limit are not allowed on sales report');
  }
  const rawGroupBy = isOmittedParam(opts.group_by) ? 'day' : opts.group_by;
  if (rawGroupBy !== 'day' && rawGroupBy !== 'week' && rawGroupBy !== 'month') {
    throw new Error(`Unsupported sales group_by: ${String(rawGroupBy)}`);
  }
  const groupBy: LiveSalesGroupBy = rawGroupBy;
  const { from, to } = resolveRangeReportBounds('sales', opts, ctx);
  const meta = {
    ...buildLiveReportBaseMeta('sales', from, to, ctx),
    group_by: groupBy,
  };

  const dataset = buildDailySalesExportDataset({ from, to }, db, {
    maxRangeDays: LIVE_REPORT_MAX_RANGE_DAYS,
  });
  const { summary } = dataset;

  let data: Array<{ period: string; total: number; bill_count: number }>;
  if (groupBy === 'day') {
    data = dataset.daily.map((day) => ({
      period: day.business_date,
      total: day.net_collected,
      bill_count: day.paid_bill_count,
    }));
  } else {
    const buckets = new Map<string, { period: string; total: Decimal; bill_count: number }>();
    for (const day of dataset.daily) {
      const rawBucketStart =
        groupBy === 'week'
          ? isoWeekMonday(day.business_date)
          : `${day.business_date.slice(0, 7)}-01`;
      const clampedPeriod = rawBucketStart < from ? from : rawBucketStart;
      const existing = buckets.get(clampedPeriod);
      if (existing) {
        existing.total = existing.total.plus(day.net_collected);
        existing.bill_count += day.paid_bill_count;
      } else {
        buckets.set(clampedPeriod, {
          period: clampedPeriod,
          total: new Decimal(day.net_collected),
          bill_count: day.paid_bill_count,
        });
      }
    }
    data = Array.from(buckets.values()).map((bucket) => ({
      period: bucket.period,
      total: bucket.total.toDecimalPlaces(6, Decimal.ROUND_HALF_UP).toNumber(),
      bill_count: bucket.bill_count,
    }));
  }

  const avgOrderValue =
    summary.paid_bill_count > 0
      ? new Decimal(summary.net_collected)
          .div(summary.paid_bill_count)
          .toDecimalPlaces(ctx.fractionDigits, Decimal.ROUND_HALF_UP)
          .toNumber()
      : 0;

  const topItems = sortDailySalesItems(dataset.items, 'revenue')
    .slice(0, 20)
    .map((item) => {
      const name = String(item.product_name || 'Unknown').trim() || 'Unknown';
      return {
        product_id: item.product_id,
        product_name: name,
        name,
        quantity: item.quantity,
        qty: item.quantity,
        total: item.net_item_sales,
        revenue: item.net_item_sales,
      };
    });

  return {
    meta,
    range: { from, to },
    totals: {
      bill_count: summary.paid_bill_count,
      total_sales: summary.net_collected,
      gross_sales: summary.gross_collected,
      paid_amount: summary.net_collected,
      refunds_issued: summary.refunds_issued,
      tax_amount: summary.tax_total,
      total_tax: summary.tax_total,
      discount_amount: summary.discount_total,
      total_discount: summary.discount_total,
      avg_order_value: avgOrderValue,
    },
    data,
    top_items: topItems,
  };
}

export function dashboardReport(payload?: Record<string, unknown>, nowInstant: Date = new Date()) {
  const db = getDatabase();
  const ctx = resolveLiveReportContext(db, readAllSettings(db), nowInstant);
  const meta = resolveSingleDayReportMeta('dashboard', payload, ctx);
  const dataset = buildDailySalesExportDataset(meta.from, db, {
    maxRangeDays: LIVE_REPORT_MAX_RANGE_DAYS,
  });
  const { summary } = dataset;

  const avgOrderValue =
    summary.paid_bill_count > 0
      ? new Decimal(summary.net_collected)
          .div(summary.paid_bill_count)
          .toDecimalPlaces(ctx.fractionDigits, Decimal.ROUND_HALF_UP)
          .toNumber()
      : 0;

  const paymentMap = new Map<string, Decimal>();
  for (const row of summary.payment_methods) {
    const key = String(row.method || 'unknown').trim() || 'unknown';
    paymentMap.set(key, (paymentMap.get(key) ?? new Decimal(0)).plus(row.total));
  }
  const paymentBreakdown: Record<string, number> = {};
  for (const [method, amount] of paymentMap.entries()) {
    paymentBreakdown[method] = amount.toDecimalPlaces(6, Decimal.ROUND_HALF_UP).toNumber();
  }

  const topItems = sortDailySalesItems(dataset.items, 'revenue')
    .slice(0, 5)
    .map((item) => {
      const name = String(item.product_name || 'Unknown').trim() || 'Unknown';
      const price =
        item.quantity > 0
          ? new Decimal(item.net_item_sales)
              .div(item.quantity)
              .toDecimalPlaces(ctx.fractionDigits, Decimal.ROUND_HALF_UP)
              .toNumber()
          : 0;
      return {
        name,
        qty: item.quantity,
        revenue: item.net_item_sales,
        price,
      };
    });

  return {
    meta,
    total_sales: summary.net_collected,
    bill_count: summary.paid_bill_count,
    avg_order_value: avgOrderValue,
    total_tax: summary.tax_total,
    total_discount: summary.discount_total,
    payment_breakdown: paymentBreakdown,
    top_items: topItems,
  };
}

export function hourlyReport(payload?: Record<string, unknown>, nowInstant: Date = new Date()) {
  const db = getDatabase();
  const ctx = resolveLiveReportContext(db, readAllSettings(db), nowInstant);
  const meta = resolveSingleDayReportMeta('hourly', payload, ctx);
  const [dayStartUtc, dayEndUtc] = dayBoundsInTimezone(
    meta.from,
    ctx.timezone,
    ctx.businessDayStart,
  );
  const minorFactor = getCurrencyMinorUnitFactor(ctx.currency);

  const billRows = db
    .prepare('SELECT paid_at, paid_amount FROM bills WHERE paid_at >= ? AND paid_at < ?')
    .all(dayStartUtc, dayEndUtc) as Array<{ paid_at: string; paid_amount: number | null }>;
  const refundRows = db
    .prepare(
      'SELECT created_at, CAST(amount_cents AS REAL) AS amount_cents FROM refunds WHERE created_at >= ? AND created_at < ?',
    )
    .all(dayStartUtc, dayEndUtc) as Array<{ created_at: string; amount_cents: number | null }>;

  const hourFormatter = new Intl.DateTimeFormat('en-US', {
    timeZone: ctx.timezone,
    hour: '2-digit',
    hourCycle: 'h23',
  });
  const localHourOf = (stored: string): number => {
    const instant = parseDbTimestamp(stored);
    const hourPart = hourFormatter.formatToParts(instant).find((p) => p.type === 'hour')?.value;
    const parsed = Number(hourPart === '24' ? '0' : hourPart);
    return Number.isInteger(parsed) && parsed >= 0 && parsed <= 23 ? parsed : 0;
  };

  const slotSales = Array.from({ length: 24 }, () => new Decimal(0));
  const slotBills = Array.from({ length: 24 }, () => 0);

  for (const row of billRows) {
    const hour = localHourOf(row.paid_at);
    slotSales[hour] = slotSales[hour].plus(Number(row.paid_amount || 0));
    slotBills[hour] += 1;
  }
  for (const row of refundRows) {
    const hour = localHourOf(row.created_at);
    slotSales[hour] = slotSales[hour].minus(
      new Decimal(Number(row.amount_cents || 0)).div(minorFactor),
    );
  }

  return {
    meta,
    hours: Array.from({ length: 24 }, (_, hour) => ({
      hour: `${String(hour).padStart(2, '0')}:00`,
      sales: slotSales[hour].toDecimalPlaces(6, Decimal.ROUND_HALF_UP).toNumber(),
      bills: slotBills[hour],
    })),
  };
}

export function itemsReport(payload?: Record<string, unknown>, nowInstant: Date = new Date()) {
  const db = getDatabase();
  const ctx = resolveLiveReportContext(db, readAllSettings(db), nowInstant);
  const opts = assertReportPayloadObject('items', payload);
  if (!isOmittedParam(opts.group_by)) {
    throw new Error('Parameter group_by is not allowed on items report');
  }
  const rawSortBy = isOmittedParam(opts.sort_by) ? 'revenue' : opts.sort_by;
  if (rawSortBy !== 'revenue' && rawSortBy !== 'qty') {
    throw new Error(`Unsupported items sort_by: ${String(rawSortBy)}`);
  }
  const sortBy: LiveItemsSortBy = rawSortBy;
  const limit = parseReportItemsLimit(opts.limit);
  const { from, to } = resolveRangeReportBounds('items', opts, ctx);
  const meta = {
    ...buildLiveReportBaseMeta('items', from, to, ctx),
    sort_by: sortBy,
    limit,
  };

  const dataset = buildDailySalesExportDataset({ from, to }, db, {
    maxRangeDays: LIVE_REPORT_MAX_RANGE_DAYS,
  });
  const items = sortDailySalesItems(dataset.items, sortBy)
    .slice(0, limit)
    .map((item) => ({
      name: String(item.product_name || 'Unknown').trim() || 'Unknown',
      qty_sold: item.quantity,
      revenue: item.net_item_sales,
    }));

  return { meta, items };
}

export function paymentsReport(payload?: Record<string, unknown>, nowInstant: Date = new Date()) {
  const db = getDatabase();
  const ctx = resolveLiveReportContext(db, readAllSettings(db), nowInstant);
  const opts = assertReportPayloadObject('payments', payload);
  if (
    !isOmittedParam(opts.group_by) ||
    !isOmittedParam(opts.sort_by) ||
    !isOmittedParam(opts.limit)
  ) {
    throw new Error('Parameters group_by, sort_by, and limit are not allowed on payments report');
  }
  const { from, to } = resolveRangeReportBounds('payments', opts, ctx);
  const meta = buildLiveReportBaseMeta('payments', from, to, ctx);

  const dataset = buildDailySalesExportDataset({ from, to }, db, {
    maxRangeDays: LIVE_REPORT_MAX_RANGE_DAYS,
  });
  const total = dataset.summary.net_collected;
  const breakdown = dataset.summary.payment_methods.map((row) => {
    const method = String(row.method || 'unknown').trim() || 'unknown';
    const amount = row.total;
    const percent =
      total !== 0
        ? new Decimal(amount)
            .div(total)
            .mul(100)
            .toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
            .toNumber()
        : 0;
    return {
      method,
      amount,
      count: row.count,
      percent,
    };
  });

  return {
    meta,
    total,
    breakdown,
  };
}

export function staffReport(payload?: Record<string, unknown>, nowInstant: Date = new Date()) {
  const db = getDatabase();
  const ctx = resolveLiveReportContext(db, readAllSettings(db), nowInstant);
  const opts = assertReportPayloadObject('staff', payload);
  if (
    !isOmittedParam(opts.group_by) ||
    !isOmittedParam(opts.sort_by) ||
    !isOmittedParam(opts.limit)
  ) {
    throw new Error('Parameters group_by, sort_by, and limit are not allowed on staff report');
  }
  const { from, to } = resolveRangeReportBounds('staff', opts, ctx);
  const meta = buildLiveReportBaseMeta('staff', from, to, ctx);
  const minorFactor = getCurrencyMinorUnitFactor(ctx.currency);
  const result = buildStaffSales(db, {
    from,
    to,
    timezone: ctx.timezone,
    businessDayStart: ctx.businessDayStart,
    minorFactor,
  });
  const money = (cents: number) => cents / minorFactor;
  return {
    meta,
    totals: {
      collected: money(result.collected_cents),
      refunded: money(result.refunded_cents),
      net: money(result.collected_cents - result.refunded_cents),
      bill_count: result.bill_count,
    },
    staff: result.staff.map((row) => {
      const net = row.collected_cents - row.refunded_cents;
      return {
        staff_id: row.staff_id,
        name: row.name,
        collected: money(row.collected_cents),
        refunded: money(row.refunded_cents),
        net: money(net),
        bill_count: row.bill_count,
        orders_taken: row.orders_taken,
        avg_ticket:
          row.bill_count > 0 ? money(Math.round(row.collected_cents / row.bill_count)) : 0,
        estimated: row.estimated,
        payment_breakdown: Object.entries(row.methods).map(([method, cents]) => ({
          method,
          amount: money(cents),
        })),
      };
    }),
  };
}

export const LIVE_REPORT_VIEWS = [
  'dashboard',
  'hourly',
  'sales',
  'items',
  'payments',
  'staff',
] as const;

export function readAllSettings(db: BetterSqlite3.Database): Record<string, string> {
  const rows = db.prepare('SELECT key, value FROM settings').all() as {
    key: string;
    value: string;
  }[];
  const settings: Record<string, string> = {};
  for (const row of rows) settings[row.key] = row.value;
  return settings;
}

/** Runs one live report by view name. Anything outside the allow-list throws. */
export function runLiveReport(query: Record<string, unknown>, nowInstant: Date = new Date()) {
  switch (query.view) {
    case 'dashboard':
      return dashboardReport(query, nowInstant);
    case 'hourly':
      return hourlyReport(query, nowInstant);
    case 'sales':
      return salesReport(query, nowInstant);
    case 'items':
      return itemsReport(query, nowInstant);
    case 'payments':
      return paymentsReport(query, nowInstant);
    case 'staff':
      return staffReport(query, nowInstant);
    default:
      throw new Error(`Unsupported report view: ${String(query.view)}`);
  }
}

/** The store details a report client needs to format numbers and dates. */
export function readLiveReportProfile(nowInstant: Date = new Date()) {
  const db = getDatabase();
  const settings = readAllSettings(db);
  const ctx = resolveLiveReportContext(db, settings, nowInstant);
  const snapshot = resolveRegionalSnapshot({
    country: settings.country,
    currency: settings.currency,
    timezone: settings.timezone?.trim(),
  });
  return {
    name: (settings.business_name ?? '').slice(0, 60),
    currency: ctx.currency,
    symbol: ctx.currencySymbol ?? ctx.currency,
    locale: snapshot.locale,
    timezone: ctx.timezone,
    business_day_start: ctx.businessDayStart,
  };
}
