'use client';

import { useTranslations } from 'use-intl';
import { useFormatCurrency } from '@/hooks/useFormatCurrency';
import { UNCATEGORIZED_ID, type ItemSalesRow, type ItemSalesTotals } from './item-sales';

/** Ranked staff or category rows; each row drills down into its products. */
export function ItemSalesGroupList({
  rows,
  totals,
  onSelect,
}: {
  rows: ItemSalesRow[];
  totals: ItemSalesTotals;
  onSelect: (id: string) => void;
}) {
  const t = useTranslations('dashboard');
  const tCommon = useTranslations('common');
  const fmt = useFormatCurrency();

  const content = (name: string, line: ItemSalesTotals) => (
    <>
      <span className="min-w-0">
        <span className="block text-sm font-medium text-foreground">{name}</span>
        <span className="block text-xs text-muted-foreground">
          {t('productSoldOrders', { quantity: line.total_quantity, orders: line.order_count })}
        </span>
      </span>
      <span className="shrink-0 text-sm font-semibold tabular-nums text-foreground">
        {line.total_revenue === null ? '—' : fmt(line.total_revenue)}
      </span>
    </>
  );

  return (
    <div className="divide-y divide-border">
      {rows.map((row) => (
        <button
          key={row.id}
          type="button"
          // The category filter matches real categories only, so this row has nothing to open.
          disabled={row.id === UNCATEGORIZED_ID}
          onClick={() => onSelect(row.id)}
          data-testid="item-sales-row"
          className="flex min-h-11 w-full items-center justify-between gap-3 px-5 py-3 text-start enabled:hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset focus-visible:outline-none"
        >
          {content(row.name, row)}
        </button>
      ))}
      <div
        data-testid="item-sales-totals"
        className="flex items-center justify-between gap-3 bg-muted/40 px-5 py-3"
      >
        {content(tCommon('total'), totals)}
      </div>
    </div>
  );
}
