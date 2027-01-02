/** Shapes shared by the item sales page; money is a decimal amount, null when hidden. */
export type ItemSalesGroup = 'products' | 'staff' | 'category';

export interface ItemSalesTotals {
  total_quantity: number;
  total_revenue: number | null;
  order_count: number;
}

export interface ItemSalesRow extends ItemSalesTotals {
  id: string;
  name: string;
}

export interface NamedOption {
  id: string;
  name: string;
}

export type DatePreset = 'today' | 'yesterday' | 'last_7_days' | 'last_30_days' | 'custom';

export const UNASSIGNED_ID = 'unassigned';
export const UNCATEGORIZED_ID = 'uncategorized';
export const MAX_PRODUCT_IDS = 100;
