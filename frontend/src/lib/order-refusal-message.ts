import type { OrderCreateDisplayCode } from '../../../shared/order-create-display-codes';
import type { OperationFailureMetadata } from './order-attempt';

export type OrderRefusalKey =
  | 'orderRefusedProductUnavailable'
  | 'orderRefusedProductNotAllowed'
  | 'orderRefusedTableUnavailable'
  | 'orderRefusedCustomerUnavailable'
  | 'orderRefusedAddonQuantity'
  | 'orderRefusedAddons'
  | 'orderRefusedPrice';

const CREATE_KEYS: Partial<Record<OrderCreateDisplayCode, OrderRefusalKey>> = {
  product_unavailable: 'orderRefusedProductUnavailable',
  product_inactive: 'orderRefusedProductUnavailable',
  item_not_allowed: 'orderRefusedProductNotAllowed',
  table_unavailable: 'orderRefusedTableUnavailable',
  customer_unavailable: 'orderRefusedCustomerUnavailable',
  addon_quantity_invalid: 'orderRefusedAddonQuantity',
  addon_max_quantity_exceeded: 'orderRefusedAddonQuantity',
  price_invalid: 'orderRefusedPrice',
};

/** Add-on refusals on create carry a reason code instead of a display code. */
const REASON_KEYS: Record<string, OrderRefusalKey> = {
  'order.addon_unavailable': 'orderRefusedAddons',
  'order.addon_selection_required': 'orderRefusedAddons',
};

/** Add-items refusals have no display code, so the response `code` picks the message. */
const APPEND_KEYS: Record<string, OrderRefusalKey> = {
  PRODUCT_UNAVAILABLE: 'orderRefusedProductUnavailable',
  PRODUCT_INACTIVE: 'orderRefusedProductUnavailable',
  PRODUCT_NOT_ALLOWED: 'orderRefusedProductNotAllowed',
};

// Their server messages name nothing, so the translated text always wins.
const UNNAMED: readonly OrderRefusalKey[] = [
  'orderRefusedTableUnavailable',
  'orderRefusedCustomerUnavailable',
];

/** A server message that names the product wins; the translated text covers a hidden one. */
export function orderRefusalMessage(
  error: unknown,
  failure: Pick<
    OperationFailureMetadata,
    'trusted' | 'outcome' | 'operation' | 'reasonCode' | 'displayCode' | 'serverError'
  >,
  t: (key: OrderRefusalKey) => string,
): string | null {
  if (!failure.trusted || failure.outcome !== 'not_applied') return null;
  const append = failure.operation === 'order.append';
  if (!append && failure.operation !== 'order.create') return null;
  const code = append
    ? (error as { response?: { data?: { code?: unknown } } } | null)?.response?.data?.code
    : (failure.displayCode ?? failure.reasonCode);
  const keys: Record<string, OrderRefusalKey | undefined> = append
    ? APPEND_KEYS
    : { ...CREATE_KEYS, ...REASON_KEYS };
  const key = typeof code === 'string' && Object.hasOwn(keys, code) ? keys[code] : undefined;
  if (!key) return null;
  return UNNAMED.includes(key) ? t(key) : (failure.serverError ?? t(key));
}

/** The server refused because another order already holds the table. */
export function isTableTakenError(error: unknown): boolean {
  const data = (error as { response?: { data?: { display_code?: unknown; code?: unknown } } })
    ?.response?.data;
  return data?.display_code === 'table_has_active_order' || data?.code === 'table_occupied';
}
