import { AI_TOOL_MAX_RANGE_DAYS } from '../../../../shared/ai';
import { getDatabase } from '../../../db';
import { buildDailySalesExportDataset } from '../../daily-sales-export';
import { AiError } from '../../ai-error';
import { executeSalesSummary } from '../../ai-tools-reports';
import { currencyMeta, resolveBoundedDateRange, roundMoney } from '../../ai-tools-shared';
import { applyPeriodArgs, parseIntArg, shiftDate, withContract, type ToolArgs } from './common';
import { listBills } from './orders';

type DayRow = {
  date: string;
  orderCount: number;
  paidBillCount: number;
  netCollected: number;
};

export function percentChange(from: number, to: number): number | null {
  if (!Number.isFinite(from) || from === 0) return null;
  return Math.round(((to - from) / Math.abs(from)) * 10000) / 100;
}

/** Day rows for a bounded range, from the daily sales dataset the exports use. */
export function loadDays(args: ToolArgs, defaultLookbackDays = 0) {
  const db = getDatabase();
  const range = resolveBoundedDateRange(db, args, { defaultLookbackDays });
  const { currency, fractionDigits } = currencyMeta(db);
  const dataset = buildDailySalesExportDataset({ from: range.startDate, to: range.endDate }, db, {
    maxRangeDays: AI_TOOL_MAX_RANGE_DAYS,
  });
  const days: DayRow[] = dataset.daily.map((row) => ({
    date: row.business_date,
    orderCount: Number(row.order_count || 0),
    paidBillCount: Number(row.paid_bill_count || 0),
    netCollected: roundMoney(Number(row.net_collected || 0), fractionDigits),
  }));
  return { range, currency, fractionDigits, dataset, days };
}

export function totals(days: readonly DayRow[], digits: number) {
  const net = days.reduce((sum, day) => sum + day.netCollected, 0);
  const paid = days.reduce((sum, day) => sum + day.paidBillCount, 0);
  return {
    dayCount: days.length,
    orderCount: days.reduce((sum, day) => sum + day.orderCount, 0),
    paidBillCount: paid,
    netCollected: roundMoney(net, digits),
    averagePaidTicket: paid > 0 ? roundMoney(net / paid, digits) : 0,
  };
}

export function salesRecords(_ctx: unknown, args: ToolArgs) {
  const out = listBills(args, { paidOnly: true });
  return { data: out.data, truncated: out.truncated };
}

export function salesComparePeriods(_ctx: unknown, args: ToolArgs) {
  const side = (key: 'a' | 'b') =>
    loadDays(
      applyPeriodArgs({
        period: args[`${key}_period`],
        start_date: args[`${key}_start_date`],
        end_date: args[`${key}_end_date`],
      }),
    );
  for (const key of ['a', 'b']) {
    const hasDates =
      args[`${key}_start_date`] !== undefined && args[`${key}_end_date`] !== undefined;
    if (!hasDates && args[`${key}_period`] === undefined) {
      throw new AiError(400, `Give ${key}_period or both ${key}_start_date and ${key}_end_date`);
    }
  }
  const first = side('a');
  const second = side('b');
  const digits = first.fractionDigits;
  const a = totals(first.days, digits);
  const b = totals(second.days, digits);
  const diff = (key: 'orderCount' | 'paidBillCount' | 'netCollected' | 'averagePaidTicket') => ({
    change: roundMoney(b[key] - a[key], digits),
    changePercent: percentChange(a[key], b[key]),
  });
  const data = {
    currency: first.currency,
    timezone: first.range.timezone,
    periodA: { startDate: first.range.startDate, endDate: first.range.endDate, ...a },
    periodB: { startDate: second.range.startDate, endDate: second.range.endDate, ...b },
    bMinusA: {
      orderCount: diff('orderCount'),
      paidBillCount: diff('paidBillCount'),
      netCollected: diff('netCollected'),
      averagePaidTicket: diff('averagePaidTicket'),
    },
  };
  return {
    data: withContract(data, {
      period: { from: second.range.startDate, to: second.range.endDate },
      basisNote:
        'The period field is period B. Net collected is payments taken minus refunds issued in the period.',
    }),
  };
}

function isoWeekStart(isoDate: string): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const weekday = (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7; // Monday = 0
  return shiftDate(isoDate, -weekday);
}

