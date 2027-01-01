import type Database from 'better-sqlite3';
import { resolveRegionalSnapshot } from '../countries';
import type { ThermalPrinterCapabilities } from '../../shared/print/thermal-capabilities';
import { formatCurrency, resolveCurrencyPrefix } from './formatting-helpers';

export interface TestPageStore {
  country?: string;
  currency?: string;
}

export function testPageStore(db: Database.Database): TestPageStore {
  const read = db.prepare('SELECT value FROM settings WHERE key = ?').pluck();
  const value = (key: string) => (read.get(key) as string | null | undefined) ?? undefined;
  return { country: value('country'), currency: value('currency') };
}

/** A sample price built the way receipts build theirs, or null when the store has no country. */
export function testPagePrice(
  store: TestPageStore | undefined,
  capabilities: ThermalPrinterCapabilities | undefined,
): string | null {
  if (!store?.country) return null;
  try {
    const regional = resolveRegionalSnapshot({ country: store.country, currency: store.currency });
    const { currency, currencyFractionDigits: digits, locale } = regional;
    const prefix = resolveCurrencyPrefix(
      regional.currencySymbol || currency,
      false,
      capabilities,
      false,
      currency,
    ).trim();
    return formatCurrency(digits === 0 ? 1234 : 1234.5, prefix, locale, false, digits);
  } catch {
    return null;
  }
}
