'use client';

import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { businessDateForInstant } from '@shared/business-date';
import { Button } from '@/components/ui/button';
import { DatePickerInput } from '@/components/ui/date-picker-input';
import { useFormatCurrency } from '@/hooks/useFormatCurrency';
import api from '@/lib/api';
import { toCsv, type StaffComparisonRow } from '@/lib/cash-variance';
import { downloadBlob } from '@/lib/download';
import { shiftBusinessDate } from '@/lib/my-reports';
import { useAuthStore } from '@/store/auth';

type SortKey = keyof Pick<
  StaffComparisonRow,
  | 'name'
  | 'collected_cents'
  | 'orders_taken'
  | 'avg_ticket_cents'
  | 'refunded_cents'
  | 'discounts_applied'
  | 'voids'
  | 'cancellations'
  | 'shifts_worked'
  | 'variance_cents'
  | 'flagged_shifts'
>;
type Preset = 'today' | 'yesterday' | 'custom';

/** A neutral side-by-side table: sortable by any column, never ranked or scored. */
export default function StaffComparisonPage() {
  const t = useTranslations('cashVariance');
  const tMy = useTranslations('myReports');
  const tNav = useTranslations('nav');
  const tDashboard = useTranslations('dashboard');
  const tCommon = useTranslations('common');
  const fmt = useFormatCurrency();
  const tenant = useAuthStore((s) => s.currentTenant);
  const timeZone = tenant?.timezone || Intl.DateTimeFormat().resolvedOptions().timeZone;
  const [nowInstant] = useState(() => new Date());
  const today = businessDateForInstant({
    instant: nowInstant,
    timezone: timeZone,
    startTime: tenant?.business_day_start_time || '00:00',
  });

  const [preset, setPreset] = useState<Preset>('today');
  const [customFrom, setCustomFrom] = useState(today);
  const [customTo, setCustomTo] = useState(today);
  const [sort, setSort] = useState<{ key: SortKey; dir: 1 | -1 }>({ key: 'name', dir: 1 });
  const [result, setResult] = useState<{
    key: string;
    rows: StaffComparisonRow[] | null;
    minorFactor: number;
    masked: boolean;
  } | null>(null);

  const range = useMemo(() => {
    if (preset === 'yesterday') {
      const day = shiftBusinessDate(today, -1);
      return { from: day, to: day };
    }
    if (preset === 'custom') return { from: customFrom, to: customTo };
    return { from: today, to: today };
  }, [preset, today, customFrom, customTo]);
  const requestKey = `${range.from}|${range.to}`;

  useEffect(() => {
    let cancelled = false;
    api
      .get('/staff-reports/comparison', { params: range })
      .then(({ data }) => {
        if (cancelled) return;
        setResult({
          key: requestKey,
          rows: data.staff ?? [],
          minorFactor: data.minor_factor ?? 100,
          masked: data.money_masked === true,
        });
      })
      .catch(() => {
        if (!cancelled) setResult({ key: requestKey, rows: null, minorFactor: 100, masked: false });
      });
    return () => {
      cancelled = true;
    };
  }, [range, requestKey]);

  const loading = result?.key !== requestKey;
  const rows = useMemo(() => {
    const list = [...(result?.rows ?? [])];
    list.sort((a, b) => {
      const av = a[sort.key];
      const bv = b[sort.key];
      // Masked (null) money sorts last in either direction.
      if (av === null && bv === null) return 0;
      if (av === null) return 1;
      if (bv === null) return -1;
      if (typeof av === 'string' && typeof bv === 'string') return av.localeCompare(bv) * sort.dir;
      return ((av as number) - (bv as number)) * sort.dir;
    });
    return list;
  }, [result, sort]);

  const minorFactor = result?.minorFactor ?? 100;
  const money = (cents: number | null) => (cents === null ? '—' : fmt(cents / minorFactor));

  const columns: Array<{ key: SortKey; label: string; render: (r: StaffComparisonRow) => string }> =
    [
      { key: 'name', label: tNav('staff'), render: (r) => r.name },
      { key: 'collected_cents', label: t('collected'), render: (r) => money(r.collected_cents) },
      { key: 'orders_taken', label: tMy('ordersTaken'), render: (r) => String(r.orders_taken) },
      { key: 'avg_ticket_cents', label: t('avgTicket'), render: (r) => money(r.avg_ticket_cents) },
      {
        key: 'refunded_cents',
        label: tDashboard('refunds'),
        render: (r) => money(r.refunded_cents),
      },
      {
        key: 'discounts_applied',
        label: t('discounts'),
        render: (r) => String(r.discounts_applied),
      },
      { key: 'voids', label: t('voids'), render: (r) => String(r.voids) },
      { key: 'cancellations', label: t('cancellations'), render: (r) => String(r.cancellations) },
      { key: 'shifts_worked', label: t('shifts'), render: (r) => String(r.shifts_worked) },
      {
        key: 'variance_cents',
        label: tDashboard('variance'),
        render: (r) => money(r.variance_cents),
      },
      { key: 'flagged_shifts', label: t('flaggedShifts'), render: (r) => String(r.flagged_shifts) },
    ];

  const exportCsv = () => {
    const header = columns.map((c) => c.label);
    // Raw minor units are exported as decimals so a spreadsheet can total them.
    const body = rows.map((r) =>
      columns.map((c) => {
        const v = r[c.key];
        if (v === null) return '';
        return c.key.endsWith('_cents') ? (v as number) / minorFactor : (v as string | number);
      }),
    );
    downloadBlob(
      new Blob([toCsv([header, ...body])], { type: 'text/csv;charset=utf-8' }),
      `staff-comparison-${range.from}_${range.to}.csv`,
    );
    toast.success(t('exportCsv'));
  };

  return (
    <div className="mx-auto max-w-6xl space-y-6 p-4 md:p-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold">{t('comparisonTitle')}</h1>
        <Link
          className="inline-flex min-h-11 items-center text-sm text-primary hover:underline"
          href={`/dashboard/product-sales?group=staff&start=${encodeURIComponent(range.from)}&end=${encodeURIComponent(range.to)}`}
        >
          {tDashboard('itemSalesByStaffLink')}
        </Link>
      </div>
      <div className="flex flex-wrap items-end gap-2">
        {(['today', 'yesterday', 'custom'] as const).map((p) => (
          <Button
            key={p}
            size="sm"
            variant={preset === p ? 'default' : 'outline'}
            onClick={() => setPreset(p)}
          >
            {tMy(`preset${p[0].toUpperCase()}${p.slice(1)}` as 'presetToday')}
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
        <Button
          size="sm"
          variant="outline"
          className="ms-auto"
          disabled={loading || rows.length === 0}
          onClick={exportCsv}
        >
          {t('exportCsv')}
        </Button>
      </div>

      {result?.masked && (
        <p className="text-muted-foreground text-sm" data-testid="staff-comparison-masked">
          {t('moneyHidden')}
        </p>
      )}
      {!loading && result?.rows === null ? (
        <p className="text-destructive text-sm">{t('loadFailed')}</p>
      ) : loading ? (
        <p className="text-muted-foreground text-sm">{tCommon('loading')}</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-border">
          <table className="w-full text-sm" data-testid="staff-comparison-table">
            <thead className="bg-muted/40 text-start">
              <tr>
                {columns.map((c) => (
                  <th
                    key={c.key}
                    scope="col"
                    aria-sort={
                      sort.key === c.key ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'
                    }
                    className="px-3 py-2 text-start font-medium"
                  >
                    <button
                      type="button"
                      className="touch-target hover:underline"
                      onClick={() =>
                        setSort((s) => ({
                          key: c.key,
                          dir: s.key === c.key && s.dir === 1 ? -1 : 1,
                        }))
                      }
                    >
                      {c.label}
                    </button>
                  </th>
                ))}
                <th className="px-3 py-2" />
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.staff_id} className="border-t border-border">
                  {columns.map((c) => (
                    <td key={c.key} className="px-3 py-2 tabular-nums">
                      {c.render(r)}
                      {c.key === 'flagged_shifts' && r.flagged_shifts > 0 && (
                        <span aria-hidden="true" className="text-destructive ms-1">
                          ⚑
                        </span>
                      )}
                    </td>
                  ))}
                  <td className="px-3 py-2">
                    <Link
                      className="text-primary hover:underline"
                      href={`/my-reports?staff=${encodeURIComponent(r.staff_id)}`}
                    >
                      {t('viewReport')}
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
