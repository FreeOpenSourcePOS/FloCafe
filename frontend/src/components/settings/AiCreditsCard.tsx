'use client';

import { useMemo, useState } from 'react';
import { useLocale, useTranslations } from 'use-intl';
import toast from 'react-hot-toast';
import { Coins } from 'lucide-react';
import api from '@/lib/api';
import { tenantCan } from '@/lib/permissions';
import { useAuthStore } from '@/store/auth';
import {
  formatCredits,
  formatMinorPrice,
  useAiCredits,
  type CreditsReason,
} from '@/lib/ai-credits';
import { Button } from '@/components/ui/button';
import { SettingsSectionCard, SettingsSectionHeader } from './SettingsSectionCard';
import { AiCreditsCharges } from './AiCreditsCharges';

const REASON_KEYS: Record<
  CreditsReason,
  | 'creditsReasonDemo'
  | 'creditsReasonOffline'
  | 'creditsReasonCloudOff'
  | 'creditsReasonDisabled'
  | 'creditsReasonUpdate'
> = {
  demo: 'creditsReasonDemo',
  offline: 'creditsReasonOffline',
  cloud_off: 'creditsReasonCloudOff',
  disabled: 'creditsReasonDisabled',
  update_required: 'creditsReasonUpdate',
};
const GRANT_KEYS = {
  available: 'creditsWelcomeAvailable',
  claimed: 'creditsWelcomeClaimed',
  unavailable: 'creditsWelcomeUnavailable',
  requires_verified_email: 'creditsWelcomeVerify',
} as const;
const INPUT = 'w-full rounded-lg border border-border bg-background p-2 disabled:opacity-60';

function apiErrorMessage(error: unknown): string | undefined {
  const message = (error as { response?: { data?: { error?: unknown; message?: unknown } } })
    ?.response?.data;
  const text = message?.message ?? message?.error;
  return typeof text === 'string' ? text : undefined;
}

