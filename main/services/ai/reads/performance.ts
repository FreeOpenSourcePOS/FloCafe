import { getDatabase } from '../../../db';
import { executeMenuPerformance, executeSalesSummary } from '../../ai-tools-reports';
import { roundMoney } from '../../ai-tools-shared';
import type { ToolContext } from '../tools/types';
import { applyPeriodArgs, shiftDate, storeTime, withContract, type ToolArgs } from './common';
import { loadDays, percentChange, totals } from './sales';

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const HIGH = 1.5;
const LOW = 0.5;
const MIN_BASELINE_DAYS = 3;

const weekdayOf = (date: string) => new Date(`${date}T00:00:00Z`).getUTCDay();

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** Days whose net sales are far from what the same weekday usually brings; today is skipped as unfinished. */
export function salesUnusualDays(_ctx: unknown, args: ToolArgs) {
  const { range, currency, fractionDigits, days } = loadDays(args, 27);
  const today = storeTime(getDatabase()).today;
  const closed = days.filter((day) => day.date < today);
  const flags = closed.flatMap((day) => {
    const others = closed.filter((other) => other !== day);
    const sameWeekday = others.filter((other) => weekdayOf(other.date) === weekdayOf(day.date));
    const useWeekday = sameWeekday.length >= MIN_BASELINE_DAYS;
    const pool = useWeekday ? sameWeekday : others;
    if (pool.length < MIN_BASELINE_DAYS) return [];
    const baseline = median(pool.map((other) => other.netCollected));
    if (baseline <= 0) return [];
    const ratio = day.netCollected / baseline;
    if (ratio < HIGH && ratio > LOW) return [];
    return [
      {
        date: day.date,
        weekday: WEEKDAYS[weekdayOf(day.date)],
        netCollected: day.netCollected,
        usualNetCollected: roundMoney(baseline, fractionDigits),
        changePercent: percentChange(baseline, day.netCollected),
        direction:
          ratio >= HIGH ? 'above_usual' : day.netCollected <= 0 ? 'no_sales' : 'below_usual',
        comparedWith: useWeekday ? 'same weekday' : 'all other days',
      },
    ];
  });
  return {
    data: withContract(
      {
        currency,
        timezone: range.timezone,
        startDate: range.startDate,
        endDate: range.endDate,
        daysChecked: closed.length,
        flags,
        rule: `A day is flagged when its net collected is at least ${HIGH} times or at most ${LOW} times the median of the same weekday in the range (all other days when fewer than ${MIN_BASELINE_DAYS} share the weekday). Today is skipped because it is not finished. A flag is a prompt to look, not an explanation; staff-related voids, refunds and discounts are in reports.anomalies.`,
      },
      {
        basis: 'estimate',
        basisNote:
          'Day totals are recorded; the usual level is a median computed from the same range.',
      },
    ),
  };
}

/** One call for a period: totals, change against the previous equal period, best day, top items, busiest hour. */
export function performanceSummary(ctx: ToolContext, args: ToolArgs) {
  const hasRange = args.start_date !== undefined || args.end_date !== undefined;
  const current = loadDays(hasRange ? args : applyPeriodArgs({ period: 'last_30_days' }));
  const { range, currency, fractionDigits } = current;
  const span =
    Math.round(
      (Date.parse(`${range.endDate}T00:00:00Z`) - Date.parse(`${range.startDate}T00:00:00Z`)) /
        86_400_000,
    ) + 1;
  const previous = loadDays({
    start_date: shiftDate(range.startDate, -span),
    end_date: shiftDate(range.startDate, -1),
  });
  const now = totals(current.days, fractionDigits);
  const before = totals(previous.days, fractionDigits);
  const dates = { start_date: range.startDate, end_date: range.endDate };
  const summary = executeSalesSummary(ctx as never, { ...dates, group_by: 'hour' }).data as {
    totals: { refunded: number; discounts: number };
    breakdown?: { hour: number; orderCount: number; revenue: number }[];
  };
  const menu = executeMenuPerformance(ctx as never, {
    ...dates,
    limit: 5,
    include_zero_sales: false,
  }).data as { topSellers: unknown[] };
  const bestDay = [...current.days].sort((a, b) => b.netCollected - a.netCollected)[0] ?? null;
  const busiest = [...(summary.breakdown ?? [])].sort(
    (a, b) => b.orderCount - a.orderCount || b.revenue - a.revenue,
  )[0];
  return {
    data: {
      currency,
      timezone: range.timezone,
      startDate: range.startDate,
      endDate: range.endDate,
      totals: { ...now, refunded: summary.totals.refunded, discounts: summary.totals.discounts },
      previousPeriod: {
        startDate: previous.range.startDate,
        endDate: previous.range.endDate,
        ...before,
        netCollectedChangePercent: percentChange(before.netCollected, now.netCollected),
        orderCountChangePercent: percentChange(before.orderCount, now.orderCount),
      },
      bestDay,
      busiestHour: busiest
        ? { hour: busiest.hour, orderCount: busiest.orderCount, revenue: busiest.revenue }
        : null,
      topSellers: menu.topSellers,
    },
  };
}
