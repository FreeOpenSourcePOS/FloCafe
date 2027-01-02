'use client';

import { useTranslations } from 'use-intl';
import { useFormatCurrency } from '@/hooks/useFormatCurrency';

export interface TopProduct {
  product_id: number | string;
  product_name: string;
  total_quantity: number;
  /** Null when the viewer may not see money for this filter. */
  total_revenue: number | null;
  order_count: number;
  net_revenue?: number;
  known_cost_revenue?: number;
  known_cost_quantity?: number;
  unknown_cost_quantity?: number;
  cost_status?: 'known' | 'partial' | 'unknown';
  ingredient_cost?: number | null;
  profit?: number | null;
  margin_percent?: number | null;
}

/** One product line of the dashboard Top Products card and the full product sales page. */
export function TopProductRow({
  product,
  canViewFinancials,
}: {
  product: TopProduct;
  canViewFinancials: boolean;
}) {
  const t = useTranslations('dashboard');
  const fmt = useFormatCurrency();
  return (
    <div className="flex items-center justify-between gap-3 px-5 py-3">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-medium text-foreground">{product.product_name}</span>
          {canViewFinancials && product.cost_status === 'partial' && (
            <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-800 dark:bg-amber-950/60 dark:text-amber-300">
              {t('partialCost')}
            </span>
          )}
        </div>
        <p className="text-xs text-muted-foreground">
          {t('productSoldOrders', {
            quantity: product.total_quantity,
            orders: product.order_count,
          })}
        </p>
      </div>
      <div className="shrink-0 text-end">
        <span className="text-sm font-semibold tabular-nums text-foreground">
          {product.total_revenue === null ? '—' : fmt(Number(product.total_revenue))}
        </span>
        {canViewFinancials && product.cost_status && (
          <div className="text-xs text-muted-foreground">
            {product.cost_status === 'unknown' ||
            product.ingredient_cost === null ||
            product.ingredient_cost === undefined ? (
              <span>{t('costUnknown')}</span>
            ) : (
              <span>
                {t('ingredientCostLabel', { amount: fmt(Number(product.ingredient_cost)) })}
                {product.profit !== null && product.profit !== undefined && (
                  <>
                    {' · '}
                    {t('profitMarginLabel', {
                      profit: fmt(Number(product.profit)),
                      margin:
                        product.margin_percent !== null && product.margin_percent !== undefined
                          ? `${product.margin_percent}%`
                          : '—',
                    })}
                  </>
                )}
              </span>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
