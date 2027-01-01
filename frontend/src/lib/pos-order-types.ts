import { useEffect, useState } from 'react';
import { Car, Globe, Package, Truck, UtensilsCrossed } from 'lucide-react';
import api from '@/lib/api';
import type { DriveThroughConfig } from '@/lib/drive-through';
import { useCartStore } from '@/store/cart';
import { useOrderTypesStore, type OrderTypeSettings } from '@/store/order-types';
import { usePosSettingsStore } from '@/store/pos-settings';

export { orderTypeFields } from '@/lib/drive-through';

export const ORDER_TYPES = ['dine_in', 'takeaway', 'delivery', 'online', 'drive_through'] as const;
export type OrderType = (typeof ORDER_TYPES)[number];

export const orderTypeIcons: Record<OrderType, typeof UtensilsCrossed> = {
  dine_in: UtensilsCrossed,
  takeaway: Package,
  delivery: Truck,
  online: Globe,
  drive_through: Car,
};

export const orderTypeLabelKeys = {
  dine_in: 'orderTypeDineIn',
  takeaway: 'orderTypeTakeaway',
  delivery: 'orderTypeDelivery',
  online: 'orderTypeOnline',
  drive_through: 'orderTypeDriveThrough',
} as const satisfies Record<OrderType, string>;

/** Shows the enabled types plus the cart's own, so a resumed order never sits on a hidden type. */
export const makeTypeFilter =
  (isRestaurant: boolean, enabled: readonly OrderType[], current?: OrderType) =>
  (type: OrderType) =>
    (enabled.includes(type) || type === current) && (type !== 'dine_in' || isRestaurant);

/** Order types that can use the create-here, pay-there flow. */
export const supportsSendToPayment = (type: string) =>
  type === 'takeaway' || type === 'dine_in' || type === 'drive_through';

const OFF: DriveThroughConfig = {
  enabled: false,
  show_plate: false,
  print_plate: false,
  required_fields: [],
  alert_minutes: 5,
};

/** Saves the store's choices locally and moves an empty cart onto the new default. */
export function applyOrderTypeSettings(next: OrderTypeSettings) {
  const previous = useOrderTypesStore.getState();
  useOrderTypesStore.setState({ enabled: next.enabled, default: next.default });
  const cart = useCartStore.getState();
  const untouched =
    cart.orderType === previous.default || !next.enabled.includes(cart.orderType as OrderType);
  if (cart.items.length === 0 && !cart.customerId && untouched && cart.orderType !== next.default)
    cart.setOrderType(next.default);
}

/** Order types offered for new orders; refreshed from the server on mount. */
export function useOrderTypes(): OrderType[] {
  const enabled = useOrderTypesStore((s) => s.enabled);
  useEffect(() => {
    let alive = true;
    api
      .get('/settings/order-types')
      .then(({ data }) => alive && data?.order_types && applyOrderTypeSettings(data.order_types))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);
  return enabled;
}

/** Tables only matter while the store uses them and serves dine-in. */
export function useTablesInUse(): boolean {
  const tablesRequired = usePosSettingsStore((s) => s.tablesRequired);
  return useOrderTypesStore((s) => s.enabled.includes('dine_in')) && tablesRequired;
}

/** Loads the owner's drive-through details on mount. */
export function useDriveThroughConfig(): DriveThroughConfig {
  const [config, setConfig] = useState<DriveThroughConfig>(OFF);
  useEffect(() => {
    let alive = true;
    api
      .get('/drive-through/config')
      .then(({ data }) => alive && setConfig(data.config ?? OFF))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);
  return config;
}
