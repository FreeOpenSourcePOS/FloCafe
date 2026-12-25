/** Undoing a split merges unpaid checks back into the original bill without losing history. */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-undo-split-'));
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron')
    return { app: { isPackaged: true, getPath: () => testDir, getVersion: () => 'test' } };
  return originalLoad.apply(this, arguments as any);
};

const assert = require('node:assert/strict');
const { canUndoSplit } = require('../shared/split-check');
const jwt = require('jsonwebtoken');
const {
  initTestDb,
  createApp,
  startServer,
  seedOwnerUser,
  seedCategory,
  seedProduct,
  api,
  closeDatabase,
  now,
} = require('./helpers/test-setup');
const { getJWTSecret } = require('../main/routes/auth');
const { orderRoutes } = require('../main/routes/orders');
const { billRoutes } = require('../main/routes/bills');

const MONEY = [
  'subtotal',
  'tax_amount',
  'tax_breakdown',
  'discount_amount',
  'delivery_charge',
  'packaging_charge',
  'service_charge',
  'charges_breakdown',
  'round_off',
  'total',
  'balance',
];

async function main() {
  const db = initTestDb();
  const setting = db.prepare(
    'INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, ?)',
  );
  setting.run('telemetry_enabled', 'false', now());
  setting.run('split_checks_enabled', 'true', now());
  const { authHeader: headers } = seedOwnerUser(db);
  db.prepare(
    `INSERT INTO users (id, name, email, password, role, is_active, created_at, updated_at)
     VALUES ('undo-chef', 'Chef', 'chef@test.local', 'x', 'chef', 1, ?, ?)`,
  ).run(now(), now());
  const chefToken = jwt.sign(
    { userId: 'undo-chef', email: 'chef@test.local', role: 'chef' },
    getJWTSecret(),
    { expiresIn: '1h' },
  );
  const chefHeaders = { Authorization: `Bearer ${chefToken}` };
  seedCategory(db, 'undo-cat', 'Menu');
  seedProduct(db, 'undo-coffee', 'undo-cat', 'Coffee', 33.35);
  seedProduct(db, 'undo-toast', 'undo-cat', 'Toast', 91.1);
  const { baseUrl, server } = await startServer(
    createApp({ '/api/orders': orderRoutes, '/api/bills': billRoutes }),
  );
  const call = (method: string, url: string, body?: unknown, auth = headers) =>
    api(baseUrl, url, { method, body, headers: auth });
  const billsOf = (orderId: number) =>
    db.prepare('SELECT * FROM bills WHERE order_id = ? ORDER BY id').all(orderId) as any[];
  const money = (bill: any) => Object.fromEntries(MONEY.map((key) => [key, bill[key]]));
  const undo = (billId: number, auth = headers) =>
    call('POST', `/api/bills/${billId}/undo-split`, undefined, auth);

  /** A dine-in order of three coffees and one toast, split across three guests. */
  const splitOrder = async (discount = false) => {
    const created = await call('POST', '/api/orders', {
      type: 'dine_in',
      guest_count: 3,
      items: [
        { product_id: 'undo-coffee', quantity: 3 },
        { product_id: 'undo-toast', quantity: 1 },
      ],
    });
    assert.equal(created.status, 201);
    const { order } = created.data;
    if (discount) {
      const discounted = await call('PATCH', `/api/orders/${order.id}/discount`, {
        discount_type: 'percentage',
        discount_value: 7,
        discount_reason: 'Regular',
      });
      assert.equal(discounted.status, 200, JSON.stringify(discounted.data));
    }
    const generated = await call('POST', '/api/bills/generate', { order_id: order.id });
    const [original] = billsOf(order.id);
    const coffee = order.items.find((item: any) => item.product_id === 'undo-coffee');
    const toast = order.items.find((item: any) => item.product_id === 'undo-toast');
    const checks = [
      { label: 'Guest 1', items: [{ order_item_id: coffee.id, quantity: 1 }] },
      { label: 'Guest 2', items: [{ order_item_id: coffee.id, quantity: 1 }] },
      {
        label: 'Guest 3',
        items: [
          { order_item_id: coffee.id, quantity: 1 },
          { order_item_id: toast.id, quantity: 1 },
        ],
      },
    ];
    const split = await call('POST', `/api/bills/${generated.data.bill.id}/split-check`, {
      checks,
    });
    assert.equal(split.status, 201, JSON.stringify(split.data));
    return { order, original, bills: billsOf(order.id), toast, checks };
  };

  try {
    const first = await splitOrder(true);
    assert.equal(first.bills.length, 3);
    assert.ok(first.original.discount_amount > 0, 'the fixture carries a discount');
    const printed = await call('POST', `/api/bills/${first.bills[2].id}/print`, {
      print_type: 'receipt',
    });
    assert.equal(printed.status, 200);
    const { printed_at: printedAt } = billsOf(first.order.id)[2];
    assert.ok(printedAt, 'printing a check stamps it');

    assert.equal((await undo(first.bills[1].id, chefHeaders)).status, 403);
    assert.equal(billsOf(first.order.id).length, 3, 'a refused undo keeps every check');

    const undone = await undo(first.bills[1].id);
    assert.equal(undone.status, 200, JSON.stringify(undone.data));
    assert.equal(undone.data.bill_id, first.original.id);
    const [merged, ...others] = billsOf(first.order.id);
    assert.equal(others.length, 0, 'one bill remains');
    assert.equal(merged.bill_number, first.original.bill_number);
    assert.equal(merged.split_group_id, null);
    assert.equal(merged.split_label, null);
    assert.equal(merged.payment_status, 'unpaid');
    assert.deepEqual(money(merged), money(first.original), 'every amount returns to the original');
    assert.equal(
      db.prepare('SELECT COUNT(*) AS n FROM bill_items WHERE bill_id = ?').get(merged.id).n,
      0,
    );
    assert.equal(
      db.prepare('SELECT COUNT(*) AS n FROM print_logs WHERE bill_id = ?').get(merged.id).n,
      1,
      'the print record of a removed check is kept',
    );
    assert.equal(merged.printed_at, printedAt, 'the merged bill counts as printed');
    const removedNumbers = first.bills.slice(1).map((bill) => bill.bill_number);
    for (const number of removedNumbers)
      assert.ok(
        db.prepare('SELECT 1 FROM retired_bill_numbers WHERE bill_number = ?').get(number),
        `${number} is retired`,
      );
    const audit = db
      .prepare("SELECT * FROM audit_log WHERE action = 'bill.split_undone'")
      .get() as any;
    for (const number of removedNumbers) assert.ok(audit.details_json.includes(number));
    assert.equal((await undo(merged.id)).status, 409, 'an unsplit bill has nothing to undo');
    assert.equal((await undo(999999)).status, 404);

    const again = await call('POST', `/api/bills/${merged.id}/split-check`, {
      checks: first.checks,
    });
    assert.equal(again.status, 201, 'the bill can be split again');
    assert.ok(
      again.data.bills.every((bill: any) => !removedNumbers.includes(bill.bill_number)),
      'retired numbers are never reused',
    );

    // Undo follows the order's current totals, not the totals at split time.
    const changed = await splitOrder();
    const cancelled = await call(
      'PATCH',
      `/api/orders/${changed.order.id}/items/${changed.toast.id}/cancel`,
      { reason: 'Changed mind' },
    );
    assert.equal(cancelled.status, 200, JSON.stringify(cancelled.data));
    assert.equal((await undo(changed.bills[0].id)).status, 200);
    const [afterChange] = billsOf(changed.order.id);
    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(changed.order.id) as any;
    assert.ok(order.total < changed.original.total, 'cancelling the toast lowered the order');
    assert.equal(afterChange.subtotal, order.subtotal);
    assert.equal(afterChange.balance, afterChange.total);
    assert.ok(Math.abs(afterChange.total - afterChange.round_off - order.total) < 0.01);

    const paid = await splitOrder();
    const payment = await call('POST', `/api/bills/${paid.bills[0].id}/payments`, {
      payments: [{ method: 'cash', amount: paid.bills[0].total }],
    });
    assert.equal(payment.status, 200, JSON.stringify(payment.data));
    const beforeRefusal = billsOf(paid.order.id);
    assert.equal((await undo(paid.bills[1].id)).status, 409, 'a paid sibling blocks the undo');
    assert.deepEqual(billsOf(paid.order.id), beforeRefusal, 'a refused undo changes nothing');

    const closed = await splitOrder();
    db.prepare("UPDATE orders SET status = 'cancelled' WHERE id = ?").run(closed.order.id);
    assert.equal((await undo(closed.bills[0].id)).status, 409, 'a cancelled order stays split');
    assert.equal(billsOf(closed.order.id).length, 3);

    // Settling only free checks can release the order, so that split stays too.
    const free = await splitOrder();
    db.prepare(
      "UPDATE bills SET total = 0, balance = 0, payment_status = 'paid' WHERE order_id = ?",
    ).run(free.order.id);
    assert.equal((await undo(free.bills[0].id)).status, 409, 'a settled free split stays split');
    assert.equal(canUndoSplit('served', billsOf(free.order.id)), false);

    // The button follows the same rule, so a closed order never offers an undo that is refused.
    const open = billsOf(closed.order.id);
    assert.equal(canUndoSplit('served', open), true);
    for (const status of ['completed', 'cancelled'])
      assert.equal(canUndoSplit(status, open), false, `${status} order offers no undo`);
    assert.equal(canUndoSplit('served', billsOf(paid.order.id)), false);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    closeDatabase();
  }
  console.log('undo split check: all assertions passed');
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
