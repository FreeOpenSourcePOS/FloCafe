/**
 * Integration API menu sync by external reference: scopes, upserts, links,
 * preview, retries, field errors, stale writes, inventory and recipes.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/integration-menu-api.test.ts
 */
const Module = require('module');
const originalLoad = Module._load;
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-menu-api-'));
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron') {
    return {
      app: { isPackaged: true, getPath: () => userData, getVersion: () => 'test' },
      safeStorage: {
        isEncryptionAvailable: () => true,
        encryptString: (value: string) => Buffer.from(value, 'utf8'),
        decryptString: (value: Buffer) => value.toString('utf8'),
      },
    };
  }
  return originalLoad.apply(this, [request, parent, isMain]);
};
process.env.NODE_ENV = 'test';
process.env.PORT = String(20_000 + Math.floor(Math.random() * 20_000));
delete process.env.JWT_SECRET;
process.env.FLO_E2E_DB_PATH = path.join(userData, 'flo.db');

const { seedOwnerUser } = require('./helpers/test-setup');
const db_ = require('../main/db');
const { startServer, stopServer } = require('../main/server');
const { getServerPort } = require('../main/server-state');
const { dispatchPendingEvents } = require('../main/services/domain-events');

let base = '';
let sequence = 0;

async function call(
  method: string,
  url: string,
  token: string,
  body?: unknown,
  idempotency = `menu-${(sequence += 1)}`,
) {
  const response = await fetch(`${base}/api/integrations${url}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      ...(method === 'GET' || !idempotency ? {} : { 'Idempotency-Key': idempotency }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as any };
}

async function main() {
  db_.initDatabase();
  const db = db_.getDatabase();
  await startServer();
  base = `http://127.0.0.1:${getServerPort()}`;
  const owner = seedOwnerUser(db);
  db_.upsertSettings({ country: 'US', currency: 'USD', onboarding_completed: 'true' });
  const settings = await call('PUT', '/settings', owner.token, {
    api_enabled: true,
    menu_write_groups: ['price', 'availability', 'description'],
  });
  assert.equal(settings.status, 200, JSON.stringify(settings.body));

  const createKey = async (scopes: string[], system = 'sync') => {
    const created = await call('POST', '/keys', owner.token, {
      label: scopes.join(' '),
      external_system: system,
      scopes,
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    return created.body.secret as string;
  };
  const reader = await createKey(['menu:read']);
  const menu = await createKey(['menu:read', 'menu:write']);
  const stock = await createKey(['inventory:read', 'inventory:write']);

  const api = (method: string, url: string, body?: unknown, token = menu, key?: string) =>
    call(method, `/v1${url}`, token, body, key);
  const ok = async (method: string, url: string, body?: unknown, token = menu) => {
    const result = await api(method, url, body, token);
    assert.ok(result.status < 300, `${method} ${url}: ${JSON.stringify(result.body)}`);
    return result.body;
  };
  const refused = async (
    method: string,
    url: string,
    body: unknown,
    status: number,
    code: string,
    token = menu,
  ) => {
    const result = await api(method, url, body, token);
    assert.equal(result.status, status, `${method} ${url}: ${JSON.stringify(result.body)}`);
    assert.equal(result.body.error.code, code, JSON.stringify(result.body));
    return result.body.error.details ?? {};
  };
  const count = (sql: string) => (db.prepare(sql).get() as { n: number }).n;
  const later = () => new Date().toISOString();

  // Contract advertisement and scopes.
  assert.equal((await ok('GET', '/store', undefined, reader)).menu_write_version, 1);
  let details = await refused(
    'PUT',
    '/menu/categories/drinks',
    { name: 'Drinks' },
    403,
    'missing_scope',
    reader,
  );
  assert.equal(details.scope, 'menu:write');
  await refused('GET', '/inventory/supplies', undefined, 403, 'missing_scope');
  assert.equal((await api('GET', '/menu', undefined, 'flo_ik_bad')).status, 401);

  // Categories: preview, create, retry, hierarchy, duplicates.
  const preview = await api(
    'PUT',
    '/menu/categories/drinks?validate_only=true',
    { name: 'Drinks' },
    menu,
    '',
  );
  assert.equal(preview.status, 200, JSON.stringify(preview.body));
  assert.deepEqual(
    [preview.body.committed, preview.body.validate_only, preview.body.id],
    [false, true, null],
  );
  assert.equal(count('SELECT COUNT(*) AS n FROM categories'), 0);
  assert.equal(count('SELECT COUNT(*) AS n FROM integration_mappings'), 0);

  const drinks = await ok('PUT', '/menu/categories/drinks', { name: 'Drinks' });
  assert.equal(drinks.committed, true);
  const again = await ok('PUT', '/menu/categories/drinks', { name: 'Drinks' });
  assert.deepEqual([again.id, again.created, again.changed], [drinks.id, false, []]);
  await ok('PUT', '/menu/categories/hot', { name: 'Hot', parent_external_reference: 'drinks' });
  await ok('PUT', '/menu/categories/food', { name: 'Food' });
  await ok('PUT', '/menu/categories/food-hot', {
    name: 'Hot',
    parent_external_reference: 'food',
  });
  details = await refused(
    'PUT',
    '/menu/categories/hot-2',
    { name: 'Hot', parent_external_reference: 'drinks' },
    409,
    'duplicate_name',
  );
  assert.deepEqual([details.field, details.external_reference], ['name', 'hot-2']);
  await refused(
    'PUT',
    '/menu/categories/orphan',
    { name: 'Orphan', parent_external_reference: 'nope' },
    400,
    'reference_not_found',
  );
  await refused(
    'PUT',
    '/menu/categories/drinks',
    { name: 'Beverages' },
    400,
    'updated_at_required',
  );
  await refused(
    'PUT',
    '/menu/categories/drinks',
    { name: 'Beverages', updated_at: '2020-01-01T00:00:00Z' },
    409,
    'stale_write',
  );
  await ok('PUT', '/menu/categories/inactive', { name: 'Retired', available: false });
  assert.equal(count(`SELECT is_active AS n FROM categories WHERE name = 'Retired'`), 0);

  // The caller's own queued edits are accepted; POS edits and future times are not.
  const ago = (seconds: number) => new Date(Date.now() - seconds * 1000).toISOString();
  const queued = '/menu/categories/queued';
  await ok('PUT', queued, { name: 'Queued', updated_at: ago(60) });
  await ok('PUT', queued, { name: 'Queued 2', updated_at: ago(50) });
  await ok('PUT', queued, { name: 'Queued 3', updated_at: ago(40) });
  await refused('PUT', queued, { name: 'Old', updated_at: ago(45) }, 409, 'stale_write');
  db.prepare(
    `UPDATE categories SET updated_at = datetime('now', '+1 second') WHERE name = 'Queued 3'`,
  ).run();
  await refused('PUT', queued, { name: 'Lost', updated_at: ago(30) }, 409, 'stale_write');
  const future = new Date(Date.now() + 86_400_000).toISOString();
  await refused('PUT', queued, { name: 'Later', updated_at: future }, 400, 'invalid_timestamp');
  await refused(
    'PUT',
    '/mappings?validate_only=true',
    { entity_type: 'category', entity_id: drinks.id, external_id: 'x' },
    400,
    'validation_failed',
  );

  // Add-on groups.
  const milk = {
    name: 'Milk',
    required: true,
    min_selection: 1,
    max_selection: 1,
    options: [
      { external_reference: 'oat', name: 'Oat', price: 0.5 },
      { external_reference: 'soy', name: 'Soy', price: 0.4 },
    ],
  };
  const group = await ok('PUT', '/menu/addon-groups/milk', milk);
  assert.equal(group.options.length, 2);
  const groupAgain = await ok('PUT', '/menu/addon-groups/milk', milk);
  assert.equal(groupAgain.id, group.id);
  assert.equal(count('SELECT COUNT(*) AS n FROM addons'), 2);
  details = await refused(
    'PUT',
    '/menu/addon-groups/bad',
    { name: 'Bad', options: [{ external_reference: 'x', name: 'X', price: -1 }] },
    400,
    'validation_failed',
  );
  assert.deepEqual([details.field, details.external_reference], ['options.0.price', 'x']);
  await refused(
    'PUT',
    '/menu/addon-groups/bounds',
    { name: 'Bounds', min_selection: 2, max_selection: 3 },
    400,
    'invalid_selection_bounds',
  );
  assert.equal(count('SELECT COUNT(*) AS n FROM addon_groups'), 1);
  await refused(
    'PUT',
    '/menu/addon-groups/other',
    { name: 'Other', options: [{ external_reference: 'oat', name: 'Oat', price: 1 }] },
    409,
    'reference_conflict',
  );
  await refused(
    'PUT',
    '/menu/addon-groups/milk',
    { options: [{ external_reference: 'oat', stock_quantity: 4 }] },
    400,
    'unknown_field',
  );

  // Products.
  const latte = await ok('PUT', '/menu/products/latte', {
    name: 'Latte',
    description: 'Milky',
    price: 4.5,
    available: true,
    category_external_reference: 'hot',
    dietary_tags: ['veg', 'veg '],
  });
  const retry = await ok('PUT', '/menu/products/latte', {
    name: 'Latte',
    price: 4.5,
    dietary_tags: ['veg', 'veg '],
  });
  assert.deepEqual([retry.id, retry.changed], [latte.id, []]);
  await ok('PUT', '/menu/products/latte', { price: 5, updated_at: later() });
  const stored = () => db.prepare('SELECT * FROM products WHERE id = ?').get(latte.id) as any;
  assert.deepEqual([stored().price, stored().description], [5, 'Milky']);
  await ok('PUT', '/menu/products/latte', { description: null, updated_at: later() });
  assert.equal(stored().description, null);
  await refused(
    'PUT',
    '/menu/products/latte',
    { category_external_reference: 'missing', updated_at: later() },
    400,
    'reference_not_found',
  );
  details = await refused(
    'PUT',
    '/menu/products/latte',
    { tax_category_id: 'made-up', updated_at: later() },
    400,
    'validation_failed',
  );
  assert.equal(details.field, 'tax_category_id');
  await refused(
    'PUT',
    '/menu/products/latte',
    { price: 9, updated_at: '2020-01-01T00:00:00Z' },
    409,
    'stale_write',
  );
  await ok('PUT', '/menu/products/latte', { available: false, updated_at: later() });
  assert.deepEqual([stored().is_active, stored().deleted_at], [0, null]);

  // Links keep what the caller did not name.
  await ok('PUT', '/menu/addon-groups/syrup', {
    name: 'Syrup',
    required: true,
    max_selection: 0, // no limit
    options: [{ external_reference: 'vanilla', name: 'Vanilla', price: 0.3 }],
  });
  const links = '/menu/products/latte/addon-groups';
  await ok('POST', links, { add_external_references: ['milk'] });
  let linked = await ok('POST', links, { add_external_references: ['syrup', 'milk'] });
  assert.equal(linked.addon_groups.length, 2);
  assert.equal(linked.added_ids.length, 1);
  linked = await ok('POST', links, { remove_external_references: ['syrup'] });
  assert.deepEqual(
    linked.addon_groups.map((entry: any) => entry.external_reference),
    ['milk'],
  );
  linked = await ok('POST', links, { remove_ids: [group.id, 'not-linked'] });
  assert.deepEqual(linked.addon_groups, []);
  await refused('POST', links, { add_external_references: ['gone'] }, 400, 'reference_not_found');
  await refused('POST', '/menu/products/none/addon-groups', {}, 404, 'reference_not_found');
  await ok('POST', links, { add_external_references: ['milk'] });

  // Retiring a group keeps its reference, so a later upsert cannot duplicate it.
  await ok('PUT', '/menu/addon-groups/milk', { available: false, updated_at: later() });
  dispatchPendingEvents();
  await ok('PUT', '/menu/addon-groups/milk', { available: true, updated_at: later() });
  assert.equal(count('SELECT COUNT(*) AS n FROM addon_groups'), 2);
  await ok('PUT', '/menu/addon-groups/milk', {
    options: [{ external_reference: 'soy', available: false }],
    updated_at: later(),
  });
  dispatchPendingEvents();
  await ok('PUT', '/menu/addon-groups/milk', {
    options: [{ external_reference: 'soy', available: true }],
    updated_at: later(),
  });
  assert.equal(count('SELECT COUNT(*) AS n FROM addons'), 3);

  // Read back.
  const read = await ok('GET', '/menu', undefined, reader);
  const product = read.products.find((entry: any) => entry.external_reference === 'latte');
  assert.equal(product.id, latte.id);
  assert.equal(product.category_external_reference, 'hot');
  assert.deepEqual(
    product.addon_groups.map((entry: any) => entry.external_reference),
    ['milk'],
  );
  assert.equal(
    read.categories.find((c: any) => c.external_reference === 'hot').parent_id,
    drinks.id,
  );
  assert.ok(!JSON.stringify(read).includes('stock'), 'menu reads carry no inventory data');
  assert.ok(!JSON.stringify(await ok('GET', '/mappings')).includes('menu_addon'));

  // A replayed Idempotency-Key writes once.
  const first = await api('PUT', '/menu/products/tea', { name: 'Tea', price: 2 }, menu, 'tea-1');
  const second = await api('PUT', '/menu/products/tea', { name: 'Tea', price: 2 }, menu, 'tea-1');
  assert.deepEqual(second.body, first.body);
  assert.equal(count(`SELECT COUNT(*) AS n FROM products WHERE name = 'Tea'`), 1);

  // Owner field-group controls still apply.
  await call('PUT', '/settings', owner.token, { menu_write_groups: ['description'] });
  await refused(
    'PUT',
    '/menu/products/latte',
    { price: 1, updated_at: later() },
    403,
    'field_group_disabled',
  );

  // Inventory and recipes need their own scopes.
  await refused('PUT', '/inventory/products/latte/recipe', { items: [] }, 403, 'missing_scope');
  db.prepare(
    `INSERT INTO supplies (id, name, base_unit, stock_quantity) VALUES ('s1', 'Beans', 'g', 500)`,
  ).run();
  assert.equal((await ok('GET', '/inventory/supplies', undefined, stock)).data[0].id, 's1');
  const recipeUrl = '/inventory/products/latte/recipe';
  details = await refused(
    'PUT',
    recipeUrl,
    { items: [{ supply_id: 'nope', quantity: -1, unit: 'g' }] },
    400,
    'validation_failed',
    stock,
  );
  assert.equal(details.errors.length, 2);
  await refused(
    'PUT',
    recipeUrl,
    { items: [{ supply_id: 's1', quantity: 1, unit: 'ml' }] },
    400,
    'validation_failed',
    stock,
  );
  await ok('PUT', recipeUrl, { items: [{ supply_id: 's1', quantity: 18, unit: 'g' }] }, stock);
  const kept = await ok('PUT', recipeUrl, { yield_quantity: 2 }, stock);
  assert.deepEqual([kept.recipe.yield_quantity, kept.recipe.items[0].quantity], [2, 18]);
  assert.ok(!JSON.stringify(kept).includes('cost'), 'recipe replies carry no costs');

  db.prepare(
    `INSERT INTO supplies (id, name, base_unit, stock_quantity) VALUES ('s2', 'Milk', 'ml', 900)`,
  ).run();
  const beans = { supply_id: 's1', quantity: 18, unit: 'g' };
  const dairy = { supply_id: 's2', quantity: 200, unit: 'ml' };
  await ok('PUT', recipeUrl, { items: [beans, dairy] }, stock);
  const trimmed = await ok('PUT', recipeUrl, { items: [beans] }, stock);
  assert.equal(trimmed.recipe.items.length, 1);
  assert.equal(count('SELECT COUNT(*) AS n FROM recipe_items'), 1);

  db.prepare(
    `INSERT INTO product_variants (id, product_id, name, price) VALUES ('var1', ?, 'Large', 6)`,
  ).run(latte.id);
  const tea = first.body.id;
  const linkedStock = await ok(
    'PUT',
    '/inventory/products/latte/link',
    { inventory_product_external_reference: 'tea', deduction_quantity: 2 },
    stock,
  );
  assert.deepEqual([linkedStock.inventory_product_id, linkedStock.deduction_quantity], [tea, 2]);
  const variant = await ok(
    'PUT',
    '/inventory/products/latte/variants/var1/link',
    { recipe_multiplier: 1.5 },
    stock,
  );
  assert.equal(variant.variants[0].recipe_multiplier, 1.5);
  await ok(
    'PUT',
    '/inventory/addon-options/oat/stock',
    { track_inventory: true, stock_quantity: 7 },
    stock,
  );
  const oat = await ok('GET', '/inventory/addon-options/oat/stock', undefined, stock);
  assert.deepEqual([oat.track_inventory, oat.stock_quantity], [true, 7]);

  const audits = () => count(`SELECT COUNT(*) AS n FROM audit_log`);
  const audited = audits();
  await ok('PUT', '/inventory/addon-options/oat/stock', { stock_quantity: 7 }, stock);
  assert.equal(audits(), audited, 'an unchanged stock write is not audited');
  await refused(
    'PUT',
    '/inventory/addon-options/oat/stock',
    { stock_quantity: 1, updated_at: future },
    400,
    'invalid_timestamp',
    stock,
  );

  // A menu upsert leaves all of it alone.
  await ok('PUT', '/menu/products/latte', { name: 'Flat white', updated_at: later() });
  assert.equal(stored().inventory_product_id, tea);
  assert.equal(count('SELECT COUNT(*) AS n FROM recipe_items'), 1);
  assert.equal(count(`SELECT stock_quantity AS n FROM addons WHERE name = 'Oat'`), 7);

  // No secret reaches an error.
  const leak = await api('PUT', '/menu/products/latte', { token: menu });
  assert.ok(!JSON.stringify(leak.body).includes(menu));

  // Deletes archive only records this system mapped. A fresh key for the same
  // system keeps this section inside the per-key write limit.
  const menu2 = await createKey(['menu:read', 'menu:write']);
  const ok2 = (method: string, url: string, body?: unknown, token = menu2) =>
    ok(method, url, body, token);
  await call('PUT', '/settings', owner.token, {
    menu_write_groups: ['price', 'availability', 'description'],
  });
  await refused('DELETE', '/menu/products/tea', undefined, 403, 'missing_scope', reader);
  const other = await createKey(['menu:read', 'menu:write'], 'other-system');
  const unmapped = await ok2('DELETE', '/menu/products/tea', undefined, other);
  assert.deepEqual([unmapped.deleted, unmapped.id], [false, null]);
  assert.equal(
    count(`SELECT COUNT(*) AS n FROM products WHERE id = '${tea}' AND deleted_at IS NULL`),
    1,
  );

  await refused('DELETE', '/menu/products/tea', undefined, 409, 'product_in_use', menu2);
  db.prepare('UPDATE products SET inventory_product_id = NULL WHERE inventory_product_id = ?').run(
    tea,
  );
  db.prepare(
    'UPDATE product_variants SET inventory_product_id = NULL WHERE inventory_product_id = ?',
  ).run(tea);
  const gone = await api('DELETE', '/menu/products/tea', undefined, menu2, 'tea-delete-1');
  assert.deepEqual([gone.status, gone.body.deleted, gone.body.id], [200, true, tea]);
  const replay = await api('DELETE', '/menu/products/tea', undefined, menu2, 'tea-delete-1');
  assert.deepEqual(replay.body, gone.body, 'idempotent replay returns the first reply');
  const againDeleted = await ok2('DELETE', '/menu/products/tea');
  assert.equal(againDeleted.deleted, false, 'deleting an unknown reference deletes nothing');
  assert.equal(
    count(`SELECT COUNT(*) AS n FROM products WHERE id = '${tea}' AND deleted_at IS NOT NULL`),
    1,
  );
  assert.equal(
    count(`SELECT COUNT(*) AS n FROM integration_mappings WHERE external_id = 'tea'`),
    0,
    'mapping is dropped with the record',
  );
  const recreated = await ok2('PUT', '/menu/products/tea', { name: 'Tea', price: 2.5 });
  assert.notEqual(recreated.id, tea, 'the reference creates afresh after deletion');

  // A category with products or subcategories refuses.
  details = await refused(
    'DELETE',
    '/menu/categories/drinks',
    undefined,
    409,
    'category_in_use',
    menu2,
  );
  assert.equal(details.subcategories, 1);
  await refused('DELETE', '/menu/categories/hot', undefined, 409, 'category_in_use', menu2);
  const empty = await ok2('PUT', '/menu/categories/empty', { name: 'Empty' });
  const previewDelete = await api(
    'DELETE',
    '/menu/categories/empty?validate_only=true',
    undefined,
    menu2,
    '',
  );
  assert.deepEqual([previewDelete.body.deleted, previewDelete.body.committed], [true, false]);
  assert.equal(
    count(`SELECT COUNT(*) AS n FROM categories WHERE id = '${empty.id}' AND deleted_at IS NULL`),
    1,
  );
  assert.equal((await ok2('DELETE', '/menu/categories/empty')).deleted, true);
  assert.equal(
    count(
      `SELECT COUNT(*) AS n FROM categories WHERE id = '${empty.id}' AND deleted_at IS NOT NULL`,
    ),
    1,
  );

  // Add-on group delete deactivates and drops group and option mappings.
  assert.equal((await ok2('DELETE', '/menu/addon-groups/syrup')).deleted, true);
  assert.equal(
    count(`SELECT COUNT(*) AS n FROM addon_groups WHERE name = 'Syrup' AND is_active = 0`),
    1,
  );
  assert.equal(
    count(
      `SELECT COUNT(*) AS n FROM integration_mappings WHERE external_id IN ('syrup', 'vanilla')`,
    ),
    0,
  );
  const syrupAgain = await ok2('PUT', '/menu/addon-groups/syrup', {
    name: 'Syrup',
    options: [{ external_reference: 'vanilla', name: 'Vanilla', price: 0.3 }],
  });
  assert.equal(syrupAgain.created, true);

  // The owner availability gate covers deletes too.
  await call('PUT', '/settings', owner.token, { menu_write_groups: ['description'] });
  await refused('DELETE', '/menu/products/tea', undefined, 403, 'field_group_disabled', menu2);
  await call('PUT', '/settings', owner.token, {
    menu_write_groups: ['price', 'availability', 'description'],
  });

  console.log('integration menu API tests passed');
}

main()
  .then(async () => {
    await stopServer();
    process.exit(0);
  })
  .catch(async (error) => {
    console.error(error);
    await stopServer();
    process.exit(1);
  });
