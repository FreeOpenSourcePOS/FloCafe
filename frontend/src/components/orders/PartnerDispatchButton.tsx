'use client';

import { useCallback, useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { Bike, ExternalLink } from 'lucide-react';
import { useTranslations } from 'use-intl';
import { Button } from '@/components/ui/button';
import { useCurrencyUnitAdapter } from '@/hooks/useCurrencyUnitAdapter';
import { useFormatCurrency } from '@/hooks/useFormatCurrency';
import { safeHttpUrl } from '@/lib/ai-markdown';
import api from '@/lib/api';
import { getCurrencyMinorUnitFactor } from '@/lib/countries';
import { displayAmountToCents } from '@/lib/money';
import { DELIVERY_STATUS_KEYS, type DeliveryJob, type DispatchSettings } from '@/lib/partners';
import { useAuthStore } from '@/store/auth';

interface Quote {
  provider: string;
  fee_minor: number;
  eta_minutes: number;
}

/** Dispatch action on a delivery order: compare partner quotes, send a rider, follow its status. */
export default function PartnerDispatchButton({
  orderId,
  deliveryCharge,
}: {
  orderId: number;
  deliveryCharge: number;
}) {
  const t = useTranslations('partners');
  const formatCurrency = useFormatCurrency();
  const unitAdapter = useCurrencyUnitAdapter();
  const factor = getCurrencyMinorUnitFactor(useAuthStore((s) => s.currentTenant?.currency ?? ''));
  const [open, setOpen] = useState(false);
  const [quotes, setQuotes] = useState<Quote[] | null>(null);
  const [jobs, setJobs] = useState<DeliveryJob[]>([]);
  const [preferred, setPreferred] = useState<DispatchSettings | null>(null);
  const [fee, setFee] = useState('');

  const [tick, setTick] = useState(0);
  const loadJobs = useCallback(async () => setTick((n) => n + 1), []);

  useEffect(() => {
    let alive = true;
    api
      .get(`/partners/orders/${orderId}/deliveries`)
      .then(({ data }) => alive && setJobs(data.deliveries))
      .catch(() => alive && setJobs([]));
    return () => {
      alive = false;
    };
  }, [orderId, tick]);

  const getQuotes = async () => {
    try {
      const [{ data }, settings] = await Promise.all([
        api.get(`/partners/orders/${orderId}/quotes`),
        api
          .get('/partners/dispatch-settings')
          .then((res) => res.data.settings as DispatchSettings)
          .catch(() => null),
      ]);
      setPreferred(settings);
      setQuotes(data.quotes);
    } catch {
      toast.error(t('failed'));
    }
  };

  const send = async (provider: string) => {
    const feeMinor = displayAmountToCents(fee || '0', unitAdapter, factor);
    if (feeMinor === null || !Number.isSafeInteger(feeMinor)) {
      toast.error(t('failed'));
      return;
    }
    try {
      await api.post(`/partners/orders/${orderId}/dispatch`, {
        provider,
        customer_fee_minor: feeMinor,
      });
      setOpen(false);
      setQuotes(null);
      await loadJobs();
    } catch {
      toast.error(t('failed'));
    }
  };

  const cancel = async (job: DeliveryJob) => {
    try {
      await api.post(`/partners/deliveries/${job.id}/cancel`);
      await loadJobs();
    } catch {
      toast.error(t('failed'));
    }
  };

  const active = jobs.find((job) => !['delivered', 'cancelled', 'failed'].includes(job.status));
  const latest = active ?? jobs[0];
  const trackingUrl = latest?.tracking_url ? safeHttpUrl(latest.tracking_url) : null;
  return (
    <span className="inline-flex flex-wrap items-center gap-2" data-testid="partner-dispatch">
      {latest && (
        <span className="rounded-md bg-muted px-2 py-0.5 text-xs" dir="auto">
          {latest.provider} · {t(DELIVERY_STATUS_KEYS[latest.status] as 'statusAssigned')}
          {latest.rider_name ? ` · ${t('rider', { name: latest.rider_name })}` : ''}
        </span>
      )}
      {latest?.status === 'failed' && latest.failure_reason?.startsWith('Unconfirmed') && (
        <span role="alert" className="w-full text-xs font-medium text-destructive">
          {t('checkBeforeRetry')}
        </span>
      )}
      {trackingUrl && (
        <a
          href={trackingUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex min-h-11 items-center gap-1 text-xs font-medium text-brand underline"
        >
          <ExternalLink size={14} aria-hidden /> {t('trackRider')}
        </a>
      )}
      {active ? (
        <Button size="sm" variant="outline" onClick={() => cancel(active)}>
          {t('cancelRider')}
        </Button>
      ) : (
        <Button
          size="sm"
          variant="outline"
          onClick={() => {
            setOpen(!open);
            if (!open) {
              setFee(String(unitAdapter.toDisplay(Number(deliveryCharge) || 0)));
              void getQuotes();
            }
          }}
        >
          <Bike size={14} /> {t('dispatchTitle')}
        </Button>
      )}
      {open && quotes && (
        <div className="w-full space-y-1 rounded-lg border border-border bg-card p-2">
          {quotes.length > 0 && (
            <>
              <label className="flex flex-wrap items-center gap-2">
                <span className="text-xs font-medium">{t('customerFee')}</span>
                <input
                  type="number"
                  inputMode="decimal"
                  min="0"
                  step={unitAdapter.toDisplay(1 / factor)}
                  className="min-h-11 w-28 rounded-lg border border-border bg-background px-3 text-sm tabular-nums text-foreground"
                  value={fee}
                  onChange={(e) => setFee(e.target.value)}
                />
              </label>
              <p className="text-xs text-muted-foreground">{t('customerFeeHelp')}</p>
            </>
          )}
          <ul className="space-y-1">
            {quotes.length === 0 && <li className="text-muted-foreground">{t('noPartner')}</li>}
            {[...quotes]
              .sort(
                (a, b) =>
                  Number(b.provider === preferred?.default_provider) -
                  Number(a.provider === preferred?.default_provider),
              )
              .map((quote) => (
                <li key={quote.provider} className="flex items-center justify-between gap-2">
                  <span dir="auto">
                    {quote.provider} · {formatCurrency(quote.fee_minor / factor)} ·{' '}
                    {t('minutes', { minutes: quote.eta_minutes })}
                    {quote.provider === preferred?.default_provider && ` · ${t('defaultBadge')}`}
                    {quote.provider === preferred?.fallback_provider && ` · ${t('fallbackBadge')}`}
                  </span>
                  <Button size="sm" onClick={() => send(quote.provider)}>
                    {t('sendRider')}
                  </Button>
                </li>
              ))}
          </ul>
        </div>
      )}
    </span>
  );
}
