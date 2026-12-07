'use client';

import { useCallback, useEffect, useState } from 'react';
import { WifiOff } from 'lucide-react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import api from '@/lib/api';
import {
  SettingsSectionCard,
  SettingsSectionHeader,
} from '@/components/settings/SettingsSectionCard';
import { Toggle } from '@/components/settings/Toggle';
import { PRIVACY_CHANGED_EVENT } from '@/lib/privacy-events';

type ReadState = 'loading' | 'ready' | 'failed';

export function OfflineModeCard({ canManage }: { canManage: boolean }) {
  const t = useTranslations('settings');
  const [enabled, setEnabled] = useState(false);
  const [readState, setReadState] = useState<ReadState>('loading');
  const [busy, setBusy] = useState(false);

  const load = useCallback((signal?: AbortSignal) => {
    api
      .get('/settings/offline-mode', { signal })
      .then((res) => {
        setEnabled(res.data?.offline_mode === true);
        setReadState('ready');
      })
      .catch(() => {
        if (!signal?.aborted) setReadState('failed');
      });
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    load(controller.signal);
    return () => controller.abort();
  }, [load]);

  const change = async (next: boolean) => {
    if (!canManage || busy) return;
    setBusy(true);
    try {
      const res = await api.put('/settings/offline-mode', { offline_mode: next });
      setEnabled(res.data?.offline_mode === true);
      window.dispatchEvent(new Event(PRIVACY_CHANGED_EVENT));
    } catch {
      toast.error(t('offlineModeFailed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingsSectionCard
      data-setting-section="offline-mode"
      data-tour="settings-offline-mode"
      data-testid="offline-mode-card"
    >
      <SettingsSectionHeader
        headingAs="h3"
        icon={<WifiOff size={20} />}
        title={t('offlineModeTitle')}
        description={t('offlineModeDescription')}
        actions={
          <Toggle
            value={enabled}
            onChange={(next) => void change(next)}
            label={t('offlineModeTitle')}
            disabled={!canManage || busy || readState !== 'ready'}
          />
        }
      />
      {readState === 'failed' && (
        <p className="text-sm text-destructive mt-2">
          {t('offlineModeReadFailed')}{' '}
          <button
            type="button"
            className="underline"
            onClick={() => {
              setReadState('loading');
              load();
            }}
          >
            {t('offlineModeRetry')}
          </button>
        </p>
      )}
    </SettingsSectionCard>
  );
}
