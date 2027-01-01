/**
 * The saved pay-first payment request, including the zero-total settlement.
 *
 * Run: npm run test:checkout-quick-tender-and-guards
 */
import assert from 'node:assert/strict';
import {
  parsePrepaidPaymentRequest,
  prepaidPaymentLinesForBill,
} from '../frontend/src/lib/prepaid-payment-request';

const zero = [{ method: 'cash', amount: 0 }];
const cash = [{ method: 'cash', amount: 50 }];
const card = [{ method: 'card', amount: 50, transaction_id: 'T1' }];
const customCash = [{ method: 'cash', payment_method_id: 7, amount: 50 }];

assert.deepEqual(prepaidPaymentLinesForBill([], { balance: 0 }), zero);
assert.deepEqual(prepaidPaymentLinesForBill(cash, { balance: 0 }), zero);
for (const lines of [card, customCash, [...cash, ...card]])
  assert.equal(prepaidPaymentLinesForBill(lines, { balance: 0 }), lines, 'never drop non-cash');
for (const balance of [0.01, 50, null, undefined])
  assert.equal(prepaidPaymentLinesForBill(cash, { balance } as never), cash);

const parse = (payments: unknown, customer_id: unknown = null) =>
  parsePrepaidPaymentRequest(JSON.stringify({ payments, customer_id }));
assert.deepEqual(parse(zero, 3), { payments: zero, customer_id: 3 });
assert.deepEqual(parse([], 3), { payments: zero, customer_id: 3 }, 'saved by an older version');
assert.deepEqual(parse([...cash, ...card]), { payments: [...cash, ...card], customer_id: null });
for (const damaged of [
  [{ method: 'card', amount: 0 }],
  [...zero, ...cash],
  [{ method: 'cash', amount: -1 }],
  [{ method: 'cash', amount: null }],
  [null],
  null,
])
  assert.equal(parse(damaged), null, JSON.stringify(damaged));
assert.equal(parsePrepaidPaymentRequest('{'), null);

console.log('Prepaid payment request: all assertions passed');
