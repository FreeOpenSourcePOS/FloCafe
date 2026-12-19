'use client';

import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { CloudOff, Lock, Trash2 } from 'lucide-react';
import { Ltr } from '@/components/layout/Ltr';
import { Button } from '@/components/ui/button';
import type { ProductAnalyticsLevel } from '@/components/analytics/ProductAnalyticsDialog';
import {
  CloudServicesCard,
  type CloudServicesCardProps,
} from '@/components/settings/CloudServicesCard';
import { OfflineModeCard } from '@/components/settings/OfflineModeCard';
import {
  SettingsSectionCard,
  SettingsSectionHeader,
} from '@/components/settings/SettingsSectionCard';
import { SettingsTabShell } from '@/components/settings/SettingsTabShell';
import type { CloudAccountData } from '@/components/settings/AccountSettingsTab';

export interface PrivacySettingsTabProps {
  isAdmin: boolean;
  isOwner: boolean;
  canManageOfflineMode: boolean;
  analyticsLevel: ProductAnalyticsLevel;
  savingAnalytics: boolean;
  onSaveAnalyticsLevel: (level: ProductAnalyticsLevel) => Promise<void>;
  diagnosticsConsent: boolean;
  savingDiagnosticsConsent: boolean;
  onSaveDiagnosticsConsent: (enabled: boolean) => Promise<void>;
  cloudAccount: CloudAccountData | null;
  cloudStatusDeletionStatus: string;
  cloudDeletionFinal: boolean;
  cloudDeletionNeedsAction: boolean;
  cloudDeletionCanCancel: boolean;
  refreshingDeletionStatus: boolean;
  onStopAllCloudServices: () => Promise<void>;
  onRequestDeleteCloudData: () => void;
  onRefreshDeletionStatus: () => Promise<void>;
  onRequestCancelCloudDeletion: () => void;
  /** Null hides the card from staff who cannot manage cloud services. */
  cloudServices: CloudServicesCardProps | null;
}

