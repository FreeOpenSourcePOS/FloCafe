'use client';

import axios from 'axios';
import { useCallback, useEffect, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import type { ChannelOrder } from '@shared/channel-orders';
import type { TableAssist } from '@shared/table-qr';
import { PartnerOfflineNotice } from '@/components/orders/PartnerOfflineNotice';
import { ChannelOrderCard } from '@/components/channel-orders/ChannelOrderCard';
import { errorMessage } from '@/components/settings/integrations/shared';
import { Toggle } from '@/components/settings/Toggle';
import { Button } from '@/components/ui/button';
import api from '@/lib/api';
import { useChannelOrderStore } from '@/store/channel-orders';

const POLL_MS = 5_000;
const POLL_TIMEOUT_MS = 15_000;

export default function ChannelOrdersPage() {
  const t = useTranslations('channelOrders');
  const [tab, setTab] = useState<'pending_review' | 'recent'>('pending_review');
  const [orders, setOrders] = useState<ChannelOrder[] | null>(null);
  const [assists, setAssists] = useState<TableAssist[]>([]);
  const tAssist = useTranslations('tableQr');
  const summary = useChannelOrderStore((s) => s.summary);
  const refreshSummary = useChannelOrderStore((s) => s.refresh);

  const requestSeqRef = useRef(0);
  const abortRef = useRef<AbortController | null>(null);
  const inFlightRef = useRef(false);

  const load = useCallback(
    (options?: { skipIfInFlight?: boolean }) => {
      if (options?.skipIfInFlight && inFlightRef.current) return Promise.resolve();
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      inFlightRef.current = true;
      const seq = (requestSeqRef.current += 1);
      return Promise.all([
        api.get('/channel-orders', {
          params: { status: tab },
          signal: controller.signal,
          timeout: POLL_TIMEOUT_MS,
        }),
        api.get('/channel-orders/assists', {
          signal: controller.signal,
          timeout: POLL_TIMEOUT_MS,
        }),
        refreshSummary({ force: !options?.skipIfInFlight }),
      ])
        .then(([{ data }, { data: help }]) => {
          if (controller.signal.aborted || seq !== requestSeqRef.current) return;
          setOrders(data.orders);
          setAssists(help.assists as TableAssist[]);
        })
        .catch((error) => {
          if (controller.signal.aborted || seq !== requestSeqRef.current || axios.isCancel(error)) {
            return;
          }
          toast.error(errorMessage(error, t('failed')));
        })
        .finally(() => {
          if (seq === requestSeqRef.current) inFlightRef.current = false;
        });
    },
    [tab, refreshSummary, t],
  );

  useEffect(() => {
    void load();
    const timer = window.setInterval(() => void load({ skipIfInFlight: true }), POLL_MS);
    return () => {
      window.clearInterval(timer);
      abortRef.current?.abort();
      inFlightRef.current = false;
      requestSeqRef.current += 1;
    };
  }, [load]);

  const pause = async (paused: boolean) => {
    try {
      await api.put('/channel-orders/pause', { paused });
    } catch (error) {
      toast.error(errorMessage(error, t('failed')));
    }
    await refreshSummary({ force: true });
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
          <label data-tour="channel-orders-pause" className="flex items-center gap-2 text-sm">
            <Toggle
              value={summary?.paused ?? false}
              label={t('pause')}
              onChange={(paused) => void pause(paused)}
            />
            {t('pause')}
          </label>
        </div>
      </header>
      <PartnerOfflineNotice />
      {summary?.paused && (
        <p role="status" className="rounded-lg border border-amber-500 bg-amber-500/10 p-3 text-sm">
          {t('pausedNotice')}
        </p>
      )}
      {(summary?.payments_attention ?? 0) > 0 && (
        <p
          role="alert"
          className="rounded-lg border border-destructive bg-destructive/10 p-3 text-sm font-semibold"
        >
          {t('paymentAttention')}
        </p>
      )}
      {assists.length > 0 && (
        <section aria-label={tAssist('assistsTitle')} className="space-y-2">
          {assists.map((assist) => (
            <div
              key={assist.id}
              role="status"
              className="flex items-center justify-between gap-3 rounded-lg border border-amber-500 bg-amber-500/10 p-3 text-sm"
            >
              <span>
                {tAssist(assist.kind === 'call_waiter' ? 'assistWaiter' : 'assistBill', {
                  table: assist.table_label ?? '',
                })}
              </span>
              <Button
                size="sm"
                variant="outline"
                onClick={() =>
                  void api
                    .post(`/channel-orders/assists/${assist.id}/resolve`)
                    .then(() => load())
                    .catch((error) => {
                      toast.error(errorMessage(error, t('failed')));
                    })
                }
              >
                {tAssist('assistDone')}
              </Button>
            </div>
          ))}
        </section>
      )}
      <div role="tablist" data-tour="channel-orders-tabs" className="flex gap-2">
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
