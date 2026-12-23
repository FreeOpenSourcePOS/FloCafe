import api from '@/lib/api';
import type { DiscountType } from '@/lib/discount-settings';
import type { Bill } from '@/lib/types';

export interface PrepaidDiscount {
  type: DiscountType;
  value: number;
  reason?: string;
  override_pin?: string;
  approver_id?: string;
  /** A coupon instead of a manual discount; `value` is then the amount it was quoted at. */
  coupon?: { code: string; phone?: string };
}

export function discountFingerprint(value: PrepaidDiscount | null | undefined): string {
  if (value?.coupon) return JSON.stringify({ coupon: value.coupon.code });
  return JSON.stringify(
    value ? { type: value.type, value: value.value, reason: value.reason } : null,
  );
}

/** The discount the backend already holds for an order whose checkout is being retried. */
export function savedOrderDiscount(
  order: Pick<
    Bill,
    'discount_type' | 'discount_value' | 'discount_amount' | 'discount_reason' | 'coupon_code'
  > | null,
): PrepaidDiscount | null {
  if (!order?.discount_type || !(Number(order.discount_value) > 0)) return null;
  if (order.coupon_code) {
    const value = Number(order.discount_amount);
    return { type: 'amount', value, coupon: { code: order.coupon_code } };
  }
  return {
    type: order.discount_type as DiscountType,
    value: Number(order.discount_value),
    reason: order.discount_reason || undefined,
  };
}

/** Writes the checkout's discount or coupon. The cashier already chose it over any earlier one. */
export async function sendOrderDiscount(
  orderId: number,
  discount: PrepaidDiscount | null | undefined,
  headers: Record<string, string>,
): Promise<void> {
  if (discount?.coupon) {
    const body = { ...discount.coupon, replace_discount: true };
    await api.post(`/orders/${orderId}/coupon`, body, { headers });
    return;
  }
  await api.patch(
    `/orders/${orderId}/discount`,
    {
      discount_type: discount?.type || 'percentage',
      discount_value: discount?.value || 0,
      discount_reason: discount?.reason,
      override_pin: discount?.override_pin,
      approver_id: discount?.approver_id,
      replace_coupon: true,
    },
    { headers },
  );
}
