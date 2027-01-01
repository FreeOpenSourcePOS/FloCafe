'use client';

import Link from 'next/link';
import { useTranslations } from 'use-intl';
import { Ltr } from '@/components/layout/Ltr';
import { Button, buttonVariants } from '@/components/ui/button';
import { Toggle } from '@/components/settings/Toggle';
import {
  SettingsSectionCard,
  SettingsSectionHeader,
} from '@/components/settings/SettingsSectionCard';
import { SettingsTabShell } from '@/components/settings/SettingsTabShell';

export interface CloudAccountData {
  email?: string | null;
  cloud_account_available?: boolean;
  verified?: boolean;
  verified_at?: string | null;
  verification_sent_at?: string | null;
  product_updates?: boolean;
  marketing?: boolean;
  deletion_request?: {
    id?: string;
    status?:
      | 'pending'
      | 'processing'
      | 'approved'
      | 'completed'
      | 'deleted'
      | 'failed'
      | 'rejected'
      | 'cancelled';
    requested_at?: string;
    reviewed_at?: string | null;
    decision_note?: string | null;
  } | null;
}

export interface AccountSettingsTabProps {
  userName?: string | null;
  userEmail?: string | null;
  tenantRole?: string | null;
  isOwner: boolean;
  canChangeEmail: boolean;
  cloudAccount: CloudAccountData | null;
  cloudAccountAvailable: boolean;
  cloudAccountLoadFailed: boolean;
  cloudAccountBusy: boolean;
  cloudDeletionPending: boolean;
  cloudDeletionStatus: string;
  cloudStatusDeletionStatus: string;
  onRetryFetchCloudAccount: () => void;
  onSendVerificationEmail: () => Promise<void>;
  onUpdateCloudAccountPreference: (patch: {
    product_updates?: boolean;
    marketing?: boolean;
  }) => Promise<void>;
}

export function AccountSettingsTab({
  userName,
  userEmail,
  tenantRole,
  isOwner,
  canChangeEmail,
  cloudAccount,
  cloudAccountAvailable,
  cloudAccountLoadFailed,
  cloudAccountBusy,
  cloudDeletionPending,
  cloudDeletionStatus,
  cloudStatusDeletionStatus,
  onRetryFetchCloudAccount,
  onSendVerificationEmail,
  onUpdateCloudAccountPreference,
}: AccountSettingsTabProps) {
  const t = useTranslations('settings');

  return (
    <SettingsTabShell>
      <SettingsSectionCard data-setting-section="account-details">
        <SettingsSectionHeader title={t('account')} className="mb-4" />
        <div className="space-y-3">
          <div>
            <p className="text-sm text-muted-foreground">{t('name')}</p>
            <p className="font-medium text-foreground">{userName}</p>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="text-sm text-muted-foreground">{t('email')}</p>
              <p className="font-medium text-foreground">
                <Ltr>{userEmail}</Ltr>
              </p>
            </div>
            {canChangeEmail && (
              <Link
                href="/staff?edit=me"
                className={buttonVariants({ variant: 'outline', size: 'sm' })}
              >
                {t('changeEmail')}
              </Link>
            )}
          </div>
          <div>
            <p className="text-sm text-muted-foreground">{t('role')}</p>
            <p className="font-medium text-foreground capitalize">{tenantRole || '—'}</p>
          </div>
        </div>
      </SettingsSectionCard>
      {isOwner && (
        <SettingsSectionCard
          data-setting-section="account-contact-email"
          className={
            cloudAccountAvailable && cloudAccount?.email && !cloudAccount.verified
              ? 'border-red-200 dark:border-red-800/40 bg-red-50/40 dark:bg-red-950/20'
              : undefined
          }
        >
          <SettingsSectionHeader
            title={t('contactEmailTitle')}
            description={
              cloudAccountLoadFailed ? (
                t('cloudAccountLoadFailed')
              ) : cloudAccountAvailable ? (
                <Ltr>{cloudAccount?.email || userEmail || t('noCloudContactEmail')}</Ltr>
              ) : (
                t('cloudAccountUnavailable')
              )
            }
            actions={
              <span
                className={`rounded-full px-2.5 py-1 text-xs font-semibold ${!cloudAccountAvailable ? 'bg-muted text-muted-foreground' : cloudAccount?.verified ? 'bg-green-100 dark:bg-green-950/40 text-green-700 dark:text-green-300' : 'bg-red-100 dark:bg-red-950/40 text-red-700 dark:text-red-300'}`}
              >
                {cloudAccountLoadFailed
                  ? t('cloudStatusUnavailable')
                  : !cloudAccountAvailable
                    ? t('cloudUnavailableBadge')
                    : cloudAccount?.verified
                      ? t('cloudVerified')
                      : t('cloudPendingVerification')}
              </span>
            }
          />
          <p className="mt-3 text-sm text-muted-foreground">
            {cloudAccountLoadFailed
              ? t('cloudAccountLoadError')
              : cloudAccountAvailable
                ? t('cloudVerificationHint')
                : cloudDeletionPending
                  ? t('cloudDeletionPendingHint')
                  : cloudDeletionStatus === 'processing'
                    ? t('cloudDeletionProcessingHint')
                    : cloudDeletionStatus === 'failed' || cloudStatusDeletionStatus === 'failed'
                      ? t('cloudDeletionFailedHint')
                      : t('cloudEnableHintAccount')}
          </p>
          {cloudAccountLoadFailed && (
            <Button variant="outline" className="mt-4" onClick={onRetryFetchCloudAccount}>
              {t('retry')}
            </Button>
          )}
          {cloudAccountAvailable && !cloudAccount?.verified && (
            <Button
              className="mt-4"
              disabled={cloudAccountBusy}
              onClick={() => void onSendVerificationEmail()}
            >
              {cloudAccountBusy ? t('cloudSendingVerification') : t('cloudSendVerificationEmail')}
            </Button>
          )}
          {cloudAccountAvailable && (
            <div className="mt-5 space-y-3 border-t border-border pt-4">
              <label className="flex items-center justify-between gap-4 text-sm">
                <span>{t('cloudPrefProductUpdates')}</span>
                <Toggle
                  value={Boolean(cloudAccount?.product_updates)}
                  label={t('cloudPrefProductUpdates')}
                  onChange={(value) => {
                    void onUpdateCloudAccountPreference({ product_updates: value });
                  }}
                />
              </label>
              <label className="flex items-center justify-between gap-4 text-sm">
                <span>{t('cloudPrefMarketing')}</span>
                <Toggle
                  value={Boolean(cloudAccount?.marketing)}
                  label={t('cloudPrefMarketing')}
                  onChange={(value) => {
                    void onUpdateCloudAccountPreference({ marketing: value });
                  }}
                />
              </label>
              <p className="text-xs text-muted-foreground">{t('cloudPrefNote')}</p>
            </div>
          )}
        </SettingsSectionCard>
      )}
    </SettingsTabShell>
  );
}

export default AccountSettingsTab;
