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
