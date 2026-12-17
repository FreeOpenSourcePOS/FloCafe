import { useEffect, useState } from 'react';
import { Car, Globe, Package, Truck, UtensilsCrossed } from 'lucide-react';
import api from '@/lib/api';
import type { DriveThroughConfig } from '@/lib/drive-through';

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

/** Dine-in needs a restaurant tenant; drive-through needs the owner to switch it on. */
export const makeTypeFilter =
  (isRestaurant: boolean, driveThroughEnabled: boolean) => (type: OrderType) =>
    type === 'dine_in' ? isRestaurant : type === 'drive_through' ? driveThroughEnabled : true;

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

/** Fired after the owner saves the settings so mounted consumers such as the sidebar follow. */
export const DRIVE_THROUGH_CONFIG_EVENT = 'flo:drive-through-config';

/** Loads the owner's drive-through settings on mount and after a save; off until proven on. */
export function useDriveThroughConfig(): DriveThroughConfig {
  const [config, setConfig] = useState<DriveThroughConfig>(OFF);
  useEffect(() => {
    let alive = true;
    let latest = 0;
    const load = () => {
      const request = ++latest;
      return api
        .get('/drive-through/config')
        .then(({ data }) => alive && request === latest && setConfig(data.config ?? OFF))
        .catch(() => undefined);
    };
    void load();
    window.addEventListener(DRIVE_THROUGH_CONFIG_EVENT, load);
    return () => {
      alive = false;
      window.removeEventListener(DRIVE_THROUGH_CONFIG_EVENT, load);
    };
  }, []);
  return config;
}
