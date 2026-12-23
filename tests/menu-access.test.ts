/** Allowed menu categories: settings, selling menu, refused adds, and what stays unrestricted. */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-menu-access-'));
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron')
    return {
      app: { isPackaged: true, getPath: () => testDir, getVersion: () => 'test' },
      safeStorage: {
        isEncryptionAvailable: () => true,
        encryptString: (value: string) => Buffer.from(value, 'utf8'),
        decryptString: (value: Buffer) => value.toString('utf8'),
      },
    };
  return originalLoad.apply(this, [request, parent, isMain]);
};
process.env.NODE_ENV = 'test';
process.env.PORT = String(20_000 + Math.floor(Math.random() * 20_000));
delete process.env.JWT_SECRET;
delete process.env.FLO_E2E_DB_PATH;

const jwt = require('jsonwebtoken');
const {
  seedOwnerUser,
  seedManagerUser,
  seedCategory,
  seedProduct,
  seedTable,
  api,
  assertOrThrow,
  assertEqualOrThrow,
  now,
} = require('./helpers/test-setup');
const db_ = require('../main/db');
const { startServer, stopServer } = require('../main/server');
const { getServerPort } = require('../main/server-state');
const { getJWTSecret } = require('../main/routes/auth');
const { runAsChannel } = require('../main/services/change-context');
const channel = require('../main/services/channel-orders');

const { MIGRATIONS, getDatabase, initDatabase, closeDatabase } = db_;

function testUpgrade(): void {
  const original = MIGRATIONS.slice();
  MIGRATIONS.length = 0;
  MIGRATIONS.push(...original.filter((m: any) => m.version <= 165));
  initDatabase();
  const db = getDatabase();
  const tables = () =>
    db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name LIKE '%_menu_access'").get().n;
  assertEqualOrThrow(tables(), 0, 'no menu limits before v166');
  db.prepare(
    `INSERT INTO users (id, name, password, role, category_ids) VALUES ('old', 'Old', 'x', 'server', '["c1"]')`,
  ).run();
  const migration = original.find((m: any) => m.version === 166);
  migration.up();
  migration.up();
  assertEqualOrThrow(tables(), 2, 'both tables are added');
  const { allowedMenuCategories } = require('../main/services/menu-access');
  assertEqualOrThrow(allowedMenuCategories('old'), null, 'existing staff stay unrestricted');
  assertEqualOrThrow(
    db.prepare("SELECT category_ids FROM users WHERE id = 'old'").get().category_ids,
    '["c1"]',
    'kitchen categories are untouched',
  );
  MIGRATIONS.length = 0;
  MIGRATIONS.push(...original);
  closeDatabase();
  fs.rmSync(testDir, { recursive: true, force: true });
  fs.mkdirSync(testDir, { recursive: true });
}

