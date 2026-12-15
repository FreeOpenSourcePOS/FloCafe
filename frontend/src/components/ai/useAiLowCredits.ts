'use client';

import { useEffect, useState } from 'react';
import api from '@/lib/api';
import { FLO_CREDITS_PROVIDER_ID, LOW_CREDITS_MICRO, useAiCredits } from '@/lib/ai-credits';

/**
 * The cached Flo Credits balance when it is low and an assistant job uses Flo Credits; otherwise
 * null. Roles that cannot read the provider settings simply never see the banner.
 */
export function useAiLowCredits(active: boolean): { balanceMicro: number } | null {
  const { overview } = useAiCredits(active);
  const [inUse, setInUse] = useState(false);
  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    api
      .get('/ai/providers')
      .then(({ data }) => {
        if (cancelled) return;
        const assignments: { providerId?: string }[] = Array.isArray(data?.assignments)
          ? data.assignments
          : [];
        setInUse(assignments.some((item) => item.providerId === FLO_CREDITS_PROVIDER_ID));
      })
      .catch(() => {
        if (!cancelled) setInUse(false);
      });
    return () => {
      cancelled = true;
    };
  }, [active]);
  const balance = overview?.available ? overview.balance : null;
  if (!inUse || !balance || balance.balanceMicro >= LOW_CREDITS_MICRO) return null;
  return { balanceMicro: balance.balanceMicro };
}
