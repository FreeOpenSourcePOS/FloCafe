'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'use-intl';
import api from '@/lib/api';
import { useFormatCurrency } from '@/hooks/useFormatCurrency';

interface Row {
  type: string;
  orders: number;
  total: number;
}

const LABEL_KEYS: Record<string, string> = {
  dine_in: 'orderTypeDineIn',
  takeaway: 'orderTypeTakeaway',
  delivery: 'orderTypeDelivery',
  online: 'orderTypeOnline',
  drive_through: 'orderTypeDriveThrough',
};

/** Orders and sales per order type (dine-in, takeaway, drive-through, ...) for the report range. */
export function OrderTypesCard({ startDate, endDate }: { startDate: string; endDate: string }) {
  const t = useTranslations('pos');
  const formatCurrency = useFormatCurrency();
  const [rows, setRows] = useState<Row[]>([]);

  useEffect(() => {
    let alive = true;
    api
      .get('/reports/order-types', { params: { from: startDate, to: endDate } })
      .then(({ data }) => alive && setRows(data.orderTypes ?? []))
      .catch(() => alive && setRows([]));
    return () => {
      alive = false;
    };
  }, [startDate, endDate]);

  if (rows.length === 0) return null;
  return (
    <section className="rounded-xl border border-border bg-card p-4" data-testid="order-types-card">
      <h2 className="mb-3 text-sm font-semibold text-foreground">{t('orderTypesTitle')}</h2>
      <ul className="divide-y divide-border text-sm">
        {rows.map((row) => (
          <li key={row.type} className="flex items-center justify-between py-1.5">
            <span>
              {LABEL_KEYS[row.type] ? t(LABEL_KEYS[row.type] as 'orderTypeDineIn') : row.type}
            </span>
            <span className="tabular-nums text-muted-foreground">
              {row.orders} · {formatCurrency(row.total)}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
