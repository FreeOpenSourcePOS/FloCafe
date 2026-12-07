/**
 * Verifies cart store customer consistency across setCustomerId, loadItems, and async hydration.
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

const customerB = {
  id: 'cust-b',
  name: 'Bob',
  phone: '+15550002222',
  email: null,
  loyalty_points: 5,
  total_orders: 2,
  total_spent: 40,
  created_at: '',
};

cart().clearCart();
cart().loadItems([], 'tbl-hydrate', 'cust-a', 1, '', 'ho-hydrate');
assert.equal(cart().customerId, 'cust-a');
assert.equal(cart().customer, null);
cart().hydrateCustomer('cust-a', customerA);
assert.equal(
  cart().customer?.id,
  'cust-a',
  'hydrateCustomer populates customer when customerId still matches',
);

// Stale lookup resolving after switching customer must not overwrite the newer selection.
cart().clearCart();
cart().loadItems([], 'tbl-race', 'cust-a', 1, '', 'ho-race');
cart().setCustomer(customerB);
cart().hydrateCustomer('cust-a', customerA);
assert.equal(cart().customerId, 'cust-b', 'stale lookup does not overwrite newer customerId');
assert.equal(cart().customer?.id, 'cust-b', 'stale lookup does not overwrite newer customer');

// Stale lookup resolving after clearing the cart must not re-attach an old customer.
cart().clearCart();
cart().loadItems([], 'tbl-clear', 'cust-a', 1, '', 'ho-clear');
cart().clearCart();
cart().hydrateCustomer('cust-a', customerA);
assert.equal(cart().customerId, null, 'stale lookup after clearCart keeps customerId null');
assert.equal(cart().customer, null, 'stale lookup after clearCart keeps customer null');

// Stale lookup resolving after loading a held order with a different customerId must be ignored.
cart().clearCart();
cart().loadItems([], 'tbl-swap-1', 'cust-a', 1, '', 'ho-swap-1');
cart().loadItems([], 'tbl-swap-2', 'cust-b', 1, '', 'ho-swap-2');
cart().hydrateCustomer('cust-a', customerA);
assert.equal(cart().customerId, 'cust-b', 'stale lookup does not clobber swapped held customerId');
assert.equal(cart().customer, null, 'stale lookup does not attach mismatched customer object');

cart().clearCart();
console.log('✓ cart customer state consistency checks passed');
