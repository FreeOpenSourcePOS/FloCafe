import {
  CREDITS_PROTOCOL_VERSION,
  validateCreditsBalance,
  validateCreditsCatalog,
  type CreditsBalance,
  type CreditsCatalog,
} from '../../../../shared/credits-protocol';
import { getSettingValue, upsertSettings } from '../../../db';

const BALANCE_KEY = 'ai_credits_balance_cache';
const CATALOG_KEY = 'ai_credits_catalog_cache';
const FLAG_KEY = 'ai_credits_flag';

/** What the last server answer said about this store; never decided on the POS. */
export type CreditsFlag = 'disabled' | 'update_required';

export type CachedBalance = { balance: CreditsBalance; fetchedAt: string };

function readJson(key: string): unknown {
  try {
    const raw = getSettingValue(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

/** The last balance the server reported, with when this POS fetched it. A damaged cache is none. */
export function readCachedBalance(): CachedBalance | null {
  const stored = readJson(BALANCE_KEY) as { balance?: unknown; fetchedAt?: unknown } | null;
  const checked = validateCreditsBalance(stored?.balance);
  if (!checked.ok || typeof stored?.fetchedAt !== 'string') return null;
  return { balance: checked.value, fetchedAt: stored.fetchedAt };
}

export function readCreditsFlag(): CreditsFlag | null {
  const flag = getSettingValue(FLAG_KEY);
  return flag === 'disabled' || flag === 'update_required' ? flag : null;
}

export function setCreditsFlag(flag: CreditsFlag | null): void {
  upsertSettings({ [FLAG_KEY]: flag ?? '' });
}

/** Stores a validated server balance and the enabled or protocol state it implies. */
export function cacheBalance(balance: CreditsBalance): CachedBalance {
  const cached = { balance, fetchedAt: new Date().toISOString() };
  const flag: CreditsFlag | null = !balance.enabled
    ? 'disabled'
    : balance.min_protocol > CREDITS_PROTOCOL_VERSION
      ? 'update_required'
      : null;
  upsertSettings({ [BALANCE_KEY]: JSON.stringify(cached), [FLAG_KEY]: flag ?? '' });
  return cached;
}

/**
 * Applies a balance the server just reported on a charge; without a cache there is nothing to
 * patch. Only the amount changes: a charge reply says nothing new about whether credits are
 * enabled, so an older reply can never clear a disabled or update-required stop.
 */
export function noteServerBalance(micro: number): void {
  const cached = readCachedBalance();
  if (!cached || !Number.isSafeInteger(micro) || micro < 0) return;
  const next = {
    balance: { ...cached.balance, balance: micro, as_of: new Date().toISOString() },
    fetchedAt: new Date().toISOString(),
  };
  upsertSettings({ [BALANCE_KEY]: JSON.stringify(next) });
}

export function readCachedCatalog(): CreditsCatalog | null {
  const checked = validateCreditsCatalog(readJson(CATALOG_KEY));
  return checked.ok ? checked.value : null;
}

export function cacheCatalog(catalog: CreditsCatalog): void {
  upsertSettings({ [CATALOG_KEY]: JSON.stringify(catalog) });
}
