/** Order types accepted by POST /api/orders. Channel orders keep their own narrower set. */
export const VALID_ORDER_TYPES = [
  'dine_in',
  'takeaway',
  'delivery',
  'online',
  'drive_through',
] as const;
export type OrderTypeId = (typeof VALID_ORDER_TYPES)[number];

/** Types that may use the create-here, pay-there (`on_payment`) multi-counter flow. */
export const ON_PAYMENT_ORDER_TYPES: readonly OrderTypeId[] = [
  'takeaway',
  'dine_in',
  'drive_through',
];

export function isOrderType(value: unknown): value is OrderTypeId {
  return typeof value === 'string' && (VALID_ORDER_TYPES as readonly string[]).includes(value);
}
