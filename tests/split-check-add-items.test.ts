/** Items ordered after a split go on one guest's check, and paid checks never change. */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-split-add-'));
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron')
    return {
      app: {
        isPackaged: true,
        getPath: () => testDir,
        getVersion: () => 'test',
      },
    };
  return originalLoad.apply(this, arguments as any);
};

const assert = require('node:assert/strict');
const {
  initTestDb,
  createApp,
  startServer,
  seedOwnerUser,
  seedCategory,
  seedProduct,
  installAndActivateTestTaxPack,
  api,
  closeDatabase,
  now,
} = require('./helpers/test-setup');
const flatRateTaxPack = require('./fixtures/synthetic-flat-rate-pack.json');
const { orderRoutes } = require('../main/routes/orders');
const { billRoutes } = require('../main/routes/bills');

const cents = (value: unknown) => Math.round(Number(value || 0) * 100);
const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);
const SUMMED = ['subtotal', 'tax_amount', 'discount_amount', 'service_charge', 'total'];

const snapshotTax = (raw: string) =>
  sum(
    [JSON.parse(raw)]
      .flat()
      .flatMap((entry: any) => entry?.lines ?? [])
      .flatMap((line: any) => line.components)
      .map((component: any) => cents(component.amount)),
  );
const breakdownTax = (raw: string) =>
  sum(
    JSON.parse(raw)
      .flat()
      .map((component: any) => cents(component.amount)),
  );

