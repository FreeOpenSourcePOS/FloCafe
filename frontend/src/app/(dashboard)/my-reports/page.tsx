'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { businessDateForInstant } from '@shared/business-date';
import { MyReportKpis } from '@/components/reports/MyReportKpis';
import { MyShiftsList } from '@/components/reports/MyShiftsList';
import { Button } from '@/components/ui/button';
import { DatePickerInput } from '@/components/ui/date-picker-input';
import { Select } from '@/components/ui/select';
import api from '@/lib/api';
import { printCashClosure, printXReport } from '@/lib/cash-closure-print';
import { downloadBlob } from '@/lib/download';
import {
  shiftBusinessDate,
  type MyReportPreset,
  type MyReportShift,
  type MyReportSummary,
} from '@/lib/my-reports';
import { tenantCan } from '@/lib/permissions';
import { useAuthStore } from '@/store/auth';

const PRESETS: MyReportPreset[] = ['today', 'thisShift', 'yesterday', 'custom'];

export default function MyReportsPage() {
  const t = useTranslations('myReports');
  const tCommon = useTranslations('common');
  const tDashboard = useTranslations('dashboard');
  const tenant = useAuthStore((s) => s.currentTenant);
  const userId = useAuthStore((s) => s.user?.id ?? '');
  const canPickStaff = tenantCan(tenant, 'reports.view');

  const timeZone = tenant?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone;
  const [nowInstant] = useState(() => new Date());
  const today = businessDateForInstant({
    instant: nowInstant,
    timezone: timeZone,
    startTime: tenant?.business_day_start_time || '00:00',
  });

  const [preset, setPreset] = useState<MyReportPreset>('today');
  const [customFrom, setCustomFrom] = useState(today);
  const [customTo, setCustomTo] = useState(today);
  // A comparison row links here with ?staff=<id>; read once, the picker owns it afterwards.
  const [staffId, setStaffId] = useState(() =>
    typeof window === 'undefined'
      ? ''
      : (new URLSearchParams(window.location.search).get('staff') ?? ''),
  );
  const [roster, setRoster] = useState<Array<{ id: string; name: string }>>([]);
  const [openShiftId, setOpenShiftId] = useState<number | null>(null);
  const [result, setResult] = useState<{
    key: string;
    summary: MyReportSummary | null;
    shifts: MyReportShift[];
    minorFactor: number;
  } | null>(null);

  const viewingSelf = !staffId || staffId === userId;

  useEffect(() => {
    if (!canPickStaff) return;
    api
      .get('/my-reports/staff')
      .then((res) => setRoster(res.data?.staff ?? []))
      .catch(() => setRoster([]));
  }, [canPickStaff]);

  useEffect(() => {
    api
      .get('/cash-sessions/current')
      .then((res) => setOpenShiftId(res.data?.id ?? null))
      .catch(() => setOpenShiftId(null));
  }, []);

  const params = useMemo(() => {
    if (preset === 'thisShift' && openShiftId) return { session_id: openShiftId };
    if (preset === 'yesterday') {
      const day = shiftBusinessDate(today, -1);
      return { from: day, to: day };
    }
    if (preset === 'custom') return { from: customFrom, to: customTo };
    return { from: today, to: today };
  }, [preset, openShiftId, today, customFrom, customTo]);

  const requestKey = JSON.stringify({ params, staffId });
  useEffect(() => {
    let cancelled = false;
    const staffQuery = staffId && staffId !== userId ? { staff_id: staffId } : {};
    Promise.all([
      api.get('/my-reports/summary', { params: { ...params, ...staffQuery } }),
      api.get('/my-reports/shifts', { params: staffQuery }),
    ])
      .then(([summaryRes, shiftsRes]) => {
        if (cancelled) return;
        setResult({
          key: requestKey,
          summary: summaryRes.data,
          shifts: shiftsRes.data.shifts ?? [],
          minorFactor: shiftsRes.data.minor_factor ?? 100,
        });
      })
      .catch(() => {
        if (!cancelled)
          setResult({
            key: requestKey,
            summary: null,
            shifts: [],
            minorFactor: 100,
          });
      });
    return () => {
      cancelled = true;
    };
  }, [params, staffId, userId, requestKey]);

  const loading = result?.key !== requestKey;
  const failed = !loading && result?.summary === null;
  const summary = result?.summary ?? null;
  const shifts = result?.shifts ?? [];
  const minorFactor = result?.minorFactor ?? 100;

  const printX = (shift: MyReportShift) =>
    printXReport(
      { date: today, sessionId: shift.id },
      {
        successMessage: tDashboard('printXReport'),
        unknownErrorMessage: tCommon('somethingWrong'),
      },
    );
  const exportShift = async (shift: MyReportShift, format: 'csv' | 'xlsx') => {
    try {
      const res = await api.get('/reports/x-report/export', {
        params: { date: today, session_id: shift.id, format },
        responseType: 'blob',
      });
      downloadBlob(res.data as Blob, `x-report-shift-${shift.id}.${format}`);
    } catch {
      toast.error(tCommon('downloadFailed'));
    }
  };
  const reprintZ = (shift: MyReportShift) => {
    if (shift.closure_id === null) return;
    void printCashClosure(shift.closure_id, {
      isReprint: true,
      successMessage: tDashboard('reprintZ'),
      unknownErrorMessage: tCommon('somethingWrong'),
    });
  };

  const shownName = viewingSelf
    ? t('collectedByYou')
    : t('collectedBy', { name: summary?.staff.name || '' });

  return (
    <div className="mx-auto max-w-5xl space-y-6 p-4 md:p-6">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold">{t('title')}</h1>
        <p className="text-muted-foreground text-sm" data-testid="my-report-scope-label">
          {shownName}
        </p>
      </header>

      <div className="flex flex-wrap items-end gap-2">
        {PRESETS.map((p) => (
          <Button
            key={p}
            size="sm"
            variant={preset === p ? 'default' : 'outline'}
            disabled={p === 'thisShift' && (!viewingSelf || !openShiftId)}
            onClick={() => setPreset(p)}
          >
            {t(`preset${p[0].toUpperCase()}${p.slice(1)}` as 'presetToday')}
          </Button>
        ))}
        {preset === 'custom' && (
          <>
            <DatePickerInput
              value={customFrom}
              max={customTo}
              onChange={(e) => setCustomFrom(e.target.value)}
            />
            <DatePickerInput
              value={customTo}
              min={customFrom}
              onChange={(e) => setCustomTo(e.target.value)}
            />
          </>
        )}
        {canPickStaff && (
          <Select
            aria-label={t('staffPicker')}
            className="ms-auto w-48"
            value={staffId || userId}
            onChange={(e) => setStaffId(e.target.value)}
          >
            {roster.map((u) => (
              <option key={u.id} value={u.id}>
                {u.name}
              </option>
            ))}
          </Select>
        )}
      </div>

      {preset === 'thisShift' && !openShiftId && (
        <p className="text-muted-foreground text-sm">{t('noOpenShift')}</p>
      )}
      {failed ? (
        <p className="text-destructive text-sm">{t('loadFailed')}</p>
      ) : loading || !summary ? (
        <p className="text-muted-foreground text-sm">{tCommon('loading')}</p>
      ) : (
        <MyReportKpis summary={summary} />
      )}

      <section className="space-y-3">
        <h2 className="text-lg font-semibold">{t('shifts')}</h2>
        <MyShiftsList
          shifts={shifts}
          minorFactor={minorFactor}
          onPrintX={printX}
          onExport={exportShift}
          onReprintZ={reprintZ}
        />
      </section>
    </div>
  );
}