export function salesTrend(_ctx: unknown, args: ToolArgs) {
  const granularity = args.granularity === undefined ? 'day' : args.granularity;
  if (granularity !== 'day' && granularity !== 'week') {
    throw new AiError(400, 'granularity must be day or week');
  }
  const { range, currency, fractionDigits, days } = loadDays(args, 29);
  const buckets = new Map<string, DayRow>();
  for (const day of days) {
    const key = granularity === 'week' ? isoWeekStart(day.date) : day.date;
    const bucket = buckets.get(key) ?? {
      date: key,
      orderCount: 0,
      paidBillCount: 0,
      netCollected: 0,
    };
    bucket.orderCount += day.orderCount;
    bucket.paidBillCount += day.paidBillCount;
    bucket.netCollected += day.netCollected;
    buckets.set(key, bucket);
  }
  const series = [...buckets.values()]
    .sort((x, y) => x.date.localeCompare(y.date))
    .map((row) => ({ ...row, netCollected: roundMoney(row.netCollected, fractionDigits) }));
  // Halves are counted in days because the first and last week can be partial.
  const half = Math.floor(days.length / 2);
  const firstHalf = days.slice(0, half).reduce((sum, day) => sum + day.netCollected, 0);
  const secondHalf = days.slice(days.length - half).reduce((sum, day) => sum + day.netCollected, 0);
  const sorted = [...series].sort((x, y) => y.netCollected - x.netCollected);
  return {
    data: {
      currency,
      timezone: range.timezone,
      startDate: range.startDate,
      endDate: range.endDate,
      granularity,
      series,
      totals: totals(days, fractionDigits),
      best: sorted[0] ?? null,
      worst: sorted.length > 0 ? sorted[sorted.length - 1] : null,
      // Needs at least two days; an odd number of days leaves out the middle one.
      halfOverHalfChangePercent: half > 0 ? percentChange(firstHalf, secondHalf) : null,
    },
  };
}

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

export function salesBusiestPeriods(ctx: unknown, args: ToolArgs) {
  const by = args.by === undefined ? 'hour' : args.by;
  if (by !== 'hour' && by !== 'weekday') throw new AiError(400, 'by must be hour or weekday');
  const limit = parseIntArg(args.limit, 'limit', 5, 1, 24);
  const db = getDatabase();
  const { currency, fractionDigits } = currencyMeta(db);

  if (by === 'hour') {
    const summary = executeSalesSummary(ctx as never, {
      start_date: args.start_date,
      end_date: args.end_date,
      group_by: 'hour',
    }).data as { startDate: string; endDate: string; timezone: string; breakdown?: unknown[] };
    const rows = (summary.breakdown ?? []) as {
      hour: number;
      orderCount: number;
      revenue: number;
    }[];
    const top = [...rows]
      .sort((x, y) => y.orderCount - x.orderCount || y.revenue - x.revenue)
      .slice(0, limit)
      .map((row) => ({
        hour: row.hour,
        label: `${String(row.hour).padStart(2, '0')}:00-${String(row.hour).padStart(2, '0')}:59`,
        orderCount: row.orderCount,
        revenue: row.revenue,
      }));
    return {
      data: {
        currency,
        timezone: summary.timezone,
        startDate: summary.startDate,
        endDate: summary.endDate,
        by,
        basisNote: 'Orders by local clock hour of creation, excluding cancelled orders.',
        periods: top,
      },
    };
  }

  const { range, days } = loadDays(args, 29);
  const groups = new Map<number, { dayCount: number; orderCount: number; netCollected: number }>();
  for (const day of days) {
    const weekday = new Date(`${day.date}T00:00:00Z`).getUTCDay();
    const group = groups.get(weekday) ?? { dayCount: 0, orderCount: 0, netCollected: 0 };
    group.dayCount += 1;
    group.orderCount += day.orderCount;
    group.netCollected += day.netCollected;
    groups.set(weekday, group);
  }
  const periods = [...groups.entries()]
    .map(([weekday, group]) => ({
      weekday: WEEKDAYS[weekday],
      dayCount: group.dayCount,
      orderCount: group.orderCount,
      netCollected: roundMoney(group.netCollected, fractionDigits),
      averageOrdersPerDay: Math.round((group.orderCount / group.dayCount) * 100) / 100,
      averageNetPerDay: roundMoney(group.netCollected / group.dayCount, fractionDigits),
    }))
    .sort((x, y) => y.averageNetPerDay - x.averageNetPerDay)
    .slice(0, limit);
  return {
    data: {
      currency,
      timezone: range.timezone,
      startDate: range.startDate,
      endDate: range.endDate,
      by,
      basisNote: 'Weekdays of store business dates, ranked by average net collected per day.',
      periods,
    },
  };
}
