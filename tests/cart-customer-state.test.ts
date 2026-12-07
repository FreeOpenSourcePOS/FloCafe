/**
 * State-machine regression test (SM-8): cart store keeps `customer` consistent
 * with `customerId` across `setCustomerId()` and `loadItems()`.
 *
 * Run: tsx --tsconfig tests/tsconfig.json -r ./tests/register-tsx.cjs tests/cart-customer-state.test.ts
 */

import assert from 'node:assert/strict';
import path from 'node:path';

const ROOT = path.join(__dirname, '..');
const Module = require('module');
const frontendRequire = Module.createRequire(path.join(ROOT, 'frontend/package.json'));
const moduleApi = require('module') as {
  _resolveFilename: (...args: any[]) => string;
};
const originalResolveFilename = moduleApi._resolveFilename;
const zustandPath = frontendRequire.resolve('zustand');
moduleApi._resolveFilename = function (
  request: string,
  parent: any,
  isMain: boolean,
  options?: any,
) {
  const resolvedRequest =
    request === 'zustand'
      ? zustandPath
      : request.startsWith('@/')
        ? path.resolve(ROOT, 'frontend/src', request.slice(2))
        : request;
  return originalResolveFilename.call(this, resolvedRequest, parent, isMain, options);
};

const { useCartStore } = require('../frontend/src/store/cart');
const cart = () => useCartStore.getState();

const customerA = {
  id: 'cust-a',
  name: 'Alice',
  phone: '+15550001111',
  email: null,
  loyalty_points: 10,
  total_orders: 1,
  total_spent: 25,
  created_at: '',
};

cart().clearCart();
cart().setCustomer(customerA);
assert.equal(cart().customerId, 'cust-a');
assert.equal(cart().customer?.id, 'cust-a');

cart().setCustomerId('cust-a');
assert.equal(cart().customer?.id, 'cust-a', 'setting the same customerId preserves customer');

cart().setCustomerId('cust-b');
assert.equal(cart().customerId, 'cust-b');
assert.equal(cart().customer, null, 'setting a different customerId clears stale customer');

cart().setCustomer(customerA);
cart().setCustomerId(null);
assert.equal(cart().customerId, null);
assert.equal(cart().customer, null, 'clearing customerId also clears customer');

cart().setCustomer(customerA);
cart().loadItems([], 'tbl-h1', 'cust-b', 1, '', 'ho-cust-b');
assert.equal(cart().customerId, 'cust-b');
assert.equal(cart().customer, null, 'loadItems with a different customerId clears stale customer');

cart().setCustomer(customerA);
cart().loadItems([], 'tbl-h2', null, 1, '', 'ho-cust-none');
assert.equal(cart().customerId, null);
assert.equal(cart().customer, null, 'loadItems with null customerId clears stale customer');

cart().setCustomer(customerA);
cart().loadItems([], 'tbl-h3', 'cust-a', 1, '', 'ho-cust-a');
assert.equal(
  cart().customer?.id,
  'cust-a',
  'loadItems with matching customerId preserves customer',
);

cart().clearCart();
console.log('✓ SM-8 cart customer state consistency checks passed');
