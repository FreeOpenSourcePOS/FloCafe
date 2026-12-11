'use client';

import { useTranslations } from 'use-intl';
import { Badge } from '@/components/ui/badge';

export interface KdsPartner {
  fulfilled_by: string | null;
  pickup_code: string | null;
  payment: string | null;
}

/** Who delivers, pickup code and cash due for a delivery-partner ticket. */
export default function KdsPartnerBadge({ info }: { info?: KdsPartner | null }) {
  const t = useTranslations('partners');
  if (!info) return null;
  const parts = [
    info.fulfilled_by === 'platform'
      ? t('byPartner')
      : info.fulfilled_by === 'own'
        ? t('byRestaurant')
        : '',
    info.pickup_code ? t('pickupCode', { code: info.pickup_code }) : '',
    info.payment === 'cod' ? t('cashDue') : '',
  ].filter(Boolean);
  if (parts.length === 0) return null;
  return (
    <Badge variant="secondary" dir="auto" data-testid="kds-partner">
      {parts.join(' · ')}
    </Badge>
  );
}
