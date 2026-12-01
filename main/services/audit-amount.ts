import { getCurrencyMinorUnitFactor } from '../countries';
import { getSettingValue } from '../db';

/**
 * Audit amounts are stored in major currency units so one range filter covers
 * every source. Returns null when the store currency is not configured.
 */
export function fromMinorUnits(amountMinor: number | null | undefined): number | null {
  const currency = getSettingValue('currency');
  if (!currency || amountMinor === null || amountMinor === undefined) return null;
  return Number(amountMinor) / getCurrencyMinorUnitFactor(currency);
}
