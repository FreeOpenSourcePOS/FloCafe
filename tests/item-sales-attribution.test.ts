/**
 * Who each order line is credited to, through the real order, edit and table-move routes.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/item-sales-attribution.test.ts
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('node:assert/strict');
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-item-attribution-'));
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron')
    return { app: { isPackaged: true, getPath: () => testDir, getVersion: () => 'test' } };
  return originalLoad.apply(this, arguments as any);
};
process.env.JWT_SECRET = 'test-secret-item-attribution';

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
  now,
} = require('./helpers/test-setup');
const { orderRoutes } = require('../main/routes/orders');
const { tableRoutes } = require('../main/routes/tables');
const { getJWTSecret } = require('../main/routes/auth');
const { orderItemAddedBy } = require('../main/db-added-by-backfill');
const { uncreditLines } = require('../main/services/order-item-credit');
const jwt = require('jsonwebtoken');

async function main() {
  const db = initTestDb();
  const { userId: ownerId } = seedOwnerUser(db);
  const staff = (id: string) => {
    db.prepare(
      `INSERT INTO users (id, email, password, name, role, is_active, created_at, updated_at)
       VALUES (?, ?, 'x', ?, 'server', 1, ?, ?)`,
    ).run(id, `${id}@test.local`, id, now(), now());
    for (const permission of ['orders.item.edit', 'tables.transfer'])
      db.prepare(
        `INSERT OR REPLACE INTO user_permission_overrides
           (user_id, permission_id, effect, updated_by, created_at, updated_at)
         VALUES (?, ?, 'allow', ?, ?, ?)`,
      ).run(id, permission, ownerId, now(), now());
    const token = jwt.sign(
      { userId: id, email: `${id}@test.local`, role: 'server' },
      getJWTSecret(),
    );
    return { Authorization: `Bearer ${token}` };
  };
  const waiterA = staff('waiter-a');
  const waiterB = staff('waiter-b');
  const waiterC = staff('waiter-c');
  seedCategory(db, 'cat-b', 'Burgers');
  seedProduct(db, 'p-burger', 'cat-b', 'Burger', 200);
  seedProduct(db, 'p-fries', 'cat-b', 'Fries', 80);
  seedProduct(db, 'p-wrap', 'cat-b', 'Wrap', 150);

  const app = createApp({ '/api/orders': orderRoutes, '/api/tables': tableRoutes });
  const { baseUrl, server } = await startServer(app);

  let tableSeq = 0;
  const table = () => {
    const id = `tbl-${++tableSeq}`;
    seedTable(db, id, tableSeq);
    return id;
  };
  const call = async (url: string, method: string, headers: object, body: object) => {
    const res = await api(baseUrl, url, { method, headers, body });
    assert.ok(res.status < 300, `${method} ${url} → ${res.status} ${JSON.stringify(res.data)}`);
    return res.data;
  };
  const open = async (headers: object, quantity = 3) => {
    const tableId = table();
    const data = await call('/api/orders', 'POST', headers, {
      table_id: tableId,
      type: 'dine_in',
      items: [{ product_id: 'p-burger', quantity }],
    });
    return { tableId, orderId: data.order.id as number };
  };
  const lines = (orderId: number) =>
    db.prepare('SELECT * FROM order_items WHERE order_id = ? ORDER BY id').all(orderId) as any[];
  const live = (orderId: number) =>
    lines(orderId)
      .filter((line) => !['cancelled', 'voided', 'void_adjustment'].includes(line.status))
      .map((line) => [line.product_id, line.quantity, line.added_by]);
  let editSeq = 0;
  const edit = (headers: object, orderId: number, itemId: number, body: object) =>
    call(
      `/api/orders/${orderId}/items/${itemId}/edit`,
      'PATCH',
      { ...headers, 'Idempotency-Key': `edit-${++editSeq}` },
      { expected_edit_version: 0, ...body },
    );
  const setStarted = (itemId: number) =>
    db.prepare("UPDATE order_items SET status = 'preparing' WHERE id = ?").run(itemId);

  try {
    // The adder is credited, not whoever opened the order.
    const first = await open(waiterA);
    await call(`/api/orders/${first.orderId}/items`, 'POST', waiterB, {
      items: [{ product_id: 'p-fries', quantity: 1 }],
    });
    assert.deepEqual(live(first.orderId), [
      ['p-burger', 3, 'waiter-a'],
      ['p-fries', 1, 'waiter-b'],
    ]);

    // A pending quantity edit replaces the line and keeps its credit, up or down.
    for (const quantity of [2, 5]) {
      const order = await open(waiterA);
      const [line] = lines(order.orderId);
      await edit(waiterB, order.orderId, line.id, { quantity });
      assert.notEqual(lines(order.orderId).at(-1).id, line.id, 'the line was replaced');
      assert.deepEqual(live(order.orderId), [['p-burger', quantity, 'waiter-a']]);
    }

    // A started line: a decrease stays with A, the extra units belong to the editor.
    const decreased = await open(waiterA);
    setStarted(lines(decreased.orderId)[0].id);
    await edit(waiterB, decreased.orderId, lines(decreased.orderId)[0].id, { quantity: 2 });
    assert.deepEqual(live(decreased.orderId), [['p-burger', 2, 'waiter-a']]);

    const increased = await open(waiterA);
    setStarted(lines(increased.orderId)[0].id);
    await edit(waiterB, increased.orderId, lines(increased.orderId)[0].id, { quantity: 5 });
    assert.deepEqual(live(increased.orderId), [
      ['p-burger', 3, 'waiter-a'],
      ['p-burger', 2, 'waiter-b'],
    ]);

    const replaced = await open(waiterA);
    await edit(waiterB, replaced.orderId, lines(replaced.orderId)[0].id, {
      replacement: { product_id: 'p-wrap', quantity: 1 },
    });
    assert.deepEqual(live(replaced.orderId), [['p-wrap', 1, 'waiter-b']]);

    // Full and partial table moves by C keep the credit, on both parts of a split line.
    const source = await open(waiterA);
    await call(`/api/orders/${source.orderId}/items`, 'POST', waiterB, {
      items: [{ product_id: 'p-fries', quantity: 4 }],
    });
    const [burgers, fries] = lines(source.orderId);
    const target = await call(`/api/tables/${source.tableId}/transfer-items`, 'POST', waiterC, {
      target_table_id: table(),
      items: [{ item_id: burgers.id }, { item_id: fries.id, quantity: 1 }],
    });
    assert.deepEqual(live(source.orderId), [['p-fries', 3, 'waiter-b']]);
    assert.deepEqual(live(target.targetOrder.id), [
      ['p-burger', 3, 'waiter-a'],
      ['p-fries', 1, 'waiter-b'],
    ]);

    // Moving a line onto a colleague's order does not give it to that colleague.
    const mine = await open(waiterA);
    const theirs = await open(waiterB);
    const moved = lines(mine.orderId)[0];
    await call(`/api/orders/${mine.orderId}/items`, 'POST', waiterA, {
      items: [{ product_id: 'p-fries', quantity: 2 }],
    });
    await call(`/api/tables/${mine.tableId}/transfer-items`, 'POST', waiterC, {
      target_table_id: theirs.tableId,
      items: [{ item_id: moved.id, quantity: 1 }],
    });
    assert.deepEqual(live(theirs.orderId), [
      ['p-burger', 3, 'waiter-b'],
      ['p-burger', 1, 'waiter-a'],
    ]);

    // The backfill, run over the audit log these routes really wrote, agrees with live credit.
    const credits = () =>
      db
        .prepare(
          `SELECT id, added_by FROM order_items
           WHERE status != 'void_adjustment' ORDER BY id`,
        )
        .all();
    const expected = credits();
    db.exec('ALTER TABLE order_items DROP COLUMN added_by');
    orderItemAddedBy(db);
    assert.deepEqual(credits(), expected);

    // Orders nobody on staff took: only the named lines, or every line.
    const auto = await open(waiterA);
    await call(`/api/orders/${auto.orderId}/items`, 'POST', waiterB, {
      items: [{ product_id: 'p-fries', quantity: 1 }],
    });
    uncreditLines(auto.orderId, new Set([lines(auto.orderId)[1].id]));
    assert.deepEqual(
      lines(auto.orderId).map((line) => line.added_by),
      ['waiter-a', null],
    );
    uncreditLines(auto.orderId);
    assert.deepEqual(
      lines(auto.orderId).map((line) => line.added_by),
      [null, null],
    );

    console.log('item-sales-attribution: all assertions passed');
  } finally {
    server.close();
    closeDatabase();
  }
}

main().catch((err) => {
  console.error('Test crashed:', err);
  process.exit(1);
});
