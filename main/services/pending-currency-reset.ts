import { getDatabase } from '../db';

type PendingCurrencyReset = { country: string; currency: string; timezone: string };

/** Regional choices a currency reset left for first-run setup to finish with. */
export function getPendingCurrencyReset(
  db: ReturnType<typeof getDatabase>,
): PendingCurrencyReset | null {
  try {
    const row = db
      .prepare("SELECT value FROM _flo_meta WHERE key = 'currency_reset_pending'")
      .get() as { value?: string } | undefined;
    if (!row?.value) return null;
    const parsed = JSON.parse(row.value) as Partial<PendingCurrencyReset>;
    if (
      typeof parsed.country !== 'string' ||
      typeof parsed.currency !== 'string' ||
      typeof parsed.timezone !== 'string'
    )
      return null;
    return { country: parsed.country, currency: parsed.currency, timezone: parsed.timezone };
  } catch {
    return null;
  }
}
