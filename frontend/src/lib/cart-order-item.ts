/**
 * The one cart-item -> order-item projection.
 *
 * Every path that turns a cart line into a request payload uses this, so a
 * variant cannot be carried by one builder and dropped by another. The server
 * resolves and prices the variant from the database; only the id is sent.
 */

import type { CartItem } from './types';
import { normalizeOverridePrice } from './cart-price';

export interface OrderItemAddonPayload {
  id: string;
  name: string;
  price: number;
  quantity: number;
}

export interface OrderItemPayload {
  product_id: string;
  variant_id: string | null;
  quantity: number;
  addons: OrderItemAddonPayload[] | null;
  special_instructions: string | null;
  price_override?: { price: number; reason: string };
  guest_number?: number | null;
}

/** The cart-item fields a payload is built from; callers holding a staged or
 * draft line pass the same shape without a cart identity. */
export type OrderItemSource = Pick<
  CartItem,
  | 'product'
  | 'quantity'
  | 'addons'
  | 'special_instructions'
  | 'variant'
  | 'price_override'
  | 'guest_number'
>;

export function cartItemToOrderItem(item: OrderItemSource): OrderItemPayload {
  return {
    product_id: item.product.id,
    variant_id: item.variant?.id ?? null,
    quantity: item.quantity,
    addons:
      item.addons.length > 0
        ? item.addons.map((addon) => ({
            id: addon.id,
            name: addon.name,
            price: addon.price,
            quantity: addon.quantity || 1,
          }))
        : null,
    special_instructions: item.special_instructions || null,
    ...(item.price_override
      ? {
          price_override: {
            price: normalizeOverridePrice(item.price_override.price),
            reason: item.price_override.reason,
          },
        }
      : {}),
    ...(item.guest_number ? { guest_number: item.guest_number } : {}),
  };
}

export interface GuestBillingState {
  orderType: string;
  guestCount: number;
  /** Mirrors the tenant's split-checks setting; guest billing needs it. */
  guestBillingEnabled?: boolean;
}

/** Dine-in with two or more guests and split checks enabled. */
export function isGuestBilling(state: GuestBillingState): boolean {
  return (
    Boolean(state.guestBillingEnabled) && state.orderType === 'dine_in' && state.guestCount >= 2
  );
}

/**
 * The guest a line is billed to right now. Assignments are kept while the guest
 * count or order type is edited, so a seat that no longer exists reads as shared.
 */
export function effectiveGuestNumber(
  state: GuestBillingState,
  item: Pick<CartItem, 'guest_number'>,
): number | null {
  return isGuestBilling(state) && item.guest_number && item.guest_number <= state.guestCount
    ? item.guest_number
    : null;
}

/** Payload lines of a whole cart, each carrying the guest it is billed to right now. */
export function cartOrderItems(
  state: GuestBillingState & { items: OrderItemSource[] },
): OrderItemPayload[] {
  return state.items.map((item) =>
    cartItemToOrderItem({ ...item, guest_number: effectiveGuestNumber(state, item) }),
  );
}
