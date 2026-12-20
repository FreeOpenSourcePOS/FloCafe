'use client';

import Link from 'next/link';
import { Car } from 'lucide-react';
import { useTranslations } from 'use-intl';
import api from '@/lib/api';
import { isWaitingTooLong } from '@/lib/drive-through';
import { tenantCan } from '@/lib/permissions';
import { cn } from '@/lib/utils';
import { useAuthStore } from '@/store/auth';
import { useWaitingCars } from './useWaitingCars';

/** Lane and car chips on the floor view; drive-through orders never occupy a table. */
export default function FloorWaitingStrip() {
  const t = useTranslations('pos');
  const canRead = useAuthStore((s) => tenantCan(s.currentTenant, 'orders.read'));
  const { cars, alertMinutes, failed } = useWaitingCars(api, '', canRead);
  if (!canRead || (!failed && !cars?.length)) return null;
  return (
    <Link
      href="/drive-through"
      data-testid="floor-drive-through"
      className="mb-3 flex min-h-11 flex-wrap items-center gap-2 rounded-xl border border-border bg-card p-2 text-sm"
    >
      <Car size={16} aria-label={t('dtWaitingCars')} />
      {failed && (
        <span className="text-xs text-destructive" role="alert">
          {t('dtLoadFailed')}
        </span>
      )}
      {cars?.map((car) => (
        <span
          key={car.order_id}
          dir="auto"
          className={cn(
            'rounded-md px-2 py-1 text-xs font-medium',
            isWaitingTooLong(car, alertMinutes)
              ? 'bg-destructive/10 text-destructive'
              : 'bg-muted text-foreground',
          )}
        >
          {[
            car.order_number,
            car.lane ? `${t('dtLane')} ${car.lane}` : '',
            car.call_out_name,
            car.vehicle,
            car.plate,
          ]
            .filter(Boolean)
            .join(' · ')}
        </span>
      ))}
    </Link>
  );
}
