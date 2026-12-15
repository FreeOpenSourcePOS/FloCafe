'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import api from '@/lib/api';

/** Shapes of GET /api/ai/credits and /charges. Amounts are micro-credits (1,000,000 = 1 credit). */
export type CreditsReason = 'demo' | 'offline' | 'cloud_off' | 'disabled' | 'update_required';

export type CreditsPackage = {
  id: string;
  name: string;
  creditsMicro: number;
  prices: { currency: string; amountMinor: number }[];
};

export type CreditsBalanceView = {
  balanceMicro: number;
  asOf: string;
  fetchedAt: string;
  expiring: { amountMicro: number; expiresAt: string }[];
  welcomeGrant: {
    state: 'available' | 'claimed' | 'unavailable' | 'requires_verified_email';
    amountMicro: number | null;
  };
  packages: CreditsPackage[];
};

export type CreditsOverview = {
  available: boolean;
  reason: CreditsReason | null;
  providerId: string;
  purchasesAllowed: boolean;
  consent: { required: boolean; granted: boolean };
  balance: CreditsBalanceView | null;
  refreshError: string | null;
  budget: { monthlyCapMicro: number; monthSpentMicro: number };
};

export type CreditsChargeLine = {
  id: string;
  type: string;
  amountMicro: number;
  balanceAfterMicro: number;
  capability: string | null;
  model: string | null;
  status: string | null;
  createdAt: string;
};

export const FLO_CREDITS_PROVIDER_ID = 'flo-credits';
const MICRO = 1_000_000;

/** A balance under one credit counts as low; the backend stays the authority on charges. */
export const LOW_CREDITS_MICRO = MICRO;

export function microToCredits(micro: number): number {
  return micro / MICRO;
}

export function creditsToMicro(credits: number): number {
  return Math.round(credits * MICRO);
}

export function formatCredits(micro: number, locale?: string): string {
  const credits = micro / MICRO;
  return new Intl.NumberFormat(locale, {
    maximumFractionDigits: credits !== 0 && Math.abs(credits) < 1 ? 4 : 2,
  }).format(credits);
}

/** Package prices come in minor units of any currency; the currency decides the decimals. */
export function formatMinorPrice(amountMinor: number, currency: string, locale?: string): string {
  try {
    const format = new Intl.NumberFormat(locale, { style: 'currency', currency });
    const digits = format.resolvedOptions().maximumFractionDigits ?? 2;
    return format.format(amountMinor / 10 ** digits);
  } catch {
    return `${amountMinor / 100} ${currency}`;
  }
}

/** Loads the cached overview first, then lets a caller refresh it; a slow gateway never blocks. */
export function useAiCredits(active: boolean, options: { refresh?: boolean } = {}) {
  const refreshOnOpen = options.refresh ?? false;
  const [overview, setOverview] = useState<CreditsOverview | null>(null);
  const [loading, setLoading] = useState(false);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const reload = useCallback(async (refresh: boolean) => {
    setLoading(refresh);
    try {
      const { data } = await api.get('/ai/credits', { params: refresh ? {} : { refresh: 0 } });
      if (alive.current) setOverview(data as CreditsOverview);
    } catch {
      // The card keeps showing the last known figures; nothing here blocks the assistant.
    } finally {
      if (alive.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    const params = (refresh: boolean) => (refresh ? {} : { refresh: 0 });
    const fetchOverview = (refresh: boolean) =>
      api.get('/ai/credits', { params: params(refresh) }).then(({ data }) => {
        if (!cancelled) setOverview(data as CreditsOverview);
      });
    fetchOverview(false)
      .catch(() => undefined)
      .then(() => (refreshOnOpen && !cancelled ? fetchOverview(true) : undefined))
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [active, refreshOnOpen]);

  return { overview, loading, reload };
}
