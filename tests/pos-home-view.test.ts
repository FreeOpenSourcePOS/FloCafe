// Which screen the POS opens on: the capability gate, payment counters, and terminal vs store choice.
// Usage: tsx --tsconfig tests/tsconfig.json -r ./tests/register-tsx.cjs tests/pos-home-view.test.ts

import assert from 'node:assert/strict';

const {
  resolvePosHomeView,
  normalizePosHomeView,
  normalizePosFloorLayout,
  readTerminalHomeOverride,
  writeTerminalHomeOverride,
  resolveFloorTableStatus,
  decideInitialPosView,
  evaluateFloorTargetTransition,
  runWithSubmissionToken,
} =
  require('../frontend/src/lib/pos-home-view') as typeof import('../frontend/src/lib/pos-home-view');
const { VIRTUAL_WIDTH, computeCanvasScale, shapeFor } =
  require('../frontend/src/components/tables/floorplan-geometry') as typeof import('../frontend/src/components/tables/floorplan-geometry');

type Input = Parameters<typeof resolvePosHomeView>[0];

const base: Input = {
  isRestaurant: true,
  tablesRequired: true,
  activeTableCount: 4,
  canViewTables: true,
  canCreateOrders: true,
  multiCounterEnabled: false,
  counterRole: null,
  terminalOverride: 'default',
  storeDefault: 'tables',
};

function check(
  overrides: Partial<Input>,
  view: string,
  reason: string,
  floorAvailable: boolean,
  label: string,
) {
  const result = resolvePosHomeView({ ...base, ...overrides });
  assert.deepEqual(result, { view, reason, floorAvailable }, label);
  console.log(`  ✓ ${label}`);
}

console.log('POS home view');

check({}, 'tables', 'store_default', true, 'a table store opens on the floor');
check(
  { storeDefault: 'menu' },
  'menu',
  'store_default',
  true,
  'a classic store opens on the menu but can switch',
);
check(
  { terminalOverride: 'menu' },
  'menu',
  'terminal_override',
  true,
  'this terminal can stay classic',
);
check(
  { storeDefault: 'menu', terminalOverride: 'tables' },
  'tables',
  'terminal_override',
  true,
  'this terminal can open on the floor in a classic store',
);
check(
  { isRestaurant: false },
  'menu',
  'not_restaurant',
  false,
  'a non-restaurant never shows the floor',
);
check({ tablesRequired: false }, 'menu', 'tables_off', false, 'tables off means classic');
check({ activeTableCount: 0 }, 'menu', 'no_tables', false, 'no tables means classic');
check(
  { canViewTables: false },
  'menu',
  'no_table_access',
  false,
  'a user without table access stays classic',
);
check(
  { canCreateOrders: false },
  'menu',
  'no_table_access',
  false,
  'a user who cannot order stays classic',
);
check(
  { multiCounterEnabled: true, counterRole: 'payment', terminalOverride: 'tables' },
  'menu',
  'payment_counter',
  true,
  'a payment counter opens classic even with a floor override',
);
check(
  { multiCounterEnabled: true, counterRole: 'combined' },
  'tables',
  'store_default',
  true,
  'a combined counter follows the store default',
);
check(
  { multiCounterEnabled: false, counterRole: 'payment' },
  'tables',
  'store_default',
  true,
  'a saved payment role is ignored while multi-counter is off',
);

assert.equal(normalizePosHomeView('tables'), 'tables');
assert.equal(normalizePosHomeView(undefined), 'menu');
assert.equal(normalizePosHomeView('kitchen'), 'menu');
console.log('  ✓ a missing or unknown saved value means the classic menu');

assert.equal(normalizePosFloorLayout('floorplan'), 'floorplan');
assert.equal(normalizePosFloorLayout(undefined), 'grid');
assert.equal(normalizePosFloorLayout('map'), 'grid');
console.log('  ✓ a missing or unknown table layout means cards');

const store = new Map<string, string>();
(globalThis as { window?: unknown }).window = {
  localStorage: {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => store.set(key, value),
    removeItem: (key: string) => store.delete(key),
  },
};
assert.equal(readTerminalHomeOverride('store-a'), 'default');
writeTerminalHomeOverride('store-a', 'tables');
assert.equal(readTerminalHomeOverride('store-a'), 'tables');
assert.equal(readTerminalHomeOverride('store-b'), 'default', 'the override is kept per store');
writeTerminalHomeOverride('store-a', 'default');
assert.equal(readTerminalHomeOverride('store-a'), 'default');
store.set('flocafe_pos_home_view_store-a', 'garbage');
assert.equal(readTerminalHomeOverride('store-a'), 'default');
delete (globalThis as { window?: unknown }).window;
console.log('  ✓ the terminal override is stored per store and ignores bad values');