export function AiCreditsCard({ isActive }: { isActive: boolean }) {
  const t = useTranslations('ai');
  const tCommon = useTranslations('common');
  const locale = useLocale();
  const canSpend = useAuthStore((s) => tenantCan(s.currentTenant, 'ai.credits.manage'));
  const { overview, loading, reload } = useAiCredits(isActive, { refresh: true });
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [chargesVersion, setChargesVersion] = useState(0);
  const [currency, setCurrency] = useState('');

  const balance = overview?.balance ?? null;
  const packages = useMemo(() => balance?.packages ?? [], [balance]);
  const currencies = useMemo(
    () => [...new Set(packages.flatMap((pkg) => pkg.prices.map((price) => price.currency)))],
    [packages],
  );
  const chosen = currencies.includes(currency) ? currency : (currencies[0] ?? '');
  const reachable = overview?.available === true;
  const canBuy = canSpend && reachable && overview.purchasesAllowed && packages.length > 0;

  const redeem = async () => {
    if (busy || !code.trim()) return;
    setBusy(true);
    try {
      const { data } = await api.post('/ai/credits/redeem', { code: code.trim() });
      toast.success(t('creditsRedeemed', { amount: formatCredits(data.creditedMicro, locale) }));
      setCode('');
      setChargesVersion((value) => value + 1);
      // A redemption may be the first balance this POS has seen, so ask the server for the full one.
      await reload(true);
    } catch (error) {
      toast.error(apiErrorMessage(error) || tCommon('saveFailed'));
    } finally {
      setBusy(false);
    }
  };

  const buy = async (packageId: string) => {
    if (busy || !chosen) return;
    setBusy(true);
    try {
      const { data } = await api.post('/ai/credits/checkout', { packageId, currency: chosen });
      if (typeof data?.checkoutUrl === 'string') {
        window.open(data.checkoutUrl, '_blank', 'noopener,noreferrer');
        toast.success(t('creditsCheckoutOpened'));
      }
    } catch (error) {
      toast.error(apiErrorMessage(error) || tCommon('saveFailed'));
    } finally {
      setBusy(false);
    }
  };

  const grantKey = balance ? GRANT_KEYS[balance.welcomeGrant.state] : null;

  return (
    <SettingsSectionCard
      as="section"
      id="settings-section-ai-credits"
      data-setting-section="ai-credits"
      data-testid="ai-credits"
      className="space-y-4"
    >
      <SettingsSectionHeader
        title={t('creditsTitle')}
        description={t('creditsHint')}
        icon={<Coins className="h-5 w-5 text-brand" />}
        actions={
          reachable || overview?.reason === 'disabled' || overview?.reason === 'update_required' ? (
            <Button
              type="button"
              variant="outline"
              className="min-h-11"
              disabled={loading}
              onClick={() => void reload(true).then(() => setChargesVersion((v) => v + 1))}
            >
              {t('creditsRefresh')}
            </Button>
          ) : undefined
        }
      />

      {overview && !reachable && overview.reason && (
        <p
          role="status"
          data-testid="ai-credits-reason"
          data-reason={overview.reason}
          className="rounded-lg border border-border bg-muted/60 px-3 py-2 text-sm text-muted-foreground"
        >
          {t(REASON_KEYS[overview.reason])}
        </p>
      )}

      {balance ? (
        <div className="grid gap-3 sm:grid-cols-2">
          <div className="rounded-xl border border-border p-3" data-testid="ai-credits-balance">
            <p className="text-xs text-muted-foreground">{t('creditsBalance')}</p>
            <p className="text-lg font-semibold tabular-nums text-foreground">
              {t('creditsAmount', { amount: formatCredits(balance.balanceMicro, locale) })}
            </p>
            <p className="text-xs text-muted-foreground">
              {t('creditsAsOf', { time: new Date(balance.asOf).toLocaleString(locale) })}
            </p>
          </div>
          {grantKey && (
            <div className="rounded-xl border border-border p-3">
              <p className="text-xs text-muted-foreground">{t('creditsWelcome')}</p>
              <p className="text-sm text-foreground" data-testid="ai-credits-grant">
                {t(grantKey)}
              </p>
            </div>
          )}
        </div>
      ) : (
        overview && (
          <p className="text-sm text-muted-foreground" data-testid="ai-credits-no-balance">
            {t('creditsNoBalance')}
          </p>
        )
      )}

      {overview?.refreshError && balance && (
        <p role="status" className="text-xs text-muted-foreground">
          {t('creditsStale')}
        </p>
      )}

      {balance && balance.expiring.length > 0 && (
        <div className="space-y-1" data-testid="ai-credits-expiring">
          <p className="text-sm font-medium text-foreground">{t('creditsExpiring')}</p>
          {balance.expiring.map((item) => (
            <p key={item.expiresAt} className="text-sm text-muted-foreground tabular-nums">
              {t('creditsExpiresOn', {
                amount: formatCredits(item.amountMicro, locale),
                date: new Date(item.expiresAt).toLocaleDateString(locale),
              })}
            </p>
          ))}
        </div>
      )}

      {reachable && !overview.consent.granted && (
        <p role="status" className="text-sm text-muted-foreground">
          {t('creditsConsentNeeded')}
        </p>
      )}

      {canBuy && (
        <div className="space-y-2 border-t border-border pt-4" data-testid="ai-credits-buy">
          <p className="text-sm font-medium text-foreground">{t('creditsBuy')}</p>
          {currencies.length > 1 && (
            <label className="block max-w-48 text-sm">
              <span className="mb-1 block font-medium">{t('creditsCurrency')}</span>
              <select
                className={INPUT}
                value={chosen}
                onChange={(event) => setCurrency(event.target.value)}
              >
                {currencies.map((item) => (
                  <option key={item} value={item}>
                    {item}
                  </option>
                ))}
              </select>
            </label>
          )}
          <div className="flex flex-wrap gap-2">
            {packages.map((pkg) => {
              const price = pkg.prices.find((item) => item.currency === chosen);
              if (!price) return null;
              return (
                <Button
                  key={pkg.id}
                  type="button"
                  variant="outline"
                  className="min-h-11"
                  disabled={busy}
                  onClick={() => void buy(pkg.id)}
                >
                  {t('creditsPackage', {
                    name: pkg.name,
                    credits: formatCredits(pkg.creditsMicro, locale),
                    price: formatMinorPrice(price.amountMinor, chosen, locale),
                  })}
                </Button>
              );
            })}
          </div>
          <p className="text-xs text-muted-foreground">{t('creditsBuyHint')}</p>
        </div>
      )}

      {canSpend && reachable && (
        <div className="space-y-2 border-t border-border pt-4">
          <label className="block max-w-sm text-sm">
            <span className="mb-1 block font-medium">{t('creditsRedeem')}</span>
            <input
              className={INPUT}
              value={code}
              maxLength={64}
              disabled={busy}
              autoComplete="off"
              onChange={(event) => setCode(event.target.value)}
            />
          </label>
          <Button
            type="button"
            variant="outline"
            className="min-h-11"
            disabled={busy || !code.trim()}
            onClick={() => void redeem()}
          >
            {t('creditsRedeemAction')}
          </Button>
        </div>
      )}

      <AiCreditsCharges enabled={reachable} version={chargesVersion} />
    </SettingsSectionCard>
  );
}