async function main() {
  const db = initTestDb();
  const setting = db.prepare(
    'INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, ?)',
  );
  const charge = (id: string, type: string, value: number) => ({
    id,
    name: id,
    type,
    value,
    calculation_basis: 'gross',
    order_types: ['dine_in'],
    is_optional: false,
    is_default_active: true,
    is_active: true,
  });
  setting.run('telemetry_enabled', 'false', now());
  setting.run('split_checks_enabled', 'true', now());
  setting.run('country', 'US', now());
  setting.run('currency', 'USD', now());
  const allCharges = [
    charge('service_charge', 'percentage', 7.5),
    charge('late_night', 'fixed', 3.01),
  ];
  setting.run('custom_charges', JSON.stringify(allCharges), now());
  const { authHeader: headers } = seedOwnerUser(db);
  seedCategory(db, 'add-cat', 'Menu');
  seedProduct(db, 'add-coffee', 'add-cat', 'Coffee', 33.35);
  seedProduct(db, 'add-toast', 'add-cat', 'Toast', 91.1);
  seedProduct(db, 'add-cake', 'add-cat', 'Cake', 47.77);
  installAndActivateTestTaxPack(db, {
    ...flatRateTaxPack,
    id: 'split-add-us-tax',
    country: 'US',
    currency: 'USD',
  });
  db.prepare("UPDATE products SET tax_category_id = 'standard', tax_behavior = 'exclusive'").run();

  const { baseUrl, server } = await startServer(
    createApp({ '/api/orders': orderRoutes, '/api/bills': billRoutes }),
  );
  const call = (method: string, url: string, body?: unknown, extra = {}) =>
    api(baseUrl, url, { method, body, headers: { ...headers, ...extra } });
  const billsOf = (orderId: number) =>
    db.prepare('SELECT * FROM bills WHERE order_id = ? ORDER BY id').all(orderId) as any[];
  const orderOf = (orderId: number) =>
    db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId) as any;
  const itemCount = (orderId: number) =>
    db.prepare('SELECT COUNT(*) AS n FROM order_items WHERE order_id = ?').get(orderId).n;
  const add = (orderId: number, body: Record<string, unknown> = {}, extra = {}) =>
    call(
      'POST',
      `/api/orders/${orderId}/items`,
      { items: [{ product_id: 'add-cake', quantity: 2 }], ...body },
      extra,
    );
  const pay = (bill: any) =>
    call('POST', `/api/bills/${bill.id}/payments`, {
      payments: [{ method: 'cash', amount: bill.balance }],
    });

  /** Guest 1: a coffee. Guest 2: a coffee and a toast. Guest 3: a coffee. */
  const splitOrder = async (discount?: { type: string; value: number }) => {
    const created = await call('POST', '/api/orders', {
      type: 'dine_in',
      guest_count: 3,
      items: [
        { product_id: 'add-coffee', quantity: 3 },
        { product_id: 'add-toast', quantity: 1 },
      ],
    });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    const { order } = created.data;
    if (discount) {
      setting.run('discount_mode', discount.type === 'amount' ? 'flat' : 'percentage', now());
      const discounted = await call('PATCH', `/api/orders/${order.id}/discount`, {
        discount_type: discount.type,
        discount_value: discount.value,
        discount_reason: 'Regular',
      });
      assert.equal(discounted.status, 200, JSON.stringify(discounted.data));
    }
    const generated = await call('POST', '/api/bills/generate', {
      order_id: order.id,
    });
    const coffee = order.items.find((item: any) => item.product_id === 'add-coffee');
    const toast = order.items.find((item: any) => item.product_id === 'add-toast');
    const split = await call('POST', `/api/bills/${generated.data.bill.id}/split-check`, {
      checks: [
        {
          label: 'Guest 1',
          items: [{ order_item_id: coffee.id, quantity: 1 }],
        },
        {
          label: 'Guest 2',
          items: [
            { order_item_id: coffee.id, quantity: 1 },
            { order_item_id: toast.id, quantity: 1 },
          ],
        },
        {
          label: 'Guest 3',
          items: [{ order_item_id: coffee.id, quantity: 1 }],
        },
      ],
    });
    assert.equal(split.status, 201, JSON.stringify(split.data));
    return { orderId: order.id, coffee, toast, bills: billsOf(order.id) };
  };

  /** Every amount on the order is billed once, and each check adds up on its own. */
  const assertBalanced = (orderId: number, label: string, taxInclusive = false) => {
    const order = orderOf(orderId);
    const bills = billsOf(orderId);
    for (const field of SUMMED)
      assert.equal(
        sum(bills.map((bill) => cents(bill[field]))),
        cents(order[field]),
        `${label}: checks add up to the order's ${field}`,
      );
    for (const bill of bills) {
      const other = JSON.parse(bill.charges_breakdown).find((c: any) => c.id === 'late_night');
      assert.equal(
        cents(bill.total),
        cents(bill.subtotal) -
          cents(bill.discount_amount) +
          (taxInclusive ? 0 : cents(bill.tax_amount)) +
          cents(bill.service_charge) +
          cents(other.amount) +
          cents(bill.round_off),
        `${label}: ${bill.split_label} adds up`,
      );
      assert.equal(cents(bill.balance), cents(bill.total) - cents(bill.paid_amount));
      assert.equal(snapshotTax(bill.tax_snapshot), cents(bill.tax_amount), `${label}: snapshot`);
      assert.equal(breakdownTax(bill.tax_breakdown), cents(bill.tax_amount), `${label}: breakdown`);
    }
  };

  try {
    const open = await splitOrder();
    const itemsBefore = itemCount(open.orderId);
    const unnamed = await add(open.orderId);
    assert.equal(unnamed.status, 409);
    assert.equal(unnamed.data.code, 'SPLIT_CHECK_REQUIRED');
    assert.equal(unnamed.data.outcome, 'not_applied');
    assert.deepEqual(
      unnamed.data.split_checks.map((check: any) => [check.id, check.label]),
      open.bills.map((bill) => [bill.id, bill.split_label]),
    );
    const foreign = await add(open.orderId, { split_bill_id: 999999 });
    assert.equal(foreign.data.code, 'SPLIT_CHECK_REQUIRED', 'a check of another order is refused');
    assert.equal(itemCount(open.orderId), itemsBefore, 'a refused request adds nothing');

    const key = { 'Idempotency-Key': 'split-add-1' };
    const added = await add(open.orderId, { split_bill_id: open.bills[2].id }, key);
    assert.equal(added.status, 200, JSON.stringify(added.data));
    const [cakeId] = added.data.added_item_ids;
    assert.equal(added.data.split_bill_id, open.bills[2].id, 'the answer names the check');
    assert.deepEqual(
      db
        .prepare('SELECT bill_id, quantity FROM bill_items WHERE order_item_id = ?')
        .all(cakeId)
        .map((row: any) => [row.bill_id, row.quantity]),
      [[open.bills[2].id, 2]],
    );
    assertBalanced(open.orderId, 'nobody paid');
    const afterAdd = billsOf(open.orderId);
    assert.equal(cents(afterAdd[2].subtotal), cents(open.bills[2].subtotal) + 9554);
    assert.equal(cents(afterAdd[0].subtotal), cents(open.bills[0].subtotal));
    const count = itemCount(open.orderId);
    const replayed = await add(open.orderId, {}, key);
    assert.equal(replayed.status, 200, 'a retry that lost the chosen check still replays');
    assert.equal(itemCount(open.orderId), count, 'a replay adds nothing');

    for (const discount of [
      undefined,
      { type: 'percentage', value: 7 },
      { type: 'amount', value: 20 },
    ]) {
      const label = `one guest paid, ${discount ? discount.type : 'no'} discount`;
      const split = await splitOrder(discount);
      assert.equal((await pay(split.bills[0])).status, 200);
      const before = billsOf(split.orderId);
      assert.equal(before[0].payment_status, 'paid');
      const wrong = await add(split.orderId, { split_bill_id: before[0].id });
      assert.equal(wrong.status, 409, 'a paid check takes no more items');
      assert.deepEqual(
        wrong.data.split_checks.map((check: any) => check.id),
        [before[1].id, before[2].id],
      );
      const result = await add(split.orderId, { split_bill_id: before[2].id });
      assert.equal(result.status, 200, JSON.stringify(result.data));
      assertBalanced(split.orderId, label);
      const after = billsOf(split.orderId);
      assert.deepEqual(after[0], before[0], `${label}: the paid check is untouched`);
      for (const field of [...SUMMED, 'balance', 'charges_breakdown'])
        assert.equal(after[1][field], before[1][field], `${label}: guest 2 keeps ${field}`);
      assert.equal(cents(after[2].subtotal), cents(before[2].subtotal) + 9554);

      const resplit = await call('POST', `/api/bills/${after[1].id}/split-check`, {
        checks: [
          {
            label: 'Guest 2',
            items: [{ order_item_id: split.coffee.id, quantity: 1 }],
          },
          {
            label: 'Guest 4',
            items: [{ order_item_id: split.toast.id, quantity: 1 }],
          },
        ],
      });
      assert.equal(resplit.status, 201, JSON.stringify(resplit.data));
      assertBalanced(split.orderId, `${label}, split again`);

      for (const bill of billsOf(split.orderId).filter((row) => cents(row.balance) > 0))
        assert.equal((await pay(bill)).status, 200);
      const closed = await add(split.orderId, { split_bill_id: before[2].id });
      assert.ok([400, 409].includes(closed.status), 'nothing can be added once everyone has paid');
    }

    const last = await splitOrder();
    await pay(last.bills[0]);
    await pay(last.bills[1]);
    const only = await add(last.orderId);
    assert.equal(only.status, 200, 'the only open check needs no choice');
    assertBalanced(last.orderId, 'one check left');
    assert.ok(billsOf(last.orderId)[2].total > last.bills[2].total);

    // A fee lowered since the split would come off one check for the whole order.
    const feeCut = await splitOrder();
    assert.equal((await pay(feeCut.bills[0])).status, 200);
    const feeBefore = { bills: billsOf(feeCut.orderId), items: itemCount(feeCut.orderId) };
    setting.run(
      'custom_charges',
      JSON.stringify([allCharges[0], charge('late_night', 'fixed', 1)]),
      now(),
    );
    const refused = await add(feeCut.orderId, { split_bill_id: feeCut.bills[2].id });
    setting.run('custom_charges', JSON.stringify(allCharges), now());
    assert.equal(refused.status, 409, 'a fee cannot go below zero');
    assert.deepEqual(billsOf(feeCut.orderId), feeBefore.bills, 'a refused add changes no check');
    assert.equal(itemCount(feeCut.orderId), feeBefore.items);

    db.prepare("UPDATE products SET tax_behavior = 'inclusive'").run();
    const inclusive = await splitOrder();
    assert.equal((await pay(inclusive.bills[0])).status, 200);
    assert.ok(cents(inclusive.bills[1].tax_amount) > 0, 'inclusive tax is still reported');
    const inclusiveBefore = billsOf(inclusive.orderId);
    const inclusiveAdd = await add(inclusive.orderId, {
      split_bill_id: inclusiveBefore[2].id,
    });
    assert.equal(inclusiveAdd.status, 200, JSON.stringify(inclusiveAdd.data));
    assertBalanced(inclusive.orderId, 'inclusive tax, one guest paid', true);
    const inclusiveAfter = billsOf(inclusive.orderId);
    assert.deepEqual(
      inclusiveAfter[0],
      inclusiveBefore[0],
      'inclusive: the paid check is untouched',
    );
    for (const field of [...SUMMED, 'balance'])
      assert.equal(inclusiveAfter[1][field], inclusiveBefore[1][field], `inclusive: ${field}`);
    assert.ok(cents(inclusiveAfter[2].tax_amount) > cents(inclusiveBefore[2].tax_amount));
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    closeDatabase();
  }
  console.log('split check add items: all assertions passed');
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
