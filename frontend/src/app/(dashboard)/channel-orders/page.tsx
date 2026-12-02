'use client';

import { useCallback, useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import type { ChannelOrder } from '@shared/channel-orders';
import { ChannelOrderCard } from '@/components/channel-orders/ChannelOrderCard';
import { errorMessage } from '@/components/settings/integrations/shared';
import { Toggle } from '@/components/settings/Toggle';
import { Button } from '@/components/ui/button';
import api from '@/lib/api';
import { useChannelOrderStore } from '@/store/channel-orders';

const POLL_MS = 5_000;

export default function ChannelOrdersPage() {
  const t = useTranslations('channelOrders');
  const [tab, setTab] = useState<'pending_review' | 'recent'>('pending_review');
  const [orders, setOrders] = useState<ChannelOrder[] | null>(null);
  const summary = useChannelOrderStore((s) => s.summary);
  const refreshSummary = useChannelOrderStore((s) => s.refresh);

  const load = useCallback(
    () =>
      Promise.all([api.get('/channel-orders', { params: { status: tab } }), refreshSummary()])
        .then(([{ data }]) => setOrders(data.orders))
        .catch((error) => {
          toast.error(errorMessage(error, t('failed')));
        }),
    [tab, refreshSummary, t],
  );

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load(), POLL_MS);
    return () => window.clearInterval(timer);
  }, [load]);

  const pause = async (paused: boolean) => {
    try {
      await api.put('/channel-orders/pause', { paused });
    } catch (error) {
      toast.error(errorMessage(error, t('failed')));
    }
    await refreshSummary();
  };

  const simulate = async () => {
    try {
      await api.post('/channel-orders/simulate', { order_type: 'dine_in' });
      toast.success(t('simulated'));
      await load();
    } catch (error) {
      toast.error(errorMessage(error, t('failed')));
    }
  };

  return (
    <main className="mx-auto w-full max-w-3xl space-y-4 p-4">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-xl font-semibold text-foreground">{t('title')}</h1>
        <div className="flex items-center gap-3">
          {summary?.simulate_available && (
            <Button variant="outline" size="sm" onClick={() => void simulate()}>
              {t('simulate')}
            </Button>
          )}
          <label className="flex items-center gap-2 text-sm">
            <Toggle
              value={summary?.paused ?? false}
              label={t('pause')}
              onChange={(paused) => void pause(paused)}
            />
            {t('pause')}
          </label>
        </div>
      </header>
      {summary?.paused && (
        <p role="status" className="rounded-lg border border-amber-500 bg-amber-500/10 p-3 text-sm">
          {t('pausedNotice')}
        </p>
      )}
      <div role="tablist" className="flex gap-2">
        {(['pending_review', 'recent'] as const).map((value) => (
          <Button
            key={value}
            role="tab"
            aria-selected={tab === value}
            variant={tab === value ? 'default' : 'outline'}
            size="sm"
            onClick={() => {
              setOrders(null);
              setTab(value);
            }}
          >
            {t(value === 'pending_review' ? 'tabPending' : 'tabRecent')}
            {value === 'pending_review' &&
              summary &&
              summary.pending > 0 &&
              ` (${summary.pending})`}
          </Button>
        ))}
      </div>
      {orders?.length === 0 && (
        <p className="text-sm text-muted-foreground">
          {t(tab === 'pending_review' ? 'empty' : 'emptyRecent')}
        </p>
      )}
      {orders?.map((order) => (
        <ChannelOrderCard key={order.id} order={order} onChange={load} />
      ))}
    </main>
  );
}
