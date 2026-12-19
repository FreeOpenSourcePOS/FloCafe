'use client';

import { useEffect, useState } from 'react';
import api from '@/lib/api';
import { previewVarianceFlag, type VarianceFlag } from '@/lib/cash-variance';

/** The configured tolerance (null while unset or unreadable) plus a flag preview for a variance. */
export function useVariancePolicy(enabled: boolean) {
  const [toleranceCents, setToleranceCents] = useState<number | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    api
      .get('/cash-variances/policy')
      .then((res) => {
        if (!cancelled) setToleranceCents(res.data?.tolerance_cents ?? null);
      })
      .catch(() => {
        if (!cancelled) setToleranceCents(null);
      });
    return () => {
      cancelled = true;
    };
  }, [enabled]);
  return {
    toleranceCents,
    previewFlag: (varianceCents: number | null): VarianceFlag | null =>
      previewVarianceFlag(varianceCents, toleranceCents),
  };
}
