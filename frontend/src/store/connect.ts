import { create } from 'zustand';
import type { ConnectStatus } from '@shared/connect-protocol';
import api from '@/lib/api';

interface ConnectState {
  status: ConnectStatus | null;
  /** The last status request failed, so `status` may no longer match the POS. */
  stale: boolean;
  setStatus: (status: ConnectStatus | null) => void;
  refresh: () => Promise<void>;
}

/** Shared by the settings card and the pairing prompt, which can be on different screens. */
export const useConnectStore = create<ConnectState>((set) => ({
  status: null,
  stale: false,
  setStatus: (status) => set({ status, stale: false }),
  refresh: async () => {
    try {
      const { data } = await api.get<ConnectStatus>('/connect/status', {
        skipAuthRedirect: true,
      });
      if (data && typeof data === 'object' && typeof data.connection === 'string') {
        set({ status: data, stale: false });
      }
    } catch {
      set({ stale: true });
    }
  },
}));

/** True while a code is on screen, a phone waits for the owner, or Mobile Access is still connecting. */
export function isPairingActive(status: ConnectStatus | null): boolean {
  if (!status) return false;
  if (status.pairing || status.attempt) return true;
  return (
    status.enabled && (status.connection === 'connecting' || status.connection === 'not_enrolled')
  );
}
