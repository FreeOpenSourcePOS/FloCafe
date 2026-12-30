import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { OrderTypeId } from '@shared/order-types';

/** Store-wide order type choices, kept locally so the POS opens on the right type at once. */
export interface OrderTypeSettings {
  enabled: OrderTypeId[];
  default: OrderTypeId;
}

export const DEFAULT_ORDER_TYPE_SETTINGS: OrderTypeSettings = {
  enabled: ['dine_in', 'takeaway', 'delivery', 'online'],
  default: 'dine_in',
};

export const useOrderTypesStore = create<OrderTypeSettings>()(
  persist(() => ({ ...DEFAULT_ORDER_TYPE_SETTINGS }), { name: 'flo-order-types' }),
);
