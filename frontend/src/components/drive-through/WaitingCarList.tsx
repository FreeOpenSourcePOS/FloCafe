'use client';

import { useState } from 'react';
import type { AxiosInstance } from 'axios';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { Ltr } from '@/components/layout/Ltr';
import { isWaitingTooLong, waitingMinutes, type WaitingCar } from '@/lib/drive-through';
import { cn } from '@/lib/utils';

/** Waiting cars with arrived and handed-off actions. Cars past the alert threshold are flagged. */
export default function WaitingCarList({
  client,
  prefix = '',
  cars,
  alertMinutes,
  onChanged,
}: {
  client: AxiosInstance;
  prefix?: string;
  cars: WaitingCar[];
  alertMinutes: number;
  onChanged: () => Promise<void> | void;
}) {
  const t = useTranslations('pos');
  const tCommon = useTranslations('common');
  const [busy, setBusy] = useState<number | null>(null);

  const mark = async (car: WaitingCar, stage: 'arrived' | 'handed-off') => {
    setBusy(car.order_id);
    try {
      await client.post(`${prefix}/drive-through/orders/${car.order_id}/${stage}`);
      await onChanged();
    } catch {
      toast.error(tCommon('saveFailed'));
    } finally {
      setBusy(null);
    }
  };

  if (cars.length === 0)
    return <p className="py-8 text-center text-sm text-muted-foreground">{t('dtNoWaiting')}</p>;

  const button =
    'min-h-11 px-4 rounded-lg border border-border text-sm font-medium disabled:opacity-50';
  return (
    <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
      {cars.map((car) => {
        const late = isWaitingTooLong(car, alertMinutes);
        return (
          <li
            key={car.order_id}
            data-testid="drive-through-car"
            data-late={late}
            className={cn(
              'rounded-xl border bg-card p-4 space-y-2',
              late ? 'border-destructive ring-2 ring-destructive/40' : 'border-border',
            )}
          >
            <div className="flex items-start justify-between gap-2">
              <span className="min-w-0 text-xl font-bold text-foreground tabular-nums">
                <Ltr>{car.order_number}</Ltr>
              </span>
              {car.lane && (
                <span
                  className="shrink-0 whitespace-nowrap rounded-md bg-muted px-2 py-1 text-sm font-medium"
                  dir="auto"
                >
                  {t('dtLane')} {car.lane}
                </span>
              )}
            </div>
            {(car.call_out_name || car.vehicle || car.plate) && (
              <p className="text-sm text-foreground" dir="auto">
                {[car.call_out_name, car.vehicle, car.plate].filter(Boolean).join(' · ')}
              </p>
            )}
            <p
              className={cn(
                'text-sm tabular-nums',
                late ? 'text-destructive font-semibold' : 'text-muted-foreground',
              )}
              role={late ? 'alert' : undefined}
            >
              {t(late ? 'dtWaitingTooLong' : 'dtWaitingMinutes', { minutes: waitingMinutes(car) })}
            </p>
            <div className="flex gap-2">
              {!car.arrived_at && (
                <button
                  type="button"
                  className={button}
                  disabled={busy === car.order_id}
                  onClick={() => void mark(car, 'arrived')}
                >
                  {t('dtCarArrived')}
                </button>
              )}
              <button
                type="button"
                className={button}
                disabled={busy === car.order_id}
                onClick={() => void mark(car, 'handed-off')}
              >
                {t('dtHandedOff')}
              </button>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
