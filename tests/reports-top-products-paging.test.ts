/**
 * GET /api/reports/topProducts — search, category filter, sorting and paging (#1659).
 *
 * Usage: node tests/run-electron-node-test.cjs tests/reports-top-products-paging.test.ts
 */
import assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const Module = require('module');
const originalLoad = Module._load;
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-top-products-'));

Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron') {
    return { app: { isPackaged: true, getPath: () => testDir, getVersion: () => 'test' } };
  }
  return originalLoad.apply(this, arguments as any);
};

process.env.JWT_SECRET = 'test-secret-top-products';

const express = require('express');
const expressRateLimit = require('express-rate-limit');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const { initDatabase, getDatabase, closeDatabase, now } = require('../main/db');
const { getJWTSecret } = require('../main/routes/auth');
const { reportRoutes } = require('../main/routes/reports');

async function main() {
  try {
    initDatabase();
  } catch (error: any) {
    if (
      error?.code === 'ERR_DLOPEN_FAILED' &&
      String(error?.message || '').includes('NODE_MODULE_VERSION')
    ) {
      console.log('  ⚠ Skipping: better-sqlite3 ABI mismatch (run via Electron)');
      process.exit(77);
    }
    throw error;
  }

  const db = getDatabase();
  db.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES ('country', 'IN', ?) ON CONFLICT(key) DO UPDATE SET value='IN', updated_at=excluded.updated_at`,
  ).run(now());
  db.prepare(
    `INSERT INTO users (id, name, email, password, role, is_active, created_at, updated_at) VALUES ('owner-tp', 'Owner', 'owner-tp@test.local', ?, 'owner', 1, ?, ?)`,
  ).run(bcrypt.hashSync('pw', 10), now(), now());

  db.prepare(`INSERT INTO categories (id, name, sort_order) VALUES ('cat-d', 'Drinks', 1)`).run();
  db.prepare(`INSERT INTO categories (id, name, sort_order) VALUES ('cat-f', 'Food', 2)`).run();
  const products: Array<[string, string, string, number, number]> = [
    // id, category, name, quantity sold, unit price
    ['p-tea', 'cat-d', 'Tea', 9, 20],
    ['p-coffee', 'cat-d', 'Coffee', 5, 60],
    ['p-burger', 'cat-f', 'Burger', 3, 200],
    ['p-pct', 'cat-f', '100% Juice', 1, 90],
  ];
  const insertProduct = db.prepare(
    `INSERT INTO products (id, category_id, name, price, is_active, sort_order) VALUES (?, ?, ?, ?, 1, 1)`,
  );
  const insertItem = db.prepare(`
    INSERT INTO order_items (order_id, product_id, product_name, unit_price, quantity, subtotal, tax_amount, total, status, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, 0, ?, 'served', ?, ?)
  `);
  const order = db
    .prepare(
      `INSERT INTO orders (order_number, user_id, type, status, subtotal, total, created_at, updated_at) VALUES ('ORD-TP-1', 'owner-tp', 'takeaway', 'completed', 0, 0, ?, ?)`,
    )
    .run(now(), now());
  for (const [id, category, name, quantity, price] of products) {
    insertProduct.run(id, category, name, price);
    insertItem.run(
      order.lastInsertRowid,
      id,
      name,
      price,
      quantity,
      quantity * price,
      quantity * price,
      now(),
      now(),
    );
  }

  const app = express();
  app.use(express.json());
  app.use(expressRateLimit({ windowMs: 60 * 1000, limit: 1000 }));
  app.use((req: any, res: any, next: any) => {
    req.user = jwt.verify(String(req.headers.authorization).split(' ')[1], getJWTSecret());
    next();
  });
  app.use('/api/reports', reportRoutes);
  const token = jwt.sign(
    { userId: 'owner-tp', email: 'owner-tp@test.local', role: 'owner' },
    getJWTSecret(),
    { expiresIn: '1h' },
  );
  const get = async (query: string) => {
    const res = await request(app)
      .get(`/api/reports/topProducts${query}`)
      .set('Authorization', `Bearer ${token}`);
    assert.equal(res.status, 200, `${query} → ${res.status} ${JSON.stringify(res.body)}`);
    return res.body as { topProducts: Array<{ product_name: string }>; total_count: number };
  };
  const names = (body: { topProducts: Array<{ product_name: string }> }) =>
    body.topProducts.map((p) => p.product_name);

  try {
    // Dashboard callers keep the original top-N by quantity.
    assert.deepEqual(names(await get('?limit=2')), ['Tea', 'Coffee']);

    // Sorting and paging report the total across all pages.
    const byRevenue = await get('?sort_by=revenue&limit=2');
    assert.deepEqual(names(byRevenue), ['Burger', 'Coffee']);
    assert.equal(byRevenue.total_count, 4);
    assert.deepEqual(names(await get('?sort_by=revenue&limit=2&offset=2')), ['Tea', '100% Juice']);
    assert.deepEqual(names(await get('?sort_by=quantity&sort_dir=asc&limit=1')), ['100% Juice']);
    assert.equal((await get('?sort_by=orders&limit=4')).topProducts.length, 4);
    assert.deepEqual(names(await get('?offset=10')), [], 'past the end is empty, not an error');

    // Search and category narrow the list and the total.
    const search = await get('?search=ea');
    assert.deepEqual(names(search), ['Tea']);
    assert.equal(search.total_count, 1);
    assert.deepEqual(
      names(await get('?search=%25')),
      ['100% Juice'],
      'a literal % is not a wildcard',
    );
    const food = await get('?category_id=cat-f&sort_by=revenue');
    assert.deepEqual(names(food), ['Burger', '100% Juice']);
    assert.equal(food.total_count, 2);
    assert.deepEqual(names(await get('?category_id=cat-f&search=bur')), ['Burger']);
    assert.equal((await get('?category_id=missing')).total_count, 0);

    console.log('reports-top-products-paging: all assertions passed');
  } finally {
    closeDatabase();
  }
}

main().catch((err) => {
  console.error('Test crashed:', err);
  process.exit(1);
});
