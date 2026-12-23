import { useEffect, useState } from 'react';
import api from '@/lib/api';
import { tenantCan } from '@/lib/permissions';
import { useAuthStore } from '@/store/auth';

/** Stores that have no coupons never see the coupon field at checkout. */
export function useCouponsEnabled(): boolean {
  const canRedeem = useAuthStore((s) => tenantCan(s.currentTenant, 'coupons.redeem'));
  const [enabled, setEnabled] = useState(false);
  useEffect(() => {
    if (!canRedeem) return;
    let cancelled = false;
    api
      .get<{ enabled: boolean }>('/coupons/status')
      .then(({ data }) => {
        if (!cancelled) setEnabled(data?.enabled === true);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [canRedeem]);
  return canRedeem && enabled;
}
