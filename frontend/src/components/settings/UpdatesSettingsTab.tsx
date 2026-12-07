'use client';

import { Check, CheckCircle2, RefreshCw } from 'lucide-react';
import { useTranslations } from 'use-intl';
import { Ltr } from '@/components/layout/Ltr';
import { useUpdateStatus } from '@/hooks/useUpdateStatus';
import AutoUpdateCheckToggle from '@/components/settings/AutoUpdateCheckToggle';
import BetaChannelToggle from '@/components/settings/BetaChannelToggle';
import {
  SettingsSectionCard,
  SettingsSectionHeader,
} from '@/components/settings/SettingsSectionCard';
import { SettingsTabShell } from '@/components/settings/SettingsTabShell';
import { SettingsTabSkeleton } from '@/components/settings/SettingsTabSkeleton';
import { SupportFloCafeCard } from '@/components/support/SupportFloCafe';

export interface UpdatesSettingsTabProps {
  isAdmin: boolean;
}

export function UpdatesSettingsTab({ isAdmin }: UpdatesSettingsTabProps) {
  const t = useTranslations('settings');
  const tUpdate = useTranslations('update');
  const {
    updateStatus,
    appVersion,
    isElectron,
    electronChecked = true,
    checkForUpdates: handleCheckUpdates,
    downloadUpdate: handleDownloadUpdate,
  } = useUpdateStatus();

  if (!electronChecked && !isElectron) {
    return <SettingsTabSkeleton />;
  }

  return (
    <SettingsTabShell>
      <SupportFloCafeCard />
      <SettingsSectionCard data-setting-section="software-updates" className="space-y-4">
        <SettingsSectionHeader
          icon={<RefreshCw size={20} />}
          title={t('updates')}
          description={
            !isElectron
              ? t('softwareUpdatesHintBrowser')
              : updateStatus?.status === 'store-managed'
                ? t('softwareUpdatesHintStore')
                : updateStatus?.status === 'linux-managed'
                  ? t('softwareUpdatesHintLinuxManaged')
                  : t('softwareUpdatesHintDefault')
          }
        />

        {isElectron &&
          updateStatus &&
          updateStatus.status !== 'store-managed' &&
          updateStatus.status !== 'linux-managed' && (
            <div
              className={`p-4 rounded-lg mb-4 ${
                updateStatus.status === 'available' || updateStatus.status === 'ready-to-install'
                  ? 'bg-green-50 border border-green-200 dark:bg-green-950/50 dark:border-green-800'
                  : updateStatus.status === 'up-to-date'
                    ? 'bg-green-50 border border-green-200 dark:bg-green-950/50 dark:border-green-800'
                    : updateStatus.status === 'check-failed'
                      ? 'bg-red-50 border border-red-200 dark:bg-red-950/50 dark:border-red-800'
                      : updateStatus.status === 'offline' || updateStatus.status === 'dev-mode'
                        ? 'bg-yellow-50 border border-yellow-200 dark:bg-yellow-950/50 dark:border-yellow-800'
                        : 'bg-muted border border-border'
              }`}
            >
              <div className="flex items-center gap-2 mb-2">
                {(updateStatus.status === 'checking' || updateStatus.status === 'downloading') && (
                  <RefreshCw size={16} className="animate-spin text-brand" />
                )}
                {updateStatus.status === 'available' && (
                  <Check size={16} className="text-green-600" />
                )}
                {updateStatus.status === 'up-to-date' && (
                  <CheckCircle2 size={16} className="text-green-600" />
                )}
                {updateStatus.status === 'ready-to-install' && (
                  <CheckCircle2 size={16} className="text-green-600" />
                )}
                {updateStatus.status === 'check-failed' && <span className="text-red-600">✕</span>}
                {updateStatus.status === 'offline' && <span className="text-yellow-600">⚠</span>}
                {updateStatus.status === 'dev-mode' && <span className="text-yellow-600">⚠</span>}
                {updateStatus.status === 'not-checked-yet' && (
                  <span className="text-muted-foreground">—</span>
                )}
                <span className="font-medium">
                  {updateStatus.status === 'available'
                    ? t('updateStatusAvailable')
                    : updateStatus.status === 'up-to-date'
                      ? t('updateStatusUpToDate')
                      : updateStatus.status === 'ready-to-install'
                        ? t('updateStatusReadyToInstall')
                        : updateStatus.status === 'not-checked-yet'
                          ? t('updateStatusNotCheckedYet')
                          : updateStatus.status === 'check-failed'
                            ? t('updateStatusCheckFailed')
                            : updateStatus.status === 'offline'
                              ? t('updateStatusOffline')
                              : updateStatus.status === 'checking'
                                ? t('checking')
                                : updateStatus.status === 'dev-mode'
                                  ? t('devModeTitle')
                                  : t('updateStatusDownloading')}
                </span>
              </div>
              {appVersion && (
                <p className="text-sm font-medium text-foreground">
                  {t('version')}: <Ltr>{appVersion}</Ltr>
                </p>
              )}
              {updateStatus.version && updateStatus.version !== appVersion && (
                <p className="text-sm text-muted-foreground mt-1">
                  {t('updateLatestAvailable')} <Ltr>{updateStatus.version}</Ltr>
                </p>
              )}
              {updateStatus.percent !== undefined && (
                <div className="mt-2">
                  <div className="w-full bg-gray-200 dark:bg-muted rounded-full h-2">
                    <div
                      className="bg-brand h-2 rounded-full transition-all"
                      style={{ width: `${updateStatus.percent}%` }}
                    />
                  </div>
                  <p className="text-xs text-muted-foreground mt-1">
                    {t('percentDownloaded', { percent: updateStatus.percent.toFixed(1) })}
                  </p>
                </div>
              )}
              {updateStatus.status === 'up-to-date' && (
                <p className="text-sm text-muted-foreground">{t('upToDate')}</p>
              )}
              {updateStatus.status === 'not-checked-yet' && (
                <p className="text-sm text-muted-foreground">{t('notCheckedYetHint')}</p>
              )}
              {updateStatus.status === 'dev-mode' && (
                <p className="text-sm text-yellow-700 dark:text-yellow-300">
                  {t('devModeDisabled')}
                </p>
              )}
              {(updateStatus.status === 'check-failed' || updateStatus.status === 'offline') && (
                <p className="text-sm mt-1 text-red-600 dark:text-red-300">
                  {updateStatus.reason === 'manifest-missing'
                    ? t('updateErrorManifestMissing')
                    : updateStatus.reason === 'download-failed'
                      ? t('updateErrorDownloadFailed')
                      : updateStatus.status === 'offline'
                        ? t('updateStatusOfflineHint')
                        : t('updateErrorGeneric')}
                </p>
              )}
              {(updateStatus.status === 'check-failed' || updateStatus.status === 'offline') &&
                updateStatus.error && (
                  <details className="mt-1">
                    <summary className="text-xs text-muted-foreground cursor-pointer">
                      {t('errorDetails')}
                    </summary>
                    <p className="text-xs text-muted-foreground mt-0.5 break-all">
                      <Ltr>{updateStatus.error}</Ltr>
                    </p>
                  </details>
                )}
            </div>
          )}

        {isElectron &&
          updateStatus?.status !== 'store-managed' &&
          updateStatus?.status !== 'linux-managed' && (
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  if (!isAdmin) return;
                  handleCheckUpdates();
                }}
                disabled={
                  !isAdmin ||
                  updateStatus?.status === 'checking' ||
                  updateStatus?.status === 'available' ||
                  updateStatus?.status === 'downloading' ||
                  updateStatus?.status === 'ready-to-install'
                }
                className="px-4 py-2 rounded-lg text-sm font-medium flex items-center gap-2 disabled:opacity-50 disabled:cursor-not-allowed bg-brand text-white hover:opacity-90"
              >
                <RefreshCw
                  size={16}
                  className={updateStatus?.status === 'checking' ? 'animate-spin' : ''}
                />
                {updateStatus?.status === 'checking' ? t('checking') : t('checkForUpdates')}
              </button>
              {updateStatus?.status === 'available' && (
                <button
                  type="button"
                  disabled={!isAdmin}
                  onClick={() => {
                    if (!isAdmin) return;
                    void handleDownloadUpdate();
                  }}
                  data-testid="settings-download-update"
                  className="px-4 py-2 rounded-lg text-sm font-medium flex items-center gap-2 border border-brand text-brand hover:bg-brand/10 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {tUpdate('downloadNow')}
                </button>
              )}
            </div>
          )}
      </SettingsSectionCard>

      {isElectron && <AutoUpdateCheckToggle disabled={!isAdmin} />}
      {isElectron && <BetaChannelToggle disabled={!isAdmin} />}
    </SettingsTabShell>
  );
}

export default UpdatesSettingsTab;
