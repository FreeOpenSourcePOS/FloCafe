import { useTranslations } from 'use-intl';
import type { DISCOUNT_DISPLAY_CODES } from '@shared/coupons';

/** What to tell the cashier when the backend refuses a discount or a coupon. */
export function useDiscountMessages(): Record<string, string> {
  const t = useTranslations('pos');
  const tCoupons = useTranslations('coupons');
  return {
    invalid_type: t('discountInvalidType'),
    invalid_value: t('discountInvalidValue'),
    disabled: t('discountDisabled'),
    type_disabled: t('discountTypeDisabled'),
    limit_exceeded: t('discountLimitExceeded'),
    order_not_discountable: t('orderNotDiscountable'),
    bill_not_discountable: t('billNotDiscountable'),
    split_check: t('splitCheckDiscountUnavailable'),
    refunded: t('refundedDiscountUnavailable'),
    paid: t('paidDiscountUnavailable'),
    below_collected_funds: tCoupons('belowCollected'),
    coupon_not_found: tCoupons('notFound'),
    coupon_inactive: tCoupons('switchedOff'),
    coupon_not_started: tCoupons('notStarted'),
    coupon_expired: tCoupons('expired'),
    coupon_used: tCoupons('alreadyUsed'),
    coupon_used_up: tCoupons('usedUp'),
    coupon_customer_required: tCoupons('phoneRequired'),
    coupon_wrong_customer: tCoupons('wrongCustomer'),
    coupon_customer_limit: tCoupons('customerLimitReached'),
    coupon_no_items: tCoupons('noItems'),
    coupon_minimum: tCoupons('belowMinimum'),
    coupon_replaces_discount: tCoupons('cannotCombine'),
    coupon_on_order: tCoupons('cannotCombine'),
  } satisfies Record<(typeof DISCOUNT_DISPLAY_CODES)[number], string>;
}
