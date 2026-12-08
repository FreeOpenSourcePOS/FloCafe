'use client';

import { useState } from 'react';
import { useTranslations } from 'use-intl';
import { CheckCircle2, Cloud, CloudOff, QrCode, Smartphone } from 'lucide-react';
import { useFormatDate } from '@/hooks/useFormatDate';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { ConnectCard } from '@/components/settings/ConnectCard';
import {
  SettingsSectionCard,
  SettingsSectionHeader,
} from '@/components/settings/SettingsSectionCard';
import { SettingsTabShell } from '@/components/settings/SettingsTabShell';
import type { MoreApp } from '@/components/settings/AboutSettingsTab';

export interface CloudStatusState {
  cloud_registration_status: string;
  cloud_services_disabled_by_user: boolean;
  cloud_connected: boolean;
  cloud_last_heartbeat: string | null;
  cloud_last_error: string | null;
  cloud_deletion_status: string;
}

export interface CloudSettingsState {
  cloud_sync_enabled: boolean;
  cloud_last_sync: string | null;
}

export interface MobileAccessSettingsTabProps {
  canManageMobileAccess: boolean;
  canManageCloud: boolean;
  isOwnerRole: boolean;
  cloudStatus: CloudStatusState;
  cloudServicesStopped: boolean;
  cloudSettings: CloudSettingsState;
  registeringCloud: boolean;
  revflo: MoreApp | null;
  onRegisterCloud: (email: string) => void;
  onToggleCloudSync: (enabled: boolean) => void;
}

