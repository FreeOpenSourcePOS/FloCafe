import { useEffect } from 'react';
import { create } from 'zustand';

export const AI_CONTEXT_KINDS = ['general', 'inventory', 'sales', 'customers', 'products'] as const;
export type AiContextKind = (typeof AI_CONTEXT_KINDS)[number];

/** A page names what it shows; the server resolves any details through permissioned tools. */
export type AiPageDescriptor = {
  route: string;
  kind: AiContextKind;
  entity?: { type: 'product' | 'customer' | 'order' | 'inventory_item'; id: string };
  filters?: {
    search?: string;
    filter?: 'all' | 'low_stock' | 'out_of_stock';
    category_id?: string;
    include_inactive?: boolean;
    period?: 'day' | 'month' | 'range';
  };
  dateRange?: { start: string; end: string };
};

type AiPageContextState = {
  descriptor: AiPageDescriptor | null;
  set: (descriptor: AiPageDescriptor | null) => void;
};

export const useAiPageContextStore = create<AiPageContextState>((set) => ({
  descriptor: null,
  set: (descriptor) => set({ descriptor }),
}));

/** Declare what the current page shows while it is mounted; pass null to declare nothing. */
export function useDeclareAiPageContext(descriptor: AiPageDescriptor | null): void {
  const key = descriptor ? JSON.stringify(descriptor) : '';
  useEffect(() => {
    const { set } = useAiPageContextStore.getState();
    const next = key ? (JSON.parse(key) as AiPageDescriptor) : null;
    set(next);
    return () => {
      if (useAiPageContextStore.getState().descriptor === next) set(null);
    };
  }, [key]);
}

/** Descriptors for the screens that share context; each stays within the server's limits. */
export const customersPageContext: AiPageDescriptor = { route: '/customers', kind: 'customers' };

export function inventoryPageContext(search: string, lowStockOnly: boolean): AiPageDescriptor {
  const term = search.trim();
  return {
    route: '/inventory',
    kind: 'inventory',
    filters: { ...(term ? { search: term } : {}), filter: lowStockOnly ? 'low_stock' : 'all' },
  };
}

export function productsPageContext(productId: string | null | undefined): AiPageDescriptor {
  return {
    route: '/products',
    kind: 'products',
    ...(productId ? { entity: { type: 'product' as const, id: productId } } : {}),
  };
}

export function ordersPageContext(orderId: string | number | null | undefined): AiPageDescriptor {
  return {
    route: '/orders',
    kind: 'sales',
    ...(orderId != null ? { entity: { type: 'order' as const, id: String(orderId) } } : {}),
  };
}

const MAX_RANGE_DAYS = 90;

export function salesPageContext(
  period: 'day' | 'month' | 'range',
  start: string,
  end: string,
): AiPageDescriptor {
  const days = (Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86_400_000 + 1;
  const valid = Number.isFinite(days) && days >= 1 && days <= MAX_RANGE_DAYS;
  return {
    route: '/dashboard',
    kind: 'sales',
    filters: { period },
    ...(valid ? { dateRange: { start, end } } : {}),
  };
}
