'use client';

import { useEffect, useState } from 'react';
import { useLocale, useTranslations } from 'use-intl';
import api from '@/lib/api';
import { formatCredits, type CreditsChargeLine } from '@/lib/ai-credits';

const TYPE_KEYS = {
  grant: 'creditsTypeGrant',
  purchase: 'creditsTypePurchase',
  promo: 'creditsTypePromo',
  refund: 'creditsTypeRefund',
  adjustment: 'creditsTypeAdjustment',
  expiry: 'creditsTypeExpiry',
  settle: 'creditsTypeUsage',
} as const;

type Props = { enabled: boolean; version: number };

/** The last few ledger lines. A failing gateway leaves the list empty rather than showing errors. */
export function AiCreditsCharges({ enabled, version }: Props) {
  const t = useTranslations('ai');
  const locale = useLocale();
  const [lines, setLines] = useState<CreditsChargeLine[]>([]);

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    api
      .get('/ai/credits/charges', { params: { limit: 10 } })
      .then(({ data }) => {
        if (cancelled) return;
        const all: CreditsChargeLine[] = Array.isArray(data?.lines) ? data.lines : [];
        setLines(all.filter((line) => line.type in TYPE_KEYS));
      })
      .catch(() => {
        if (!cancelled) setLines([]);
      });
    return () => {
      cancelled = true;
    };
  }, [enabled, version]);

  return (
    <div className="space-y-2 border-t border-border pt-4">
      <p className="text-sm font-medium text-foreground">{t('creditsCharges')}</p>
      {lines.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('creditsChargesNone')}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm" data-testid="ai-credits-charges">
            <thead>
              <tr className="border-b border-border text-xs text-muted-foreground">
                <th className="py-2 pe-3 text-start font-medium">{t('usageWhen')}</th>
                <th className="px-3 text-start font-medium">{t('creditsActivity')}</th>
                <th className="px-3 text-end font-medium">{t('creditsChange')}</th>
                <th className="ps-3 text-end font-medium">{t('creditsBalanceAfter')}</th>
              </tr>
            </thead>
            <tbody>
              {lines.map((line) => (
                <tr key={line.id} className="border-b border-border/60">
                  <td className="py-2 pe-3 tabular-nums">
                    {new Date(line.createdAt).toLocaleString(locale)}
                  </td>
                  <td className="px-3" dir="auto">
                    {t(TYPE_KEYS[line.type as keyof typeof TYPE_KEYS])}
                    {line.model ? ` · ${line.model}` : ''}
                  </td>
                  <td className="px-3 text-end tabular-nums">
                    {line.amountMicro > 0 ? '+' : ''}
                    {formatCredits(line.amountMicro, locale)}
                  </td>
                  <td className="ps-3 text-end tabular-nums">
                    {formatCredits(line.balanceAfterMicro, locale)}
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
