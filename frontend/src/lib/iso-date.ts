/** True for a real calendar date written as YYYY-MM-DD (rejects shapes like 2026-02-31). */
export function isIsoDate(value: string | null | undefined): value is string {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().startsWith(value);
}

/** A date-only birthday (`YYYY-MM-DD` or `--MM-DD`) in the locale's words, with no timezone shift. */
export function formatBirthday(value: string | null | undefined, locale: string): string {
  const match = /^(\d{4}|-)-(\d{2})-(\d{2})$/.exec(value ?? '');
  if (!match) return '';
  const [, year, month, day] = match;
  // 2000 is a leap year, so a yearless 29 February stays valid.
  const date = new Date(
    Date.UTC(year === '-' ? 2000 : Number(year), Number(month) - 1, Number(day)),
  );
  return new Intl.DateTimeFormat(locale, {
    day: 'numeric',
    month: 'short',
    // A yearless date has no equivalent in another calendar, so it stays Gregorian.
    ...(year === '-' ? { calendar: 'gregory' } : { year: 'numeric' }),
    timeZone: 'UTC',
  }).format(date);
}
