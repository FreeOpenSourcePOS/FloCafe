'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'use-intl';
import api from '@/lib/api';

/** Warns that connected partners cannot reach the POS while it is offline. */
export function PartnerOfflineNotice() {
  const t = useTranslations('partners');
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    let alive = true;
    api
      .get('/partners/offline')
      .then(({ data }) => alive && setPaused(data.paused === true))
      .catch(() => alive && setPaused(false));
    return () => {
      alive = false;
    };
  }, []);

  if (!paused) return null;
  return (
    <p role="status" className="rounded-lg border border-amber-500 bg-amber-500/10 p-3 text-sm">
      {t('pausedOffline')}
    </p>
  );
}
