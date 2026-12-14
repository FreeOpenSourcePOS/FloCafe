'use client';

import { useCallback, useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import type { AiConfirmationView } from '@shared/ai-confirmations';
import api from '@/lib/api';
import { downloadInvoiceExport, invoiceExportRange } from './invoice-download';
import { apiErrorMessage } from './panel-helpers';

const KEEP = 8;

type ErrorBody = { code?: string; error?: string };

/** Confirmation cards of the open conversation, with confirm and cancel. */
export function useAiConfirmations() {
  const t = useTranslations('ai');
  const [items, setItems] = useState<AiConfirmationView[]>([]);
  const [busyId, setBusyId] = useState<string | null>(null);

  const upsert = useCallback((views: readonly AiConfirmationView[]) => {
    if (views.length === 0) return;
    setItems((list) => {
      const byId = new Map(list.map((item) => [item.id, item]));
      for (const view of views) byId.set(view.id, view);
      return [...byId.values()]
        .sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0))
        .slice(0, KEEP);
    });
  }, []);

  /** Reload the cards of a conversation; a new conversation has none yet. */
  const refresh = useCallback(async (conversationId: string | null) => {
    if (!conversationId) {
      setItems([]);
      return;
    }
    try {
      const { data } = await api.get('/ai/confirmations', { params: { conversationId } });
      setItems(
        Array.isArray(data?.confirmations)
          ? (data.confirmations as AiConfirmationView[]).slice(0, KEEP)
          : [],
      );
    } catch {
      /* a background refresh failing leaves the cards as they are */
    }
  }, []);

  const act = useCallback(
    async (id: string, action: 'confirm' | 'cancel') => {
      if (busyId) return;
      setBusyId(id);
      try {
        const { data } = await api.post(`/ai/confirmations/${encodeURIComponent(id)}/${action}`);
        const view = data.confirmation as AiConfirmationView;
        upsert([view]);
        // The confirmed invoice export saves straight away; the card keeps a button if that fails.
        const range = action === 'confirm' ? invoiceExportRange(view) : null;
        if (range) downloadInvoiceExport(range).catch(() => undefined);
      } catch (error: unknown) {
        const body = (error as { response?: { data?: ErrorBody } }).response?.data;
        toast.error(
          body?.code === 'stale'
            ? t('confirmErrorStale')
            : (apiErrorMessage(error) ?? t('confirmErrorGeneric')),
        );
        // The server may have closed the card (stale, disabled, expired): show its real state.
        const conversation = items.find((item) => item.id === id)?.conversationId ?? null;
        await refresh(conversation);
      } finally {
        setBusyId(null);
      }
    },
    [busyId, items, refresh, t, upsert],
  );

  return {
    items,
    busyId,
    upsert,
    refresh,
    confirm: (id: string) => act(id, 'confirm'),
    cancel: (id: string) => act(id, 'cancel'),
  };
}
