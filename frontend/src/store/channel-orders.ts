import { create } from 'zustand';
import type { ChannelOrderSummary } from '@shared/channel-orders';
import api from '@/lib/api';
import { onSessionBoundary } from './session-events';

type ChannelOrderState = {
  summary: ChannelOrderSummary | null;
  refresh: () => Promise<void>;
  clear: () => void;
};

let generation = 0;

/** What the sidebar and the inbox page both show: how many orders wait, and whether ordering is paused. */
export const useChannelOrderStore = create<ChannelOrderState>((set) => ({
  summary: null,
  refresh: async () => {
    const current = (generation += 1);
    try {
      const { data } = await api.get('/channel-orders/summary');
      if (current !== generation) return;
      set({ summary: data });
    } catch {
      // A failed poll keeps the last count; the next one corrects it.
    }
  },
  clear: () => {
    generation += 1;
    set({ summary: null });
  },
}));

onSessionBoundary(() => {
  useChannelOrderStore.getState().clear();
});
