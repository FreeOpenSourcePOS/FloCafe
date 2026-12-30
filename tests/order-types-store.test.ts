/**
 * The POS follows the store's order types: visible tabs, the type a cleared cart starts with, and
 * what happens to a cart when the settings change.
 *
 * Usage: tsx --tsconfig tests/tsconfig.json -r ./tests/register-tsx.cjs tests/order-types-store.test.ts
 */
import assert from 'node:assert/strict';

const saved = new Map<string, string>();
(globalThis as any).localStorage = {
  getItem: (key: string) => saved.get(key) ?? null,
  setItem: (key: string, value: string) => void saved.set(key, value),
  removeItem: (key: string) => void saved.delete(key),
};

const {
  ORDER_TYPES,
  applyOrderTypeSettings,
  makeTypeFilter,
} = require('../frontend/src/lib/pos-order-types');
const { useCartStore } = require('../frontend/src/store/cart');
const { serviceModelFor } = require('../frontend/src/lib/setup-service-model');

// Setup derives the store's flow from every possible choice of types and dine-in payment.
for (let mask = 1; mask < 1 << ORDER_TYPES.length; mask++) {
  const types = ORDER_TYPES.filter((_: string, i: number) => mask & (1 << i));
  const dineIn = types.includes('dine_in');
  assert.equal(serviceModelFor(types, 'first'), 'qsr', `paid first: ${types}`);
  assert.equal(
    serviceModelFor(types, 'after'),
    !dineIn ? 'qsr' : types.length === 1 ? 'finedine' : 'hybrid',
    `paid after: ${types}`,
  );
}

const cart = () => useCartStore.getState();
const shown = (enabled: string[], current?: string, restaurant = true) =>
  ORDER_TYPES.filter(makeTypeFilter(restaurant, enabled, current));

assert.deepEqual(shown(['takeaway', 'drive_through']), ['takeaway', 'drive_through']);
assert.deepEqual(
  shown(['takeaway'], 'delivery'),
  ['takeaway', 'delivery'],
  'cart type stays shown',
);
assert.deepEqual(shown(['dine_in', 'takeaway'], 'dine_in', false), ['takeaway']);

assert.equal(cart().orderType, 'dine_in', 'unchanged stores start on dine-in');

applyOrderTypeSettings({ enabled: ['takeaway', 'drive_through'], default: 'drive_through' });
assert.equal(cart().orderType, 'drive_through', 'an empty cart moves to the default');

cart().setOrderType('takeaway');
applyOrderTypeSettings({ enabled: ['takeaway', 'drive_through'], default: 'drive_through' });
assert.equal(cart().orderType, 'takeaway', 'a refresh keeps the type the cashier picked');

cart().clearCart();
assert.equal(cart().orderType, 'drive_through', 'the next order starts on the default');

useCartStore.setState({ items: [{ id: 'x', quantity: 1 }] });
applyOrderTypeSettings({ enabled: ['takeaway'], default: 'takeaway' });
assert.equal(cart().orderType, 'drive_through', 'a cart with items is never retyped');
cart().clearCart();
assert.equal(cart().orderType, 'takeaway');

console.log('order types store: all checks passed');
