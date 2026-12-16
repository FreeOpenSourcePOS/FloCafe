'use client';

import { useState } from 'react';
import type { AxiosInstance } from 'axios';
import { Car } from 'lucide-react';
import { useTranslations } from 'use-intl';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { isWaitingTooLong } from '@/lib/drive-through';
import { cn } from '@/lib/utils';
import WaitingCarList from './WaitingCarList';
import { useWaitingCars } from './useWaitingCars';

/** Server App entry to drive-through orders; hidden while no car is waiting. */
export default function ServerWaitingCars({ client }: { client: AxiosInstance }) {
  const t = useTranslations('pos');
  const [open, setOpen] = useState(false);
  const { cars, alertMinutes, refresh } = useWaitingCars(client, '/api');
  if (!cars || (cars.length === 0 && !open)) return null;
  const late = cars.some((car) => isWaitingTooLong(car, alertMinutes));
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        aria-label={t('dtWaitingCars')}
        className={cn(
          'flex min-h-11 min-w-11 items-center justify-center gap-1 rounded-lg border px-2 text-sm font-medium tabular-nums',
          late ? 'border-destructive text-destructive' : 'border-border text-foreground',
        )}
      >
        <Car size={18} />
        {cars.length}
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
          <DialogTitle>{t('dtWaitingCars')}</DialogTitle>
          <WaitingCarList
            client={client}
            prefix="/api"
            cars={cars}
            alertMinutes={alertMinutes}
            onChanged={refresh}
          />
        </DialogContent>
      </Dialog>
    </>
  );
}
