import { businessDateForInstant, dayBoundsInTimezone } from '../../../../shared/business-date';
import { getDatabase, tenantBusinessDayStartTime } from '../../../db';
import { AiError } from '../../ai-error';
import { resolveStoreTimezone } from '../../scheduled-orders';
import { parseBoundedLimit, parseOptionalString } from '../../ai-tools-shared';

export type ToolArgs = Record<string, unknown>;
export type Db = ReturnType<typeof getDatabase>;

export { parseBoundedLimit, parseOptionalString };

/** An id-like argument: short, plain characters only. */
export function parseIdArg(raw: unknown, field: string): string | undefined {
  const value = parseOptionalString(raw, field, 64);
  if (value === undefined) return undefined;
  if (!/^[A-Za-z0-9_.:-]+$/.test(value)) throw new AiError(400, `${field} is not a valid id`);
  return value;
}

export function parseIntArg(
  raw: unknown,
  field: string,
  fallback: number,
  min: number,
  max: number,
): number {
  if (raw === undefined || raw === null) return fallback;
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < min || raw > max) {
    throw new AiError(400, `${field} must be an integer between ${min} and ${max}`);
  }
  return raw;
}

export function storeTime(db: Db): { timezone: string; startTime: string; today: string } {
  const timezone = resolveStoreTimezone(db);
  const startTime = tenantBusinessDayStartTime(db);
  const today = businessDateForInstant({ instant: new Date(), timezone, startTime });
  return { timezone, startTime, today };
}

export function shiftDate(isoDate: string, deltaDays: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + deltaDays)).toISOString().slice(0, 10);
}

/** Start of the given business date, in the stored timestamp format. */
export function businessDayStart(db: Db, date: string): string {
  const { timezone, startTime } = storeTime(db);
  return dayBoundsInTimezone(date, timezone, startTime)[0];
}

export function nullableMoney(value: unknown, digits: number): number {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  const factor = 10 ** digits;
  return Math.round((n + Number.EPSILON) * factor) / factor;
}

export const PERIOD_VALUES = [
  'today',
  'yesterday',
  'this_week',
  'last_week',
  'last_7_days',
  'last_30_days',
  'this_month',
  'last_month',
  'last_month_to_date',
] as const;
export type PeriodName = (typeof PERIOD_VALUES)[number];

function monthStart(isoDate: string): string {
  return `${isoDate.slice(0, 7)}-01`;
}

/** Store-local business dates for a named period; weeks start on Monday. */
export function periodRange(name: string, today: string): { from: string; to: string } {
  const weekday = (new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7;
  const thisMonth = monthStart(today);
  const lastMonthEnd = shiftDate(thisMonth, -1);
  const lastMonth = monthStart(lastMonthEnd);
  switch (name) {
    case 'today':
      return { from: today, to: today };
    case 'yesterday':
      return { from: shiftDate(today, -1), to: shiftDate(today, -1) };
    case 'this_week':
      return { from: shiftDate(today, -weekday), to: today };
    case 'last_week':
      return { from: shiftDate(today, -weekday - 7), to: shiftDate(today, -weekday - 1) };
    case 'last_7_days':
      return { from: shiftDate(today, -6), to: today };
    case 'last_30_days':
      return { from: shiftDate(today, -29), to: today };
    case 'this_month':
      return { from: thisMonth, to: today };
    case 'last_month':
      return { from: lastMonth, to: lastMonthEnd };
    case 'last_month_to_date': {
      const same = `${lastMonth.slice(0, 7)}-${today.slice(8, 10)}`;
      return { from: lastMonth, to: same > lastMonthEnd ? lastMonthEnd : same };
    }
    default:
      throw new AiError(400, `period must be one of: ${PERIOD_VALUES.join(', ')}`);
  }
}

/** Turns a `period` argument into start_date and end_date; explicit dates cannot be mixed with it. */
export function applyPeriodArgs(args: ToolArgs): ToolArgs {
  if (args.period === undefined) return args;
  if (args.start_date !== undefined || args.end_date !== undefined) {
    throw new AiError(400, 'Give either period or start_date and end_date, not both');
  }
  const { period, ...rest } = args;
  const { from, to } = periodRange(String(period), storeTime(getDatabase()).today);
  return { ...rest, start_date: from, end_date: to };
}

export type ResultBasis = 'actual' | 'estimate';

/**
 * The shared analytical result fields: the store-local period, when the figures were read, and
 * whether they are recorded (`actual`) or derived (`estimate`, with `basisNote` saying how).
 */
export function withContract<T extends Record<string, unknown>>(
  data: T,
  extra: { period?: { from: string; to: string }; basis?: ResultBasis; basisNote?: string } = {},
): T & {
  period?: { from: string; to: string; timezone: string };
  asOf: string;
  basis: ResultBasis;
  basisNote?: string;
} {
  const d = data as Record<string, unknown>;
  const from =
    extra.period?.from ??
    (d.startDate as string | undefined) ??
    (d.businessDate as string | undefined);
  const to = extra.period?.to ?? (d.endDate as string | undefined) ?? from;
  const timezone =
    typeof d.timezone === 'string' ? d.timezone : from ? storeTime(getDatabase()).timezone : '';
  const basis = extra.basis ?? (d.basis === 'estimate' ? 'estimate' : 'actual');
  const basisNote = extra.basisNote ?? (typeof d.basisNote === 'string' ? d.basisNote : undefined);
  return {
    ...data,
    ...(from && to && !d.period ? { period: { from, to, timezone } } : {}),
    asOf: typeof d.asOf === 'string' ? d.asOf : new Date().toISOString(),
    basis,
    ...(basisNote ? { basisNote } : {}),
  } as never;
}
