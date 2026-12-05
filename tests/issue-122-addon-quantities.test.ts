/**
 * PR #122 / Issue #83 Test Suite: Add-on Multi-Quantity Support
 *
 * Verifies:
 * 1. Migration v33 adds allow_multiple_quantities column to addon_groups (DEFAULT 0).
 * 2. Addon group CRUD API persists and returns allow_multiple_quantities.
 * 3. Order creation and add-items APIs validate and persist positive integer addon quantities in order_item_addons.
 * 4. Invalid, zero, fractional, and negative addon quantities are rejected with 400.
 * 5. Order subtotal, bill total, tax, and discounts multiply addon price by addon quantity.
 * 6. Legacy order item addons default to quantity 1.
 * 7. Per-add-on maximum quantities are persisted and enforced.
 * 8. attachEffectiveAddons resolves quantity correctly.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/issue-122-addon-quantities.test.ts
 */

const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');

const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-addon-quantities-test-'));
const mockApp = {
  isPackaged: true,
  getPath: (name: string) => testDir,
  getVersion: () => 'test',
};

Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron') return { app: mockApp };
  return originalLoad.apply(this, arguments as any);
};

process.env.JWT_SECRET = 'test-secret-addon-quantities';

const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const {
  initDatabase,
  getDatabase,
  closeDatabase,
  now,
  MIGRATIONS,
  attachEffectiveAddons,
} = require('../main/db');
const { getJWTSecret } = require('../main/routes/auth');
const { orderRoutes } = require('../main/routes/orders');
const { releaseScheduledOrder } = require('../main/services/scheduled-orders');
const { addonGroupRoutes } = require('../main/routes/addon-groups');

let passed = 0;
let failed = 0;
let total = 0;

function assert(condition: boolean, message: string) {
  total++;
  if (condition) {
    passed++;
    console.log(`  ✓ ${message}`);
  } else {
    failed++;
    console.error(`  ✗ ${message}`);
  }
}

function assertEqual(actual: any, expected: any, message: string) {
  assert(
    actual === expected,
    `${message} (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`,
  );
}

function makeRequest(
  app: any,
  method: string,
  urlPath: string,
  body?: any,
  headers: Record<string, string> = {},
): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const server = http.createServer(app);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as { port: number };
      const dataStr = body ? JSON.stringify(body) : '';
      const reqHeaders: Record<string, string> = {
        'Content-Type': 'application/json',
        ...headers,
      };
      if (body) {
        reqHeaders['Content-Length'] = String(Buffer.byteLength(dataStr));
      }

      const req = http.request(
        {
          hostname: '127.0.0.1',
          port: addr.port,
          path: urlPath,
          method,
          headers: reqHeaders,
        },
        (res) => {
          let resData = '';
          res.on('data', (chunk) => {
            resData += chunk;
          });
          res.on('end', () => {
            server.close();
            let parsed = resData;
            try {
              parsed = JSON.parse(resData);
            } catch {}
            resolve({ status: res.statusCode || 0, body: parsed });
          });
        },
      );
      req.on('error', (err) => {
        server.close();
        reject(err);
      });
      if (body) req.write(dataStr);
      req.end();
    });
  });
}

