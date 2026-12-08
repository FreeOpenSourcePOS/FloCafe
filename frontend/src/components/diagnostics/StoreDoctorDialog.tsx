'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
import { useTranslations, type AppConfig } from 'use-intl';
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
import { useStoreHealthStore } from '@/store/store-health';
import { usePrinterStore } from '@/hooks/usePrinter';
import { tenantCan } from '@/lib/permissions';
import { printerService } from '@/lib/printer/PrinterService';
import {
  STORE_DOCTOR_GROUPS,
  type StoreDoctorActionResult,
  type StoreDoctorCheck,
  type StoreDoctorGroup,
  type StoreDoctorMessageParams,
  type StoreDoctorReport,
  type StoreDoctorStatus,
} from '@shared/store-doctor';

type StoreDoctorMessageKey = keyof AppConfig['Messages']['storeDoctor'];
type StoreDoctorTranslator = ReturnType<typeof useTranslations<'storeDoctor'>>;

function localizeDoctorText(
  t: StoreDoctorTranslator,
  key: string | undefined,
  params: StoreDoctorMessageParams | undefined,
  fallback: string,
): string {
  if (!key) return fallback;
  const typedKey = key as StoreDoctorMessageKey;
  if (!t.has(typedKey)) return fallback;
  try {
    return t(typedKey, params as Record<string, string | number>);
  } catch {
    return fallback;
  }
}