export function MobileAccessSettingsTab({
  canManageMobileAccess,
  canManageCloud,
  isOwnerRole,
  cloudStatus,
  cloudServicesStopped,
  cloudSettings,
  registeringCloud,
  revflo,
  onRegisterCloud,
  onToggleCloudSync,
}: MobileAccessSettingsTabProps) {
  const t = useTranslations('settings');
  const { formatTime, formatDateTime } = useFormatDate();
  const [showInitializeCloudConfirm, setShowInitializeCloudConfirm] = useState(false);

  if (!canManageMobileAccess) {
    return (
      <SettingsTabShell>
        <div className="flex flex-col items-center justify-center py-24 text-center">
          <h1 className="text-xl font-bold text-foreground mb-2">{t('tabMobileAccess')}</h1>
          <p className="text-muted-foreground">{t('noAccessMobileAccess')}</p>
        </div>
      </SettingsTabShell>
    );
  }

  return (
    <>
      <SettingsTabShell title={t('tabMobileAccess')}>
        <SettingsSectionCard data-setting-section="floadmin-reporting" className="space-y-5">
          <SettingsSectionHeader
            icon={<Cloud size={20} className="text-brand" />}
            title={t('floadminSalesReporting')}
            description={t('floadminSalesReportingHint')}
          />

          {cloudStatus.cloud_registration_status === 'unregistered' ? (
            <div className="bg-muted rounded-xl p-6 flex flex-col items-center justify-center text-center space-y-4">
              <div className="p-3 bg-card rounded-full shadow-sm">
                <Cloud className="w-6 h-6 text-brand" />
              </div>
              <div>
                <h3 className="font-medium text-foreground">{t('cloudServicesDisabled')}</h3>
                <p className="text-sm text-muted-foreground mt-1 max-w-sm">
                  {t('cloudServicesDisabledHint')}
                </p>
              </div>
              <button
                disabled={!canManageCloud}
                onClick={() => {
                  if (!canManageCloud) return;
                  setShowInitializeCloudConfirm(true);
                }}
                className="px-4 py-2 bg-brand text-white text-sm font-medium rounded-lg hover:opacity-90 disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {t('cloudInitializeButton')}
              </button>
            </div>
          ) : (
            <>
              <div className="rounded-lg border border-border px-4 py-3 flex items-center justify-between gap-3 flex-wrap">
                <div className="flex items-center gap-2">
                  {cloudStatus.cloud_registration_status === 'registered' &&
                  !cloudServicesStopped ? (
                    <CheckCircle2 size={16} className="text-green-600 shrink-0" />
                  ) : (
                    <CloudOff size={16} className="text-muted-foreground shrink-0" />
                  )}
                  <div>
                    <p className="text-sm font-medium text-foreground">
                      {cloudStatus.cloud_registration_status === 'registered' &&
                        cloudServicesStopped &&
                        t('cloudServicesStopped')}
                      {cloudStatus.cloud_registration_status === 'registered' &&
                        !cloudServicesStopped &&
                        (cloudStatus.cloud_connected
                          ? t('connectedToFloadmin')
                          : t('registeredReconnecting'))}
                      {cloudStatus.cloud_registration_status === 'rejected' &&
                        t('registrationRejected')}
                      {cloudStatus.cloud_registration_status === 'deletion_pending' &&
                        (cloudStatus.cloud_last_error ||
                          cloudStatus.cloud_deletion_status === 'failed') &&
                        t('cloudDeletionFailed')}
                      {cloudStatus.cloud_registration_status === 'deletion_pending' &&
                        cloudStatus.cloud_deletion_status === 'processing' &&
                        t('cloudDeletionProcessing')}
                      {cloudStatus.cloud_registration_status === 'deletion_pending' &&
                        !cloudStatus.cloud_last_error &&
                        cloudStatus.cloud_deletion_status !== 'failed' &&
                        cloudStatus.cloud_deletion_status !== 'processing' &&
                        t('cloudDeletionPending')}
                      {cloudStatus.cloud_registration_status === 'deleted' && t('cloudDataDeleted')}
                      {(cloudStatus.cloud_registration_status === 'unregistered' ||
                        cloudStatus.cloud_registration_status === 'registration_failed') &&
                        t('notRegistered')}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {cloudStatus.cloud_registration_status === 'registered' &&
                        cloudServicesStopped &&
                        t('cloudResumeHint')}
                      {cloudStatus.cloud_registration_status === 'registered' &&
                        !cloudServicesStopped &&
                        cloudStatus.cloud_last_heartbeat &&
                        t('lastSync', {
                          time: formatTime(cloudStatus.cloud_last_heartbeat),
                        })}
                      {cloudStatus.cloud_registration_status === 'rejected' &&
                        t('registrationContactSupport')}
                      {cloudStatus.cloud_registration_status === 'registration_failed' &&
                        (cloudStatus.cloud_last_error
                          ? t('registrationLastError', {
                              error: cloudStatus.cloud_last_error,
                            })
                          : t('registrationLastFailed'))}
                      {cloudStatus.cloud_registration_status === 'deletion_pending' &&
                        (cloudStatus.cloud_last_error ||
                          cloudStatus.cloud_deletion_status === 'failed') &&
                        t('cloudDeletionFailedHint2')}
                      {cloudStatus.cloud_registration_status === 'deletion_pending' &&
                        cloudStatus.cloud_deletion_status === 'processing' &&
                        t('cloudDeletionProcessingHint2')}
                      {cloudStatus.cloud_registration_status === 'deletion_pending' &&
                        !cloudStatus.cloud_last_error &&
                        cloudStatus.cloud_deletion_status !== 'failed' &&
                        cloudStatus.cloud_deletion_status !== 'processing' &&
                        t('cloudServicesStoppedHint')}
                      {cloudStatus.cloud_registration_status === 'deleted' &&
                        t('cloudDataDeletedHint')}
                      {cloudStatus.cloud_registration_status === 'unregistered' &&
                        t('registrationRegisterHelp')}
                    </p>
                  </div>
                </div>
                {cloudStatus.cloud_registration_status !== 'registered' &&
                  cloudStatus.cloud_registration_status !== 'deletion_pending' &&
                  cloudStatus.cloud_registration_status !== 'deleted' && (
                    <button
                      onClick={() => onRegisterCloud('')}
                      disabled={!canManageCloud || registeringCloud}
                      className="px-4 py-2 text-sm bg-brand text-white rounded-lg hover:opacity-90 disabled:opacity-50 disabled:cursor-not-allowed font-medium shrink-0"
                    >
                      {registeringCloud ? t('registering') : t('registerWithFloadmin')}
                    </button>
                  )}
              </div>

              {cloudStatus.cloud_registration_status !== 'deleted' && (
                <div className="space-y-3">
                  <p className="text-sm text-muted-foreground">{t('cloudManagedAutomatically')}</p>

                  <label
                    className={`flex items-start gap-3 ${canManageCloud ? 'cursor-pointer' : 'cursor-not-allowed opacity-60'}`}
                  >
                    <input
                      type="checkbox"
                      disabled={!canManageCloud}
                      checked={cloudSettings.cloud_sync_enabled}
                      onChange={(e) => {
                        if (!canManageCloud) return;
                        onToggleCloudSync(e.target.checked);
                      }}
                      className="mt-0.5 rounded border-gray-300 dark:border-border text-brand focus:ring-brand disabled:cursor-not-allowed"
                    />
                    <div>
                      <span className="text-sm font-medium text-foreground block">
                        {cloudServicesStopped ? t('cloudEnableButton') : t('enableBillSync')}
                      </span>
                      <p className="text-xs text-muted-foreground mt-1">
                        {cloudServicesStopped
                          ? t('cloudResumeHintStopped')
                          : t('enableBillSyncHint')}
                      </p>
                    </div>
                  </label>

                  {cloudSettings.cloud_last_sync && (
                    <p className="text-xs text-muted-foreground">
                      {t('lastSync', {
                        time: formatDateTime(cloudSettings.cloud_last_sync),
                      })}
                    </p>
                  )}
                </div>
              )}
            </>
          )}
        </SettingsSectionCard>

        <SettingsSectionCard data-setting-section="revflo-mobile" className="space-y-5">
          <SettingsSectionHeader
            icon={<Smartphone size={20} />}
            title={revflo?.name || t('revflo')}
            description={revflo?.tagline || t('revfloHint')}
          />

          {revflo?.available && (
            <div className="flex flex-col sm:flex-row gap-5 items-start border border-border rounded-xl p-5">
              <div className="shrink-0">
                {revflo.qr_data_url ? (
                  <img
                    src={revflo.qr_data_url}
                    alt={t('appQrAlt', { name: revflo.name })}
                    className="w-28 h-28 rounded-lg border border-border"
                  />
                ) : (
                  <div className="w-28 h-28 rounded-lg border border-border flex items-center justify-center text-muted-foreground">
                    <QrCode size={32} />
                  </div>
                )}
              </div>
              <div className="flex gap-3 text-sm">
                {revflo.ios_url && (
                  <a
                    href={revflo.ios_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-brand hover:underline"
                  >
                    {t('downloadForIos')}
                  </a>
                )}
                {revflo.android_url && (
                  <a
                    href={revflo.android_url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-brand hover:underline"
                  >
                    {t('downloadForAndroid')}
                  </a>
                )}
              </div>
            </div>
          )}
        </SettingsSectionCard>

        <ConnectCard
          canChangeSettings={canManageCloud && isOwnerRole}
          canPair={canManageMobileAccess}
        />
      </SettingsTabShell>

      <Dialog open={showInitializeCloudConfirm} onOpenChange={setShowInitializeCloudConfirm}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t('cloudInitializeDialogTitle')}</DialogTitle>
            <DialogDescription>
              {t('cloudInitializeDialogBody')}
              <br />
              <br />
              {t('cloudInitializeDialogBody2')}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={() => setShowInitializeCloudConfirm(false)}>
              {t('cancel')}
            </Button>
            <Button
              disabled={registeringCloud}
              onClick={() => {
                setShowInitializeCloudConfirm(false);
                onRegisterCloud('');
              }}
            >
              {registeringCloud ? t('registering') : t('cloudInitializeAccept')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}

export default MobileAccessSettingsTab;
