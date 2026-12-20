'use client';

import { useTranslations } from 'use-intl';
import { Badge } from '@/components/ui/badge';

export interface KdsDriveThrough {
  lane: string | null;
  call_out_name: string | null;
  vehicle: string | null;
  plate?: string | null;
  arrived_at: string | null;
}

/** Lane, call-out name and car for a drive-through ticket. The plate is present only while the owner shows plates. */
export default function KdsDriveThroughBadge({ info }: { info?: KdsDriveThrough | null }) {
  const t = useTranslations('pos');
  if (!info) return null;
  const text = [
    info.lane ? `${t('dtLane')} ${info.lane}` : '',
    info.call_out_name,
    info.vehicle,
    info.plate,
  ]
    .filter(Boolean)
    .join(' · ');
  if (!text) return null;
  return (
    <Badge
      variant="secondary"
      dir="auto"
      data-testid="kds-drive-through"
      className="max-w-full shrink justify-start rounded-lg whitespace-normal break-words"
    >
      {text}
    </Badge>
  );
}