function applyWebUsbReadinessOverlay(
  report: StoreDoctorReport | null,
  isWebUsbReady: boolean,
): StoreDoctorReport | null {
  if (!report || !isWebUsbReady) return report;
  let changed = false;
  const checks = report.checks.map((check) => {
    if (check.id === 'printers.default' && check.summaryKey === 'summaryPrinterWebusbUnverified') {
      changed = true;
      return {
        ...check,
        status: 'pass' as const,
        summary: 'Default receipt printer is connected via WebUSB and ready.',
        summaryKey: 'summaryPrinterWebusbReady',
      };
    }
    return check;
  });
  if (!changed) return report;
  const counts = { pass: 0, warn: 0, fail: 0 };
  for (const check of checks) counts[check.status] += 1;
  const overallStatus: StoreDoctorStatus =
    counts.fail > 0 ? 'fail' : counts.warn > 0 ? 'warn' : 'pass';
  return { ...report, checks, counts, overallStatus };
}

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
  const defaultPrinter = usePrinterStore((s) => s.defaultPrinter);
  const printMethod = usePrinterStore((s) => s.printMethod);
  const printerConnStatus = usePrinterStore((s) => s.status);
  const deviceInfo = usePrinterStore((s) => s.deviceInfo);

  const [report, setReport] = useState<StoreDoctorReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [runningActionId, setRunningActionId] = useState<string | null>(null);
  const [webUsbCheck, setWebUsbCheck] = useState<{ printerName: string; ready: boolean } | null>(
    null,
  );
  const requestSeqRef = useRef(0);
  const mountedRef = useRef(true);

  const shouldCheckWebUsb =
    defaultPrinter?.connection_type === 'webusb' &&
    printMethod === 'escpos' &&
    printerConnStatus === 'connected' &&
    deviceInfo?.productName === defaultPrinter.name;

  useEffect(() => {
    let cancelled = false;
    if (!shouldCheckWebUsb || !defaultPrinter?.name) {
      return () => {
        cancelled = true;
      };
    }
    const printerName = defaultPrinter.name;
    const refreshReadiness = () => {
      printerService
        .isConfiguredDeviceReady(printerName)
        .then((ready) => {
          if (!cancelled) setWebUsbCheck({ printerName, ready });
        })
        .catch(() => {
          if (!cancelled) setWebUsbCheck({ printerName, ready: false });
        });
    };
    refreshReadiness();
    navigator.usb?.addEventListener('connect', refreshReadiness);
    navigator.usb?.addEventListener('disconnect', refreshReadiness);
    return () => {
      cancelled = true;
      navigator.usb?.removeEventListener('connect', refreshReadiness);
      navigator.usb?.removeEventListener('disconnect', refreshReadiness);
    };
  }, [defaultPrinter?.name, shouldCheckWebUsb]);

  const isWebUsbReady = Boolean(
    shouldCheckWebUsb && webUsbCheck?.printerName === defaultPrinter?.name && webUsbCheck?.ready,
  );
  const displayReport = useMemo(
    () => applyWebUsbReadinessOverlay(report, isWebUsbReady),
    [isWebUsbReady, report],
  );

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
    async (seq: number): Promise<StoreDoctorReport | null> => {
      try {
        const res = await api.get<StoreDoctorReport>('/diagnostics/doctor');
        if (!mountedRef.current || seq !== requestSeqRef.current) return null;
        applyReport(res.data);
        return res.data;
      } catch {
        if (!mountedRef.current || seq !== requestSeqRef.current) return null;
        setError(t('loadFailed'));
        return null;
      } finally {
        if (mountedRef.current && seq === requestSeqRef.current) setLoading(false);
      }
    },
    [applyReport, t],
  );

  const runCheckup = useCallback(async (): Promise<StoreDoctorReport | null> => {
    const seq = ++requestSeqRef.current;
    setLoading(true);
    setError(null);
    return fetchReport(seq);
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
    const lanToastId = 'store-doctor-lan-reissue';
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
        toast.success(t('actionTestPrintSent'));
        await runCheckup();
        return;
      }

      const localizedMsg = localizeDoctorText(
        t,
        data.messageKey,
        data.messageParams,
        data.message || t('actionSucceeded'),
      );

      if (remediation.id === 'reissue_lan_tls_cert' && data.code === 'reissue_scheduled') {
        toast.loading(localizedMsg, { id: lanToastId });
        await new Promise((resolve) => setTimeout(resolve, LAN_TLS_RESTART_DELAY_MS));
        if (!mountedRef.current) {
          toast.dismiss(lanToastId);
          return;
        }
        const refreshed = await runCheckup();
        if (!mountedRef.current) {
          toast.dismiss(lanToastId);
          return;
        }
        const lanCheck = refreshed?.checks.find((c) => c.id === 'lan.tls');
        if (refreshed && lanCheck && lanCheck.status !== 'fail') {
          toast.success(t('actionLanTlsReissued'), { id: lanToastId });
        } else {
          toast.error(t('actionLanTlsRestartFailed'), { id: lanToastId });
        }
        return;
      }

      toast.success(localizedMsg);
      await runCheckup();
    } catch (err: unknown) {
      if (!mountedRef.current) return;
      toast.dismiss(lanToastId);
      const respData = (
        err as {
          response?: {
            data?: {
              messageKey?: string;
              messageParams?: StoreDoctorMessageParams;
              message?: string;
              error?: string;
            };
          };
        }
      )?.response?.data;
      if (respData) {
        const message = localizeDoctorText(
          t,
          respData.messageKey,
          respData.messageParams,
          respData.message || respData.error || t('actionFailed'),
        );
        toast.error(message);
      } else if (remediation.id === 'send_test_print') {
        toast.error(t('actionWebusbFailed'));
      } else {
        toast.error(t('actionFailed'));
      }
    } finally {
      if (mountedRef.current) setRunningActionId(null);
    }
  };

  const overallBannerClass =
    displayReport?.overallStatus === 'pass'
      ? 'border-emerald-200/80 bg-emerald-50/70 text-emerald-900 dark:border-emerald-500/25 dark:bg-emerald-500/12 dark:text-emerald-200'
      : displayReport?.overallStatus === 'fail'
        ? 'border-red-200/80 bg-red-50/70 text-red-900 dark:border-red-500/25 dark:bg-red-500/12 dark:text-red-200'
        : 'border-amber-200/80 bg-amber-50/70 text-amber-900 dark:border-amber-500/25 dark:bg-amber-500/12 dark:text-amber-200';

  return (
    <div className="flex-1 space-y-5 overflow-y-auto px-6 py-4">
      {/* Overall readiness banner */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        {displayReport ? (
          <div
            data-testid="store-doctor-overall"
            className={cn(
              'flex flex-1 items-center gap-3 rounded-lg border px-3.5 py-2.5',
              overallBannerClass,
            )}
          >
            <StatusIcon status={displayReport.overallStatus} />
            <div className="min-w-0">
              <p className="text-sm font-semibold">
                {displayReport.overallStatus === 'pass'
                  ? t('overallPass')
                  : displayReport.overallStatus === 'warn'
                    ? t('overallWarn')
                    : t('overallFail')}
              </p>
              <p className="text-xs opacity-85 tabular-nums">
                {t('summaryCounts', {
                  pass: displayReport.counts.pass,
                  warn: displayReport.counts.warn,
                  fail: displayReport.counts.fail,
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
      {displayReport && (
        <div className="space-y-4">
          {STORE_DOCTOR_GROUPS.map((group) => {
            const groupChecks = displayReport.checks.filter((check) => check.group === group);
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
                    const titleText = localizeDoctorText(t, check.titleKey, undefined, check.title);
                    const summaryText = localizeDoctorText(
                      t,
                      check.summaryKey,
                      check.summaryParams,
                      check.summary,
                    );
                    const detailText = check.detail
                      ? localizeDoctorText(t, check.detailKey, check.detailParams, check.detail)
                      : undefined;
                    const remediationLabel = remediation
                      ? localizeDoctorText(t, remediation.labelKey, undefined, remediation.label)
                      : undefined;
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
                                {titleText}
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
                            <p className="text-xs text-muted-foreground">{summaryText}</p>
                            {detailText && (
                              <p className="text-[11px] text-muted-foreground/80">{detailText}</p>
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
                            <span>{remediationLabel}</span>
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
