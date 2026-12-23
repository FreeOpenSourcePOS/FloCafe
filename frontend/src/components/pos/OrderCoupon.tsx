'use client';

import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { CouponEntry } from '@/components/pos/CouponEntry';
import api from '@/lib/api';
import type { Bill } from '@/lib/types';
import type { OrderCouponState } from '@shared/coupons';

/** The coupon on an order that is already saved. */
export function OrderCoupon({
  bill,
  disabled,
  onBillUpdate,
}: {
  bill: Bill;
  disabled: boolean;
  onBillUpdate?: (bill: Bill) => void;
}) {
  const t = useTranslations('coupons');
  const refresh = async () => {
    const { data } = await api.get<{ bill?: Bill }>(`/bills/order/${bill.order_id}`);
    if (data.bill) onBillUpdate?.(data.bill);
  };
  return (
    <CouponEntry
      applied={
        bill.coupon_code ? { code: bill.coupon_code, amount: Number(bill.discount_amount) } : null
      }
      customerId={bill.customer_id ?? null}
      subtotal={Number(bill.subtotal)}
      orderId={bill.order_id}
      disabled={disabled}
      onApply={async (code, phone, replace) => {
        const input = { code, phone, replace_discount: replace };
        await api.post(`/orders/${bill.order_id}/coupon`, input);
        toast.success(t('applied'));
        await refresh();
      }}
      onRemove={async () => {
        await api.delete(`/orders/${bill.order_id}/coupon`);
        toast.success(t('removed'));
        await refresh();
      }}
    />
  );
}

/** Tells the cashier that an edit took the coupon off, so the higher total is no surprise. */
export function RemovedCouponNotice({ bill }: { bill: Bill }) {
  const t = useTranslations('coupons');
  const [notice, setNotice] = useState<{ billKey: string; text: OrderCouponState['removed'] }>();
  const discounted = Number(bill.discount_amount) > 0;
  const billKey = `${bill.order_id}:${bill.total}`;
  useEffect(() => {
    if (discounted) return;
    let cancelled = false;
    api
      .get<OrderCouponState>(`/orders/${bill.order_id}/coupon`)
      .then(({ data }) => {
        if (!cancelled) setNotice({ billKey, text: data?.removed ?? null });
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [bill.order_id, billKey, discounted]);

  const removed = !discounted && notice?.billKey === billKey ? notice.text : null;
  if (!removed) return null;
  return (
    <p role="status" className="font-medium text-amber-700 dark:text-amber-300">
      {removed.reason === 'below_minimum'
        ? t('removedMinimum', { code: removed.code })
        : t('removedCustomer', { code: removed.code })}
    </p>
  );
}
