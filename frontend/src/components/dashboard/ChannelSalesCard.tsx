'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'use-intl';
import api from '@/lib/api';
import { useFormatCurrency } from '@/hooks/useFormatCurrency';
import { getCurrencyMinorUnitFactor } from '@/lib/countries';
import { useAuthStore } from '@/store/auth';
import { ChannelMoneyList, type ChannelMoneyRow } from './CashReportExtras';

/** Sales, commission, delivery cost and net by channel and partner for the report range. */
export function ChannelSalesCard({ startDate, endDate }: { startDate: string; endDate: string }) {
  const t = useTranslations('dashboard');
  const formatCurrency = useFormatCurrency();
  const currency = useAuthStore((s) => s.currentTenant?.currency ?? '');
  const [rows, setRows] = useState<ChannelMoneyRow[]>([]);

  useEffect(() => {
    let alive = true;
    api
      .get('/reports/partners', { params: { from: startDate, to: endDate } })
      .then(({ data }) => alive && setRows(data.channels ?? []))
      .catch(() => alive && setRows([]));
    return () => {
      alive = false;
    };
  }, [startDate, endDate]);

  if (rows.length === 0) return null;
  const factor = getCurrencyMinorUnitFactor(currency);
  return (
    <section
      className="mt-5 rounded-xl border border-border bg-card p-4"
      data-testid="channel-sales-card"
    >
      <h2 className="mb-3 text-sm font-semibold text-foreground">{t('reportChannelSales')}</h2>
      <ChannelMoneyList rows={rows} fmtCents={(minor) => formatCurrency(minor / factor)} />
    </section>
  );
}
