import { useCartStore } from '@/store/cart';

/** What an add-items request should set the label to; undefined leaves the order's as it is. */
export function labelChange(typed: string, current?: string | null): string | undefined {
  const label = typed.trim();
  return label === (current ?? '') ? undefined : label;
}

/** Puts an open order's note and label back in the cart before adding items to it. */
export function restoreOrderText(order: {
  special_instructions?: string | null;
  order_label?: string | null;
}): void {
  useCartStore.getState().setOrderNotes(order.special_instructions || '');
  useCartStore.getState().setOrderLabel(order.order_label || '');
}
