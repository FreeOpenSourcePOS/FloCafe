'use client';

import { useCallback, useEffect, useState } from 'react';
import axios, { type AxiosInstance } from 'axios';
import type { UnprintedKitchenTicket } from '@shared/kitchen-tickets';

const POLL_MS = 10_000;

export interface MissedKitchenTicketsState {
  tickets: UnprintedKitchenTicket[];
  /** True once the server confirmed this user may print kitchen tickets. */
  allowed: boolean;
  act: (id: number, action: 'print' | 'dismiss') => Promise<void>;
}

/** Kitchen tickets that did not print. `prefix` is empty for the dashboard client, else `/api`. */
export function useMissedKitchenTickets(
  client: AxiosInstance | null | undefined,
  prefix = '',
  enabled = true,
): MissedKitchenTicketsState {
  const [tickets, setTickets] = useState<UnprintedKitchenTicket[]>([]);
  const [allowed, setAllowed] = useState(false);
  const active = Boolean(client) && enabled;

  useEffect(() => {
    if (!client || !enabled) return;
    let stopped = false;
    let timer: number | undefined;
    const poll = async () => {
      let denied = false;
      try {
        const { data } = await client.get<{ tickets?: UnprintedKitchenTicket[] }>(
          `${prefix}/kitchen-tickets/unprinted`,
        );
        if (stopped) return;
        setTickets(Array.isArray(data.tickets) ? data.tickets : []);
        setAllowed(true);
      } catch (error) {
        if (stopped) return;
        // Keeps the last list while the server is unreachable.
        if (axios.isAxiosError(error) && error.response?.status === 403) {
          setTickets([]);
          setAllowed(false);
          denied = error.response.data?.code !== 'KOT_PRINTING_DISABLED';
        }
      }
      if (!denied) timer = window.setTimeout(poll, POLL_MS);
    };
    void poll();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [client, prefix, enabled]);

  const act = useCallback(
    async (id: number, action: 'print' | 'dismiss') => {
      if (!client) return;
      const { data } = await client.post<{ tickets: UnprintedKitchenTicket[] }>(
        `${prefix}/kitchen-tickets/unprinted/${id}/${action}`,
      );
      setTickets(data.tickets);
    },
    [client, prefix],
  );

  return { tickets: active ? tickets : [], allowed: active && allowed, act };
}
