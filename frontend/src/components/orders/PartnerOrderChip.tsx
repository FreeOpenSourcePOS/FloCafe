'use client';

import { useEffect, useState } from 'react';
import { Bike, KeyRound, Wallet } from 'lucide-react';
import { useTranslations } from 'use-intl';
import api from '@/lib/api';

interface Meta {
  fulfilled_by: 'platform' | 'own' | 'customer_pickup';
  pickup_code: string | null;
  payment: 'prepaid' | 'cod';
}

/** What a delivery partner told us about this order: who delivers, the handoff code, cash due. */
export default function PartnerOrderChip({
  orderId,
  platform,
}: {
  orderId: number;
  platform?: string | null;
}) {
  const t = useTranslations('partners');
  const [meta, setMeta] = useState<Meta | null>(null);

  useEffect(() => {
    if (!platform) return;
    let alive = true;
    api
      .get(`/partners/orders/${orderId}/meta`)
      .then(({ data }) => alive && setMeta(data.meta ?? null))
      .catch(() => alive && setMeta(null));
    return () => {
      alive = false;
    };
  }, [orderId, platform]);

  if (!platform || !meta) return null;
  const chip =
    'inline-flex items-center gap-1 rounded-full bg-muted px-2 py-0.5 text-xs font-medium';
  return (
    <>
      {meta.fulfilled_by !== 'customer_pickup' && (
        <span className={chip}>
          <Bike className="h-3 w-3" aria-hidden />
          {meta.fulfilled_by === 'platform' ? t('byPartner') : t('byRestaurant')}
        </span>
      )}
      {meta.pickup_code && (
        <span className={chip}>
          <KeyRound className="h-3 w-3" aria-hidden />
          {t('pickupCode', { code: meta.pickup_code })}
        </span>
      )}
      {meta.payment === 'cod' && (
        <span className={chip}>
          <Wallet className="h-3 w-3" aria-hidden />
          {t('cashDue')}
        </span>
      )}
    </>
  );
}
