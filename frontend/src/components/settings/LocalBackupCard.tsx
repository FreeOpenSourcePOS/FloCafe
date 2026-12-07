'use client';

import { useEffect, useState } from 'react';
import { HardDrive } from 'lucide-react';
import { useTranslations } from 'use-intl';
import toast from 'react-hot-toast';
import {
  SettingsSectionCard,
  SettingsSectionHeader,
} from '@/components/settings/SettingsSectionCard';
import { Toggle } from '@/components/settings/Toggle';
import { Button } from '@/components/ui/button';
import { useFormatDate } from '@/hooks/useFormatDate';
import api from '@/lib/api';

type LocalBackupStatus = {
  enabled: boolean;
  directory: string;
  retention: number;
  lastBackupAt: string | null;
};

export function LocalBackupCard() {
  const t = useTranslations('settings');
  const { formatDateTime } = useFormatDate();
  const [status, setStatus] = useState<LocalBackupStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [loadFailed, setLoadFailed] = useState(false);
  const [retrying, setRetrying] = useState(false);
  const [loadAttempt, setLoadAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    api
      .get('/db-tools/local-backup')
      .then(({ data }) => {
        if (!cancelled) {
          setStatus(data);
          setLoadFailed(false);
        }
      })
      .catch(() => {
        if (!cancelled) setLoadFailed(true);
      })
      .finally(() => {
        if (!cancelled) setRetrying(false);
      });
    return () => {
      cancelled = true;
    };
  }, [loadAttempt]);

  if (!status && !loadFailed) return null;

  const handleChange = async (enabled: boolean) => {
    setBusy(true);
    try {
      const { data } = await api.put('/db-tools/local-backup', { enabled });
      setStatus(data);
    } catch {
      toast.error(t('localBackupUpdateFailed'));
    } finally {
      setBusy(false);
    }
  };

  const retryLoad = () => {
    if (retrying) return;
    setRetrying(true);
    setLoadAttempt((attempt) => attempt + 1);
  };

  if (!status) {
    return (
      <SettingsSectionCard data-setting-section="local-backup" data-testid="local-backup-card">
        <SettingsSectionHeader
          icon={<HardDrive size={20} />}
          title={t('localBackupTitle')}
          actions={
            <Button variant="outline" size="sm" onClick={retryLoad} disabled={retrying}>
              {t('retry')}
            </Button>
          }
        />
        <p role="alert" className="mt-2 text-sm text-destructive">
          {t('localBackupLoadFailed')}
        </p>
      </SettingsSectionCard>
    );
  }

  return (
    <SettingsSectionCard
      data-setting-section="local-backup"
      data-tour="settings-local-backup"
      data-testid="local-backup-card"
    >
      <SettingsSectionHeader
        icon={<HardDrive size={20} />}
        title={t('localBackupTitle')}
        description={t('localBackupHint', {
          folder: status.directory,
          count: status.retention,
        })}
        actions={
          <Toggle
            value={status.enabled}
            onChange={(value) => void handleChange(value)}
            label={t('localBackupTitle')}
            disabled={busy}
          />
        }
      />
      <p className="text-sm text-muted-foreground mt-2">
        {status.lastBackupAt
          ? t('localBackupLast', { time: formatDateTime(status.lastBackupAt) })
          : t('localBackupNone')}
      </p>
    </SettingsSectionCard>
  );
}
