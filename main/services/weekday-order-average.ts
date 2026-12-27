import { getDatabase, localDateInTimezone, parseDbTimestamp } from '../db';
import { shiftDate } from './ai/reads/common';

export interface WeekdayAverage {
  /** 0=Sunday..6=Saturday */
  dayIndex: number;
  orderCount: number;
  averageOrdersPerDay: number;
}

/** Business date of the store's first order that was not cancelled, or null without one. */
export function firstOrderBusinessDate(
  db: ReturnType<typeof getDatabase>,
  timeZone: string,
  startTime?: string,
): string | null {
  const orders = db
    .prepare(`SELECT created_at FROM orders WHERE status != 'cancelled' ORDER BY created_at`)
    .iterate() as IterableIterator<{ created_at: string }>;
  for (const { created_at } of orders) {
    const createdAt = parseDbTimestamp(created_at);
    // An unreadable timestamp must not take down the whole report.
    if (!isNaN(createdAt.getTime())) return localDateInTimezone(createdAt, timeZone, startTime);
  }
  return null;
}

/**
 * Busiest and idlest weekday by orders per day over the finished business dates of a period.
 * Weekdays do not all occur equally often in a period, so their totals cannot be compared.
 * Dates before the store's first order are not quiet days, so they are left out.
 */
export function busiestAndIdlestWeekday(
  ordersByDate: ReadonlyMap<string, number>,
  period: { startDate: string; endDate: string; today: string; firstOrderDate: string | null },
): { busiest: WeekdayAverage | null; idlest: WeekdayAverage | null } {
  const { firstOrderDate } = period;
  if (!firstOrderDate) return { busiest: null, idlest: null };
  const weekdays = Array.from({ length: 7 }, () => ({ dayCount: 0, orderCount: 0 }));
  // Today is still running, and a month can reach into the future.
  for (
    let date = period.startDate > firstOrderDate ? period.startDate : firstOrderDate;
    date <= period.endDate && date < period.today;
    date = shiftDate(date, 1)
  ) {
    const weekday = weekdays[new Date(`${date}T12:00:00Z`).getUTCDay()];
    weekday.dayCount += 1;
    weekday.orderCount += ordersByDate.get(date) ?? 0;
  }

  let busiest: WeekdayAverage | null = null;
  let idlest: WeekdayAverage | null = null;
  for (const [dayIndex, { dayCount, orderCount }] of weekdays.entries()) {
    // A weekday with no orders counts: "closed Mondays" is a useful signal.
    if (dayCount === 0) continue;
    const entry = { dayIndex, orderCount, averageOrdersPerDay: orderCount / dayCount };
    if (!busiest || entry.averageOrdersPerDay > busiest.averageOrdersPerDay) busiest = entry;
    if (!idlest || entry.averageOrdersPerDay < idlest.averageOrdersPerDay) idlest = entry;
  }
  return { busiest: rounded(busiest), idlest: rounded(idlest) };
}

/** Two decimals, applied after ranking so that close averages keep their order. */
function rounded(entry: WeekdayAverage | null): WeekdayAverage | null {
  if (!entry) return null;
  return { ...entry, averageOrdersPerDay: Math.round(entry.averageOrdersPerDay * 100) / 100 };
}