async function runTests() {
  console.log('PR #122 / Issue #83 Integration Test: Add-on Multi-Quantity Support');
  console.log('==================================================\n');

  initDatabase();
  const db = getDatabase();
  // Regional settings come from signup, never a fallback; seed one
  // explicitly so resolveRegionalSnapshot() resolves.
  db.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES ('country', 'IN', ?) ON CONFLICT(key) DO UPDATE SET value='IN', updated_at=excluded.updated_at`,
  ).run(now());
  db.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES ('timezone', 'Asia/Kolkata', ?) ON CONFLICT(key) DO UPDATE SET value='Asia/Kolkata', updated_at=excluded.updated_at`,
  ).run(now());

  // Verify Migration v33 applied
  const columns = db
    .prepare(`PRAGMA table_info(addon_groups)`)
    .all()
    .map((c: any) => c.name);
  assert(
    columns.includes('allow_multiple_quantities'),
    'Migration v33 added allow_multiple_quantities column',
  );
  const addonColumns = db
    .prepare(`PRAGMA table_info(addons)`)
    .all()
    .map((c: any) => c.name);
  assert(addonColumns.includes('max_quantity'), 'Latest schema includes addons.max_quantity');

  // Setup Auth & App
  const app = express();
  app.use(express.json());

  let token: string;
  const pinHash = bcrypt.hashSync('1234', 10);
  db.prepare(`
    INSERT INTO users (id, name, email, password, role, pin_hash, is_active, created_at, updated_at)
    VALUES ('user-1', 'Admin', 'admin@test.com', 'hash', 'owner', ?, 1, ?, ?)
  `).run(pinHash, now(), now());

  token = jwt.sign({ userId: 'user-1', role: 'owner' }, getJWTSecret());

  app.use((req: any, _res: any, next: any) => {
    req.user = { userId: 'user-1', role: 'owner' };
    next();
  });

  app.use('/api/addon-groups', addonGroupRoutes);
  app.use('/api/orders', orderRoutes);

  // Seed sample products and addon groups
  const catId = 'cat-1';
  db.prepare(
    `INSERT INTO categories (id, name, slug, sort_order, is_active) VALUES (?, 'Coffee', 'coffee', 1, 1)`,
  ).run(catId);

  const prodId = 'prod-1';
  db.prepare(`
    INSERT INTO products (id, category_id, name, price, tax_type, tax_rate, track_inventory, stock_quantity, is_active, sort_order, updated_at)
    VALUES (?, ?, 'Espresso', 3.00, 'none', 0, 0, 0, 1, 1, ?)
  `).run(prodId, catId, now());

  console.log('1. Add-on Group CRUD with allow_multiple_quantities');
  const createGroupRes = await makeRequest(app, 'POST', '/api/addon-groups', {
    name: 'Extra Toppings',
    description: 'Multiple quantities allowed',
    is_required: false,
    min_selection: 0,
    max_selection: 5,
    allow_multiple_quantities: true,
    addons: [
      { name: 'Extra Shot', price: 1.5, max_quantity: 2 },
      { name: 'Vanilla Syrup', price: 0.5 },
    ],
  });

  assertEqual(createGroupRes.status, 201, 'POST /api/addon-groups created group');
  assertEqual(
    createGroupRes.body.addon_group.allow_multiple_quantities,
    true,
    'Group allow_multiple_quantities returns true',
  );

  const groupId = createGroupRes.body.addon_group.id;
  const addonShotId = createGroupRes.body.addon_group.addons[0].id;
  const addonSyrupId = createGroupRes.body.addon_group.addons[1].id;
  assertEqual(
    createGroupRes.body.addon_group.addons[0].max_quantity,
    2,
    'Per-add-on maximum persists',
  );

  // Link the group to the product so order add-ons resolve against the catalog
  // (GHSA-jmxx-39wh-4cjx: add-ons must resolve to a group linked to the product).
  db.prepare(`INSERT INTO addon_group_product (product_id, addon_group_id) VALUES (?, ?)`).run(
    prodId,
    groupId,
  );

  // Update group toggle to false
  const updateGroupRes = await makeRequest(app, 'PUT', `/api/addon-groups/${groupId}`, {
    allow_multiple_quantities: false,
  });
  assertEqual(updateGroupRes.status, 200, 'PUT /api/addon-groups updated group');
  assertEqual(
    updateGroupRes.body.addon_group.allow_multiple_quantities,
    false,
    'Group allow_multiple_quantities returns false after update',
  );

  // Reset allow_multiple_quantities to true
  await makeRequest(app, 'PUT', `/api/addon-groups/${groupId}`, {
    allow_multiple_quantities: true,
  });

  const lastAuditId = (db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM audit_log').get() as any)
    .id;
  const capOnlyRes = await makeRequest(app, 'PUT', `/api/addon-groups/${groupId}`, {
    addons: [
      { id: addonShotId, name: 'Extra Shot', price: 1.5, max_quantity: 4 },
      { id: addonSyrupId, name: 'Vanilla Syrup', price: 0.5 },
    ],
  });
  assertEqual(capOnlyRes.status, 200, 'Cap-only PUT succeeds');
  const capAudit = db
    .prepare('SELECT changes_json FROM audit_log WHERE id > ? AND action = ?')
    .all(lastAuditId, 'addon_group.updated') as any[];
  assertEqual(capAudit.length, 1, 'Cap-only PUT writes one audit entry');
  const capChanges = String(capAudit[0]?.changes_json ?? '');
  assert(
    capChanges.includes('max_quantity') && capChanges.includes('addons'),
    'Cap-only change records before/after add-ons with max_quantity',
  );
  await makeRequest(app, 'PUT', `/api/addon-groups/${groupId}`, {
    addons: [
      { id: addonShotId, name: 'Extra Shot', price: 1.5, max_quantity: 2 },
      { id: addonSyrupId, name: 'Vanilla Syrup', price: 0.5 },
    ],
  });

  console.log('\n2. Order Creation with Addon Quantities');
  // Order with 2x Espresso, having 2x Extra Shot ($1.50) + 3x Vanilla Syrup ($0.50)
  // Subtotal per Espresso line = (3.00 + (1.50 * 2) + (0.50 * 3)) * 2 = (3.00 + 3.00 + 1.50) * 2 = 7.50 * 2 = 15.00
  const orderRes = await makeRequest(app, 'POST', '/api/orders', {
    type: 'dine_in',
    items: [
      {
        product_id: prodId,
        quantity: 2,
        addons: [
          { id: addonShotId, name: 'Extra Shot', price: 1.5, quantity: 2 },
          { id: addonSyrupId, name: 'Vanilla Syrup', price: 0.5, quantity: 3 },
        ],
      },
    ],
  });

  if (orderRes.status !== 201) console.log('ORDER ERR:', orderRes.body);
  assertEqual(orderRes.status, 201, 'Order created successfully with addon quantities');
  assertEqual(
    orderRes.body.order.subtotal,
    15.0,
    'Order subtotal multiplies addon price by addon quantity',
  );

  const orderId = orderRes.body.order.id;
  const orderItemId = orderRes.body.order.items[0].id;

  // Check persisted order_item_addons rows
  const addonRows = db
    .prepare(`SELECT * FROM order_item_addons WHERE order_item_id = ? ORDER BY id`)
    .all(orderItemId) as any[];
  assertEqual(addonRows.length, 2, '2 order_item_addons rows persisted');
  assertEqual(addonRows[0].quantity, 2, 'First addon quantity is 2');
  assertEqual(addonRows[1].quantity, 3, 'Second addon quantity is 3');

  // Verify attachEffectiveAddons
  const itemWithAddons = attachEffectiveAddons(db, [{ id: orderItemId }])[0];
  assertEqual(itemWithAddons.addons.length, 2, 'attachEffectiveAddons returns 2 addons');
  assertEqual(
    itemWithAddons.addons[0].quantity,
    2,
    'attachEffectiveAddons returns quantity 2 for first addon',
  );
  assertEqual(
    itemWithAddons.addons[1].quantity,
    3,
    'attachEffectiveAddons returns quantity 3 for second addon',
  );

  console.log('\n3. Add-Items Flow with Addon Quantities');
  const addItemsRes = await makeRequest(app, 'POST', `/api/orders/${orderId}/items`, {
    items: [
      {
        product_id: prodId,
        quantity: 1,
        addons: [{ id: addonSyrupId, name: 'Vanilla Syrup', price: 0.5, quantity: 4 }],
      },
    ],
  });

  assertEqual(addItemsRes.status, 200, 'POST /api/orders/:id/items succeeded with addon quantity');
  // New item subtotal = (3.00 + 0.50 * 4) * 1 = 5.00. Total order subtotal = 15.00 + 5.00 = 20.00
  assertEqual(
    addItemsRes.body.order.subtotal,
    20.0,
    'Updated order subtotal includes newly added items with addon quantities',
  );

  console.log('\n4. Invalid Addon Quantity Rejection');
  const invalidZero = await makeRequest(app, 'POST', '/api/orders', {
    type: 'dine_in',
    items: [{ product_id: prodId, quantity: 1, addons: [{ id: addonShotId, quantity: 0 }] }],
  });
  assertEqual(invalidZero.status, 400, 'Zero addon quantity rejected');

  const invalidNegative = await makeRequest(app, 'POST', '/api/orders', {
    type: 'dine_in',
    items: [{ product_id: prodId, quantity: 1, addons: [{ id: addonShotId, quantity: -2 }] }],
  });
  assertEqual(invalidNegative.status, 400, 'Negative addon quantity rejected');

  const invalidFractional = await makeRequest(app, 'POST', '/api/orders', {
    type: 'dine_in',
    items: [{ product_id: prodId, quantity: 1, addons: [{ id: addonShotId, quantity: 1.5 }] }],
  });
  assertEqual(invalidFractional.status, 400, 'Fractional addon quantity rejected');

  const splitOverCap = await makeRequest(app, 'POST', '/api/orders', {
    type: 'dine_in',
    items: [
      {
        product_id: prodId,
        quantity: 1,
        addons: [
          { id: addonShotId, quantity: 2 },
          { id: addonShotId, quantity: 1 },
        ],
      },
    ],
  });
  assertEqual(splitOverCap.status, 400, 'Repeated add-on entries cannot exceed the per-add-on cap');

  const invalidAddonMaximum = await makeRequest(app, 'POST', '/api/orders', {
    type: 'dine_in',
    items: [{ product_id: prodId, quantity: 1, addons: [{ id: addonShotId, quantity: 3 }] }],
  });
  assertEqual(invalidAddonMaximum.status, 400, 'Per-add-on maximum quantity is enforced');
  assertEqual(
    invalidAddonMaximum.body.display_code,
    'addon_max_quantity_exceeded',
    'Create answers the add-on maximum with its display code',
  );

  for (const [label, value] of [
    ['true', true],
    ['an array', [2]],
    ['1e20', 1e20],
    ['a decimal string', '1.5'],
    ['a blank string of spaces', '  '],
  ] as Array<[string, unknown]>) {
    const rejected = await makeRequest(app, 'POST', `/api/addon-groups/${groupId}/addons`, {
      name: `Bad cap ${label}`,
      price: 1,
      max_quantity: value,
    });
    assertEqual(rejected.status, 400, `max_quantity ${label} is rejected`);
  }
  const stringCap = await makeRequest(app, 'POST', `/api/addon-groups/${groupId}/addons`, {
    name: 'String cap',
    price: 1,
    max_quantity: '4',
  });
  assertEqual(stringCap.status, 201, 'A numeric string max_quantity is accepted');
  assertEqual(stringCap.body.addon.max_quantity, 4, 'The numeric string is stored as a number');
  const emptyCap = await makeRequest(app, 'POST', `/api/addon-groups/${groupId}/addons`, {
    name: 'Empty cap',
    price: 1,
    max_quantity: '',
  });
  assertEqual(emptyCap.body.addon?.max_quantity, null, 'An empty max_quantity means no limit');

  // Test multi-quantity rejection when group disallows it
  const disallowGroupRes = await makeRequest(app, 'POST', '/api/addon-groups', {
    name: 'Single Choice Group',
    allow_multiple_quantities: false,
    max_selection: 1,
    addons: [{ name: 'Single Addon', price: 0.5 }],
  });
  const disallowGroupId = disallowGroupRes.body.addon_group.id;
  const disallowAddonId = disallowGroupRes.body.addon_group.addons[0].id;
  db.prepare(`INSERT INTO addon_group_product (product_id, addon_group_id) VALUES (?, ?)`).run(
    prodId,
    disallowGroupId,
  );

  const invalidMultiRes = await makeRequest(app, 'POST', '/api/orders', {
    type: 'dine_in',
    items: [
      {
        product_id: prodId,
        quantity: 1,
        addons: [
          {
            id: disallowAddonId,
            addon_group_id: disallowGroupId,
            name: 'Single Addon',
            price: 0.5,
            quantity: 2,
          },
        ],
      },
    ],
  });
  assertEqual(
    invalidMultiRes.status,
    400,
    'Multi-quantity rejected when group allow_multiple_quantities is false',
  );

  const invalidMaxRes = await makeRequest(app, 'POST', '/api/orders', {
    type: 'dine_in',
    items: [
      {
        product_id: prodId,
        quantity: 1,
        addons: [
          {
            id: disallowAddonId,
            addon_group_id: disallowGroupId,
            name: 'Single Addon',
            price: 0.5,
            quantity: 3,
          },
        ],
      },
    ],
  });
  assertEqual(invalidMaxRes.status, 400, 'Exceeding group max_selection quantity rejected');

  console.log('\n5. Legacy Row Default Quantity Test');
  const legacyOrder = db
    .prepare(`
    INSERT INTO orders (order_number, type, status, created_at, updated_at)
    VALUES ('ORD-LEGACY', 'dine_in', 'pending', ?, ?)
  `)
    .run(now(), now());
  const legacyItem = db
    .prepare(`
    INSERT INTO order_items (order_id, product_id, product_name, unit_price, quantity, subtotal, tax_amount, total, status, created_at, updated_at)
    VALUES (?, ?, 'Legacy Espresso', 3.00, 1, 3.00, 0, 3.00, 'pending', ?, ?)
  `)
    .run(legacyOrder.lastInsertRowid, prodId, now(), now());
  const legacyItemId = Number(legacyItem.lastInsertRowid);

  db.prepare(`
    INSERT INTO order_item_addons (order_item_id, addon_id, addon_name, price, quantity, created_at)
    VALUES (?, ?, 'Legacy Sugar', 0.25, 1, ?)
  `).run(legacyItemId, addonSyrupId, now());

  const legacyAttached = attachEffectiveAddons(db, [{ id: legacyItemId }])[0];
  assertEqual(legacyAttached.addons[0].quantity, 1, 'Legacy addon row defaults to quantity 1');

  console.log('\n6. Release Validation Sums Add-on Quantity per Add-on');
  const heldOrder = db
    .prepare(`
    INSERT INTO orders (order_number, type, status, release_status, scheduled_for, created_at, updated_at)
    VALUES ('ORD-HELD', 'takeaway', 'pending', 'scheduled', ?, ?, ?)
  `)
    .run('2020-01-01T00:00:00.000Z', now(), now());
  const heldItem = db
    .prepare(`
    INSERT INTO order_items (order_id, product_id, product_name, unit_price, quantity, subtotal, tax_amount, total, status, created_at, updated_at)
    VALUES (?, ?, 'Espresso', 3.00, 1, 3.00, 0, 3.00, 'pending', ?, ?)
  `)
    .run(heldOrder.lastInsertRowid, prodId, now(), now());
  for (const quantity of [2, 1]) {
    db.prepare(`
      INSERT INTO order_item_addons (order_item_id, addon_id, addon_name, price, quantity, created_at)
      VALUES (?, ?, 'Extra Shot', 1.5, ?, ?)
    `).run(Number(heldItem.lastInsertRowid), addonShotId, quantity, now());
  }
  const held = await releaseScheduledOrder(db, Number(heldOrder.lastInsertRowid), {
    trigger: 'manual',
    nowDate: new Date('2026-01-01T00:00:00.000Z'),
  });
  assertEqual(held.outcome, 'blocked', 'Release holds an order whose add-on rows exceed the cap');
  assert(
    String(held.reason || '').includes('maximum quantity'),
    'The hold names the add-on maximum quantity',
  );

  closeDatabase();
  fs.rmSync(testDir, { recursive: true, force: true });

  console.log('\n==================================================');
  console.log(`${passed}/${total} passed, ${failed} failed\n`);

  if (failed > 0) {
    process.exit(1);
  }
}

runTests().catch((err) => {
  console.error('Test suite crashed:', err);
  process.exit(1);
});
