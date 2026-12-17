'use client';

import { useEffect, useState, useSyncExternalStore } from 'react';
import { useTranslations } from 'use-intl';
import api from '@/lib/api';
import { useChannelOrderStore } from '@/store/channel-orders';

function watchNetwork(onChange: () => void) {
  window.addEventListener('online', onChange);
  window.addEventListener('offline', onChange);
  return () => {
    window.removeEventListener('online', onChange);
    window.removeEventListener('offline', onChange);
  };
}

/** Warns that connected partners cannot reach the POS while it is offline. */
export function PartnerOfflineNotice() {
  const t = useTranslations('partners');
  const [state, setState] = useState({ connected: false, paused: false });
  const online = useSyncExternalStore(
    watchNetwork,
    () => navigator.onLine,
    () => true,
  );
  // Replaced by each channel-order poll, so the gateway state is re-read without another timer.
  const summary = useChannelOrderStore((s) => s.summary);

  useEffect(() => {
    let alive = true;
    api
      .get('/partners/offline')
      .then(({ data }) => {
        if (alive) setState({ connected: data.connected === true, paused: data.paused === true });
      })
      // Keep the last answer: the link to the POS may be what just dropped.
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [online, summary]);

  if (!state.paused && !(state.connected && !online)) return null;
  return (
    <p role="status" className="rounded-lg border border-amber-500 bg-amber-500/10 p-3 text-sm">
      {t('pausedOffline')}
    </p>
  );
}
