'use client';

import { useTranslations } from 'use-intl';
import { useFormatCurrency } from '@/hooks/useFormatCurrency';

/** The tax breakdown shown beside the payment form. */
export function CheckoutTaxPanel({
  amount,
  components,
}: {
  amount: number;
  components: { title: string; rate?: number | null; amount: number }[];
}) {
  const t = useTranslations('pos');
  const money = useFormatCurrency();
  return (
    <div className="space-y-2.5">
      <div className="flex items-center justify-between gap-2 text-xs font-semibold text-foreground">
        <span>{t('tax')}</span>
        <span className="tabular-nums">{money(amount)}</span>
      </div>
      {components.length > 0 && (
        <div className="space-y-1.5 border-t border-border pt-2 text-xs tabular-nums dark:border-white/10">
          {components.map((component, idx) => (
            <div key={`${component.title}-${idx}`} className="flex justify-between gap-2">
              <span className="text-muted-foreground">
                {component.title} ({component.rate ?? 0}%)
              </span>
              <span className="font-medium text-foreground">{money(component.amount)}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
