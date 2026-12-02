// Which screen the POS opens on: the capability gate, payment counters, and terminal vs store choice.
// Usage: tsx --tsconfig tests/tsconfig.json -r ./tests/register-tsx.cjs tests/pos-home-view.test.ts

import assert from 'node:assert/strict';

const {
  resolvePosHomeView,
  normalizePosHomeView,
  normalizePosFloorLayout,
  readTerminalHomeOverride,
  writeTerminalHomeOverride,
} =
  require('../frontend/src/lib/pos-home-view') as typeof import('../frontend/src/lib/pos-home-view');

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

console.log('All POS home view tests passed.');
