import assert from 'node:assert/strict';
import { consolidateBillItems } from '../shared/bill-item-consolidation';

const item = (name: string, qty: number, price: number, extra: Record<string, unknown> = {}) => ({
  product_id: name,
  product_name: name,
  quantity: qty,
  unit_price: price,
  total: qty * price,
  status: 'pending',
  ...extra,
});

const merged = consolidateBillItems([
  item('Water', 1, 20),
  item('Coffee', 1, 50),
  item('Toast', 1, 40),
  item('Coffee', 1, 50),
  item('Water', 1, 20),
]);
assert.deepEqual(
  merged.map((i) => [i.product_name, i.quantity, i.total]),
  [
    ['Water', 2, 40],
    ['Coffee', 2, 100],
    ['Toast', 1, 40],
  ],
);

const input = [item('Tea', 1, 30), item('Tea', 1, 30)];
consolidateBillItems(input);
assert.equal(input[0].quantity, 1, 'input items are not mutated');

assert.equal(
  consolidateBillItems([
    item('Tea', 1, 30, { special_instructions: 'no sugar' }),
    item('Tea', 1, 30),
  ]).length,
  2,
  'different notes stay separate',
);
assert.equal(
  consolidateBillItems([
    item('Tea', 1, 30, { addons: [{ name: 'Ginger', price: 5 }] }),
    item('Tea', 1, 30, { addons: '[{"price":5,"name":"Ginger"}]' }),
  ]).length,
  1,
  'same add-ons merge regardless of encoding or key order',
);
assert.equal(
  consolidateBillItems([
    item('Tea', 1, 30, { addons: [{ name: 'Ginger', price: 5 }] }),
    item('Tea', 1, 30),
  ]).length,
  2,
  'different add-ons stay separate',
);
assert.equal(
  consolidateBillItems([item('Tea', 1, 30), item('Tea', 1, 35)]).length,
  2,
  'different prices stay separate',
);
assert.equal(
  consolidateBillItems([item('Tea', 1, 30), item('Tea', 1, 30, { status: 'refunded' })]).length,
  2,
  'different statuses stay separate',
);
assert.equal(
  consolidateBillItems([
    item('Water', 1, 20, { status: 'served' }),
    item('Water', 1, 20, { status: 'ready' }),
  ]).length,
  1,
  'kitchen stages do not split lines',
);
assert.equal(
  consolidateBillItems([item('Tea', 1, 30, { special_instructions: 'null' }), item('Tea', 1, 30)])
    .length,
  2,
  'literal "null" note is not an empty note',
);
assert.equal(
  consolidateBillItems([
    item('1e3', 1, 30, { product_id: 1 }),
    item('1000', 1, 30, { product_id: 1 }),
  ]).length,
  2,
  'names are compared as text, not parsed',
);
console.log('bill-item-consolidation tests passed');
