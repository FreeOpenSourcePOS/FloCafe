import type { SemanticLabel } from './document';

export interface DiscountLine {
  readonly label: SemanticLabel;
  readonly amount: number;
  readonly couponCode?: string;
}

/** "Discount (WELCOME10)", so a receipt shows which coupon was used. */
export function withCouponCode(label: SemanticLabel, code?: string | null): SemanticLabel {
  if (!code) return label;
  const { secondary } = label;
  return Object.freeze({
    ...label,
    primary: `${label.primary} (${code})`,
    ...(secondary !== undefined ? { secondary: `${secondary} (${code})` } : {}),
  });
}
