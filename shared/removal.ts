/**
 * Delete, archive and anonymize contract shared by the backend assessment and the
 * renderer dialog. The backend decides what is possible; the renderer only shows it.
 */
import type { PermissionId } from './permissions';

export const REMOVAL_ENTITIES = [
  'product',
  'product_variant',
  'category',
  'addon_group',
  'addon',
  'supply',
  'recipe',
  'table',
  'kitchen_station',
  'counter',
  'printer',
  'payment_method',
  'expense_category',
  'customer',
  'staff',
] as const;
export type RemovalEntity = (typeof REMOVAL_ENTITIES)[number];

/** Any one of these permissions admits the caller; entity rules may narrow further. */
export const REMOVAL_PERMISSIONS: Readonly<Record<RemovalEntity, readonly PermissionId[]>> = {
  product: ['catalog.manage'],
  product_variant: ['catalog.manage'],
  category: ['catalog.manage'],
  addon_group: ['catalog.manage'],
  addon: ['catalog.manage'],
  supply: ['supplies.manage'],
  recipe: ['supplies.manage'],
  table: ['tables.manage'],
  kitchen_station: ['kitchen.stations.manage'],
  counter: ['settings.manage'],
  printer: ['printers.manage'],
  payment_method: ['payment-methods.manage'],
  expense_category: ['expenses.manage'],
  customer: ['customers.cleanup'],
  staff: ['staff.operational.manage', 'staff.privileged.manage'],
};

export const REMOVAL_ACTIONS = ['delete', 'archive', 'restore', 'anonymize'] as const;
export type RemovalAction = (typeof REMOVAL_ACTIONS)[number];

/** Records that would lose their meaning, or configuration removed along with the item. */
export const REMOVAL_DEPENDENCIES = [
  'order_lines',
  'orders',
  'bills',
  'payments',
  'expenses',
  'inventory_movements',
  'supply_movements',
  'wallet_entries',
  'messages',
  'activity',
  'products',
  'variants',
  'addons',
  'recipes',
  'recipe_lines',
  'category_links',
  'product_links',
  'assigned_staff',
  'stations',
  'subcategories',
] as const;
export type RemovalDependencyKey = (typeof REMOVAL_DEPENDENCIES)[number];

export const REMOVAL_BLOCKERS = [
  'open_orders',
  'held_orders',
  'reservation',
  'inventory_link',
  'recipe_link',
  'assigned_tables',
  'wallet_balance',
  'min_selection',
  'only_printer',
  'own_account',
  'last_owner',
  'open_shift',
  'products',
  'subcategories',
  'category_archived',
  'parent_archived',
  'group_archived',
  'product_archived',
  'name_in_use',
  'barcode_in_use',
  'rest_station_active',
  'sales_exist',
] as const;
export type RemovalBlockerKey = (typeof REMOVAL_BLOCKERS)[number];

export const REMOVAL_RESOLUTIONS = [
  'unlink',
  'unassign_tables',
  'discard_held_orders',
  'clear_reservation',
  'forfeit_balance',
  'reassign',
  'archive_products',
] as const;
export type RemovalResolution = (typeof REMOVAL_RESOLUTIONS)[number];

export type RemovalConfirmation = 'none' | 'typed' | 'master_pin';

export type RemovalDependency = { key: RemovalDependencyKey; count: number };

export type RemovalBlocker = {
  key: RemovalBlockerKey;
  count: number;
  /** The actions this blocks until it is resolved. */
  actions: RemovalAction[];
  /** Ways the dialog can clear it; empty when it has to be fixed elsewhere. */
  resolutions: RemovalResolution[];
};

export type RemovalImpact = {
  entity: RemovalEntity;
  id: string;
  name: string;
  state: 'active' | 'archived' | 'anonymized';
  history: RemovalDependency[];
  /** Configuration that goes with a permanent delete. */
  linked: RemovalDependency[];
  blockers: RemovalBlocker[];
  actions: { action: RemovalAction; confirmation: RemovalConfirmation }[];
  /** Destination choices for the `reassign` resolution. */
  targets?: { id: string; name: string }[];
  /** Wallet balance a customer would forfeit. */
  balance?: number;
};

export type RemovalRequest = {
  action: RemovalAction;
  resolve?: RemovalResolution[];
  target_id?: string;
  /** The record's name, for actions whose confirmation is `typed`. */
  confirmation?: string;
  reason?: string;
};

export type ArchivedRecord = { id: string; name: string; detail: string | null };

export const BULK_REMOVAL_ENTITIES = ['product', 'category', 'customer', 'table'] as const;
export type BulkRemovalEntity = (typeof BULK_REMOVAL_ENTITIES)[number];
export const BULK_REMOVAL_MAX = 500;
export const IMPORT_BATCH_REMOVAL_MAX = 10_000;

/** `auto` deletes what was never used and archives or anonymizes the rest. */
export type BulkRemovalAction = 'auto' | 'delete' | 'archive';

export type BulkRemovalResult = {
  id: string;
  name: string | null;
  outcome: 'deleted' | 'archived' | 'anonymized' | 'skipped';
  blockers: RemovalBlockerKey[];
};

export type ImportBatch = {
  batch_id: string;
  imported_at: string;
  total: number;
  remaining: number;
};

export const CLEAR_CATALOG_PHRASE = 'CLEAR CATALOG';
export const ANONYMIZED_CUSTOMER_NAME = '—';

export function removalConfirmation(
  entity: RemovalEntity,
  action: RemovalAction,
): RemovalConfirmation {
  if (action === 'anonymize') return 'typed';
  if (action !== 'delete') return 'none';
  if (entity === 'staff') return 'master_pin';
  return ['product', 'category', 'customer', 'supply'].includes(entity) ? 'typed' : 'none';
}