async function main() {
  testUpgrade();
  initDatabase();
  await startServer();
  const base = `http://127.0.0.1:${getServerPort()}`;
  const db = getDatabase();
  const owner = seedOwnerUser(db).token;
  const manager = seedManagerUser(db).token;
  const staff = (id: string, role: string): string => {
    db.prepare(
      `INSERT INTO users (id, name, password, role, is_active, created_at, updated_at)
       VALUES (?, ?, 'x', ?, 1, ?, ?)`,
    ).run(id, id, role, now(), now());
    return jwt.sign({ userId: id, role }, getJWTSecret(), { expiresIn: '1h' });
  };
  const bartender = staff('bartender', 'cashier');
  const barista = staff('barista', 'cashier');
  const waiter = staff('waiter', 'server');
  db_.upsertSettings({
    country: 'US',
    currency: 'USD',
    timezone: 'America/New_York',
    business_name: 'Counters',
    service_model: 'qsr',
    onboarding_completed: 'true',
  });
  for (const id of ['drinks', 'beer', 'craft', 'food']) seedCategory(db, id, id);
  db.prepare("UPDATE categories SET parent_id = 'drinks' WHERE id = 'beer'").run();
  db.prepare("UPDATE categories SET parent_id = 'beer' WHERE id = 'craft'").run();
  seedProduct(db, 'cola', 'drinks', 'Cola', 3);
  seedProduct(db, 'lager', 'beer', 'Lager', 5);
  seedProduct(db, 'ipa', 'craft', 'IPA', 6);
  seedProduct(db, 'burger', 'food', 'Burger', 9);
  seedProduct(db, 'loose', 'food', 'Loose', 2);
  db.prepare("UPDATE products SET category_id = NULL WHERE id = 'loose'").run();
  // The seed helper sets stock without a ledger entry, which an import refuses.
  db.prepare('UPDATE products SET stock_quantity = 0').run();
  db.prepare("UPDATE products SET barcode = '4000001' WHERE id = 'burger'").run();
  db.prepare("UPDATE products SET barcode = '4000002' WHERE id = 'lager'").run();
  seedTable(db, 't1', 1);
  seedTable(db, 't2', 2);

  let key = 0;
  const call = (method: string, url: string, token: string, body?: unknown) =>
    api(base, `/api${url}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Idempotency-Key': `menu-access-${(key += 1)}` },
      ...(body === undefined ? {} : { body }),
    });
  const expectStatus = (result: any, status: number, label: string) => {
    const detail = result.status === status ? '' : `: ${JSON.stringify(result.data)}`;
    assertEqualOrThrow(result.status, status, `${label}${detail}`);
    return result.data;
  };
  const refused = (result: any, label: string) =>
    assertEqualOrThrow(
      expectStatus(result, 403, label).code,
      'PRODUCT_NOT_ALLOWED',
      `${label}: reason`,
    );
  const settings = async () =>
    expectStatus(await call('GET', '/authorization/menu-access', owner), 200, 'settings');
  const setLimit = async (kind: 'roles' | 'users', id: string, body: object) => {
    const all = await settings();
    const current = all[kind].find((row: any) => (row.role ?? row.user_id) === id);
    return call('PUT', `/authorization/menu-access/${kind}/${id}`, owner, {
      revision: current?.revision,
      ...body,
    });
  };
  const saleProducts = async (token: string, query = '') =>
    expectStatus(await call('GET', `/products?active=1&for_sale=1${query}`, token), 200, 'products')
      .products.map((p: any) => p.id)
      .sort()
      .join();
  const order = (token: string, ...ids: string[]) =>
    call('POST', '/orders', token, {
      type: 'takeaway',
      items: ids.map((product_id) => ({ product_id, quantity: 1 })),
    });

  try {
    // Fresh installs are unrestricted.
    const fresh = await settings();
    assertEqualOrThrow(
      fresh.roles.map((r: any) => `${r.role}:${r.mode}`).join(),
      'cashier:all,server:all,chef:all',
      'only limitable roles, all unrestricted',
    );
    assertOrThrow(
      fresh.users.every((u: any) => u.mode === 'inherit'),
      'staff follow their role',
    );
    assertEqualOrThrow(await saleProducts(bartender), 'burger,cola,ipa,lager,loose', 'whole menu');

    // Settings API.
    expectStatus(await call('GET', '/authorization/menu-access', manager), 403, 'owner only');
    const refusals: [string, string, object, number, string][] = [
      ['roles', 'manager', { mode: 'selected', category_ids: ['food'] }, 400, 'role_unrestricted'],
      ['users', 'mgr-test-001', { mode: 'all' }, 400, 'role_unrestricted'],
      ['users', 'nobody', { mode: 'all' }, 404, 'staff_not_found'],
      ['roles', 'cashier', { mode: 'inherit' }, 400, 'invalid_mode'],
      ['roles', 'cashier', { mode: 'selected', category_ids: [] }, 400, 'no_categories'],
      ['roles', 'cashier', { mode: 'selected', category_ids: ['nope'] }, 400, 'unknown_category'],
      ['roles', 'cashier', { mode: 'all', revision: 'old' }, 409, 'revision_conflict'],
    ];
    for (const [kind, id, body, status, code] of refusals) {
      const data = expectStatus(await setLimit(kind as 'roles', id, body), status, code);
      assertEqualOrThrow(data.code, code, `${kind}/${id}`);
    }
    expectStatus(
      await setLimit('roles', 'cashier', { mode: 'selected', category_ids: ['drinks'] }),
      200,
      'cashiers sell drinks',
    );
    assertEqualOrThrow(
      db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'menu_access.updated'").get()
        .n,
      1,
      'only the saved change is audited',
    );

    // The selling menu includes subcategories at every depth, search and barcode.
    assertEqualOrThrow(await saleProducts(bartender), 'cola,ipa,lager', 'drinks and below');
    assertEqualOrThrow(await saleProducts(bartender, '&barcode=4000001'), '', 'barcode is hidden');
    assertEqualOrThrow(await saleProducts(bartender, '&barcode=4000002'), 'lager', 'barcode found');
    assertEqualOrThrow(await saleProducts(bartender, '&search=burg'), '', 'search is hidden');
    assertEqualOrThrow(
      expectStatus(await call('GET', '/products?active=1', bartender), 200, 'all').products.length,
      5,
      'other product lists are unchanged',
    );
    for (const token of [owner, manager, waiter]) {
      assertEqualOrThrow((await saleProducts(token)).split(',').length, 5, 'others sell all');
    }

    // A staff setting overrides the role, and a subcategory works without its parent.
    expectStatus(
      await setLimit('users', 'barista', { mode: 'selected', category_ids: ['beer'] }),
      200,
      'staff override',
    );
    assertEqualOrThrow(await saleProducts(barista), 'ipa,lager', 'staff list wins');
    const shown = expectStatus(
      await call('GET', '/categories?active=1&for_sale=1', barista),
      200,
      'categories',
    ).categories;
    assertEqualOrThrow(
      shown.map((c: any) => `${c.id}<${c.parent_id}`).join(),
      'beer<null,craft<beer',
      'an allowed subcategory is reachable from the top level',
    );
    expectStatus(await setLimit('users', 'barista', { mode: 'all' }), 200, 'staff all');
    assertEqualOrThrow((await saleProducts(barista)).split(',').length, 5, 'all overrides role');
    expectStatus(await setLimit('users', 'barista', { mode: 'inherit' }), 200, 'staff inherit');
    assertEqualOrThrow(await saleProducts(barista), 'cola,ipa,lager', 'back to the role');

    // New categories are not added to a selected list.
    seedCategory(db, 'cakes', 'cakes');
    seedProduct(db, 'cake', 'cakes', 'Cake', 4, { stock_quantity: 0 });
    refused(await order(bartender, 'cake'), 'new category');

    // The backend refuses restricted adds and writes nothing.
    const count = () => db.prepare('SELECT COUNT(*) AS n FROM order_items').get().n;
    const before = count();
    refused(await order(bartender, 'burger'), 'create');
    refused(await order(bartender, 'cola', 'burger'), 'mixed create');
    refused(await order(bartender, 'loose'), 'uncategorised');
    assertEqualOrThrow(count(), before, 'nothing was written');
    expectStatus(await order(bartender, 'cola', 'ipa'), 201, 'drinks order');
    expectStatus(await order(manager, 'burger', 'loose'), 201, 'manager order');

    // A mixed table order: visible, payable, drinks only.
    const mixed = expectStatus(
      await call('POST', '/orders', waiter, {
        type: 'dine_in',
        table_id: 't1',
        items: [
          { product_id: 'burger', quantity: 2 },
          { product_id: 'cola', quantity: 1 },
        ],
      }),
      201,
      'waiter order',
    ).order;
    const items = expectStatus(await call('GET', `/orders/${mixed.id}`, bartender), 200, 'view')
      .order.items;
    assertEqualOrThrow(items.length, 2, 'the whole order is visible');
    const add = (product_id: string) =>
      call('POST', `/orders/${mixed.id}/items`, bartender, {
        items: [{ product_id, quantity: 1 }],
      });
    refused(await add('burger'), 'append');
    expectStatus(await add('lager'), 200, 'append a drink');

    const allow = db.prepare(
      `INSERT INTO user_permission_overrides (user_id, permission_id, effect, updated_by)
       VALUES ('bartender', ?, 'allow', 'owner-test-001')`,
    );
    for (const id of ['orders.item.edit', 'orders.item.cancel', 'orders.item.restore'])
      allow.run(id);
    const line = (product: string) =>
      db
        .prepare(
          `SELECT * FROM order_items WHERE order_id = ? AND product_id = ?
           ORDER BY status = 'cancelled', id DESC LIMIT 1`,
        )
        .get(mixed.id, product);
    const edit = (product: string, body: object) =>
      call('PATCH', `/orders/${mixed.id}/items/${line(product).id}/edit`, bartender, {
        expected_edit_version: line(product).edit_version ?? 0,
        ...body,
      });
    refused(await edit('burger', { quantity: 3 }), 'more food');
    refused(
      await edit('cola', { replacement: { product_id: 'burger', quantity: 1 } }),
      'swap for food',
    );
    expectStatus(await edit('burger', { quantity: 1 }), 200, 'less food');
    const burger = line('burger').id;
    const itemUrl = `/orders/${mixed.id}/items/${burger}`;
    expectStatus(await call('PATCH', `${itemUrl}/cancel`, bartender, {}), 200, 'cancel food');
    refused(await call('PATCH', `${itemUrl}/restore`, bartender, {}), 'restore food');
    expectStatus(await call('PATCH', `${itemUrl}/restore`, manager, {}), 200, 'manager restore');

    const bill = expectStatus(
      await call('POST', '/bills/generate', bartender, { order_id: mixed.id }),
      201,
      'bill',
    ).bill;
    assertEqualOrThrow(Number(bill.total), 17, 'burger, cola and lager');
    expectStatus(
      await call('POST', `/bills/${bill.id}/payment`, bartender, {
        method: 'cash',
        amount: 17,
      }),
      200,
      'a bartender takes payment for food',
    );

    // A customer's QR order is not limited, even when restricted staff accept it.
    const inbox = await runAsChannel('qr', 'QR ordering', () =>
      channel.receiveChannelOrder({
        gateway_order_id: 'g-1',
        source: 'qr',
        order_type: 'dine_in',
        table_id: 't2',
        items: [{ product_id: 'burger', quantity: 1 }],
      }),
    );
    expectStatus(
      await call('POST', `/channel-orders/${inbox.order.id}/accept`, bartender, {}),
      200,
      'a bartender accepts a QR food order',
    );

    // Export carries the limits, and import restores them.
    expectStatus(
      await setLimit('users', 'barista', { mode: 'selected', category_ids: ['food'] }),
      200,
      'staff list',
    );
    const exported = expectStatus(await call('GET', '/db/export', owner), 200, 'export');
    const { role_menu_access, user_menu_access, users } = exported.data;
    assertEqualOrThrow(role_menu_access.length + user_menu_access.length, 2, 'exported');
    db.prepare('DELETE FROM role_menu_access').run();
    db.prepare('DELETE FROM user_menu_access').run();
    const restore = (token: string) =>
      call('POST', '/db/import', token, {
        overwrite: false,
        data: {
          ...exported,
          data: {
            settings: [],
            categories: [],
            products: [],
            users,
            role_menu_access,
            user_menu_access,
          },
        },
      });
    db.prepare(
      `INSERT INTO user_permission_overrides (user_id, permission_id, effect, updated_by)
       VALUES ('mgr-test-001', 'database.manage', 'allow', 'owner-test-001')`,
    ).run();
    expectStatus(await restore(manager), 200, 'manager import');
    assertEqualOrThrow(
      (await settings()).roles.every((role: any) => role.mode === 'all'),
      true,
      'a delegated import cannot set owner-only limits',
    );
    expectStatus(await restore(owner), 200, 'import');
    assertEqualOrThrow(await saleProducts(bartender), 'cola,ipa,lager', 'role limit imported');
    assertEqualOrThrow(await saleProducts(barista), 'burger', 'staff limit imported');

    // A list whose categories are all gone sells nothing, rather than everything.
    db.prepare("UPDATE categories SET deleted_at = ? WHERE id = 'food'").run(now());
    assertEqualOrThrow(await saleProducts(barista), '', 'fails closed');

    // Promotion lifts the limit; deleting the account removes it.
    db.prepare("UPDATE users SET role = 'manager' WHERE id = 'barista'").run();
    assertOrThrow((await saleProducts(barista)).includes('cola'), 'a manager is never limited');
    db.prepare("DELETE FROM users WHERE id = 'barista'").run();
    assertEqualOrThrow(
      db.prepare('SELECT COUNT(*) AS n FROM user_menu_access').get().n,
      0,
      'no orphaned setting',
    );
  } finally {
    await stopServer();
    closeDatabase();
    fs.rmSync(testDir, { recursive: true, force: true });
  }
  console.log('menu access tests passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