export function PrivacySettingsTab({
  isAdmin,
  isOwner,
  canManageOfflineMode,
  analyticsLevel,
  savingAnalytics,
  onSaveAnalyticsLevel,
  diagnosticsConsent,
  savingDiagnosticsConsent,
  onSaveDiagnosticsConsent,
  cloudAccount,
  cloudStatusDeletionStatus,
  cloudDeletionFinal,
  cloudDeletionNeedsAction,
  cloudDeletionCanCancel,
  refreshingDeletionStatus,
  onStopAllCloudServices,
  onRequestDeleteCloudData,
  onRefreshDeletionStatus,
  onRequestCancelCloudDeletion,
  cloudServices,
}: PrivacySettingsTabProps) {
  const t = useTranslations('settings');
  const tAnalytics = useTranslations('productAnalytics');

  return (
    <SettingsTabShell>
      <OfflineModeCard canManage={canManageOfflineMode} />
      <SettingsSectionCard data-setting-section="privacy-telemetry" className="space-y-4">
        <SettingsSectionHeader icon={<Lock size={20} />} title={t('privacy')} />

        <fieldset className="space-y-2" data-testid="product-analytics-level">
          <legend className="text-sm font-medium text-foreground">
            {tAnalytics('settingsLabel')}
          </legend>
          {(['full', 'anonymous', 'off'] as const).map((level) => (
            <label
              key={level}
              className={`flex items-start gap-3 ${!isAdmin || savingAnalytics ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'}`}
            >
              <input
                type="radio"
                name="product-analytics-level"
                value={level}
                checked={analyticsLevel === level}
                disabled={!isAdmin || savingAnalytics}
                onChange={() => void onSaveAnalyticsLevel(level)}
                className="mt-0.5 border-gray-300 dark:border-border text-brand focus:ring-brand disabled:cursor-not-allowed"
              />
              <span className="text-sm text-foreground">
                {tAnalytics(
                  level === 'full'
                    ? 'levelFull'
                    : level === 'anonymous'
                      ? 'levelAnonymous'
                      : 'levelOff',
                )}
              </span>
            </label>
          ))}
        </fieldset>
        <p className="text-xs text-muted-foreground">{tAnalytics('settingsHint')}</p>

        <div className="border-t border-border pt-4">
          <label
            className={`flex items-center gap-3 ${!isAdmin || savingDiagnosticsConsent ? 'cursor-not-allowed opacity-60' : 'cursor-pointer'}`}
          >
            <input
              type="checkbox"
              checked={diagnosticsConsent}
              disabled={!isAdmin || savingDiagnosticsConsent}
              onChange={(e) => void onSaveDiagnosticsConsent(e.target.checked)}
              className="rounded border-gray-300 dark:border-border text-brand focus:ring-brand disabled:cursor-not-allowed"
            />
            <span className="text-sm text-foreground">{t('storeDiagnostics')}</span>
          </label>
          <p className="text-xs text-muted-foreground mt-1">{t('storeDiagnosticsHint')}</p>
        </div>
      </SettingsSectionCard>

      {cloudServices && <CloudServicesCard {...cloudServices} />}

      {isOwner && (
        <SettingsSectionCard data-setting-section="cloud-privacy-controls">
          <SettingsSectionHeader
            title={t('cloudPrivacyControls')}
            description={t('cloudStopReversible')}
          />
          {cloudAccount?.deletion_request && (
            <div
              className={`mt-4 rounded-lg border p-3 text-sm ${cloudAccount.deletion_request.status === 'pending' || cloudAccount.deletion_request.status === 'processing' ? 'border-amber-200 dark:border-amber-800/40 bg-amber-50 dark:bg-amber-950/40 text-amber-900 dark:text-amber-300' : cloudAccount.deletion_request.status === 'approved' || cloudAccount.deletion_request.status === 'completed' || cloudAccount.deletion_request.status === 'deleted' ? 'border-green-200 dark:border-green-800/40 bg-green-50 dark:bg-green-950/40 text-green-800 dark:text-green-300' : cloudAccount.deletion_request.status === 'failed' ? 'border-red-200 dark:border-red-800/40 bg-red-50 dark:bg-red-950/40 text-red-800 dark:text-red-300' : 'border-border bg-muted text-foreground'}`}
            >
              <p className="font-semibold">
                {t('cloudDeletionRequest', {
                  status: cloudAccount.deletion_request.status || '',
                })}
              </p>
              {cloudAccount.deletion_request.id && (
                <p className="mt-1 font-mono text-xs">
                  <Ltr>{cloudAccount.deletion_request.id}</Ltr>
                </p>
              )}
              {cloudAccount.deletion_request.decision_note && (
                <p className="mt-2">{cloudAccount.deletion_request.decision_note}</p>
              )}
            </div>
          )}
          <div className="mt-4 flex flex-wrap gap-3">
            <Button variant="outline" onClick={() => void onStopAllCloudServices()}>
              <CloudOff size={16} className="me-2" />
              {t('cloudStopAllButton')}
            </Button>
            {!cloudDeletionFinal && (
              <Button
                variant="destructive"
                disabled={
                  cloudAccount?.deletion_request?.status === 'pending' ||
                  cloudAccount?.deletion_request?.status === 'processing' ||
                  cloudAccount?.deletion_request?.status === 'approved' ||
                  cloudStatusDeletionStatus === 'processing'
                }
                onClick={() => {
                  const phrase = window.prompt(t('cloudDeletePrompt'));
                  if (phrase === 'DELETE CLOUD DATA') onRequestDeleteCloudData();
                  else if (phrase !== null) toast.error(t('confirmationPhraseMismatch'));
                }}
              >
                <Trash2 size={16} className="me-2" />
                {t('cloudDeleteDataButton')}
              </Button>
            )}
            {cloudDeletionNeedsAction && (
              <>
                <Button
                  variant="outline"
                  onClick={() => void onRefreshDeletionStatus()}
                  disabled={refreshingDeletionStatus}
                >
                  {refreshingDeletionStatus
                    ? t('cloudRefreshingDeletion')
                    : t('cloudRefreshDeletion')}
                </Button>
                {cloudDeletionCanCancel && (
                  <Button variant="outline" onClick={onRequestCancelCloudDeletion}>
                    {t('cloudCancelDeletion')}
                  </Button>
                )}
              </>
            )}
          </div>
          <p className="mt-3 text-xs text-muted-foreground">{t('cloudTelemetryNote')}</p>
        </SettingsSectionCard>
      )}
    </SettingsTabShell>
  );
}

export default PrivacySettingsTab;
