/**
 * GET /api/item-sales, its options, and the added filters of GET /api/reports/topProducts.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/item-sales-report.test.ts
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('node:assert/strict');
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-item-sales-'));
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron')
    return { app: { isPackaged: true, getPath: () => testDir, getVersion: () => 'test' } };
  return originalLoad.apply(this, arguments as any);
};
process.env.JWT_SECRET = 'test-secret-item-sales';

const {
  initTestDb,
  createApp,
  startServer,
  api,
  closeDatabase,
  seedOwnerUser,
  now,
} = require('./helpers/test-setup');
const { reportRoutes } = require('../main/routes/reports');
const { itemSalesRoutes } = require('../main/routes/item-sales');
const { getJWTSecret } = require('../main/routes/auth');
const jwt = require('jsonwebtoken');

async function main() {
  const db = initTestDb();
  const { userId: ownerId, authHeader: owner } = seedOwnerUser(db);
  for (const [key, value] of [
    ['timezone', 'Asia/Kolkata'],
    ['business_day_start_time', '05:00'],
  ])
    db.prepare(
      `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    ).run(key, value, now());

  const user = (id: string, name: string, role: string, active = 1) => {
    db.prepare(
      `INSERT INTO users (id, email, password, name, role, is_active, created_at, updated_at)
       VALUES (?, ?, 'x', ?, ?, ?, ?, ?)`,
    ).run(id, `${id}@test.local`, name, role, active, now(), now());
    const token = jwt.sign({ userId: id, email: `${id}@test.local`, role }, getJWTSecret());
    return { Authorization: `Bearer ${token}` };
  };
  user('asha', 'Asha', 'server');
  user('ben', 'Ben', 'server');
  user('gone', 'Gone', 'server', 0);
  user('never', 'Never', 'server', 0);
  const waiter = user('idle', 'Idle', 'server');
  // A manager who may read reports but not money.
  const manager = user('mgr', 'Manager', 'manager');
  db.prepare(
    `INSERT OR REPLACE INTO user_permission_overrides
       (user_id, permission_id, effect, updated_by, created_at, updated_at)
     VALUES ('mgr', 'reports.financial.view', 'deny', ?, ?, ?)`,
  ).run(ownerId, now(), now());

  db.prepare(
    `INSERT INTO categories (id, name, sort_order) VALUES ('burgers', 'Burgers', 1)`,
  ).run();
  db.prepare(`INSERT INTO categories (id, name, sort_order) VALUES ('sides', 'Sides', 2)`).run();
  db.prepare(
    `INSERT INTO categories (id, name, sort_order, deleted_at) VALUES ('old', 'Old', 3, ?)`,
  ).run(now());
  for (const [id, category, name] of [
    ['classic', 'burgers', 'Classic Burger'],
    ['double', 'burgers', 'Double Burger'],
    ['fries', 'sides', 'Fries'],
    ['loose', null, 'Loose'],
    ['stale', 'old', 'Stale'],
  ])
    db.prepare(
      `INSERT INTO products (id, category_id, name, price, is_active, sort_order) VALUES (?, ?, ?, 1, 1, 1)`,
    ).run(id, category, name);

  let orderSeq = 0;
  // created_at is UTC; the business day 2026-03-10 runs 09 Mar 23:30Z to 10 Mar 23:30Z.
  const order = (createdAt: string, status = 'completed') =>
    db
      .prepare(
        `INSERT INTO orders (order_number, user_id, type, status, subtotal, total, created_at, updated_at)
         VALUES (?, ?, 'takeaway', ?, 0, 0, ?, ?)`,
      )
      .run(`IS-${++orderSeq}`, ownerId, status, createdAt, createdAt).lastInsertRowid;
  const line = (
    orderId: number,
    product: string,
    addedBy: string | null,
    quantity: number,
    price: number,
    status = 'served',
    subtotal = quantity * price,
  ) =>
    db
      .prepare(
        `INSERT INTO order_items (order_id, product_id, product_name, unit_price, quantity, subtotal, total, status, added_by)
         VALUES (?, ?, (SELECT name FROM products WHERE id = ?), ?, ?, ?, ?, ?, ?)`,
      )
      .run(orderId, product, product, price, quantity, subtotal, subtotal, status, addedBy);

  const one = order('2026-03-10 06:00:00');
  line(one, 'classic', 'asha', 3, 100);
  // Add-ons raise the subtotal, never the unit price that min_price compares.
  line(one, 'double', 'asha', 1, 199, 'served', 250);
  line(one, 'fries', 'ben', 5, 50);
  const two = order('2026-03-10 23:00:00');
  line(two, 'classic', 'ben', 2, 100);
  line(two, 'double', 'gone', 1, 200);
  line(two, 'loose', null, 2, 10);
  line(two, 'stale', 'asha', 1, 30);
  for (const status of ['cancelled', 'voided', 'void_adjustment', 'refunded'])
    line(two, 'classic', 'asha', 40, 100, status);
  line(order('2026-03-10 07:00:00', 'cancelled'), 'classic', 'asha', 40, 100);
  line(order('2026-03-09 23:00:00'), 'classic', 'asha', 40, 100);
  line(order('2026-03-10 23:45:00'), 'classic', 'asha', 40, 100);

  const app = createApp({ '/api/reports': reportRoutes, '/api/item-sales': itemSalesRoutes });
  const { baseUrl, server } = await startServer(app);

  const day = 'start_date=2026-03-10&end_date=2026-03-10';
  const get = async (url: string, headers = owner) => {
    const res = await api(baseUrl, url, { headers });
    assert.equal(res.status, 200, `${url} → ${res.status} ${JSON.stringify(res.data)}`);
    return res.data;
  };
  const sales = (group: string, query = '', headers = owner) =>
    get(`/api/item-sales?group_by=${group}&${day}&${query}`, headers);
  const top = (query = '', headers = owner) =>
    get(`/api/reports/topProducts?${day}&limit=100&${query}`, headers);
  const table = (data: any) =>
    data.rows.map((row: any) => [row.id, row.total_quantity, row.total_revenue, row.order_count]);

  try {
    const byStaff = await sales('staff');
    assert.equal(byStaff.group_by, 'staff');
    assert.equal(byStaff.money_masked, false);
    assert.deepEqual(table(byStaff), [
      ['ben', 7, 450, 2],
      ['asha', 5, 580, 2],
      ['unassigned', 2, 20, 1],
      ['gone', 1, 200, 1],
    ]);
    assert.deepEqual(
      byStaff.rows.map((row: any) => row.name),
      ['Ben', 'Asha', '', 'Gone'],
    );
    assert.deepEqual(byStaff.totals, { total_quantity: 15, total_revenue: 1250, order_count: 2 });

    const byCategory = await sales('category');
    assert.deepEqual(table(byCategory), [
      ['burgers', 7, 950, 2],
      ['sides', 5, 250, 1],
      ['uncategorized', 3, 50, 1],
    ]);
    assert.equal(byCategory.rows.at(-1).name, '');

    // Each filter alone, then together; every total matches Product Sales.
    const filters: Array<[string, number, number]> = [
      ['staff_id=asha', 5, 580],
      ['staff_id=unassigned', 2, 20],
      ['category_id=burgers', 7, 950],
      ['product_ids=classic,fries', 10, 750],
      ['min_price=100', 7, 950],
      ['min_price=199', 2, 450],
      ['min_price=199.01', 1, 200],
      ['search=double', 2, 450],
      ['staff_id=asha&category_id=burgers&product_ids=classic,double&min_price=150', 1, 250],
      ['staff_id=nobody', 0, 0],
    ];
    for (const [query, quantity, revenue] of filters) {
      for (const group of ['staff', 'category']) {
        const { totals } = await sales(group, query);
        assert.deepEqual(
          [totals.total_quantity, totals.total_revenue],
          [quantity, revenue],
          `${group} ${query}`,
        );
      }
      const products = (await top(query)).topProducts;
      assert.deepEqual(
        [
          products.reduce((sum: number, row: any) => sum + row.total_quantity, 0),
          products.reduce((sum: number, row: any) => sum + row.total_revenue, 0),
        ],
        [quantity, revenue],
        `topProducts ${query}`,
      );
    }
    const paged = await get(`/api/reports/topProducts?${day}&staff_id=asha&limit=1`);
    assert.equal(paged.topProducts.length, 1);
    assert.equal(paged.total_count, 3, 'the total covers every page');

    // Without financial access, money per waiter is hidden and cannot be inferred from order.
    const masked = await sales('staff', '', manager);
    assert.equal(masked.money_masked, true);
    assert.deepEqual(
      masked.rows.map((row: any) => row.total_revenue),
      [null, null, null, null],
    );
    assert.equal(masked.totals.total_revenue, null);
    assert.equal((await sales('category', '', manager)).totals.total_revenue, 1250);
    const maskedCategory = await sales('category', 'staff_id=asha', manager);
    assert.equal(maskedCategory.money_masked, true);
    assert.equal(maskedCategory.totals.total_revenue, null);

    // Asha's Double has the most revenue and the fewest units, so the sorts differ.
    const names = (data: any) => data.topProducts.map((row: any) => row.product_id);
    assert.deepEqual(names(await top('staff_id=asha&sort_by=revenue')), [
      'classic',
      'double',
      'stale',
    ]);
    db.prepare(
      "UPDATE order_items SET subtotal = 900 WHERE product_id = 'double' AND added_by = 'asha'",
    ).run();
    assert.deepEqual(names(await top('staff_id=asha&sort_by=revenue')), [
      'double',
      'classic',
      'stale',
    ]);
    const maskedTop = await top('staff_id=asha&sort_by=revenue', manager);
    assert.equal(maskedTop.money_masked, true);
    assert.deepEqual(names(maskedTop), ['classic', 'double', 'stale'], 'falls back to quantity');
    assert.deepEqual(
      maskedTop.topProducts.map((row: any) => row.total_revenue),
      [null, null, null],
    );
    const unfiltered = await top('', manager);
    assert.equal(unfiltered.money_masked, false);
    assert.equal(typeof unfiltered.topProducts[0].total_revenue, 'number');
    assert.equal((await top('staff_id=asha')).money_masked, false);

    const tooMany = Array.from({ length: 101 }, (_, i) => `p${i}`).join(',');
    for (const url of [
      `/api/item-sales?${day}`,
      '/api/item-sales?group_by=product',
      '/api/item-sales?group_by=staff&start_date=2026-03-11&end_date=2026-03-10',
      '/api/item-sales?group_by=staff&min_price=-1',
      '/api/item-sales?group_by=staff&min_price=abc',
      '/api/item-sales?group_by=staff&staff_id=a&staff_id=b',
      `/api/item-sales?group_by=staff&product_ids=${tooMany}`,
      '/api/reports/topProducts?min_price=-0.5',
      '/api/reports/topProducts?min_price=Infinity',
      `/api/reports/topProducts?product_ids=${tooMany}`,
    ])
      assert.equal((await api(baseUrl, url, { headers: owner })).status, 400, url);
    await top(`product_ids=${tooMany.split(',').slice(0, 100).join(',')}`);

    const { staff } = await get('/api/item-sales/options', manager);
    assert.deepEqual(
      staff.map((row: any) => row.name),
      ['Asha', 'Ben', 'Gone', 'Idle', 'Manager', 'Test Owner'],
    );
    assert.deepEqual(Object.keys(staff[0]), ['id', 'name']);

    for (const url of ['/api/item-sales?group_by=staff', '/api/item-sales/options'])
      assert.equal((await api(baseUrl, url, { headers: waiter })).status, 403, url);

    console.log('item-sales-report: all assertions passed');
  } finally {
    server.close();
    closeDatabase();
  }
}

main().catch((err) => {
  console.error('Test crashed:', err);
  process.exit(1);
});