// Initial-load posHomeView race guards
assert.equal(
  decideInitialPosView({
    storeKey: 'store-1',
    decidedFor: null,
    settingsLoadedFor: null,
    hasTenant: true,
    activeTableCount: 4,
    resolvedView: 'menu',
    hasOrderInProgress: false,
    userHasNavigated: false,
  }),
  null,
  'does not lock menu before settings have loaded for the store',
);
assert.equal(
  decideInitialPosView({
    storeKey: 'store-1',
    decidedFor: null,
    settingsLoadedFor: 'store-1',
    hasTenant: false,
    activeTableCount: 4,
    resolvedView: 'tables',
    hasOrderInProgress: false,
    userHasNavigated: false,
  }),
  null,
  'waits for tenant hydration before deciding',
);
assert.equal(
  decideInitialPosView({
    storeKey: 'store-1',
    decidedFor: null,
    settingsLoadedFor: 'store-1',
    hasTenant: true,
    activeTableCount: 0,
    resolvedView: 'tables',
    hasOrderInProgress: false,
    userHasNavigated: false,
  }),
  null,
  'waits for active tables before deciding',
);
assert.deepEqual(
  decideInitialPosView({
    storeKey: 'store-1',
    decidedFor: null,
    settingsLoadedFor: 'store-1',
    hasTenant: true,
    activeTableCount: 4,
    resolvedView: 'tables',
    hasOrderInProgress: false,
    userHasNavigated: false,
  }),
  { decidedFor: 'store-1', nextView: 'floor' },
  'opens floor once table-first settings and tables load',
);
assert.deepEqual(
  decideInitialPosView({
    storeKey: 'store-1',
    decidedFor: null,
    settingsLoadedFor: 'store-1',
    hasTenant: true,
    activeTableCount: 4,
    resolvedView: 'tables',
    hasOrderInProgress: true,
    userHasNavigated: false,
  }),
  { decidedFor: 'store-1', nextView: 'menu' },
  'keeps menu when an order is already in progress',
);
assert.deepEqual(
  decideInitialPosView({
    storeKey: 'store-1',
    decidedFor: null,
    settingsLoadedFor: 'store-1',
    hasTenant: true,
    activeTableCount: 4,
    resolvedView: 'tables',
    hasOrderInProgress: false,
    userHasNavigated: true,
  }),
  { decidedFor: 'store-1', nextView: null },
  'does not override explicit user navigation before settings resolve',
);
assert.equal(
  decideInitialPosView({
    storeKey: 'store-1',
    decidedFor: 'store-1',
    settingsLoadedFor: 'store-1',
    hasTenant: true,
    activeTableCount: 4,
    resolvedView: 'tables',
    hasOrderInProgress: false,
    userHasNavigated: false,
  }),
  null,
  'decides only once per store',
);
console.log('  ✓ initial home view waits for store settings without overriding active work');

