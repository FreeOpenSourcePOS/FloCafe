'use client';

import { useEffect, useState } from 'react';
import { AlertCircle, AlertTriangle, ChevronRight, Clock, Stethoscope, X } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'use-intl';
import api from '@/lib/api';
import { tenantCan } from '@/lib/permissions';
import { cn } from '@/lib/utils';
import { useAuthStore } from '@/store/auth';
import {
  requestOpenStoreDoctor,
  selectTopAttentionBanner,
  useStoreHealthStore,
} from '@/store/store-health';
import { formatIntegrationLabel } from './StatusBarServicesCard';

export default function GlobalNotifications() {
  const tCustomers = useTranslations('customers');
  const tCommon = useTranslations('common');
  const tDoctor = useTranslations('storeDoctor');
  const tSettings = useTranslations('settings');

  const currentTenant = useAuthStore((s) => s.currentTenant);
  const canUseSupport = tenantCan(currentTenant, 'support.use');
  const summary = useStoreHealthStore((s) => s.summary);
  const dismissedUntil = useStoreHealthStore((s) => s.dismissedUntil);
  const dismissBanner = useStoreHealthStore((s) => s.dismissBanner);
  const snoozeBanner = useStoreHealthStore((s) => s.snoozeBanner);

  const [invalidPhonesCount, setInvalidPhonesCount] = useState(0);
  const [tickNow, setTickNow] = useState(() => Date.now());

  useEffect(() => {
    let cancelled = false;
    const fetchAlerts = () => {
      api
        .get('/customers/alerts')
        .then((res) => {
          if (cancelled) return;
          setInvalidPhonesCount(res.data?.invalidPhonesCount || 0);
          setTickNow(Date.now());
        })
        .catch((err) => {
          if (cancelled) return;
          setTickNow(Date.now());
          console.warn('[Notifications] Failed to fetch customer alerts:', err?.message);
        });
    };

    fetchAlerts();
    const interval = setInterval(fetchAlerts, 15000);
    return () => {
      cancelled = true;
      clearInterval(interval);
    };
  }, []);

  const banner = selectTopAttentionBanner({
    summary: canUseSupport ? summary : null,
    invalidPhonesCount,
    dismissedUntil,
    nowMs: tickNow,
  });

  if (!banner) return null;

  const isFail = banner.severity === 'fail';
  const message =
    banner.id === 'invalid_phones'
      ? tCustomers('invalidPhoneCount', { count: banner.invalidPhonesCount ?? invalidPhonesCount })
      : banner.id === 'services_degraded'
        ? tDoctor('bannerServicesDegraded')
        : banner.id === 'backup_failed'
          ? tDoctor('bannerBackupFailed')
          : banner.id === 'lan_ip_changed'
            ? tDoctor('bannerLanIpChanged')
            : banner.id === 'lan_tls_attention'
              ? tDoctor('bannerLanTlsAttention')
              : banner.id === 'backup_overdue'
                ? tDoctor('bannerBackupOverdue')
                : banner.id === 'offline_mode'
                  ? tDoctor('bannerOfflineMode')
                  : tDoctor('bannerIntegrationAttention', {
                      name: formatIntegrationLabel(
                        banner.integrationId ?? 'cloud',
                        tSettings('whatsapp'),
                      ),
                    });

  const canNavigateBanner =
    !banner.requiredPermission || tenantCan(currentTenant, banner.requiredPermission);
  const showDoctorFallback =
    banner.actionKind === 'navigate' &&
    !canNavigateBanner &&
    canUseSupport &&
    banner.id !== 'invalid_phones';
  const showDoctorAction = (banner.actionKind === 'doctor' && canUseSupport) || showDoctorFallback;
  const showNavigateAction = banner.actionKind === 'navigate' && canNavigateBanner;

  const actionLabel =
    banner.id === 'invalid_phones'
      ? tCommon('reviewFix')
      : showDoctorAction
        ? tDoctor('openDoctor')
        : tDoctor('actionOpenSettings');

  return (
    <div
      data-testid="global-attention-strip"
      data-attention-id={banner.id}
      role="region"
      aria-label={message}
      className={cn(
        'flex shrink-0 items-center justify-between gap-3 border-b px-4 py-2',
        isFail
          ? 'border-red-200/80 bg-red-50 text-red-900 dark:border-red-900/50 dark:bg-red-950/35 dark:text-red-200'
          : 'border-amber-200/80 bg-amber-50 text-amber-900 dark:border-amber-900/50 dark:bg-amber-950/35 dark:text-amber-200',
      )}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-2.5">
        {isFail ? (
          <AlertCircle className="h-4 w-4 shrink-0 text-red-600 dark:text-red-400" />
        ) : (
          <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
        )}
        <p className="text-xs font-medium sm:text-sm">{message}</p>

        {showDoctorAction ? (
          <button
            type="button"
            data-testid="btn-attention-primary-action"
            onClick={() => requestOpenStoreDoctor()}
            className={cn(
              'inline-flex items-center gap-1 text-xs font-semibold underline underline-offset-2 sm:text-sm',
              isFail
                ? 'text-red-700 hover:text-red-800 dark:text-red-300 dark:hover:text-red-200'
                : 'text-amber-800 hover:text-amber-900 dark:text-amber-300 dark:hover:text-amber-200',
            )}
          >
            <Stethoscope className="h-3.5 w-3.5 shrink-0" />
            <span>{actionLabel}</span>
          </button>
        ) : showNavigateAction ? (
          <Link
            href={banner.target || '/settings'}
            data-testid="btn-attention-primary-action"
            className={cn(
              'inline-flex items-center text-xs font-semibold underline underline-offset-2 sm:text-sm',
              isFail
                ? 'text-red-700 hover:text-red-800 dark:text-red-300 dark:hover:text-red-200'
                : 'text-amber-800 hover:text-amber-900 dark:text-amber-300 dark:hover:text-amber-200',
            )}
          >
            <span>{actionLabel}</span>
            <ChevronRight className="ms-0.5 h-4 w-4 rtl-flip" />
          </Link>
        ) : null}
      </div>

      <div className="flex shrink-0 items-center gap-1">
        <button
          type="button"
          data-testid="btn-attention-snooze"
          onClick={() => snoozeBanner(banner.dismissKey)}
          className={cn(
            'inline-flex h-7 items-center gap-1 rounded-md px-2 text-xs font-medium transition-colors',
            isFail
              ? 'text-red-700 hover:bg-red-100/80 dark:text-red-300 dark:hover:bg-red-500/20'
              : 'text-amber-800 hover:bg-amber-100/80 dark:text-amber-300 dark:hover:bg-amber-500/20',
          )}
          title={tDoctor('actionSnooze')}
          aria-label={tDoctor('actionSnooze')}
        >
          <Clock className="h-3.5 w-3.5" />
          <span className="hidden sm:inline">{tDoctor('actionSnooze')}</span>
        </button>
        <button
          type="button"
          data-testid="btn-attention-dismiss"
          onClick={() => dismissBanner(banner.dismissKey)}
          className={cn(
            'inline-flex size-7 items-center justify-center rounded-md transition-colors',
            isFail
              ? 'text-red-700 hover:bg-red-100/80 dark:text-red-300 dark:hover:bg-red-500/20'
              : 'text-amber-800 hover:bg-amber-100/80 dark:text-amber-300 dark:hover:bg-amber-500/20',
          )}
          title={tDoctor('actionDismiss')}
          aria-label={tDoctor('actionDismiss')}
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
    </div>
  );
}
