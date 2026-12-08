'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Database,
  Loader2,
  Plug,
  Printer,
  RefreshCw,
  Server,
  ShieldAlert,
  Stethoscope,
  Wifi,
  Wrench,
} from 'lucide-react';
import { useTranslations } from 'use-intl';
import toast from 'react-hot-toast';
import api from '@/lib/api';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useAuthStore } from '@/store/auth';
import { OPEN_STORE_DOCTOR_EVENT, useStoreHealthStore } from '@/store/store-health';
import { tenantCan } from '@/lib/permissions';
import { printerService } from '@/lib/printer/PrinterService';
import {
  STORE_DOCTOR_GROUPS,
  type StoreDoctorActionResult,
  type StoreDoctorCheck,
  type StoreDoctorGroup,
  type StoreDoctorReport,
  type StoreDoctorStatus,
} from '@shared/store-doctor';

const GROUP_META: Record<
  StoreDoctorGroup,
  {
    labelKey: 'groupRuntime' | 'groupPrinters' | 'groupDatabase' | 'groupLan' | 'groupIntegrations';
    Icon: typeof Server;
  }
> = {
  runtime: { labelKey: 'groupRuntime', Icon: Server },
  printers: { labelKey: 'groupPrinters', Icon: Printer },
  database: { labelKey: 'groupDatabase', Icon: Database },
  lan: { labelKey: 'groupLan', Icon: Wifi },
  integrations: { labelKey: 'groupIntegrations', Icon: Plug },
};

function StatusIcon({ status }: { status: StoreDoctorStatus }) {
  if (status === 'pass') {
    return <CheckCircle2 size={16} className="shrink-0 text-emerald-600 dark:text-emerald-400" />;
  }
  if (status === 'warn') {
    return <AlertTriangle size={16} className="shrink-0 text-amber-600 dark:text-amber-400" />;
  }
  return <ShieldAlert size={16} className="shrink-0 text-red-600 dark:text-red-400" />;
}

function statusBadgeClass(status: StoreDoctorStatus): string {
  if (status === 'pass') {
    return 'bg-emerald-50 text-emerald-700 border-emerald-200/80 dark:bg-emerald-500/12 dark:text-emerald-300 dark:border-emerald-500/25';
  }
  if (status === 'warn') {
    return 'bg-amber-50 text-amber-700 border-amber-200/80 dark:bg-amber-500/12 dark:text-amber-300 dark:border-amber-500/25';
  }
  return 'bg-red-50 text-red-700 border-red-200/80 dark:bg-red-500/12 dark:text-red-300 dark:border-red-500/25';
}

const LAN_TLS_RESTART_DELAY_MS = 1500;