// Cross-table, held-table, and stale pendingOrder transition guards
assert.deepEqual(
  evaluateFloorTargetTransition({
    currentOrderType: 'dine_in',
    currentTableId: 't1',
    currentPendingOrderId: null,
    currentCartItemCount: 2,
    targetOrderType: 'dine_in',
    targetTableId: 't1',
  }),
  { blocked: false, needsConfirm: false, shouldReset: false },
  'resumes the same free table cart without resetting',
);
assert.deepEqual(
  evaluateFloorTargetTransition({
    currentOrderType: 'dine_in',
    currentTableId: 't1',
    currentPendingOrderId: 99,
    currentCartItemCount: 0,
    targetOrderType: 'dine_in',
    targetTableId: 't1',
  }),
  { blocked: false, needsConfirm: false, shouldReset: true },
  'clears stale pendingOrder when tapping the same table after it became free',
);
assert.deepEqual(
  evaluateFloorTargetTransition({
    currentOrderType: 'dine_in',
    currentTableId: 't1',
    currentPendingOrderId: 99,
    currentCartItemCount: 2,
    targetOrderType: 'dine_in',
    targetTableId: 't1',
  }),
  { blocked: false, needsConfirm: true, shouldReset: true },
  'prompts before discarding unsent items bound to a stale pendingOrder on the same free table',
);
assert.deepEqual(
  evaluateFloorTargetTransition({
    currentOrderType: 'dine_in',
    currentTableId: 't1',
    currentPendingOrderId: null,
    currentCartItemCount: 2,
    targetOrderType: 'dine_in',
    targetTableId: 't1',
    replacesCart: true,
  }),
  { blocked: false, needsConfirm: true, shouldReset: true },
  'prompts before restoring a held order onto a non-empty cart for the same table',
);
assert.deepEqual(
  evaluateFloorTargetTransition({
    currentOrderType: 'dine_in',
    currentTableId: 't1',
    currentPendingOrderId: null,
    currentCartItemCount: 0,
    targetOrderType: 'dine_in',
    targetTableId: 't1',
    replacesCart: true,
  }),
  { blocked: false, needsConfirm: false, shouldReset: false },
  'restores a held order without prompting when the cart is empty',
);
assert.deepEqual(
  evaluateFloorTargetTransition({
    currentOrderType: 'dine_in',
    currentTableId: 't1',
    currentPendingOrderId: null,
    currentCartItemCount: 2,
    targetOrderType: 'dine_in',
    targetTableId: 't2',
    targetPendingOrderId: 42,
  }),
  { blocked: false, needsConfirm: true, shouldReset: true },
  'prompts before switching unsent items from Table A to Table B add-items mode',
);
assert.deepEqual(
  evaluateFloorTargetTransition({
    currentOrderType: 'dine_in',
    currentTableId: 't2',
    currentPendingOrderId: 42,
    currentCartItemCount: 2,
    targetOrderType: 'dine_in',
    targetTableId: 't2',
    targetPendingOrderId: '42',
  }),
  { blocked: false, needsConfirm: false, shouldReset: false },
  'keeps unsent items when re-entering add-items mode for the same table and order',
);
assert.deepEqual(
  evaluateFloorTargetTransition({
    currentOrderType: 'dine_in',
    currentTableId: 't2',
    currentPendingOrderId: null,
    currentCartItemCount: 1,
    targetOrderType: 'dine_in',
    targetTableId: 't2',
    targetPendingOrderId: 42,
  }),
  { blocked: false, needsConfirm: true, shouldReset: true },
  'prompts when cart holds a new-order draft on Table B and switching to append to an existing order',
);
assert.deepEqual(
  evaluateFloorTargetTransition({
    currentOrderType: 'dine_in',
    currentTableId: 't1',
    currentPendingOrderId: null,
    currentCartItemCount: 2,
    targetOrderType: 'dine_in',
    targetTableId: 't2',
    submitting: true,
  }),
  { blocked: true, needsConfirm: false, shouldReset: false },
  'blocks switching to another table while an order submission is in flight',
);
assert.deepEqual(
  evaluateFloorTargetTransition({
    currentOrderType: 'dine_in',
    currentTableId: 't1',
    currentPendingOrderId: null,
    currentCartItemCount: 0,
    targetOrderType: 'dine_in',
    targetTableId: 't1',
    submitting: true,
  }),
  { blocked: true, needsConfirm: false, shouldReset: false },
  'blocks same-table and empty-cart floor transitions while submitting is true',
);
assert.deepEqual(
  evaluateFloorTargetTransition({
    currentOrderType: 'dine_in',
    currentTableId: 't1',
    currentPendingOrderId: null,
    currentCartItemCount: 2,
    targetOrderType: 'takeaway',
    targetTableId: null,
    replacesCart: true,
    submitting: true,
  }),
  { blocked: true, needsConfirm: false, shouldReset: false },
  'blocks order-type and held-restore transitions while submitting is true',
);
console.log(
  '  ✓ floor target transitions guard cross-table, held-restore, stale pendingOrder, and in-flight submit',
);

// Occupied precedence over local held drafts
const openOrder = { id: 12, order_number: 'ORD-12', total: 25 };
assert.equal(
  resolveFloorTableStatus({ status: 'available', current_order: openOrder }, true),
  'occupied',
  'real open order takes precedence over local held draft',
);
assert.equal(
  resolveFloorTableStatus({ status: 'cleaning', activeOrder: openOrder }, true),
  'occupied',
  'activeOrder on cleaning table still resolves as occupied over held',
);
assert.equal(
  resolveFloorTableStatus({ status: 'occupied' }, true),
  'occupied',
  'occupied status takes precedence over local held draft',
);
assert.equal(
  resolveFloorTableStatus({ status: 'available' }, true),
  'held',
  'local held draft applies when there is no open order',
);
assert.equal(
  resolveFloorTableStatus({ status: 'reserved' }, false),
  'reserved',
  'reserved table without held draft or open order stays reserved',
);
console.log('  ✓ occupied open orders take precedence over local held drafts');

