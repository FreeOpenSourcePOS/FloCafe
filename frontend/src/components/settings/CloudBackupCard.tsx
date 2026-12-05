'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { AlertTriangle, Cloud, HardDrive, RefreshCw } from 'lucide-react';
import { useTranslations } from 'use-intl';
import api from '@/lib/api';
import toast from 'react-hot-toast';
import { useConfirm } from '@/hooks/use-confirm';

type ProviderStatus = {
  configured: boolean;
  connected: boolean;
  account_email: string | null;
  warning_acknowledged?: boolean;
  job: { id: string; state: string } | null;
};

type CloudBackupStatus = {
  local: { enabled: boolean; folder: string; last_backup_at: string | null };
  providers: { google_drive: ProviderStatus | null; dropbox: ProviderStatus | null };
  failure_banner: boolean;
};

function isActiveBackupJob(job: ProviderStatus['job'] | null | undefined): boolean {
  return Boolean(job?.state && !['failed', 'succeeded', 'cancelled'].includes(job.state));
}

export function CloudBackupCard({ canManageDropbox }: { canManageDropbox: boolean }) {
  const t = useTranslations('settings');
  const [status, setStatus] = useState<CloudBackupStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const mountedRef = useRef(true);
  const { confirm, ConfirmDialog } = useConfirm();

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const refresh = useCallback(
    async (silent = false) => {
      try {
        const response = await api.get('/settings/cloud-backup');
        if (mountedRef.current) setStatus(response.data);
      } catch {
        if (mountedRef.current && !silent) toast.error(t('cloudBackupLoadFailed'));
      }
    },
    [t],
  );

  useEffect(() => {
    let cancelled = false;
    void api
      .get('/settings/cloud-backup')
      .then((response) => {
        if (!cancelled) setStatus(response.data);
      })
      .catch(() => {
        if (!cancelled) toast.error(t('cloudBackupLoadFailed'));
      });
    return () => {
      cancelled = true;
    };
  }, [t]);

  const jobActive = isActiveBackupJob(status?.providers?.dropbox?.job);

  useEffect(() => {
    if (!jobActive) return;
    const timer = window.setInterval(() => void refresh(true), 2_000);
    return () => window.clearInterval(timer);
  }, [jobActive, refresh]);

  const acknowledgeUnencrypted = () =>
    confirm(t('cloudBackupUnencryptedWarning'), {
      title: t('cloudBackupsTitle'),
      confirmLabel: t('googleDriveAcknowledge'),
    });

  const run = async (request: () => Promise<{ data?: ProviderStatus }>, success: string) => {
    setBusy(true);
    try {
      const response = await request();
      if (!mountedRef.current) return;
      const updatedDropbox = response?.data;
      if (updatedDropbox && typeof updatedDropbox === 'object') {
        setStatus((prev) =>
          prev ? { ...prev, providers: { ...prev.providers, dropbox: updatedDropbox } } : prev,
        );
      }
      toast.success(success);
      if (!isActiveBackupJob(updatedDropbox?.job)) {
        await refresh();
      }
    } catch {
      if (mountedRef.current) toast.error(t('actionFailed'));
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  };

  const dropbox = status?.providers?.dropbox;
  return (
    <section
      data-setting-section="cloud-backups"
      data-tour="settings-cloud-backup"
      className="rounded-xl border border-border bg-card p-6 space-y-4"
    >
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Cloud size={20} className="text-brand" />
          <div>
            <h2 className="font-semibold text-foreground">{t('cloudBackupsTitle')}</h2>
            <p className="text-xs text-muted-foreground">{t('cloudBackupsHint')}</p>
          </div>
        </div>
        <button
          type="button"
          onClick={() => void refresh()}
          className="rounded-lg p-2 text-muted-foreground hover:bg-muted"
          title={t('refresh')}
        >
          <RefreshCw size={16} />
        </button>
      </div>
      {status?.failure_banner && (
        <div className="flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700 dark:border-red-900/50 dark:bg-red-950/40 dark:text-red-300">
          <AlertTriangle size={16} /> {t('cloudBackupFailureBanner')}
        </div>
      )}
      <div className="grid gap-3 md:grid-cols-3">
        <Provider label={t('localBackupTitle')} connected={Boolean(status?.local?.enabled)} />
        <Provider
          label={t('googleDrive')}
          connected={Boolean(status?.providers?.google_drive?.connected)}
          detail={status?.providers?.google_drive?.account_email || undefined}
        />
        <Provider
          label="Dropbox"
          connected={Boolean(dropbox?.connected)}
          detail={dropbox?.account_email || undefined}
        />
      </div>
      {canManageDropbox && dropbox && (
        <div className="rounded-lg border border-border p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="font-medium text-foreground">Dropbox</p>
              <p className="text-xs text-muted-foreground">{t('dropboxAppFolderHint')}</p>
            </div>
            {!dropbox.configured ? (
              <span className="text-xs text-amber-700">{t('dropboxNotConfigured')}</span>
            ) : dropbox.connected ? (
              <div className="flex gap-2">
                <button
                  type="button"
                  disabled={busy || jobActive}
                  onClick={async () => {
                    if (!dropbox.warning_acknowledged && !(await acknowledgeUnencrypted())) return;
                    await run(
                      () =>
                        api.post('/settings/dropbox/backup-now', { warning_acknowledged: true }),
                      t('dropboxBackupQueued'),
                    );
                  }}
                  className="rounded-lg bg-brand px-3 py-2 text-xs font-medium text-white disabled:opacity-50"
                >
                  {t('createBackup')}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void run(
                      () => api.post('/settings/dropbox/disconnect'),
                      t('dropboxDisconnected'),
                    )
                  }
                  className="rounded-lg border border-border px-3 py-2 text-xs font-medium disabled:opacity-50"
                >
                  {t('dropboxDisconnect')}
                </button>
              </div>
            ) : (
              <button
                type="button"
                disabled={busy}
                onClick={async () => {
                  if (!dropbox.warning_acknowledged && !(await acknowledgeUnencrypted())) return;
                  await run(
                    () => api.post('/settings/dropbox/connect', { warning_acknowledged: true }),
                    t('dropboxConnected'),
                  );
                }}
                className="rounded-lg bg-brand px-3 py-2 text-xs font-medium text-white disabled:opacity-50"
              >
                {t('dropboxConnect')}
              </button>
            )}
          </div>
          {dropbox.job && (
            <p className="text-xs text-muted-foreground">
              {t('cloudBackupJobState', { state: dropbox.job.state })}
            </p>
          )}
        </div>
      )}
      <p className="flex items-start gap-2 text-xs text-muted-foreground">
        <HardDrive size={14} className="mt-0.5 shrink-0" /> {t('cloudBackupLocalSafetyCopies')}
      </p>
      {ConfirmDialog}
    </section>
  );
}

function Provider({
  label,
  connected,
  detail,
}: {
  label: string;
  connected: boolean;
  detail?: string;
}) {
  const t = useTranslations('settings');
  return (
    <div className="rounded-lg border border-border bg-muted/30 p-3">
      <p className="text-sm font-medium text-foreground">{label}</p>
      <p className="text-xs text-muted-foreground truncate">
        {detail || (connected ? t('cloudBackupConnected') : t('cloudBackupDisconnected'))}
      </p>
    </div>
  );
}
