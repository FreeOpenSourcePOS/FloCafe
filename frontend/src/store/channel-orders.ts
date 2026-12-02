import { create } from 'zustand';
import type { ChannelOrderSummary } from '@shared/channel-orders';
import api from '@/lib/api';
import { onSessionBoundary } from './session-events';

type ChannelOrderState = {
  summary: ChannelOrderSummary | null;
  refresh: (options?: { force?: boolean }) => Promise<void>;
  clear: () => void;
};

const SUMMARY_TIMEOUT_MS = 15_000;

let generation = 0;
let inFlight: { generation: number; promise: Promise<void> } | null = null;

/** What the sidebar and the inbox page both show: how many orders wait, and whether ordering is paused. */
export const useChannelOrderStore = create<ChannelOrderState>((set) => ({
  summary: null,
  refresh: (options) => {
    if (!options?.force && inFlight && inFlight.generation === generation) {
      return inFlight.promise;
    }
    const current = (generation += 1);
    const promise = api
      .get('/channel-orders/summary', { timeout: SUMMARY_TIMEOUT_MS })
      .then(({ data }) => {
        if (current !== generation) return;
        set({ summary: data });
      })
      .catch(() => {
        // A failed poll keeps the last count; the next one corrects it.
      })
      .finally(() => {
        if (inFlight?.promise === promise) inFlight = null;
      });
    inFlight = { generation: current, promise };
    return promise;
  },
  clear: () => {
    generation += 1;
    inFlight = null;
    set({ summary: null });
  },
}));

onSessionBoundary(() => {
  useChannelOrderStore.getState().clear();
});
