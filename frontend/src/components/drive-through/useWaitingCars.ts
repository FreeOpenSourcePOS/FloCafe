import { useCallback, useEffect, useState } from 'react';
import type { AxiosInstance } from 'axios';
import type { WaitingCar } from '@/lib/drive-through';

const POLL_MS = 10_000;

/** Polls the lane queue. The Server App passes its own client and an `/api` prefix. */
export function useWaitingCars(client: AxiosInstance, prefix = '', enabled = true) {
  const [cars, setCars] = useState<WaitingCar[] | null>(null);
  const [alertMinutes, setAlertMinutes] = useState(0);
  const [failed, setFailed] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const { data } = await client.get(`${prefix}/drive-through/queue`);
      setCars(data.cars);
      setAlertMinutes(data.alert_minutes);
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [client, prefix]);

  useEffect(() => {
    if (!enabled) return;
    const first = window.setTimeout(() => void refresh(), 0);
    const timer = window.setInterval(() => void refresh(), POLL_MS);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(timer);
    };
  }, [enabled, refresh]);

  return { cars, alertMinutes, failed, refresh };
}
