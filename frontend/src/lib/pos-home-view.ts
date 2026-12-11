export type PosHomeView = 'tables' | 'menu';
export type PosViewMode = 'floor' | 'menu';
export type PosTerminalHomeOverride = PosHomeView | 'default';
export type FloorOrderType = 'dine_in' | 'takeaway' | 'delivery' | 'online' | 'drive_through';
export type PosTableStatus = 'available' | 'occupied' | 'reserved' | 'cleaning' | 'held';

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

/** A table with an open order is occupied whatever its stored status, so its bill stays reachable. */
export function posTableStatus(table: {
  status: PosTableStatus;
  current_order?: unknown;
  activeOrder?: unknown;
}): PosTableStatus {
  if (table.current_order || table.activeOrder) return 'occupied';
  return table.status;
}

/** A real open order always takes precedence over a local held draft on the same table. */
export function resolveFloorTableStatus(
  table: {
    status: PosTableStatus;
    current_order?: unknown;
    activeOrder?: unknown;
  },
  hasHeldOrder: boolean,
): PosTableStatus {
  const baseStatus = posTableStatus(table);
  if (baseStatus === 'occupied') return 'occupied';
  return hasHeldOrder ? 'held' : baseStatus;
}

export interface InitialPosViewDecisionInput {
  storeKey: string;
  decidedFor: string | null;
  settingsLoadedFor: string | null;
  hasTenant: boolean;
  activeTableCount: number;
  resolvedView: PosHomeView;
  hasOrderInProgress: boolean;
  userHasNavigated: boolean;
}

export interface InitialPosViewDecision {
  decidedFor: string;
  nextView: PosViewMode | null;
}

/** Decide the initial POS screen once per store after settings and tables load, without overriding active work. */
export function decideInitialPosView(
  input: InitialPosViewDecisionInput,
): InitialPosViewDecision | null {
  if (input.decidedFor === input.storeKey) return null;
  if (
    !input.hasTenant ||
    input.settingsLoadedFor !== input.storeKey ||
    input.activeTableCount <= 0
  ) {
    return null;
  }
  if (input.userHasNavigated) {
    return { decidedFor: input.storeKey, nextView: null };
  }
  if (input.hasOrderInProgress) {
    return { decidedFor: input.storeKey, nextView: 'menu' };
  }
  return {
    decidedFor: input.storeKey,
    nextView: input.resolvedView === 'tables' ? 'floor' : 'menu',
  };
}

export interface FloorTargetTransitionInput {
  currentOrderType: FloorOrderType;
  currentTableId: string | null;
  currentPendingOrderId: string | number | null;
  currentCartItemCount: number;
  targetOrderType: FloorOrderType;
  targetTableId: string | null;
  targetPendingOrderId?: string | number | null;
  replacesCart?: boolean;
  submitting?: boolean;
}

export interface FloorTargetTransitionAction {
  blocked: boolean;
  needsConfirm: boolean;
  shouldReset: boolean;
}

const normalizeOrderId = (id: string | number | null | undefined): string | null =>
  id == null ? null : String(id);

/** Determine whether switching to a floor target requires discard confirmation and/or clearing cart & pendingOrder. */
export function evaluateFloorTargetTransition(
  input: FloorTargetTransitionInput,
): FloorTargetTransitionAction {
  if (input.submitting) {
    return { blocked: true, needsConfirm: false, shouldReset: false };
  }
  const sameOrderType = input.currentOrderType === input.targetOrderType;
  const sameTable =
    input.targetOrderType !== 'dine_in' || input.currentTableId === input.targetTableId;
  const samePendingOrder =
    normalizeOrderId(input.currentPendingOrderId) === normalizeOrderId(input.targetPendingOrderId);
  const sameTarget = sameOrderType && sameTable && samePendingOrder;
  const hasUnsentItems = input.currentCartItemCount > 0;
  if (sameTarget && !(input.replacesCart && hasUnsentItems)) {
    return { blocked: false, needsConfirm: false, shouldReset: false };
  }
  return { blocked: false, needsConfirm: hasUnsentItems, shouldReset: true };
}

export interface SubmissionTokenSlot {
  current: symbol | null;
}

/** Release a tracked submission token if this caller still owns it; returns true when released. */
export function releaseSubmissionToken(slot: SubmissionTokenSlot, token: symbol): boolean {
  if (slot.current !== token) return false;
  slot.current = null;
  return true;
}

/** Run an async submission under a tracked token and always release the token on any exit path. */
export async function runWithSubmissionToken<T>(
  slot: SubmissionTokenSlot,
  token: symbol,
  run: () => Promise<T>,
  onRelease?: (wasOwner: boolean) => void,
): Promise<T> {
  slot.current = token;
  try {
    return await run();
  } finally {
    onRelease?.(releaseSubmissionToken(slot, token));
  }
}
