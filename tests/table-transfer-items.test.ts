/**
 * Moving items, or part of a line, from one dine-in table's open order to another.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/table-transfer-items.test.ts
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('node:assert/strict');
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-transfer-items-'));
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron')
    return { app: { isPackaged: true, getPath: () => testDir, getVersion: () => 'test' } };
  return originalLoad.apply(this, arguments as any);
};
process.env.JWT_SECRET = 'test-secret-transfer-items';

const {
  initTestDb,
  createApp,
  startServer,
  api,
  closeDatabase,
  seedOwnerUser,
  seedCategory,
  seedProduct,
  seedTable,
  installAndActivateTestTaxPack,
  now,
} = require('./helpers/test-setup');
const { orderRoutes } = require('../main/routes/orders');
const { billRoutes } = require('../main/routes/bills');
const { tableRoutes } = require('../main/routes/tables');
const { getJWTSecret } = require('../main/routes/auth');
const { changeContextMiddleware } = require('../main/services/change-context');
const { splitOrderItem } = require('../main/services/split-order-item');
const express = require('express');
const jwt = require('jsonwebtoken');
const dualRatePack = require('./fixtures/synthetic-dual-rate-pack.json');

async function main() {
  const db = initTestDb();
  installAndActivateTestTaxPack(db, {
    ...dualRatePack,
    id: 'test-in-pack',
    country: 'IN',
    currency: 'INR',
    publisher: 'FreeOpenSourcePOS',
  });
  const { authHeader } = seedOwnerUser(db);
  db.prepare(
    `INSERT INTO users (id, email, password, name, role, is_active, created_at, updated_at)
     VALUES ('chef-1', 'chef@test.local', 'x', 'Chef', 'chef', 1, ?, ?)`,
  ).run(now(), now());
  const chefHeader = {
    Authorization: `Bearer ${jwt.sign({ userId: 'chef-1', email: 'chef@test.local', role: 'chef' }, getJWTSecret())}`,
  };
  seedCategory(db, 'cat-x', 'Transfer');
  seedProduct(db, 'p-excl', 'cat-x', 'Exclusive', 33.33, {
    tax_category_id: 'standard',
    tax_behavior: 'exclusive',
    track_inventory: true,
    stock_quantity: 100000,
  });
  seedProduct(db, 'p-incl', 'cat-x', 'Inclusive', 10.01, {
    tax_category_id: 'standard',
    tax_behavior: 'inclusive',
  });
  seedProduct(db, 'p-kg', 'cat-x', 'Weighed', 19.99, {
    sale_unit: 'kg',
    allow_fractional_quantity: true,
    weight_precision: 3,
  });
  db.prepare(
    `INSERT INTO addon_groups (id, name, is_active, created_at, updated_at) VALUES ('g-1', 'Extras', 1, ?, ?)`,
  ).run(now(), now());
  db.prepare(
    `INSERT INTO addons (id, addon_group_id, name, price, is_active, track_inventory, stock_quantity, max_quantity, created_at, updated_at)
     VALUES ('a-1', 'g-1', 'Cheese', 3.35, 1, 1, 100000, 5, ?, ?)`,
  ).run(now(), now());
  db.prepare(
    `INSERT INTO addon_group_product (addon_group_id, product_id) VALUES ('g-1', 'p-excl')`,
  ).run();

  const app = createApp({
    '/api/orders': orderRoutes,
    '/api/bills': billRoutes,
    '/api/tables': tableRoutes,
  });
  const outer = express();
  outer.use(changeContextMiddleware('pos'));
  outer.use(app);
  const { baseUrl, server } = await startServer(outer);

  let tableSeq = 0;
  const table = () => {
    const id = `tbl-${++tableSeq}`;
    seedTable(db, id, tableSeq);
    return id;
  };
  const createOrder = async (tableId: string | null, items: any[], extra: object = {}) => {
    const res = await api(baseUrl, '/api/orders', {
      method: 'POST',
      headers: authHeader,
      body: { table_id: tableId, type: 'dine_in', items, ...extra },
    });
    assert.equal(res.status, 201, JSON.stringify(res.data));
    return res.data.order;
  };
  const transfer = (source: string, body: object, headers: object = authHeader) =>
    api(baseUrl, `/api/tables/${source}/transfer-items`, { method: 'POST', body, headers });
  const orderRow = (id: number) => db.prepare('SELECT * FROM orders WHERE id = ?').get(id) as any;
  const itemRows = (orderId: number) =>
    db.prepare('SELECT * FROM order_items WHERE order_id = ? ORDER BY id').all(orderId) as any[];
  const addonRows = (itemId: number) =>
    db.prepare('SELECT * FROM order_item_addons WHERE order_item_id = ?').all(itemId) as any[];
  const tableStatus = (id: string) =>
    (db.prepare('SELECT status FROM tables WHERE id = ?').get(id) as any).status;
  const count = (name: string) => (db.prepare(`SELECT COUNT(*) AS n FROM ${name}`).get() as any).n;
  const stock = () => ({
    product: (
      db.prepare("SELECT stock_quantity AS q FROM products WHERE id = 'p-excl'").get() as any
    ).q,
    addon: (db.prepare("SELECT stock_quantity AS q FROM addons WHERE id = 'a-1'").get() as any).q,
    movements: count('inventory_movements'),
  });
  const minor = (value: unknown) => Math.round(Number(value || 0) * 100);
  const snapshot = () =>
    JSON.stringify(
      [
        'orders',
        'order_items',
        'order_item_addons',
        'bills',
        'tables',
        'order_audit_log',
        'audit_log',
      ].map((name) => db.prepare(`SELECT * FROM ${name} ORDER BY id`).all()),
    );

  let passed = 0;
  let failed = 0;
  const test = async (name: string, run: () => Promise<void>) => {
    try {
      await run();
      passed++;
      console.log(`  ✓ ${name}`);
    } catch (error: any) {
      failed++;
      console.log(
        `  ✗ ${name}\n    ${String(error.message).split('\n').slice(0, 8).join('\n    ')}`,
      );
    }
  };

  const three = () => [
    { product_id: 'p-excl', quantity: 3, addons: [{ id: 'a-1', quantity: 1 }] },
    { product_id: 'p-incl', quantity: 3, special_instructions: 'no ice' },
  ];

  await test('empty target: a whole line moves to a new dine-in order, unchanged', async () => {
    const [from, to] = [table(), table()];
    const order = await createOrder(from, three());
    const [first, second] = itemRows(order.id);
    db.prepare("UPDATE order_items SET status = 'preparing' WHERE id = ?").run(second.id);
    const before = stock();
    const res = await transfer(from, { target_table_id: to, items: [{ item_id: second.id }] });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    const target = orderRow(res.data.targetOrder.id);
    assert.notEqual(target.id, order.id);
    assert.equal(target.table_id, to);
    assert.equal(target.type, 'dine_in');
    assert.notEqual(target.order_number, order.order_number);
    assert.equal(tableStatus(to), 'occupied');
    assert.equal(tableStatus(from), 'occupied');
    const [moved] = itemRows(target.id);
    // Document-rounded snapshots are renumbered by every retotal of their order.
    const unnumbered = (row: any) => ({
      ...row,
      order_id: order.id,
      tax_snapshot: row.tax_snapshot.replace(/"lineId":"[^"]*"/, ''),
    });
    assert.deepEqual(unnumbered(moved), unnumbered({ ...second, status: 'preparing' }));
    assert.deepEqual(
      itemRows(order.id).map((row) => row.id),
      [first.id],
    );
    assert.deepEqual(stock(), before);
    assert.equal(minor(orderRow(order.id).total) + minor(target.total), minor(order.total));
    assert.equal(minor(target.subtotal), minor(second.subtotal));
    assert.equal(minor(target.tax_amount), minor(second.tax_amount));
    assert.equal(count('kot_print_failures'), 0);
  });

  await test('occupied target: the line joins the open order and both totals are recalculated', async () => {
    const [from, to] = [table(), table()];
    const source = await createOrder(from, three());
    const target = await createOrder(to, [{ product_id: 'p-incl', quantity: 1 }]);
    const [first] = itemRows(source.id);
    const orders = count('orders');
    const res = await transfer(from, { target_table_id: to, items: [{ item_id: first.id }] });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.equal(res.data.targetOrder.id, target.id);
    assert.equal(count('orders'), orders);
    assert.equal(itemRows(target.id).length, 2);
    assert.equal(addonRows(first.id).length, 1);
    assert.equal(
      minor(orderRow(source.id).total) + minor(orderRow(target.id).total),
      minor(source.total) + minor(target.total),
    );
  });

  for (const [productId, addons] of [
    ['p-excl', [{ id: 'a-1', quantity: 1 }]],
    ['p-incl', []],
  ] as const) {
    await test(`partial split of ${productId} adds up exactly to the original line`, async () => {
      const [from, to] = [table(), table()];
      const order = await createOrder(from, [{ product_id: productId, quantity: 3, addons }]);
      const [line] = itemRows(order.id);
      // Item discount and ingredient cost that do not divide by three.
      db.prepare(
        `UPDATE order_items SET discount_amount = 1, ingredient_cost = 10, ingredient_cost_known = 1,
           recipe_snapshot = ? WHERE id = ?`,
      ).run(
        JSON.stringify({
          cost_known: true,
          total_ingredient_cost: 10,
          components: [{ supply_id: 's', quantity: 1, unit_cost: 10, line_cost: 10 }],
        }),
        line.id,
      );
      const original = itemRows(order.id)[0];
      const originalAddons = addonRows(line.id);
      const before = stock();
      const res = await transfer(from, {
        target_table_id: to,
        items: [{ item_id: line.id, quantity: 1 }],
      });
      assert.equal(res.status, 200, JSON.stringify(res.data));
      const [kept] = itemRows(order.id);
      const [moved] = itemRows(res.data.targetOrder.id);
      assert.equal(kept.id, line.id);
      assert.deepEqual([kept.quantity, moved.quantity], [2, 1]);
      for (const column of [
        'subtotal',
        'tax_amount',
        'discount_amount',
        'total',
        'ingredient_cost',
      ])
        assert.equal(minor(kept[column]) + minor(moved[column]), minor(original[column]), column);
      for (const column of ['unit_price', 'status', 'tax_type', 'created_at', 'product_name'])
        assert.equal(moved[column], original[column], column);
      assert.equal(
        kept.inventory_deducted_quantity + moved.inventory_deducted_quantity,
        original.inventory_deducted_quantity,
      );
      // Each order rounds its own tax, so a component may sit one minor unit away.
      const components = (row: any) =>
        JSON.parse(row.tax_breakdown).map((entry: any) => minor(entry.amount));
      for (const row of [kept, moved])
        assert.equal(
          components(row).reduce((sum: number, value: number) => sum + value, 0),
          minor(row.tax_amount),
        );
      components(original).forEach((value: number, i: number) =>
        assert.ok(Math.abs(components(kept)[i] + components(moved)[i] - value) <= 1),
      );
      const snap = (row: any) => JSON.parse(row.tax_snapshot).lines[0];
      for (const field of ['taxAmount', 'taxableBase', 'grossAmount'])
        assert.equal(
          minor(snap(kept)[field]) + minor(snap(moved)[field]),
          minor(snap(original)[field]),
          field,
        );
      const recipe = (row: any) => JSON.parse(row.recipe_snapshot);
      assert.equal(recipe(kept).components[0].quantity + recipe(moved).components[0].quantity, 1);
      assert.equal(recipe(moved).total_ingredient_cost, moved.ingredient_cost);
      if (addons.length) {
        const [keptAddon] = addonRows(kept.id);
        const [movedAddon] = addonRows(moved.id);
        assert.equal(movedAddon.price, originalAddons[0].price);
        assert.equal(
          keptAddon.inventory_deducted_quantity + movedAddon.inventory_deducted_quantity,
          originalAddons[0].inventory_deducted_quantity,
        );
      }
      assert.deepEqual(stock(), before);
      // Cancelling both halves returns exactly what the whole line took.
      for (const [orderId, itemId] of [
        [order.id, kept.id],
        [res.data.targetOrder.id, moved.id],
      ]) {
        db.prepare('UPDATE order_items SET recipe_snapshot = NULL WHERE id = ?').run(itemId);
        const cancel = await api(baseUrl, `/api/orders/${orderId}/items/${itemId}/cancel`, {
          method: 'PATCH',
          body: {},
          headers: authHeader,
        });
        assert.equal(cancel.status, 200, JSON.stringify(cancel.data));
      }
      assert.equal(stock().product, before.product + original.inventory_deducted_quantity);
      assert.equal(
        stock().addon,
        before.addon + (originalAddons[0]?.inventory_deducted_quantity ?? 0),
      );
    });
  }

  await test('the split itself is exact to the minor unit, tax components included', async () => {
    for (const [productId, quantity, part] of [
      ['p-excl', 3, 1],
      ['p-incl', 7, 3],
    ] as const) {
      const order = await createOrder(table(), [{ product_id: productId, quantity }]);
      const [original] = itemRows(order.id);
      const newId = splitOrderItem(db, original, part, order.id, 2);
      const [kept, moved] = itemRows(order.id);
      assert.equal(moved.id, newId);
      for (const column of ['subtotal', 'tax_amount', 'discount_amount', 'total'])
        assert.equal(minor(kept[column]) + minor(moved[column]), minor(original[column]), column);
      const amounts = (row: any) =>
        [...JSON.parse(row.tax_breakdown), ...JSON.parse(row.tax_snapshot).lines[0].components].map(
          (entry: any) => minor(entry.amount),
        );
      assert.deepEqual(
        amounts(kept).map((value: number, i: number) => value + amounts(moved)[i]),
        amounts(original),
      );
      const raw = (row: any) =>
        JSON.parse(row.tax_snapshot).lines[0].components.reduce(
          (sum: number, c: any) => sum + Number(c.amount) + Number(c.roundingRemainder || 0),
          0,
        );
      assert.ok(Math.abs(raw(kept) + raw(moved) - raw(original)) < 1e-9);
    }
  });

  await test('a repeated request does not move a partial quantity twice', async () => {
    const [from, to] = [table(), table()];
    const order = await createOrder(from, [{ product_id: 'p-incl', quantity: 3 }]);
    const [line] = itemRows(order.id);
    const body = {
      target_table_id: to,
      items: [{ item_id: line.id, quantity: 1, expected_quantity: 3 }],
    };
    assert.equal((await transfer(from, body)).status, 200);
    const repeated = await transfer(from, body);
    assert.equal(repeated.status, 409);
    assert.equal(repeated.data.code, 'TRANSFER_STALE_ITEMS');
    assert.equal(itemRows(order.id)[0].quantity, 2);
  });

  await test('a weighed line splits by a fraction within its precision', async () => {
    const [from, to] = [table(), table()];
    const order = await createOrder(from, [{ product_id: 'p-kg', quantity: 1 }]);
    const [line] = itemRows(order.id);
    const tooFine = await transfer(from, {
      target_table_id: to,
      items: [{ item_id: line.id, quantity: 0.0001 }],
    });
    assert.equal(tooFine.status, 400, JSON.stringify(tooFine.data));
    const res = await transfer(from, {
      target_table_id: to,
      items: [{ item_id: line.id, quantity: 0.333 }],
    });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    const [kept] = itemRows(order.id);
    const [moved] = itemRows(res.data.targetOrder.id);
    assert.deepEqual([kept.quantity, moved.quantity], [0.667, 0.333]);
    assert.equal(minor(kept.total) + minor(moved.total), minor(line.total));
  });

  await test('last line to an empty table is refused in favour of Move order', async () => {
    const [from, to] = [table(), table()];
    const order = await createOrder(from, [{ product_id: 'p-incl', quantity: 2 }]);
    const [line] = itemRows(order.id);
    const state = snapshot();
    const res = await transfer(from, { target_table_id: to, items: [{ item_id: line.id }] });
    assert.equal(res.status, 409, JSON.stringify(res.data));
    assert.equal(res.data.code, 'TRANSFER_USE_MOVE_ORDER');
    assert.match(res.data.error, /Move order/);
    assert.equal(snapshot(), state);
  });

  await test('last line to an occupied table closes the source order without cancelling items', async () => {
    const [from, to] = [table(), table()];
    const source = await createOrder(from, [{ product_id: 'p-excl', quantity: 2 }]);
    const target = await createOrder(to, [{ product_id: 'p-incl', quantity: 1 }]);
    const [line] = itemRows(source.id);
    const before = stock();
    const res = await transfer(from, { target_table_id: to, items: [{ item_id: line.id }] });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.equal(res.data.sourceOrderClosed, true);
    const closed = orderRow(source.id);
    assert.equal(closed.status, 'cancelled');
    assert.equal(minor(closed.total), 0);
    assert.equal(tableStatus(from), 'available');
    const moved = itemRows(target.id).find((row) => row.id === line.id);
    assert.equal(moved.status, line.status);
    assert.deepEqual(stock(), before);
  });

  await test('missed kitchen tickets follow the line and editing it still works', async () => {
    const [from, to] = [table(), table()];
    const order = await createOrder(from, three());
    const [first, second] = itemRows(order.id);
    db.prepare(
      `INSERT INTO kot_print_failures (order_id, station_id, station_name, item_ids, not_sent, created_at)
       VALUES (?, NULL, 'Kitchen', ?, 1, ?)`,
    ).run(order.id, JSON.stringify([first.id, second.id]), now());
    const res = await transfer(from, {
      target_table_id: to,
      items: [{ item_id: first.id, quantity: 1 }],
    });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    const [moved] = itemRows(res.data.targetOrder.id);
    const rows = db.prepare('SELECT * FROM kot_print_failures ORDER BY id').all() as any[];
    assert.deepEqual(
      rows.map((row) => [row.order_id, JSON.parse(row.item_ids)]),
      [
        [order.id, [first.id, second.id]],
        [res.data.targetOrder.id, [moved.id]],
      ],
    );
    const whole = await transfer(from, { target_table_id: to, items: [{ item_id: second.id }] });
    assert.equal(whole.status, 200, JSON.stringify(whole.data));
    const after = db.prepare('SELECT * FROM kot_print_failures ORDER BY id').all() as any[];
    assert.deepEqual(
      after.map((row) => [row.order_id, JSON.parse(row.item_ids)]),
      [
        [order.id, [first.id]],
        [res.data.targetOrder.id, [moved.id]],
        [res.data.targetOrder.id, [second.id]],
      ],
    );
    const listed = await api(baseUrl, `/api/orders/${res.data.targetOrder.id}`, {
      headers: authHeader,
    });
    const listedItem = listed.data.order.items.find((item: any) => item.id === second.id);
    const edit = await api(
      baseUrl,
      `/api/orders/${res.data.targetOrder.id}/items/${second.id}/edit`,
      {
        method: 'PATCH',
        headers: { ...authHeader, 'Idempotency-Key': 'edit-moved-line' },
        body: { quantity: 2, expected_edit_version: listedItem.edit_version },
      },
    );
    assert.equal(edit.status, 200, JSON.stringify(edit.data));
    db.prepare('DELETE FROM kot_print_failures').run();
  });

  await test('an unpaid, unprinted bill follows the new totals', async () => {
    const [from, to] = [table(), table()];
    const order = await createOrder(from, three());
    const bill = await api(baseUrl, '/api/bills/generate', {
      method: 'POST',
      headers: authHeader,
      body: { order_id: order.id },
    });
    assert.ok([200, 201].includes(bill.status), JSON.stringify(bill.data));
    const [first] = itemRows(order.id);
    const res = await transfer(from, { target_table_id: to, items: [{ item_id: first.id }] });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    const row = db.prepare('SELECT * FROM bills WHERE order_id = ?').get(order.id) as any;
    assert.equal(minor(row.subtotal), minor(orderRow(order.id).subtotal));
    assert.equal(minor(row.total), minor(row.balance));
  });

  await test('the move is audited with items, quantities, tables and orders', async () => {
    const [from, to] = [table(), table()];
    const order = await createOrder(from, three());
    const [first] = itemRows(order.id);
    const res = await transfer(from, {
      target_table_id: to,
      items: [{ item_id: first.id, quantity: 2 }],
    });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    const entry = db
      .prepare(
        "SELECT * FROM audit_log WHERE action = 'table.items_moved' ORDER BY id DESC LIMIT 1",
      )
      .get() as any;
    assert.equal(entry.actor_id, 'owner-test-001');
    const details = JSON.parse(entry.details_json);
    assert.equal(details.from_order_id, order.id);
    assert.equal(details.to_order_id, res.data.targetOrder.id);
    assert.deepEqual(
      details.items.map((item: any) => [item.item_id, item.quantity]),
      [[first.id, 2]],
    );
    assert.ok(details.from_table && details.to_table);
  });

  await test('refuses staff without the move permission', async () => {
    const [from, to] = [table(), table()];
    const order = await createOrder(from, three());
    const [first] = itemRows(order.id);
    const res = await transfer(
      from,
      { target_table_id: to, items: [{ item_id: first.id }] },
      chefHeader,
    );
    assert.equal(res.status, 403, JSON.stringify(res.data));
  });

  await test('refuses bad requests, targets and lines, leaving both orders alone', async () => {
    const [from, to, occupied, inactive, held, reserved] = [1, 2, 3, 4, 5, 6].map(table);
    const order = await createOrder(from, three());
    await createOrder(occupied, three());
    const [first, second] = itemRows(order.id);
    db.prepare('UPDATE tables SET is_active = 0 WHERE id = ?').run(inactive);
    db.prepare("UPDATE tables SET status = 'held' WHERE id = ?").run(held);
    db.prepare("UPDATE tables SET status = 'reserved' WHERE id = ?").run(reserved);
    const state = snapshot();
    const move = (items: unknown, target: string = to) =>
      transfer(from, { target_table_id: target, items });
    const cases: Array<[string, any, number]> = [
      ['same table', () => move([{ item_id: first.id }], from), 400],
      ['no items', () => move([]), 400],
      ['unknown target', () => move([{ item_id: first.id }], 'nope'), 404],
      ['inactive target', () => move([{ item_id: first.id }], inactive), 400],
      ['held target', () => move([{ item_id: first.id }], held), 409],
      ['reserved target', () => move([{ item_id: first.id }], reserved), 409],
      ['unknown item', () => move([{ item_id: 999999 }]), 404],
      ['zero quantity', () => move([{ item_id: first.id, quantity: 0 }]), 400],
      ['negative quantity', () => move([{ item_id: first.id, quantity: -1 }]), 400],
      ['too many', () => move([{ item_id: first.id, quantity: 4 }]), 400],
      ['fraction of a whole item', () => move([{ item_id: first.id, quantity: 1.5 }]), 400],
      ['text quantity', () => move([{ item_id: first.id, quantity: '1' }]), 400],
      ['same line twice', () => move([{ item_id: first.id }, { item_id: first.id }]), 400],
      [
        'wrong order id',
        () =>
          transfer(from, { target_table_id: to, order_id: 999999, items: [{ item_id: first.id }] }),
        404,
      ],
    ];
    for (const [name, run, status] of cases) {
      const res = await run();
      assert.equal(res.status, status, `${name}: ${JSON.stringify(res.data)}`);
    }
    assert.equal(snapshot(), state);
    for (const status of ['cancelled', 'voided', 'void_adjustment', 'refunded']) {
      db.prepare('UPDATE order_items SET status = ? WHERE id = ?').run(status, second.id);
      const res = await move([{ item_id: second.id }]);
      assert.equal(res.status, 409, `${status}: ${JSON.stringify(res.data)}`);
    }
  });

  const locks: Array<[string, (orderId: number) => void]> = [];
  const billFor = (orderId: number, column: string, value: unknown) => {
    db.prepare(
      `INSERT INTO bills (bill_number, order_id, total, balance, created_at, updated_at)
       VALUES (?, ?, 10, 10, ?, ?)`,
    ).run(`B-${orderId}`, orderId, now(), now());
    db.prepare(`UPDATE bills SET ${column} = ? WHERE order_id = ?`).run(value, orderId);
  };
  for (const [name, column, value] of [
    ['a payment', 'paid_amount', 5],
    ['a paid bill', 'payment_status', 'paid'],
    ['a refunded bill', 'payment_status', 'refunded'],
    ['a split bill', 'split_group_id', 'grp'],
    ['a printed bill', 'printed_at', '2026-01-01 00:00:00'],
    ['a bill discount', 'discount_amount', 1],
  ] as Array<[string, string, unknown]>)
    locks.push([name, (id) => billFor(id, column, value)]);
  const setOrder = (column: string, value: unknown) => (id: number) => {
    db.prepare(`UPDATE orders SET ${column} = ? WHERE id = ?`).run(value, id);
  };
  locks.push(
    ['an order discount', setOrder('discount_amount', 1)],
    ['a coupon', setOrder('coupon_code', 'SAVE')],
    ['an unreleased schedule', setOrder('release_status', 'scheduled')],
    ['a takeaway type', setOrder('type', 'takeaway')],
    ['an online platform', setOrder('online_platform', 'swiggy')],
    ['an external order id', setOrder('external_order_id', 'X1')],
    [
      'an inbox order',
      (id) => {
        db.prepare(
          `INSERT INTO channel_orders (id, gateway_order_id, source, order_type, display_number, payload_json, status, order_id, received_at, expires_at)
           VALUES (?, ?, 'qr', 'dine_in', '1', '{}', 'accepted', ?, ?, ?)`,
        ).run(`c-${id}`, `g-${id}`, id, now(), now());
      },
    ],
    [
      'an API order',
      (id) => {
        db.prepare(
          `INSERT INTO integration_order_origins (order_id, external_system, api_key_id, created_at) VALUES (?, 'x', 'k', ?)`,
        ).run(id, now());
      },
    ],
  );
  for (const [name, lock] of locks) {
    await test(`refuses when either order has ${name}`, async () => {
      for (const side of ['source', 'target']) {
        const [from, to] = [table(), table()];
        const source = await createOrder(from, three());
        const target = await createOrder(to, three());
        lock(side === 'source' ? source.id : target.id);
        const [first] = itemRows(source.id);
        const state = snapshot();
        const res = await transfer(from, { target_table_id: to, items: [{ item_id: first.id }] });
        assert.equal(res.status, 409, `${side}: ${JSON.stringify(res.data)}`);
        assert.equal(res.data.code, 'TRANSFER_ORDER_LOCKED', side);
        assert.equal(snapshot(), state, side);
      }
    });
  }

  await test('a failure part way leaves both orders unchanged', async () => {
    const [from, to] = [table(), table()];
    const order = await createOrder(from, three());
    const [first] = itemRows(order.id);
    db.exec(`CREATE TRIGGER fail_transfer BEFORE INSERT ON audit_log
      WHEN NEW.action = 'table.items_moved' BEGIN SELECT RAISE(ABORT, 'forced'); END`);
    try {
      const state = snapshot();
      const res = await transfer(from, {
        target_table_id: to,
        items: [{ item_id: first.id, quantity: 1 }],
      });
      assert.equal(res.status, 500, JSON.stringify(res.data));
      assert.equal(snapshot(), state);
      assert.equal(tableStatus(to), 'available');
    } finally {
      db.exec('DROP TRIGGER fail_transfer');
    }
  });

  server.close();
  closeDatabase();
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
