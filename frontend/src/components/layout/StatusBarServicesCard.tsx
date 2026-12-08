'use client';

import {
  AlertTriangle,
  Database,
  Plug,
  Server,
  ShieldAlert,
  Stethoscope,
  Users,
  WifiOff,
} from 'lucide-react';
import { useTranslations } from 'use-intl';
import { cn } from '@/lib/utils';
import type { ServicesPillState, StatusBarAttentionPill } from '@/store/store-health';
import type { StoreDoctorServiceStatus } from '@shared/store-doctor';

export function formatIntegrationLabel(
  id: 'whatsapp' | 'cloud' | 'connect',
  whatsappLabel: string,
): string {
  if (id === 'whatsapp') return whatsappLabel;
  if (id === 'cloud') return 'FloCloud';
  return 'FloConnect';
}

export function StatusBarAttentionChip({
  pill,
  canNavigate = true,
  canOpenDoctor = true,
  onNavigate,
  onOpenDoctor,
}: {
  pill: StatusBarAttentionPill;
  canNavigate?: boolean;
  canOpenDoctor?: boolean;
  onNavigate: (href: string) => void;
  onOpenDoctor: () => void;
}) {
  const tDoctor = useTranslations('storeDoctor');
  const tSettings = useTranslations('settings');

  const isFail = pill.status === 'fail';
  const label =
    pill.kind === 'offline'
      ? tDoctor('pillOffline')
      : pill.kind === 'backup_failed'
        ? tDoctor('pillBackupFailed')
        : pill.kind === 'backup_overdue'
          ? tDoctor('pillBackupOverdue')
          : tDoctor('pillIntegrationAttention', {
              name: formatIntegrationLabel(pill.integrationId, tSettings('whatsapp')),
            });

  const Icon =
    pill.kind === 'offline'
      ? WifiOff
      : pill.kind === 'backup_failed'
        ? AlertTriangle
        : pill.kind === 'backup_overdue'
          ? Database
          : Plug;

  const baseTone = isFail
    ? 'border-red-200/80 bg-red-50 text-red-700 dark:border-red-500/25 dark:bg-red-500/12 dark:text-red-300'
    : 'border-amber-200/80 bg-amber-50 text-amber-700 dark:border-amber-500/25 dark:bg-amber-500/12 dark:text-amber-300';
  const hoverTone = isFail
    ? 'hover:bg-red-100 dark:hover:bg-red-500/20'
    : 'hover:bg-amber-100 dark:hover:bg-amber-500/20';

  const onClick = pill.opensDoctor
    ? canOpenDoctor
      ? onOpenDoctor
      : undefined
    : canNavigate
      ? () => onNavigate(pill.target)
      : canOpenDoctor
        ? onOpenDoctor
        : undefined;

  if (!onClick) {
    return (
      <span
        data-testid="status-bar-attention-pill"
        data-attention-kind={pill.kind}
        className={cn(
          'inline-flex h-5 items-center gap-1 rounded-full border px-2 text-[10px] font-medium',
          baseTone,
        )}
        title={label}
      >
        <Icon size={11} className="shrink-0" />
        <span className="max-w-[130px] truncate">{label}</span>
      </span>
    );
  }

  return (
    <button
      type="button"
      data-testid="status-bar-attention-pill"
      data-attention-kind={pill.kind}
      onClick={onClick}
      className={cn(
        'inline-flex h-5 items-center gap-1 rounded-full border px-2 text-[10px] font-medium transition-colors',
        baseTone,
        hoverTone,
      )}
      title={label}
    >
      <Icon size={11} className="shrink-0" />
      <span className="max-w-[130px] truncate">{label}</span>
    </button>
  );
}

export function StatusBarServicesCard({
  servicesPill,
  onRunDoctor,
}: {
  servicesPill: ServicesPillState;
  onRunDoctor?: () => void;
}) {
  const tDoctor = useTranslations('storeDoctor');
  const tNav = useTranslations('nav');
  const tSettings = useTranslations('settings');

  const serviceName = (svc: StoreDoctorServiceStatus): string => {
    if (svc.id === 'api') return tDoctor('serviceApi');
    if (svc.id === 'kds') return tSettings('kds');
    return tSettings('serverApp');
  };

  return (
    <div
      data-testid="telemetry-services-card"
      className="rounded-lg border border-border/70 bg-background/50 p-4"
    >
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Server size={14} className="text-muted-foreground" />
          <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
            {tDoctor('servicesTitle')}
          </h3>
          {servicesPill.lanAttention && (
            <span
              data-testid="telemetry-lan-tls-badge"
              title={
                servicesPill.lanSeverity === 'fail'
                  ? tDoctor('lanHttpsFail')
                  : tDoctor('lanHttpsWarn')
              }
              aria-label={
                servicesPill.lanSeverity === 'fail'
                  ? tDoctor('lanHttpsFail')
                  : tDoctor('lanHttpsWarn')
              }
              className={cn(
                'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-medium',
                servicesPill.lanSeverity === 'fail'
                  ? 'border-red-200/80 bg-red-50 text-red-700 dark:border-red-500/25 dark:bg-red-500/12 dark:text-red-300'
                  : 'border-amber-200/80 bg-amber-50 text-amber-700 dark:border-amber-500/25 dark:bg-amber-500/12 dark:text-amber-300',
              )}
            >
              <ShieldAlert size={11} />
              <span>
                {servicesPill.lanSeverity === 'fail'
                  ? tDoctor('lanHttpsFail')
                  : tDoctor('lanHttpsWarn')}
              </span>
            </span>
          )}
        </div>
        {onRunDoctor && (
          <button
            type="button"
            data-testid="btn-telemetry-run-store-doctor"
            onClick={onRunDoctor}
            className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border bg-card px-3 text-xs font-medium text-foreground shadow-xs transition-colors hover:bg-accent hover:text-accent-foreground"
          >
            <Stethoscope size={13} className="text-primary" />
            <span>{tDoctor('runCheckup')}</span>
          </button>
        )}
      </div>

      {servicesPill.services.length > 0 && (
        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
          {servicesPill.services.map((svc) => {
            const statusText = !svc.enabled
              ? tDoctor('serviceDisabled')
              : svc.running
                ? tNav('serverStatusRunning')
                : tNav('serverStatusStopped');
            const badgeClass = !svc.enabled
              ? 'bg-muted text-muted-foreground'
              : svc.running
                ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-500/12 dark:text-emerald-300'
                : 'bg-red-50 text-red-700 dark:bg-red-500/12 dark:text-red-300';
            return (
              <div
                key={svc.id}
                data-testid={`telemetry-service-${svc.id}`}
                className="rounded-md border border-border/50 bg-card p-2.5 text-xs"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium text-foreground">{serviceName(svc)}</span>
                  <span
                    className={cn(
                      'inline-flex rounded-full px-2 py-0.5 text-[10px] font-medium',
                      badgeClass,
                    )}
                  >
                    {statusText}
                  </span>
                </div>
                <div className="mt-1.5 flex items-center justify-between text-[11px] text-muted-foreground tabular-nums">
                  <span>{svc.port > 0 ? `:${svc.port}` : '—'}</span>
                  {svc.connectedClients !== null && svc.enabled && (
                    <span className="inline-flex items-center gap-1">
                      <Users size={11} />
                      <span>{tDoctor('connectedClients', { count: svc.connectedClients })}</span>
                    </span>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
