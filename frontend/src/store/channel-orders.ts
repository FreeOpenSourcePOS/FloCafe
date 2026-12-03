import { create } from 'zustand';
import type { ChannelOrderSummary } from '@shared/channel-orders';
import api from '@/lib/api';

type ChannelOrderState = {
  summary: ChannelOrderSummary | null;
  refresh: () => Promise<void>;
  clear: () => void;
};

/** What the sidebar and the inbox page both show: how many orders wait, and whether ordering is paused. */
export const useChannelOrderStore = create<ChannelOrderState>((set) => ({
  summary: null,
  refresh: async () => {
    try {
      const { data } = await api.get('/channel-orders/summary');
      set({ summary: data });
    } catch {
      // A failed poll keeps the last count; the next one corrects it.
    }
  },
  clear: () => set({ summary: null }),
}));
