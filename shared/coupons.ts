/** Coupon vocabulary shared by the API and the app. */

export const COUPON_CODE_MIN = 3;
/** The longest code an official WhatsApp coupon button accepts. */
export const COUPON_CODE_MAX = 20;
export const COUPON_BATCH_MAX = 500;

export type CouponDiscountType = 'percentage' | 'amount';

/** Why a coupon, or a change to one on an order, was refused. */
export const COUPON_REFUSALS = [
  'coupon_not_found',
  'coupon_inactive',
  'coupon_not_started',
  'coupon_expired',
  'coupon_used',
  'coupon_used_up',
  'coupon_customer_required',
  'coupon_wrong_customer',
  'coupon_customer_limit',
  'coupon_no_items',
  'coupon_minimum',
  'coupon_replaces_discount',
  'coupon_on_order',
] as const;
export type CouponRefusal = (typeof COUPON_REFUSALS)[number];

export const DISCOUNT_DISPLAY_CODES = [
  'invalid_type',
  'invalid_value',
  'disabled',
  'type_disabled',
  'limit_exceeded',
  'order_not_discountable',
  'bill_not_discountable',
  'split_check',
  'refunded',
  'paid',
  'below_collected_funds',
  ...COUPON_REFUSALS,
] as const;

export type CouponSummary = {
  coupon_id: string;
  code: string;
  name: string;
  discount_type: CouponDiscountType;
  value: number;
  max_discount: number | null;
  min_subtotal: number;
  ends_on: string | null;
};

export type CouponQuote = CouponSummary & { discount_amount: number };

/** One line of a customer's coupons: `refusal` says why it cannot be used now. */
export type AvailableCoupon = CouponSummary & {
  refusal: CouponRefusal | null;
  shortfall: number | null;
};

export type OrderCouponState = {
  applied: (CouponSummary & { discount_amount: number }) | null;
  /** The last coupon the order lost because of an edit, until another is applied. */
  removed: { code: string; reason: 'below_minimum' | 'customer_changed' } | null;
};

export type Coupon = {
  id: string;
  name: string;
  discount_type: CouponDiscountType;
  value: number;
  max_discount: number | null;
  min_subtotal: number;
  starts_on: string | null;
  ends_on: string | null;
  total_limit: number | null;
  per_customer_limit: number | null;
  is_active: number;
  archived_at: string | null;
  created_at: string;
  updated_at: string;
  shared_code: string | null;
  issued: number;
  uses: number;
};

export type IssuedCouponCode = {
  id: string;
  code: string;
  phone: string | null;
  customer_name: string | null;
  marketing_consent: number;
  status: 'unused' | 'used' | 'withdrawn';
  created_at: string;
};

export type CouponReportRow = {
  coupon_id: string;
  name: string;
  uses: number;
  discount_total: number;
  sales_total: number;
};
export type CouponReport = {
  from: string;
  to: string;
  coupons: CouponReportRow[];
  staff: { staff_id: string; name: string; uses: number; discount_total: number }[];
};

/** Codes are compared in capitals and without spaces, so typing and scanning agree. */
export function normalizeCouponCode(input: unknown): string {
  return typeof input === 'string' ? input.replace(/\s+/g, '').toUpperCase() : '';
}

export function isValidCouponCode(code: string): boolean {
  return (
    code.length >= COUPON_CODE_MIN && code.length <= COUPON_CODE_MAX && /^[A-Z0-9_-]+$/.test(code)
  );
}
