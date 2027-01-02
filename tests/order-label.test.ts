/**
 * Optional temporary order label: migration, create/edit validation, hold and resume, KDS
 * payloads, search and personal-data handling.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/order-label.test.ts
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-order-label-'));
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron')
    return { app: { isPackaged: true, getPath: () => testDir, getVersion: () => 'test' } };
  return originalLoad.apply(this, arguments as any);
};
process.env.KDS_PORT = String(20000 + (process.pid % 20000));

const {
  createApp,
  startServer,
  seedOwnerUser,
  seedCategory,
  seedProduct,
  seedTable,
  api,
  assertOrThrow,
  assertEqualOrThrow,
} = require('./helpers/test-setup');
const {
  initDatabase,
  getDatabase,
  getCurrentSchemaVersion,
  MIGRATIONS,
  closeDatabase,
  projectKdsOrder,
  now,
} = require('../main/db');
const jwt = require('jsonwebtoken');
const request = require('supertest');

const columnsOf = (table: string) =>
  (getDatabase().pragma(`table_info(${table})`) as { name: string }[]).map((c) => c.name);

async function main() {
  // Upgrade: a store at v170 with an order and a held cart keeps both.
  const all = MIGRATIONS.slice();
  MIGRATIONS.length = 0;
  MIGRATIONS.push(...all.filter((m: any) => m.version <= 170));
  initDatabase();
  assertEqualOrThrow(getCurrentSchemaVersion(), 170, 'store starts at v170');
  getDatabase().exec(`
    INSERT INTO orders (order_number, type, status) VALUES ('OLD-1', 'takeaway', 'completed');
    INSERT INTO held_orders (id, table_id, items) VALUES ('ho-old', 't-old', '[]');
  `);
  closeDatabase();
  MIGRATIONS.length = 0;
  MIGRATIONS.push(...all);
  initDatabase();
  assertEqualOrThrow(getCurrentSchemaVersion(), 172, 'upgraded to the latest schema');
  for (const table of ['orders', 'held_orders'])
    assertOrThrow(columnsOf(table).includes('order_label'), `${table}.order_label added`);
  assertEqualOrThrow(
    getDatabase().prepare("SELECT order_label FROM orders WHERE order_number = 'OLD-1'").get()
      .order_label,
    null,
    'existing order keeps a NULL label',
  );
  assertEqualOrThrow(
    getDatabase().prepare("SELECT COUNT(*) AS n FROM held_orders WHERE id = 'ho-old'").get().n,
    1,
    'existing held cart survives',
  );
  closeDatabase();

  // Fresh database.
  fs.rmSync(testDir, { recursive: true, force: true });
  fs.mkdirSync(testDir, { recursive: true });
  initDatabase();
  const db = getDatabase();
  assertEqualOrThrow(getCurrentSchemaVersion(), 172, 'fresh install is at the latest schema');
  for (const table of ['orders', 'held_orders'])
    assertOrThrow(columnsOf(table).includes('order_label'), `fresh ${table}.order_label`);

  for (const [key, value] of [
    ['country', 'IN'],
    ['timezone', 'Asia/Kolkata'],
    ['currency', 'INR'],
  ])
    db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(key, value);
  const { userId, authHeader } = seedOwnerUser(db);
  seedCategory(db, 'cat-ol', 'Food');
  seedProduct(db, 'p-ol', 'cat-ol', 'Coffee', 100);
  seedTable(db, 'tbl-ol', 7);

  const { orderRoutes } = require('../main/routes/orders');
  const { billRoutes } = require('../main/routes/bills');
  const { heldOrderRoutes } = require('../main/routes/held-orders');
  const { kdsRoutes } = require('../main/routes/kds');
  const app = createApp({
    '/api/orders': orderRoutes,
    '/api/bills': billRoutes,
    '/api/held-orders': heldOrderRoutes,
    '/api/kds': kdsRoutes,
  });
  const { baseUrl, server } = await startServer(app);
  const post = (url: string, body: unknown) =>
    api(baseUrl, url, { method: 'POST', headers: authHeader, body });
  const get = (url: string) => api(baseUrl, url, { headers: authHeader });
  const items = [{ product_id: 'p-ol', quantity: 1 }];
  const create = (extra: Record<string, unknown>) =>
    post('/api/orders', { type: 'takeaway', items, ...extra });
  const stored = (id: number) =>
    db.prepare('SELECT order_label FROM orders WHERE id = ?').get(id).order_label;

  try {
    const made = await create({ order_label: '  KA 01\r\nAB\t\u00001234\u2028 ' });
    assertEqualOrThrow(made.status, 201, 'order with a label is created');
    const orderId = made.data.order.id;
    assertEqualOrThrow(made.data.order.order_label, 'KA 01 AB 1234', 'label cleaned and returned');
    for (const blank of ['   ', '\n\t', '', null]) {
      const res = await create({ order_label: blank });
      assertEqualOrThrow(stored(res.data.order.id), null, 'blank label becomes NULL');
    }
    const unlabelled = await create({});
    assertEqualOrThrow(stored(unlabelled.data.order.id), null, 'no label stores NULL');
    assertEqualOrThrow(
      (await create({ order_label: 'x'.repeat(60) })).status,
      201,
      '60 characters accepted',
    );
    const count = () => db.prepare('SELECT COUNT(*) AS n FROM orders').get().n;
    const before = count();
    for (const bad of ['x'.repeat(61), 12, true, ['a'], { a: 1 }]) {
      const res = await create({ order_label: bad });
      assertEqualOrThrow(res.status, 400, `rejects ${JSON.stringify(bad).slice(0, 20)}`);
    }
    assertEqualOrThrow(count(), before, 'rejected creates write nothing');
    const dt = await create({ type: 'drive_through', order_label: 'ignored' });
    if (dt.status === 201)
      assertEqualOrThrow(stored(dt.data.order.id), null, 'drive-through stores no label');

    // Edit on the open order, alongside added items.
    const edit = (body: Record<string, unknown>) =>
      post(`/api/orders/${orderId}/items`, { items, ...body });
    assertEqualOrThrow((await edit({})).status, 200, 'append without label');
    assertEqualOrThrow(stored(orderId), 'KA 01 AB 1234', 'omitted label is kept');
    const changed = await edit({ order_label: 'Buzzer 12' });
    assertEqualOrThrow(changed.data.order.order_label, 'Buzzer 12', 'label edited');
    const itemCount = () =>
      db.prepare('SELECT COUNT(*) AS n FROM order_items WHERE order_id = ?').get(orderId).n;
    const itemsBefore = itemCount();
    assertEqualOrThrow((await edit({ order_label: 'y'.repeat(61) })).status, 400, 'long edit');
    assertEqualOrThrow((await edit({ order_label: 5 })).status, 400, 'non-text edit');
    assertEqualOrThrow(itemCount(), itemsBefore, 'rejected edit adds no items');
    assertEqualOrThrow((await edit({ order_label: '' })).status, 200, 'clear label');
    assertEqualOrThrow(stored(orderId), null, 'label cleared');
    await edit({ order_label: 'Tent <5>' });

    // Order, list, search and bill payloads.
    assertEqualOrThrow((await get(`/api/orders/${orderId}`)).data.order.order_label, 'Tent <5>');
    const found = await get('/api/orders?search=tent%20%3C5');
    assertOrThrow(
      found.data.orders.some((o: any) => o.id === orderId),
      'orders search finds the label',
    );
    const bill = await post('/api/bills/generate', { order_id: orderId });
    assertOrThrow(bill.status < 300, 'bill generated');
    const fetched = await get(`/api/bills/${bill.data.bill.id}`);
    assertEqualOrThrow(fetched.data.bill.order.order_label, 'Tent <5>', 'bill order has label');

    // Embedded KDS payloads.
    const kds = await get('/api/kds/orders');
    assertEqualOrThrow(
      kds.data.orders.find((o: any) => o.id === orderId)?.order_label,
      'Tent <5>',
      'embedded KDS orders carry the label',
    );
    db.prepare(
      `INSERT INTO kitchen_stations (id, name, category_ids, is_active, created_at, updated_at)
       VALUES ('st-ol', 'Pass', ?, 1, ?, ?)`,
    ).run(JSON.stringify(['cat-ol']), now(), now());
    const display = await get('/api/kds/display?station_id=st-ol');
    assertEqualOrThrow(
      display.data.orders.find((o: any) => o.order_id === orderId)?.order_label,
      'Tent <5>',
      'station display carries the label',
    );
    assertEqualOrThrow(
      projectKdsOrder({ order_label: 'A', total: 1 }, true).order_label,
      'A',
      'kitchen-only payload keeps the label',
    );

    // Standalone KDS server builds its own payload.
    const { startKdsServer, stopKdsServer, getKdsPort } = require('../main/kds-server');
    const { getJWTSecret } = require('../main/routes/auth');
    await startKdsServer();
    try {
      const token = jwt.sign({ userId, role: 'owner' }, getJWTSecret(), { expiresIn: '1h' });
      const res = await request(`http://127.0.0.1:${getKdsPort()}`)
        .get('/api/kds/orders')
        .set({ Authorization: `Bearer ${token}` });
      assertEqualOrThrow(res.status, 200, 'standalone KDS responds');
      assertEqualOrThrow(
        res.body.orders.find((o: any) => o.id === orderId)?.order_label,
        'Tent <5>',
        'standalone KDS carries the label',
      );
    } finally {
      await stopKdsServer();
    }

    // Hold and resume.
    const held = {
      tableId: 'tbl-ol',
      items: [{ id: 'l1', product: { id: 'p-ol' }, quantity: 1, addons: [] }],
    };
    const list = async () =>
      (await get('/api/held-orders')).data.orders.find((o: any) => o.tableId === 'tbl-ol');
    assertEqualOrThrow(
      (await post('/api/held-orders', { ...held, orderLabel: ' Sam\nK ' })).status,
      200,
    );
    assertEqualOrThrow((await list()).orderLabel, 'Sam K', 'held label returned cleaned');
    assertEqualOrThrow(
      (await post('/api/held-orders', { ...held, orderLabel: 'z'.repeat(61) })).status,
      400,
    );
    assertEqualOrThrow((await post('/api/held-orders', { ...held, orderLabel: 4 })).status, 400);
    assertEqualOrThrow((await list()).orderLabel, 'Sam K', 'refused hold keeps the old one');
    await post('/api/held-orders', held);
    assertEqualOrThrow((await list()).orderLabel, '', 're-hold without a label clears it');

    // Personal data.
    const { isPersonalKey } = require('../main/lib/audit-redaction');
    assertOrThrow(isPersonalKey('order_label') && isPersonalKey('orderLabel'), 'audit redacts');
    const audit = db
      .prepare('SELECT COUNT(*) AS n FROM audit_log WHERE details_json LIKE ?')
      .get('%Tent <5>%');
    assertEqualOrThrow(audit.n, 0, 'label never reaches the audit log');
    const customer = 'cust-ol';
    db.prepare(
      `INSERT INTO customers (id, name, is_active, created_at, updated_at) VALUES (?, 'Sam', 1, ?, ?)`,
    ).run(customer, now(), now());
    db.prepare('UPDATE orders SET customer_id = ? WHERE id = ?').run(customer, orderId);
    require('../main/services/removal/people');
    const { performRemoval } = require('../main/services/removal/engine');
    db.prepare("UPDATE orders SET status = 'completed' WHERE id = ?").run(orderId);
    db.prepare("UPDATE orders SET order_label = 'Sam' WHERE id = ?").run(orderId);
    performRemoval('customer', customer, { action: 'anonymize' }, userId, {
      skipConfirmation: true,
    });
    assertEqualOrThrow(stored(orderId), null, 'customer erasure clears the label');
  } finally {
    server.close();
    closeDatabase();
  }
  console.log('order label checks passed');
}

main().then(
  () => process.exit(0),
  (error) => {
    console.error(error);
    process.exit(1);
  },
);
