'use client';

import { useEffect, useState } from 'react';
import api from '@/lib/api';

/** True while Offline mode blocks AI requests; checked each time the panel opens. */
export function useAiOffline(active: boolean): boolean {
  const [offline, setOffline] = useState(false);
  useEffect(() => {
    if (!active) return;
    let cancelled = false;
    void api
      .get('/ai/status')
      .then(({ data }) => {
        if (!cancelled) setOffline(Boolean(data?.offline));
      })
      .catch(() => {
        if (!cancelled) setOffline(false);
      });
    return () => {
      cancelled = true;
    };
  }, [active]);
  return offline;
}
