import { create } from 'zustand';
import type { ConnectStatus } from '@shared/connect-protocol';
import api from '@/lib/api';

interface ConnectState {
  status: ConnectStatus | null;
  setStatus: (status: ConnectStatus | null) => void;
  refresh: () => Promise<void>;
}

/** Shared by the settings card and the pairing prompt, which can be on different screens. */
export const useConnectStore = create<ConnectState>((set) => ({
  status: null,
  setStatus: (status) => set({ status }),
  refresh: async () => {
    try {
      const { data } = await api.get<ConnectStatus>('/connect/status', { skipAuthRedirect: true });
      if (data && typeof data === 'object' && typeof data.connection === 'string') {
        set({ status: data });
      }
    } catch {
      // Keep the last known status; the next refresh retries.
    }
  },
}));

/** True while a code is on screen or a phone waits for the owner; nothing else needs polling. */
export function isPairingActive(status: ConnectStatus | null): boolean {
  return Boolean(status?.pairing || status?.attempt);
}
