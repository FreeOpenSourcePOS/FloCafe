'use client';

import { useState } from 'react';
import { useTranslations } from 'use-intl';
import { CheckCircle2, Cloud, CloudOff } from 'lucide-react';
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
import {
  SettingsSectionCard,
  SettingsSectionHeader,
} from '@/components/settings/SettingsSectionCard';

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

export interface CloudServicesCardProps {
  cloudStatus: CloudStatusState;
  cloudServicesStopped: boolean;
  cloudSettings: CloudSettingsState;
  registeringCloud: boolean;
  onRegisterCloud: (email: string) => void;
  onToggleCloudSync: (enabled: boolean) => void;
}

/** Shown only to staff with `cloud.manage`. */
export function CloudServicesCard({
  cloudStatus,
  cloudServicesStopped,
  cloudSettings,
  registeringCloud,
  onRegisterCloud,
  onToggleCloudSync,
}: CloudServicesCardProps) {
  const t = useTranslations('settings');
  const { formatTime, formatDateTime } = useFormatDate();
  const [showInitializeCloudConfirm, setShowInitializeCloudConfirm] = useState(false);

  return (
    <>
      <SettingsSectionCard data-setting-section="cloud-services" className="space-y-5">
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
              onClick={() => {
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
                {cloudStatus.cloud_registration_status === 'registered' && !cloudServicesStopped ? (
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
                    disabled={registeringCloud}
                    className="px-4 py-2 text-sm bg-brand text-white rounded-lg hover:opacity-90 disabled:opacity-50 disabled:cursor-not-allowed font-medium shrink-0"
                  >
                    {registeringCloud ? t('registering') : t('registerWithFloadmin')}
                  </button>
                )}
            </div>

            {cloudStatus.cloud_registration_status !== 'deleted' && (
              <div className="space-y-3">
                <label className="flex items-start gap-3 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={cloudSettings.cloud_sync_enabled}
                    onChange={(e) => {
                      onToggleCloudSync(e.target.checked);
                    }}
                    className="mt-0.5 rounded border-gray-300 dark:border-border text-brand focus:ring-brand disabled:cursor-not-allowed"
                  />
                  <div>
                    <span className="text-sm font-medium text-foreground block">
                      {cloudServicesStopped ? t('cloudEnableButton') : t('enableBillSync')}
                    </span>
                    <p className="text-xs text-muted-foreground mt-1">
                      {cloudServicesStopped ? t('cloudResumeHintStopped') : t('enableBillSyncHint')}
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
