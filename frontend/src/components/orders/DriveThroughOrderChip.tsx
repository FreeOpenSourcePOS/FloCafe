'use client';

import { useCallback, useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import api from '@/lib/api';

interface Snapshot {
  lane: string | null;
  call_out_name: string | null;
  vehicle_colour: string | null;
  vehicle_make: string | null;
  vehicle_model: string | null;
  print_plate?: string | null;
  arrived_at: string | null;
  handed_off_at: string | null;
}

/** Lane, name, car and plate chip (plate only while the owner shows plates) plus the lane buttons. */
export default function DriveThroughOrderChip({
  order,
  showActions = true,
}: {
  order: { id: number | string; type: string; status?: string };
  showActions?: boolean;
}) {
  const t = useTranslations('pos');
  const tCommon = useTranslations('common');
  const [snap, setSnap] = useState<Snapshot | null>(null);
  const [busy, setBusy] = useState(false);
  const isDriveThrough = order.type === 'drive_through';

  useEffect(() => {
    if (!isDriveThrough) return;
    let alive = true;
    api
      .get(`/drive-through/orders/${order.id}`)
      .then(({ data }) => alive && setSnap(data.driveThrough))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [isDriveThrough, order.id]);

  const mark = useCallback(
    async (stage: 'arrived' | 'handed-off') => {
      setBusy(true);
      try {
        const { data } = await api.post(`/drive-through/orders/${order.id}/${stage}`);
        setSnap(data.driveThrough);
      } catch {
        toast.error(tCommon('saveFailed'));
      } finally {
        setBusy(false);
      }
    },
    [order.id, tCommon],
  );

  if (!isDriveThrough || !snap) return null;
  const car = [snap.vehicle_colour, snap.vehicle_make, snap.vehicle_model]
    .filter(Boolean)
    .join(' ');
  const summary = [
    snap.lane ? `${t('dtLane')} ${snap.lane}` : '',
    snap.call_out_name,
    car,
    snap.print_plate,
  ]
    .filter(Boolean)
    .join(' · ');
  const closed = order.status === 'cancelled' || order.status === 'completed';
  const buttonClass =
    'min-h-11 px-3 rounded-lg border border-border text-xs font-medium disabled:opacity-50';

  return (
    <div className="flex items-center gap-2 flex-wrap" data-testid="drive-through-chip">
      {summary && (
        <span
          className="px-2 py-0.5 rounded-md bg-sky-50 text-sky-700 dark:bg-sky-950/40 dark:text-sky-300 font-medium"
          dir="auto"
        >
          {summary}
        </span>
      )}
      {showActions && !closed && !snap.handed_off_at && (
        <>
          {!snap.arrived_at && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void mark('arrived')}
              className={buttonClass}
            >
              {t('dtCarArrived')}
            </button>
          )}
          <button
            type="button"
            disabled={busy}
            onClick={() => void mark('handed-off')}
            className={buttonClass}
          >
            {t('dtHandedOff')}
          </button>
        </>
      )}
      {snap.handed_off_at && <span className="text-muted-foreground">{t('dtHandedOff')}</span>}
    </div>
  );
}
