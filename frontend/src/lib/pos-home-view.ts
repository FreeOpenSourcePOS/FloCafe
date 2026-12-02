export type PosHomeView = 'tables' | 'menu';
export type PosTerminalHomeOverride = PosHomeView | 'default';

export type PosHomeViewReason =
  | 'not_restaurant'
  | 'tables_off'
  | 'no_tables'
  | 'no_table_access'
  | 'payment_counter'
  | 'terminal_override'
  | 'store_default';

export interface PosHomeViewInput {
  isRestaurant: boolean;
  tablesRequired: boolean;
  activeTableCount: number;
  canViewTables: boolean;
  canCreateOrders: boolean;
  multiCounterEnabled: boolean;
  counterRole: 'ordering' | 'payment' | 'combined' | null;
  terminalOverride: PosTerminalHomeOverride;
  storeDefault: PosHomeView;
}

export interface PosHomeViewResult {
  view: PosHomeView;
  reason: PosHomeViewReason;
  /** Whether this terminal and user can use the floor at all (drives the Tables | Menu switch). */
  floorAvailable: boolean;
}

export type PosFloorLayout = 'grid' | 'floorplan';

export function normalizePosFloorLayout(value: unknown): PosFloorLayout {
  return value === 'floorplan' ? 'floorplan' : 'grid';
}

export function normalizePosHomeView(value: unknown): PosHomeView {
  return value === 'tables' ? 'tables' : 'menu';
}

export function resolvePosHomeView(input: PosHomeViewInput): PosHomeViewResult {
  const unavailable = (reason: PosHomeViewReason): PosHomeViewResult => ({
    view: 'menu',
    reason,
    floorAvailable: false,
  });
  if (!input.isRestaurant) return unavailable('not_restaurant');
  if (!input.tablesRequired) return unavailable('tables_off');
  if (input.activeTableCount <= 0) return unavailable('no_tables');
  if (!input.canViewTables || !input.canCreateOrders) return unavailable('no_table_access');
  if (input.multiCounterEnabled && input.counterRole === 'payment') {
    return { view: 'menu', reason: 'payment_counter', floorAvailable: true };
  }
  if (input.terminalOverride !== 'default') {
    return { view: input.terminalOverride, reason: 'terminal_override', floorAvailable: true };
  }
  return { view: input.storeDefault, reason: 'store_default', floorAvailable: true };
}

const terminalOverrideKey = (storeId: string) => `flocafe_pos_home_view_${storeId}`;

/** The home screen chosen for this device only; kept out of server-synced settings on purpose. */
export function readTerminalHomeOverride(storeId: string): PosTerminalHomeOverride {
  if (typeof window === 'undefined') return 'default';
  try {
    const value = window.localStorage.getItem(terminalOverrideKey(storeId));
    return value === 'tables' || value === 'menu' ? value : 'default';
  } catch {
    return 'default';
  }
}

export function writeTerminalHomeOverride(storeId: string, value: PosTerminalHomeOverride): void {
  if (typeof window === 'undefined') return;
  try {
    if (value === 'default') window.localStorage.removeItem(terminalOverrideKey(storeId));
    else window.localStorage.setItem(terminalOverrideKey(storeId), value);
  } catch {
    /* storage unavailable: the store default applies */
  }
}
