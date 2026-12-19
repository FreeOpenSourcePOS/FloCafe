'use client';

import { useTranslations } from 'use-intl';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { useFormatCurrency } from '@/hooks/useFormatCurrency';
import { useFormatDate } from '@/hooks/useFormatDate';
import type { MyReportShift } from '@/lib/my-reports';

interface Props {
  shifts: MyReportShift[];
  minorFactor: number;
  onPrintX: (shift: MyReportShift) => void;
  onExport: (shift: MyReportShift, format: 'csv' | 'xlsx') => void;
  onReprintZ: (shift: MyReportShift) => void;
}

/** The staff member's shifts with their Z results; X print/export and Z reprint stay per shift. */
export function MyShiftsList({ shifts, minorFactor, onPrintX, onExport, onReprintZ }: Props) {
  const t = useTranslations('myReports');
  const tDashboard = useTranslations('dashboard');
  const tCommon = useTranslations('common');
  const tVariance = useTranslations('cashVariance');
  const fmt = useFormatCurrency();
  const { formatDateTime, formatTime } = useFormatDate();
  const money = (cents: number | null) => (cents === null ? '—' : fmt(cents / minorFactor));

  if (shifts.length === 0) {
    return <p className="text-muted-foreground text-sm">{t('noShifts')}</p>;
  }
  return (
    <ul className="space-y-3" data-testid="my-report-shifts">
      {shifts.map((shift) => (
        <Card key={shift.id} className="gap-3 px-4 py-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <div className="text-sm font-semibold">
                {t('shiftLabel', { id: shift.id })}
                {shift.z_number !== null && (
                  <span className="text-muted-foreground ms-2 tabular-nums">Z{shift.z_number}</span>
                )}
              </div>
              <div className="text-muted-foreground text-xs">
                {formatDateTime(shift.opened_at)}
                {shift.closed_at ? ` → ${formatTime(shift.closed_at)}` : ` · ${t('statusOpen')}`}
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <Button size="sm" variant="outline" onClick={() => onPrintX(shift)}>
                {tDashboard('printXReport')}
              </Button>
              <Button size="sm" variant="outline" onClick={() => onExport(shift, 'csv')}>
                {tDashboard('exportCsv')}
              </Button>
              <Button size="sm" variant="outline" onClick={() => onExport(shift, 'xlsx')}>
                {tDashboard('exportXlsx')}
              </Button>
              {shift.closure_id !== null && (
                <Button size="sm" variant="outline" onClick={() => onReprintZ(shift)}>
                  {tCommon('reprint')} Z
                </Button>
              )}
            </div>
          </div>
          {shift.expected_cash_cents !== null && (
            <dl className="grid grid-cols-3 gap-2 text-sm">
              <div>
                <dt className="text-muted-foreground text-xs">{tDashboard('expectedCash')}</dt>
                <dd className="tabular-nums">{money(shift.expected_cash_cents)}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground text-xs">{tDashboard('countedCash')}</dt>
                <dd className="tabular-nums">{money(shift.counted_cash_cents)}</dd>
              </div>
              <div>
                <dt className="text-muted-foreground text-xs">{tDashboard('variance')}</dt>
                <dd
                  className={
                    shift.variance_cents ? 'text-destructive tabular-nums' : 'tabular-nums'
                  }
                >
                  {money(shift.variance_cents)}
                  {shift.system_closed ? (
                    <span className="text-muted-foreground ms-2 text-xs">
                      {tVariance('systemClosed')}
                    </span>
                  ) : shift.variance_flag ? (
                    <span className="text-destructive ms-2 text-xs">
                      {tVariance(shift.variance_flag === 'over' ? 'flagOver' : 'flagShort')}
                    </span>
                  ) : null}
                </dd>
              </div>
            </dl>
          )}
        </Card>
      ))}
    </ul>
  );
}