// Floorplan proportional canvas scaling
assert.equal(VIRTUAL_WIDTH, 1000, 'floorplan virtual coordinate width is 1000');
assert.equal(computeCanvasScale(1000), 1, '1000px canvas uses 1:1 scale');
assert.equal(computeCanvasScale(500), 0.5, '500px canvas scales proportionally to 0.5');
assert.equal(computeCanvasScale(0), 1, 'unmeasured canvas falls back to 1');
const fourSeat = shapeFor(4, 1);
const narrowCanvasWidth = 500;
const scaledTableWidth = fourSeat.w * computeCanvasScale(narrowCanvasWidth);
const twentyPercentCenterGap = narrowCanvasWidth * 0.2;
assert.ok(
  scaledTableWidth < twentyPercentCenterGap,
  'tables placed 20% apart in the editor do not overlap on a 500px canvas',
);
console.log('  ✓ floorplan canvas scales placed tables proportionally to canvas width');

async function verifySubmissionTokenCleanup() {
  const slot: { current: symbol | null } = { current: null };
  let submittingFlag = false;

  // 1. Early-exit error path (e.g. prepaid storage or recovery failure returning early)
  const earlyToken = Symbol('prepaid-early-exit');
  submittingFlag = true;
  let blockedDuringEarlyExit = false;
  const earlyResult = await runWithSubmissionToken(
    slot,
    earlyToken,
    async () => {
      blockedDuringEarlyExit = evaluateFloorTargetTransition({
        currentOrderType: 'dine_in',
        currentTableId: 't1',
        currentPendingOrderId: null,
        currentCartItemCount: 2,
        targetOrderType: 'dine_in',
        targetTableId: 't2',
        submitting: submittingFlag || slot.current !== null,
      }).blocked;
      return undefined;
    },
    (wasOwner) => {
      if (wasOwner) submittingFlag = false;
    },
  );
  assert.equal(earlyResult, undefined);
  assert.equal(
    blockedDuringEarlyExit,
    true,
    'floor transitions are blocked while submit is active',
  );
  assert.equal(slot.current, null, 'early return releases activeSubmissionTokenRef');
  assert.equal(submittingFlag, false, 'early return releases submitting flag');
  assert.deepEqual(
    evaluateFloorTargetTransition({
      currentOrderType: 'dine_in',
      currentTableId: 't1',
      currentPendingOrderId: null,
      currentCartItemCount: 2,
      targetOrderType: 'dine_in',
      targetTableId: 't2',
      submitting: submittingFlag || slot.current !== null,
    }),
    { blocked: false, needsConfirm: true, shouldReset: true },
    'table navigation is unblocked after an early-exit prepaid error',
  );

  // 2. Thrown error path
  const throwToken = Symbol('prepaid-throw');
  submittingFlag = true;
  await assert.rejects(
    runWithSubmissionToken(
      slot,
      throwToken,
      async () => {
        throw new Error('storage failure');
      },
      (wasOwner) => {
        if (wasOwner) submittingFlag = false;
      },
    ),
    /storage failure/,
  );
  assert.equal(slot.current, null, 'thrown error still releases activeSubmissionTokenRef');
  assert.equal(submittingFlag, false, 'thrown error still releases submitting flag');

  // 3. Stale submission does not clobber a newer token after session reset
  const staleToken = Symbol('stale');
  const newerToken = Symbol('newer');
  let releasedWasOwner: boolean | null = null;
  await runWithSubmissionToken(
    slot,
    staleToken,
    async () => {
      slot.current = newerToken;
    },
    (wasOwner) => {
      releasedWasOwner = wasOwner;
    },
  );
  assert.equal(releasedWasOwner, false, 'stale submission recognizes it no longer owns the token');
  assert.equal(slot.current, newerToken, 'stale submission does not clear a newer token');

  console.log('  ✓ submission token cleanup never leaves table navigation stuck after early exits');
}

verifySubmissionTokenCleanup()
  .then(() => {
    console.log('All POS home view tests passed.');
  })
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
