import { useCallback, useEffect, useRef, useState } from 'react';
import type { AxiosInstance } from 'axios';
import type { WaitingCar } from '@/lib/drive-through';

const POLL_MS = 10_000;

/** Polls the lane queue. The Server App passes its own client and an `/api` prefix. */
export function useWaitingCars(client: AxiosInstance, prefix = '', enabled = true) {
  const [cars, setCars] = useState<WaitingCar[] | null>(null);
  const [alertMinutes, setAlertMinutes] = useState(0);
  const [failed, setFailed] = useState(false);

  // Only the newest request may write, so a slow poll cannot bring back a handed-off car.
  const latest = useRef(0);

  const refresh = useCallback(async () => {
    const request = ++latest.current;
    try {
      const { data } = await client.get(`${prefix}/drive-through/queue`);
      if (request !== latest.current) return;
      setCars(data.cars);
      setAlertMinutes(data.alert_minutes);
      setFailed(false);
    } catch (error) {
      if (request !== latest.current) return;
      // A refused read must stop showing what an earlier, permitted read returned.
      const status = (error as { response?: { status?: number } }).response?.status;
      if (status === 401 || status === 403) setCars(null);
      setFailed(true);
    }
  }, [client, prefix]);

  useEffect(() => {
    if (!enabled) return;
    const first = window.setTimeout(() => void refresh(), 0);
    const timer = window.setInterval(() => void refresh(), POLL_MS);
    return () => {
      latest.current += 1;
      window.clearTimeout(first);
      window.clearInterval(timer);
    };
  }, [enabled, refresh]);

  return { cars, alertMinutes, failed, refresh };
}