function StoreDoctorDialogBody({ onClose }: { onClose: () => void }) {
  const t = useTranslations('storeDoctor');
  const router = useRouter();
  const currentTenant = useAuthStore((s) => s.currentTenant);
  const setSummary = useStoreHealthStore((s) => s.setSummary);

  const [report, setReport] = useState<StoreDoctorReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [runningActionId, setRunningActionId] = useState<string | null>(null);
  const requestSeqRef = useRef(0);
  const mountedRef = useRef(true);

  const applyReport = useCallback(
    (data: StoreDoctorReport) => {
      setReport(data);
      setError(null);
      setSummary({
        generatedAt: data.generatedAt,
        overallStatus: data.overallStatus,
        services: data.services,
        attention: data.attention,
      });
    },
    [setSummary],
  );

  const fetchReport = useCallback(
    async (seq: number) => {
      try {
        const res = await api.get<StoreDoctorReport>('/diagnostics/doctor');
        if (!mountedRef.current || seq !== requestSeqRef.current) return;
        applyReport(res.data);
      } catch {
        if (!mountedRef.current || seq !== requestSeqRef.current) return;
        setError(t('loadFailed'));
      } finally {
        if (mountedRef.current && seq === requestSeqRef.current) setLoading(false);
      }
    },
    [applyReport, t],
  );

  const runCheckup = useCallback(async () => {
    const seq = ++requestSeqRef.current;
    setLoading(true);
    setError(null);
    await fetchReport(seq);
  }, [fetchReport]);

  useEffect(() => {
    mountedRef.current = true;
    const seq = ++requestSeqRef.current;
    void fetchReport(seq);
    return () => {
      mountedRef.current = false;
      requestSeqRef.current += 1;
    };
  }, [fetchReport]);

  const handleRemediation = async (check: StoreDoctorCheck) => {
    const remediation = check.remediation;
    if (!remediation) return;

    if (remediation.kind === 'navigate' && remediation.target) {
      onClose();
      router.push(remediation.target);
      return;
    }

    if (remediation.kind !== 'action' || runningActionId) return;
    setRunningActionId(remediation.id);
    try {
      const res = await api.post<StoreDoctorActionResult>(
        `/diagnostics/doctor/actions/${encodeURIComponent(remediation.id)}`,
      );
      if (!mountedRef.current) return;
      const data = res.data;
      if (data.webusb) {
        if (!Array.isArray(data.bytes) || !data.printerName) {
          throw new Error('WebUSB printer payload incomplete');
        }
        await printerService.printToConfiguredDevice(Uint8Array.from(data.bytes), data.printerName);
        if (!mountedRef.current) return;
      }
      toast.success(data.message || t('actionSucceeded'));
      if (remediation.id === 'reissue_lan_tls_cert') {
        await new Promise((resolve) => setTimeout(resolve, LAN_TLS_RESTART_DELAY_MS));
        if (!mountedRef.current) return;
      }
      await runCheckup();
    } catch (err: unknown) {
      if (!mountedRef.current) return;
      const message =
        (err as { response?: { data?: { message?: string; error?: string } } })?.response?.data
          ?.message ||
        (err as { response?: { data?: { error?: string } } })?.response?.data?.error ||
        t('actionFailed');
      toast.error(message);
    } finally {
      if (mountedRef.current) setRunningActionId(null);
    }
  };

  const overallBannerClass =
    report?.overallStatus === 'pass'
      ? 'border-emerald-200/80 bg-emerald-50/70 text-emerald-900 dark:border-emerald-500/25 dark:bg-emerald-500/12 dark:text-emerald-200'
      : report?.overallStatus === 'fail'
        ? 'border-red-200/80 bg-red-50/70 text-red-900 dark:border-red-500/25 dark:bg-red-500/12 dark:text-red-200'
        : 'border-amber-200/80 bg-amber-50/70 text-amber-900 dark:border-amber-500/25 dark:bg-amber-500/12 dark:text-amber-200';

  return (
    <div className="flex-1 space-y-5 overflow-y-auto px-6 py-4">
      {/* Overall readiness banner */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        {report ? (
          <div
            data-testid="store-doctor-overall"
            className={cn(
              'flex flex-1 items-center gap-3 rounded-lg border px-3.5 py-2.5',
              overallBannerClass,
            )}
          >
            <StatusIcon status={report.overallStatus} />
            <div className="min-w-0">
              <p className="text-sm font-semibold">
                {report.overallStatus === 'pass'
                  ? t('overallPass')
                  : report.overallStatus === 'warn'
                    ? t('overallWarn')
                    : t('overallFail')}
              </p>
              <p className="text-xs opacity-85 tabular-nums">
                {t('summaryCounts', {
                  pass: report.counts.pass,
                  warn: report.counts.warn,
                  fail: report.counts.fail,
                })}
              </p>
            </div>
          </div>
        ) : (
          <div className="flex flex-1 items-center gap-2 text-sm text-muted-foreground">
            {loading ? (
              <>
                <Loader2 size={16} className="animate-spin" />
                <span>{t('running')}</span>
              </>
            ) : (
              <span>{error || t('subtitle')}</span>
            )}
          </div>
        )}

        <Button
          type="button"
          variant="outline"
          size="sm"
          data-testid="btn-store-doctor-rerun"
          disabled={loading || runningActionId !== null}
          onClick={() => void runCheckup()}
        >
          <RefreshCw size={14} className={cn('me-1.5', loading && 'animate-spin')} />
          {t('rerun')}
        </Button>
      </div>

      {error && (
        <div className="rounded-lg border border-red-200/80 bg-red-50/70 px-3.5 py-2.5 text-sm text-red-800 dark:border-red-500/25 dark:bg-red-500/12 dark:text-red-200">
          {error}
        </div>
      )}

      {/* Grouped checks */}
      {report && (
        <div className="space-y-4">
          {STORE_DOCTOR_GROUPS.map((group) => {
            const groupChecks = report.checks.filter((check) => check.group === group);
            if (groupChecks.length === 0) return null;
            const { labelKey, Icon } = GROUP_META[group];
            return (
              <section
                key={group}
                data-testid={`store-doctor-group-${group}`}
                className="rounded-lg border border-border bg-background/60"
              >
                <div className="flex items-center gap-2 border-b border-border/70 px-3.5 py-2">
                  <Icon size={14} className="text-muted-foreground" />
                  <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">
                    {t(labelKey)}
                  </h3>
                </div>
                <ul className="divide-y divide-border/60">
                  {groupChecks.map((check) => {
                    const remediation = check.remediation;
                    const permitted =
                      !remediation?.permission || tenantCan(currentTenant, remediation.permission);
                    const isBusy = runningActionId === remediation?.id;
                    return (
                      <li
                        key={check.id}
                        data-testid={`store-doctor-check-${check.id}`}
                        className="flex flex-wrap items-start justify-between gap-3 px-3.5 py-3"
                      >
                        <div className="flex min-w-0 flex-1 items-start gap-2.5">
                          <div className="mt-0.5">
                            <StatusIcon status={check.status} />
                          </div>
                          <div className="min-w-0 space-y-0.5">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-sm font-medium text-foreground">
                                {check.title}
                              </span>
                              <span
                                className={cn(
                                  'inline-flex items-center rounded-full border px-1.5 py-0.5 text-[10px] font-medium',
                                  statusBadgeClass(check.status),
                                )}
                              >
                                {check.status === 'pass'
                                  ? t('statusPass')
                                  : check.status === 'warn'
                                    ? t('statusWarn')
                                    : t('statusFail')}
                              </span>
                            </div>
                            <p className="text-xs text-muted-foreground">{check.summary}</p>
                            {check.detail && (
                              <p className="text-[11px] text-muted-foreground/80">{check.detail}</p>
                            )}
                          </div>
                        </div>

                        {remediation && permitted && (
                          <Button
                            type="button"
                            variant={remediation.kind === 'action' ? 'secondary' : 'outline'}
                            size="sm"
                            className="h-8 shrink-0 text-xs"
                            data-testid={`btn-remediate-${remediation.id}`}
                            disabled={loading || runningActionId !== null}
                            onClick={() => void handleRemediation(check)}
                          >
                            {isBusy ? (
                              <Loader2 size={13} className="me-1.5 animate-spin" />
                            ) : remediation.kind === 'action' ? (
                              <Wrench size={13} className="me-1.5" />
                            ) : (
                              <ArrowRight size={13} className="me-1.5 rtl-flip" />
                            )}
                            <span>{remediation.label}</span>
                          </Button>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </section>
            );
          })}
        </div>
      )}
    </div>
  );
}

export default function StoreDoctorDialog() {
  const t = useTranslations('storeDoctor');
  const currentTenant = useAuthStore((s) => s.currentTenant);
  const canUseSupport = tenantCan(currentTenant, 'support.use');
  const open = useStoreHealthStore((s) => s.doctorOpen);
  const openDoctor = useStoreHealthStore((s) => s.openDoctor);
  const closeDoctor = useStoreHealthStore((s) => s.closeDoctor);
  const dialogOpen = open && canUseSupport;

  // Listen for global open events (e.g. future Command Palette or external triggers).
  useEffect(() => {
    if (!canUseSupport) return;
    const onOpen = () => openDoctor();
    window.addEventListener(OPEN_STORE_DOCTOR_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_STORE_DOCTOR_EVENT, onOpen);
  }, [canUseSupport, openDoctor]);

  return (
    <Dialog
      open={dialogOpen}
      onOpenChange={(next) => (next && canUseSupport ? openDoctor() : closeDoctor())}
    >
      <DialogContent
        data-testid="store-doctor-dialog"
        className="flex max-h-[85vh] flex-col gap-0 overflow-hidden bg-card p-0 sm:max-w-2xl"
      >
        <DialogHeader className="border-b border-border px-6 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex size-8 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <Stethoscope size={18} />
            </div>
            <div className="min-w-0">
              <DialogTitle className="text-base font-semibold text-foreground">
                {t('title')}
              </DialogTitle>
              <DialogDescription className="text-xs text-muted-foreground">
                {t('subtitle')}
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>

        {dialogOpen && <StoreDoctorDialogBody onClose={closeDoctor} />}
      </DialogContent>
    </Dialog>
  );
}
