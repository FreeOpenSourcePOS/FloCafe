'use client';

import { useCallback, useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { Bike } from 'lucide-react';
import { useTranslations } from 'use-intl';
import { Button } from '@/components/ui/button';
import { useFormatCurrency } from '@/hooks/useFormatCurrency';
import api from '@/lib/api';
import { DELIVERY_STATUS_KEYS, type DeliveryJob } from '@/lib/partners';

interface Quote {
  provider: string;
  fee_minor: number;
  eta_minutes: number;
}

/** Dispatch action on a delivery order: compare partner quotes, send a rider, follow its status. */
export default function PartnerDispatchButton({ orderId }: { orderId: number }) {
  const t = useTranslations('partners');
  const formatCurrency = useFormatCurrency();
  const [open, setOpen] = useState(false);
  const [quotes, setQuotes] = useState<Quote[] | null>(null);
  const [jobs, setJobs] = useState<DeliveryJob[]>([]);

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
      const { data } = await api.get(`/partners/orders/${orderId}/quotes`);
      setQuotes(data.quotes);
    } catch {
      toast.error(t('failed'));
    }
  };

  const send = async (provider: string) => {
    try {
      await api.post(`/partners/orders/${orderId}/dispatch`, { provider });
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
  return (
    <span className="inline-flex flex-wrap items-center gap-2" data-testid="partner-dispatch">
      {latest && (
        <span className="rounded-md bg-muted px-2 py-0.5 text-xs" dir="auto">
          {latest.provider} · {t(DELIVERY_STATUS_KEYS[latest.status] as 'statusAssigned')}
          {latest.rider_name ? ` · ${t('rider', { name: latest.rider_name })}` : ''}
        </span>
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
            if (!open) void getQuotes();
          }}
        >
          <Bike size={14} /> {t('dispatchTitle')}
        </Button>
      )}
      {open && quotes && (
        <ul className="w-full space-y-1 rounded-lg border border-border bg-card p-2">
          {quotes.length === 0 && <li className="text-muted-foreground">{t('noPartner')}</li>}
          {quotes.map((quote) => (
            <li key={quote.provider} className="flex items-center justify-between gap-2">
              <span dir="auto">
                {quote.provider} · {formatCurrency(quote.fee_minor / 100)} ·{' '}
                {t('minutes', { minutes: quote.eta_minutes })}
              </span>
              <Button size="sm" onClick={() => send(quote.provider)}>
                {t('sendRider')}
              </Button>
            </li>
          ))}
        </ul>
      )}
    </span>
  );
}
