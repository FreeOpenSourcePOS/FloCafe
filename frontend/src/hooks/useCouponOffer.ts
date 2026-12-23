import { useTranslations } from 'use-intl';
import { useFormatCurrency } from '@/hooks/useFormatCurrency';
import { useFormatDate } from '@/hooks/useFormatDate';
import type { CouponSummary } from '@shared/coupons';

type Terms = Pick<
  CouponSummary,
  'discount_type' | 'value' | 'max_discount' | 'min_subtotal' | 'ends_on'
>;

/** Describes a coupon in words, such as "20% off, up to ₹150". */
export function useCouponOffer() {
  const t = useTranslations('coupons');
  const money = useFormatCurrency();
  const { formatDate } = useFormatDate();
  // Midday keeps a business date on the same day in every timezone.
  const day = (date: string) => formatDate(`${date} 12:00:00`);

  const offer = (terms: Terms): string => {
    if (terms.discount_type === 'amount') return t('amountOff', { amount: money(terms.value) });
    return terms.max_discount === null
      ? t('percentOff', { value: terms.value })
      : t('percentOffUpTo', { value: terms.value, max: money(terms.max_discount) });
  };
  const conditions = (terms: Terms): string[] => [
    ...(terms.min_subtotal > 0 ? [t('minimumOrder', { amount: money(terms.min_subtotal) })] : []),
    ...(terms.ends_on ? [t('validUntil', { date: day(terms.ends_on) })] : []),
  ];
  return { offer, conditions, day };
}
