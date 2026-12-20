'use client';

import { useTranslations } from 'use-intl';
import { Card } from '@/components/ui/card';
import { useFormatCurrency } from '@/hooks/useFormatCurrency';
import type { MyReportSummary } from '@/lib/my-reports';

function Kpi({ label, value }: { label: string; value: string }) {
  return (
    <Card className="gap-1 px-4 py-4">
      <div className="text-muted-foreground text-xs font-medium">{label}</div>
      <div className="text-xl font-semibold tabular-nums">{value}</div>
    </Card>
  );
}

/** KPI cards and the payment-method split for one staff member's collected sales. */
export function MyReportKpis({ summary }: { summary: MyReportSummary }) {
  const t = useTranslations('myReports');
  const tDashboard = useTranslations('dashboard');
  const fmt = useFormatCurrency();
  const money = (cents: number) => fmt(cents / summary.minor_factor);

  return (
    <div className="space-y-4" data-testid="my-report-kpis">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Kpi label={t('collected')} value={money(summary.collected_cents)} />
        <Kpi label={tDashboard('refunds')} value={money(summary.refunded_cents)} />
        <Kpi label={tDashboard('netCollections')} value={money(summary.net_cents)} />
        <Kpi label={tDashboard('billsCount')} value={String(summary.bill_count)} />
        <Kpi label={t('ordersTaken')} value={String(summary.orders_taken)} />
        <Kpi label={t('avgTicket')} value={money(summary.avg_ticket_cents)} />
        <Kpi label={t('discountsApplied')} value={String(summary.discounts_applied)} />
        <Kpi label={tDashboard('reportCancellations')} value={String(summary.cancellations)} />
      </div>
      <Card className="gap-2 px-4 py-4">
        <div className="text-sm font-semibold">{tDashboard('paymentMethods')}</div>
        <ul className="divide-border divide-y text-sm">
          {summary.payment_methods.map((m) => (
            <li key={m.method} className="flex justify-between py-2">
              <span>{m.method}</span>
              <span className="tabular-nums">{money(m.total_cents)}</span>
            </li>
          ))}
        </ul>
      </Card>
      {summary.estimated && (
        <p className="text-muted-foreground text-xs" data-testid="my-report-estimated">
          {t('estimatedNote')}
        </p>
      )}
    </div>
  );
}
