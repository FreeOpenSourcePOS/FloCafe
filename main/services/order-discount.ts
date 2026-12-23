import { keepOrderCoupon, type CouponCustomer } from './coupons';

/**
 * The order-level discount after an edit. A coupon follows its own terms, and may be dropped from
 * the order here; a manual percentage scales and a manual amount is capped at the new subtotal.
 */
export function resolveOrderLevelDiscountAmount(
  order: {
    id?: unknown;
    coupon_code?: string | null;
    subtotal?: number | null;
    discount_amount?: number | null;
    discount_type?: string | null;
    discount_value?: number | null;
  },
  subtotal: number,
  decimals: number,
  nextCustomer?: CouponCustomer | null,
): number {
  if (order.coupon_code) return keepOrderCoupon(Number(order.id), decimals, nextCustomer);
  if (subtotal <= 0) return 0;
  const existingDiscountAmount = Number(order.discount_amount || 0);
  const configuredValue = Number(order.discount_value || 0);
  if (order.discount_type === 'percentage') {
    if (configuredValue > 0) {
      return Math.min(subtotal, Number(((subtotal * configuredValue) / 100).toFixed(decimals)));
    }
    const previousSubtotal = Number(order.subtotal || 0);
    if (existingDiscountAmount > 0 && previousSubtotal > 0) {
      return Math.min(
        subtotal,
        Number((existingDiscountAmount * (subtotal / previousSubtotal)).toFixed(decimals)),
      );
    }
    return 0;
  }
  const flatDiscount =
    order.discount_type === 'amount' && configuredValue > 0
      ? configuredValue
      : existingDiscountAmount;
  if (flatDiscount <= 0) return 0;
  return Math.min(subtotal, Number(flatDiscount.toFixed(decimals)));
}
