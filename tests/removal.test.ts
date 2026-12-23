/**
 * Delete, archive, restore and anonymize: per entity, unused records are removed,
 * used ones are archived or blocked with the reason, every action is audited and
 * history keeps its names.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/removal.test.ts
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-removal-'));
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
  return originalLoad.apply(this, arguments as any);
};
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'removal-test-secret';
process.env.FLO_CUSTOMER_WRITE_RATE_LIMIT_MAX = '1000';

const request = require('supertest');
const express = require('express');
const {
  initTestDb,
  seedOwnerUser,
  seedManagerUser,
  assertOrThrow,
  assertEqualOrThrow,
  now,
} = require('./helpers/test-setup');
const { requireAuth } = require('../main/server');
const { registerRoutes } = require('../main/routes');
const { changeContextMiddleware } = require('../main/services/change-context');
const { setMasterPin } = require('../main/services/master-pin');
const { onChannelSettingsChanged } = require('../main/services/channel-orders');
const { listTableQrCodes } = require('../main/services/table-qr');
const { STAFF_ACTIVITY_COLUMNS } = require('../main/services/removal/people');

let db: any;

function insert(table: string, row: Record<string, unknown>): number {
  const columns = Object.keys(row);
  return Number(
    db
      .prepare(
        `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
      )
      .run(...columns.map((column) => row[column])).lastInsertRowid,
  );
}

function one(sql: string, ...params: unknown[]): any {
  return db.prepare(sql).get(...params);
}

function count(table: string, where = '1', ...params: unknown[]): number {
  return one(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`, ...params).n;
}

function seedCashierUser() {
  const { getJWTSecret } = require('../main/routes/auth');
  const userId = 'cashier-test-001';
  insert('users', { id: userId, name: 'Test Cashier', password: 'x', role: 'cashier' });
  const token = require('jsonwebtoken').sign({ userId, role: 'cashier' }, getJWTSecret(), {
    expiresIn: '1h',
  });
  return { userId, authHeader: { Authorization: `Bearer ${token}` } };
}

function product(id: string, extra: Record<string, unknown> = {}) {
  insert('products', { id, name: `Product ${id}`, price: 10, ...extra });
  return id;
}

let orderSequence = 0;
function order(userId: string, extra: Record<string, unknown> = {}): number {
  orderSequence += 1;
  return insert('orders', {
    order_number: `RM-${orderSequence}`,
    user_id: userId,
    type: 'takeaway',
    status: 'completed',
    total: 10,
    ...extra,
  });
}

function orderLine(orderId: number, productId: string, extra: Record<string, unknown> = {}) {
  return insert('order_items', {
    order_id: orderId,
    product_id: productId,
    product_name: `Product ${productId}`,
    unit_price: 10,
    quantity: 1,
    subtotal: 10,
    total: 10,
    ...extra,
  });
}

function heldCart(tableId: string, items: unknown[], customerId: string | null = null) {
  insert('held_orders', {
    id: `held-${tableId}`,
    table_id: tableId,
    items: JSON.stringify(items),
    customer_id: customerId,
  });
}

async function main() {
  console.log('Removal test');
  console.log('='.repeat(50));
  db = initTestDb();
  const owner = seedOwnerUser(db);
  const manager = seedManagerUser(db);
  const cashier = seedCashierUser();
  setMasterPin('4321');

  const app = express();
  app.use(express.json({ limit: '10mb' }));
  app.use(requireAuth);
  app.use(changeContextMiddleware('pos'));
  registerRoutes(app);

  const call = (user: any, method: string, url: string) =>
    (request(app) as any)[method](url).set(user.authHeader);
  const impact = async (entity: string, id: string | number, user = owner) => {
    const response = await call(user, 'get', `/api/removal/${entity}/${id}`);
    assertEqualOrThrow(response.status, 200, `${entity} ${id} impact`);
    return response.body;
  };
  const act = (entity: string, id: string | number, body: Record<string, unknown>, user = owner) =>
    call(user, 'post', `/api/removal/${entity}/${id}`).send(body);
  const ok = async (
    entity: string,
    id: string | number,
    body: Record<string, unknown>,
    message: string,
  ) => {
    const response = await act(entity, id, body);
    assertEqualOrThrow(response.status, 200, `${message}: ${JSON.stringify(response.body)}`);
    const verb =
      { delete: 'deleted', archive: 'archived', restore: 'restored' }[body.action as 'delete'] ??
      'anonymized';
    assertEqualOrThrow(
      count('audit_log', 'action = ? AND entity_id = ?', `${entity}.${verb}`, String(id)) > 0,
      true,
      `${message}: audited`,
    );
    return response.body;
  };
  const actions = (body: any) =>
    body.actions
      .map((entry: any) => entry.action)
      .sort()
      .join(',');
  const blockers = (body: any) =>
    [...new Set(body.blockers.map((entry: any) => entry.key))].sort().join(',');
  const blocking = (body: any, action: string) =>
    body.impact.blockers
      .filter((entry: any) => entry.actions.includes(action))
      .map((entry: any) => entry.key)
      .join();
  const events = (type: string, id: string | number) =>
    count(
      'integration_events',
      `type = ? AND json_extract(data_json, '$.entity_id') = ?`,
      type,
      String(id),
    );
  const archivedIds = async (entity: string) =>
    (await call(owner, 'get', `/api/removal/${entity}/archived`)).body.records.map(
      (record: any) => record.id,
    );

  // ── Access ────────────────────────────────────────────────────────────────
  product('access');
  assertEqualOrThrow(
    (await call(cashier, 'get', '/api/removal/product/access')).status,
    403,
    'a cashier cannot assess catalog removal',
  );
  assertEqualOrThrow(
    (await call(manager, 'get', '/api/removal/customer/none')).status,
    403,
    'customer removal needs customers.cleanup',
  );
  assertEqualOrThrow(
    (await call(owner, 'get', '/api/removal/order/1')).status,
    404,
    'ledger records have no removal route',
  );
  assertEqualOrThrow(
    (await call(owner, 'get', '/api/removal/product/missing')).status,
    404,
    'a missing record is not found',
  );

  // ── Clear catalog (before anything is sold) ───────────────────────────────
  insert('categories', { id: 'setup-cat', name: 'Setup' });
  insert('categories', { id: 'setup-sub', name: 'Setup child', parent_id: 'setup-cat' });
  product('setup-a', { category_id: 'setup-cat' });
  product('setup-b', { category_id: 'setup-sub' });
  insert('inventory_movements', {
    product_id: 'setup-b',
    quantity_delta: 5,
    movement_type: 'adjustment',
    actor_user_id: owner.userId,
    stock_after: 5,
    created_at: now(),
  });
  let response = await call(owner, 'post', '/api/removal/catalog/clear').send({
    confirmation: 'CLEAR CATALOG',
  });
  assertEqualOrThrow(response.status, 403, 'clearing the menu needs the Master PIN');
  response = await call(owner, 'post', '/api/removal/catalog/clear')
    .set('x-master-pin', '4321')
    .send({ confirmation: 'clear' });
  assertEqualOrThrow(response.status, 400, 'clearing the menu needs the typed phrase');
  response = await call(owner, 'post', '/api/removal/catalog/clear')
    .set('x-master-pin', '4321')
    .send({ confirmation: 'CLEAR CATALOG' });
  assertEqualOrThrow(response.status, 200, `menu cleared: ${JSON.stringify(response.body)}`);
  assertEqualOrThrow(count('products', 'id = ?', 'setup-a'), 0, 'unused product deleted');
  assertEqualOrThrow(count('products', 'id = ?', 'access'), 0, 'unused product deleted');
  assertOrThrow(
    one('SELECT deleted_at FROM products WHERE id = ?', 'setup-b').deleted_at,
    'a product with stock history is archived',
  );
  assertOrThrow(
    one('SELECT deleted_at FROM categories WHERE id = ?', 'setup-sub').deleted_at,
    'its category is archived, not deleted',
  );
  assertEqualOrThrow(count('inventory_movements'), 1, 'the stock ledger is untouched');
  assertEqualOrThrow(count('audit_log', `action = 'catalog.cleared'`), 1, 'clearing is audited');

  // ── Products ──────────────────────────────────────────────────────────────
  product('p-new');
  let result = await impact('product', 'p-new');
  assertEqualOrThrow(actions(result), 'archive,delete', 'unused product can be deleted');
  response = await act('product', 'p-new', { action: 'delete', confirmation: 'wrong' });
  assertEqualOrThrow(response.body.code, 'removal_confirmation_required', 'name must match');
  await ok('product', 'p-new', { action: 'delete', confirmation: 'Product p-new' }, 'delete');
  assertEqualOrThrow(count('products', 'id = ?', 'p-new'), 0, 'row removed');
  assertEqualOrThrow(events('menu.product.deleted', 'p-new'), 1, 'delete event');

  product('p-sold');
  const soldOrder = order(owner.userId);
  orderLine(soldOrder, 'p-sold');
  result = await impact('product', 'p-sold');
  assertEqualOrThrow(actions(result), 'archive', 'a sold product cannot be deleted');
  assertEqualOrThrow(result.history[0].count, 1, 'history is counted');
  response = await act('product', 'p-sold', { action: 'delete', confirmation: 'Product p-sold' });
  assertEqualOrThrow(response.status, 409, 'delete is refused');
  await ok('product', 'p-sold', { action: 'archive', reason: 'seasonal' }, 'archive');
  assertEqualOrThrow(events('menu.product.archived', 'p-sold'), 1, 'archive event');
  assertOrThrow((await archivedIds('product')).includes('p-sold'), 'listed as archived');
  response = await call(owner, 'get', `/api/orders/${soldOrder}`);
  assertEqualOrThrow(
    response.body.order.items[0].product_name,
    'Product p-sold',
    'the order still shows the archived name',
  );
  await ok('product', 'p-sold', { action: 'restore' }, 'restore');
  assertEqualOrThrow(
    one('SELECT deleted_at FROM products WHERE id = ?', 'p-sold').deleted_at,
    null,
    'restored',
  );

  product('p-stock');
  product('p-linked', { inventory_product_id: 'p-stock' });
  result = await impact('product', 'p-stock');
  assertEqualOrThrow(blockers(result), 'inventory_link', 'an inventory link blocks');
  response = await act('product', 'p-stock', { action: 'archive' });
  assertEqualOrThrow(response.body.code, 'removal_blocked', 'blocked until resolved');
  await ok('product', 'p-stock', { action: 'archive', resolve: ['unlink'] }, 'unlink');
  assertEqualOrThrow(
    one('SELECT inventory_product_id AS id FROM products WHERE id = ?', 'p-linked').id,
    null,
    'link removed',
  );

  insert('tables', { id: 't-held', number: 'H1', status: 'held' });
  product('p-held');
  heldCart('t-held', [{ id: 'l1', product: { id: 'p-held' }, quantity: 1, addons: [] }]);
  response = await act('product', 'p-held', { action: 'delete', confirmation: 'Product p-held' });
  assertEqualOrThrow(response.body.code, 'removal_blocked', 'a held cart blocks deletion');
  await ok(
    'product',
    'p-held',
    { action: 'delete', confirmation: 'Product p-held', resolve: ['discard_held_orders'] },
    'discard the held cart',
  );
  assertEqualOrThrow(count('held_orders'), 0, 'held cart discarded');
  assertEqualOrThrow(
    one('SELECT status FROM tables WHERE id = ?', 't-held').status,
    'available',
    'table freed',
  );

  // Legacy delete route keeps archiving, under the archive name.
  product('p-legacy');
  response = await call(owner, 'delete', '/api/products/p-legacy');
  assertEqualOrThrow(response.status, 200, 'legacy delete works');
  assertEqualOrThrow(
    count('audit_log', `action = 'product.archived' AND entity_id = 'p-legacy'`),
    1,
    'legacy delete is an archive',
  );

  // ── Variants ──────────────────────────────────────────────────────────────
  product('p-var');
  insert('product_variants', { id: 'v-sold', product_id: 'p-var', name: 'Large', price: 12 });
  insert('product_variants', { id: 'v-new', product_id: 'p-var', name: 'Small', price: 8 });
  orderLine(order(owner.userId), 'p-var', { variant_id: 'v-sold' });
  assertEqualOrThrow(actions(await impact('product_variant', 'v-sold')), 'archive', 'sold variant');
  await ok('product_variant', 'v-sold', { action: 'archive' }, 'archive variant');
  response = await call(owner, 'get', '/api/products/p-var?include_inactive_variants=true');
  assertOrThrow(
    !JSON.stringify(response.body).includes('v-sold'),
    'an archived variant leaves the product editor',
  );
  await ok('product_variant', 'v-sold', { action: 'restore' }, 'restore variant');
  await ok('product_variant', 'v-new', { action: 'delete' }, 'delete variant');

  // ── Categories ────────────────────────────────────────────────────────────
  insert('categories', { id: 'c-a', name: 'Alpha' });
  insert('categories', { id: 'c-b', name: 'Beta' });
  product('p-cat', { category_id: 'c-a' });
  result = await impact('category', 'c-a');
  assertEqualOrThrow(blockers(result), 'products', 'products block the category');
  assertOrThrow(
    result.targets.some((target: any) => target.id === 'c-b'),
    'a destination is offered',
  );
  response = await act('category', 'c-a', {
    action: 'delete',
    confirmation: 'Alpha',
    resolve: ['archive_products'],
  });
  assertEqualOrThrow(response.body.code, 'removal_blocked', 'archiving products does not free it');
  await ok(
    'category',
    'c-a',
    { action: 'delete', confirmation: 'Alpha', resolve: ['reassign'], target_id: 'c-b' },
    'reassign and delete',
  );
  assertEqualOrThrow(
    one('SELECT category_id FROM products WHERE id = ?', 'p-cat').category_id,
    'c-b',
    'products moved',
  );
  insert('categories', { id: 'c-parent', name: 'Parent' });
  insert('categories', { id: 'c-child', name: 'Child', parent_id: 'c-parent' });
  assertEqualOrThrow(
    blockers(await impact('category', 'c-parent')),
    'subcategories',
    'subcategories block',
  );
  await ok('category', 'c-child', { action: 'archive' }, 'archive child');
  await ok('category', 'c-parent', { action: 'archive' }, 'archive parent');
  response = await act('category', 'c-child', { action: 'restore' });
  assertEqualOrThrow(blocking(response.body, 'restore'), 'parent_archived', 'parent first');
  insert('categories', { id: 'c-clash', name: 'Parent' });
  response = await act('category', 'c-parent', { action: 'restore' });
  assertEqualOrThrow(blocking(response.body, 'restore'), 'name_in_use', 'name conflict');
  product('p-cat-sold', { category_id: 'c-b' });
  orderLine(order(owner.userId), 'p-cat-sold');
  assertEqualOrThrow(
    actions(await impact('category', 'c-b')),
    'archive',
    'a category with sales cannot be deleted',
  );
  // Nested 3-level category bulk delete (ancestor supplied before child and grandchild).
  insert('categories', { id: 'c-nest-gp', name: 'Nested Root' });
  insert('categories', { id: 'c-nest-child', name: 'Nested Child', parent_id: 'c-nest-gp' });
  insert('categories', {
    id: 'c-nest-gc',
    name: 'Nested Grandchild',
    parent_id: 'c-nest-child',
  });
  const nestedBulk = await call(owner, 'post', '/api/removal/category/bulk').send({
    action: 'delete',
    ids: ['c-nest-gp', 'c-nest-child', 'c-nest-gc'],
    confirmation: '3',
  });
  assertEqualOrThrow(
    nestedBulk.status,
    200,
    `bulk delete nested categories: ${JSON.stringify(nestedBulk.body)}`,
  );
  assertEqualOrThrow(
    nestedBulk.body.results.every((entry: any) => entry.outcome === 'deleted'),
    true,
    `all 3 nested categories deleted: ${JSON.stringify(nestedBulk.body.results)}`,
  );
  assertEqualOrThrow(
    count('categories', "id IN ('c-nest-gp', 'c-nest-child', 'c-nest-gc')"),
    0,
    'grandparent, child and grandchild rows are all deleted',
  );

  // ── Add-on groups and add-ons ─────────────────────────────────────────────
  insert('addon_groups', { id: 'g-new', name: 'Extras' });
  insert('addons', { id: 'a-new', addon_group_id: 'g-new', name: 'Foam' });
  insert('category_addon_groups', { category_id: 'c-b', addon_group_id: 'g-new' });
  await ok('addon_group', 'g-new', { action: 'delete' }, 'delete unused group');
  assertEqualOrThrow(count('addons', 'id = ?', 'a-new'), 0, 'its add-ons go with it');
  insert('addon_groups', { id: 'g-used', name: 'Milk', min_selection: 1 });
  insert('addons', { id: 'a-used', addon_group_id: 'g-used', name: 'Oat' });
  const addonLine = orderLine(order(owner.userId), 'p-cat-sold');
  insert('order_item_addons', {
    order_item_id: addonLine,
    addon_id: 'a-used',
    addon_name: 'Oat',
    price: 1,
    quantity: 1,
    created_at: now(),
  });
  assertEqualOrThrow(
    blockers(await impact('addon', 'a-used')),
    'min_selection',
    'minimum selection blocks',
  );
  assertEqualOrThrow(actions(await impact('addon_group', 'g-used')), 'archive', 'used group');
  await ok('addon_group', 'g-used', { action: 'archive' }, 'archive group');
  await ok('addon', 'a-used', { action: 'archive' }, 'archive add-on of an archived group');
  response = await act('addon', 'a-used', { action: 'restore' });
  assertEqualOrThrow(blocking(response.body, 'restore'), 'group_archived', 'group first');
  await ok('addon_group', 'g-used', { action: 'restore' }, 'restore group');
  await ok('addon', 'a-used', { action: 'restore' }, 'restore add-on');

  // ── Supplies and recipes ──────────────────────────────────────────────────
  insert('supplies', { id: 's-used', name: 'Beans', base_unit: 'g' });
  insert('supplies', { id: 's-new', name: 'Cups', base_unit: 'each' });
  insert('recipes', { id: 'r-1', product_id: 'p-cat-sold', yield_quantity: 1 });
  insert('recipe_items', {
    id: 'ri-1',
    recipe_id: 'r-1',
    supply_id: 's-used',
    quantity: 5,
    unit: 'g',
    created_at: now(),
  });
  insert('supply_movements', {
    supply_id: 's-used',
    quantity_delta: 100,
    movement_type: 'receive',
    unit: 'g',
    stock_after: 100,
    actor_user_id: owner.userId,
    created_at: now(),
  });
  result = await impact('supply', 's-used');
  assertEqualOrThrow(actions(result), 'archive', 'a supply with movements is archived');
  assertEqualOrThrow(blockers(result), 'recipe_link', 'recipe blocks');
  await ok('supply', 's-used', { action: 'archive', resolve: ['unlink'] }, 'unlink and archive');
  assertEqualOrThrow(count('recipes', 'id = ?', 'r-1'), 0, 'empty recipe removed');
  assertEqualOrThrow(count('supply_movements'), 1, 'supply ledger untouched');
  await ok('supply', 's-used', { action: 'restore' }, 'restore supply');
  await ok('supply', 's-new', { action: 'delete', confirmation: 'Cups' }, 'delete supply');
  insert('recipes', { id: 'r-2', product_id: 'p-var', yield_quantity: 1 });
  await ok('recipe', 'p-var', { action: 'delete' }, 'delete recipe');

  // ── Tables ────────────────────────────────────────────────────────────────
  insert('tables', { id: 't-new', number: 'N1' });
  await ok('table', 't-new', { action: 'delete' }, 'delete unused table');
  assertEqualOrThrow(events('table.deleted', 't-new'), 1, 'table delete event');
  insert('tables', { id: 't-used', number: 'U1' });
  const tableOrder = order(owner.userId, { table_id: 't-used', status: 'pending' });
  result = await impact('table', 't-used');
  assertEqualOrThrow(actions(result), 'archive,delete', 'a table with orders can go either way');
  assertEqualOrThrow(blockers(result), 'open_orders', 'open order blocks');
  response = await act('table', 't-used', { action: 'archive' });
  assertEqualOrThrow(response.status, 409, 'blocked');
  db.prepare(`UPDATE orders SET status = 'completed' WHERE id = ?`).run(tableOrder);
  listTableQrCodes();
  const tableCodeBefore = one(
    'SELECT token, enabled, rotated_at FROM table_qr_codes WHERE table_id = ?',
    't-used',
  );
  assertEqualOrThrow(tableCodeBefore.enabled, 1, 'active table starts with an enabled QR code');
  let channelSettingsNotifications = 0;
  const stopListening = onChannelSettingsChanged(() => {
    channelSettingsNotifications += 1;
  });
  try {
    await ok('table', 't-used', { action: 'archive' }, 'archive table');
  } finally {
    stopListening();
  }
  const tableCodeAfterArchive = one(
    'SELECT token, enabled, rotated_at FROM table_qr_codes WHERE table_id = ?',
    't-used',
  );
  assertEqualOrThrow(tableCodeAfterArchive.enabled, 0, 'archiving table disables its QR code');
  assertOrThrow(
    tableCodeAfterArchive.token !== tableCodeBefore.token,
    'archiving table rotates its QR token',
  );
  assertOrThrow(
    Boolean(tableCodeAfterArchive.rotated_at),
    'archiving table records QR rotation time',
  );
  assertEqualOrThrow(
    channelSettingsNotifications,
    1,
    'archiving table notifies channel settings listeners after commit',
  );
  response = await call(owner, 'get', `/api/orders/${tableOrder}`);
  assertOrThrow(JSON.stringify(response.body).includes('U1'), 'orders keep the table number');
  await ok('table', 't-used', { action: 'restore' }, 'restore table');
  const tableCodeAfterRestore = one(
    'SELECT token, enabled FROM table_qr_codes WHERE table_id = ?',
    't-used',
  );
  assertOrThrow(
    tableCodeAfterRestore.token !== tableCodeBefore.token && tableCodeAfterRestore.enabled === 0,
    'restoring an archived table never revives its old printed QR code',
  );
  insert('customers', { id: 'cust-res', name: 'Reserver' });
  insert('tables', { id: 't-res', number: 'R1' });
  db.prepare(
    `UPDATE tables SET status = 'reserved', reservation_customer_id = 'cust-res' WHERE id = 't-res'`,
  ).run();
  response = await act('table', 't-res', { action: 'delete' });
  assertEqualOrThrow(blocking(response.body, 'delete'), 'reservation', 'reservation blocks');
  await ok(
    'table',
    't-res',
    { action: 'delete', resolve: ['clear_reservation'] },
    'clear and delete',
  );

  // ── Kitchen stations ──────────────────────────────────────────────────────
  insert('kitchen_stations', { id: 'k-1', name: 'Grill', category_ids: '["c-b"]' });
  db.prepare(`UPDATE tables SET kitchen_station_id = 'k-1' WHERE id = 't-used'`).run();
  response = await act('kitchen_station', 'k-1', { action: 'archive' });
  assertEqualOrThrow(blocking(response.body, 'archive'), 'assigned_tables', 'tables block');
  await ok(
    'kitchen_station',
    'k-1',
    { action: 'archive', resolve: ['unassign_tables'] },
    'unassign and archive',
  );
  insert('kitchen_stations', { id: 'k-2', name: 'Bar', category_ids: '["c-b"]' });
  await ok('kitchen_station', 'k-1', { action: 'restore' }, 'restore station');
  assertEqualOrThrow(
    one('SELECT category_ids FROM kitchen_stations WHERE id = ?', 'k-1').category_ids,
    '["c-b"]',
    'a restored station keeps all its categories even when another station picked them',
  );
  await ok('kitchen_station', 'k-2', { action: 'delete' }, 'delete station');
  insert('kitchen_stations', { id: 'k-3', name: 'Rest', routing_mode: 'rest', is_active: 0 });
  insert('kitchen_stations', { id: 'k-4', name: 'New rest', routing_mode: 'rest' });
  response = await act('kitchen_station', 'k-3', { action: 'restore' });
  assertEqualOrThrow(
    blocking(response.body, 'restore'),
    'rest_station_active',
    'a second everything-else station cannot be restored',
  );
  await ok('kitchen_station', 'k-4', { action: 'delete' }, 'delete the active one');
  await ok('kitchen_station', 'k-3', { action: 'restore' }, 'then restore works');

  // ── Counters and printers ─────────────────────────────────────────────────
  insert('counters', { id: 'count-1', name: 'Front', role: 'combined' });
  assertEqualOrThrow(
    (await act('counter', 'count-1', { action: 'delete' }, manager)).status,
    403,
    'counters stay owner only',
  );
  await ok('counter', 'count-1', { action: 'delete' }, 'delete counter');
  db.prepare('DELETE FROM printers').run();
  insert('printers', { id: 'pr-1', name: 'Kitchen', connection_type: 'network', is_default: 1 });
  assertEqualOrThrow(blockers(await impact('printer', 'pr-1')), 'only_printer', 'only printer');
  insert('printers', { id: 'pr-2', name: 'Bar', connection_type: 'network', is_default: 0 });
  await ok('printer', 'pr-1', { action: 'delete' }, 'delete printer');
  assertEqualOrThrow(
    one('SELECT is_default FROM printers WHERE id = ?', 'pr-2').is_default,
    1,
    'the default moves',
  );

  // ── Payment methods and expense categories ────────────────────────────────
  const usedMethod = insert('payment_methods', { name: 'Voucher' });
  const newMethod = insert('payment_methods', { name: 'Cheque' });
  insert('bills', {
    bill_number: 'RM-B1',
    order_id: soldOrder,
    total: 10,
    paid_amount: 10,
    payment_status: 'paid',
    payment_details: JSON.stringify([
      { method: 'Voucher', payment_method_id: usedMethod, amount: 10 },
    ]),
  });
  assertEqualOrThrow(
    actions(await impact('payment_method', usedMethod)),
    'archive',
    'a used method cannot be deleted',
  );
  await ok('payment_method', usedMethod, { action: 'archive' }, 'disable method');
  await ok('payment_method', usedMethod, { action: 'restore' }, 'enable method');
  await ok('payment_method', newMethod, { action: 'delete' }, 'delete method');

  for (const [id, name] of [
    ['e-used', 'Rent'],
    ['e-new', 'Misc'],
  ]) {
    insert('expense_categories', {
      id,
      name,
      name_key: name.toLowerCase(),
      created_by: owner.userId,
      updated_by: owner.userId,
      created_at: now(),
      updated_at: now(),
    });
  }
  insert('expenses', {
    id: 'x-1',
    category_id: 'e-used',
    category_name: 'Rent',
    description: 'June',
    amount_minor: 100,
    currency_code: 'INR',
    incurred_on: '2026-06-01',
    created_by: owner.userId,
    created_at: now(),
  });
  assertEqualOrThrow(actions(await impact('expense_category', 'e-used')), 'archive', 'used');
  await ok('expense_category', 'e-used', { action: 'archive' }, 'archive expense category');
  await ok('expense_category', 'e-new', { action: 'delete' }, 'delete expense category');

  // ── Customers ─────────────────────────────────────────────────────────────
  insert('customers', { id: 'cust-new', name: 'Fresh Person', phone: '+919800000001' });
  await ok(
    'customer',
    'cust-new',
    { action: 'delete', confirmation: 'Fresh Person' },
    'delete customer',
  );

  const phone = '+919800000002';
  insert('customers', {
    id: 'cust-used',
    name: 'Meera Private',
    phone,
    email: 'meera@example.com',
    address: '4 Hidden Road',
    notes: 'Prefers window seat',
  });
  const delivery = order(owner.userId, {
    customer_id: 'cust-used',
    type: 'delivery',
    status: 'pending',
    delivery_address: '4 Hidden Road',
    delivery_note: 'Ring twice',
  });
  insert('loyalty_ledger', { customer_id: 'cust-used', type: 'credit', amount: 25 });
  insert('whatsapp_messages', {
    customer_id: 'cust-used',
    phone_e164: phone,
    direction: 'outbound',
    body: 'Hello Meera',
  });
  insert('whatsapp_blocklist', { phone_e164: phone, reason: 'Meera asked us to stop' });
  insert('tables', { id: 't-cust', number: 'C1' });
  heldCart('t-cust', [], 'cust-used');
  const ledgerBefore = [count('orders'), count('bills'), count('loyalty_ledger')];
  result = await impact('customer', 'cust-used');
  assertEqualOrThrow(actions(result), 'anonymize', 'history means anonymize');
  assertEqualOrThrow(
    blockers(result),
    'held_orders,open_orders,wallet_balance',
    'live dependencies are named',
  );
  assertEqualOrThrow(result.balance, 25, 'balance shown');
  const erase = {
    action: 'anonymize',
    confirmation: 'Meera Private',
    resolve: ['unlink', 'forfeit_balance'],
    reason: 'Meera asked',
  };
  response = await act('customer', 'cust-used', erase);
  assertEqualOrThrow(response.body.code, 'removal_blocked', 'an open order cannot be resolved');
  assertEqualOrThrow(
    count('loyalty_ledger'),
    ledgerBefore[2],
    'a refused action leaves no partial change',
  );
  db.prepare(`UPDATE orders SET status = 'completed' WHERE id = ?`).run(delivery);
  await ok('customer', 'cust-used', erase, 'anonymize');
  const erased = one('SELECT * FROM customers WHERE id = ?', 'cust-used');
  assertEqualOrThrow(
    [
      erased.name,
      erased.phone,
      erased.email,
      erased.address,
      erased.notes,
      erased.is_active,
    ].join(),
    '—,,,,,0',
    'personal fields erased',
  );
  const erasedOrder = one('SELECT * FROM orders WHERE id = ?', delivery);
  assertEqualOrThrow(erasedOrder.delivery_address, null, 'delivery address erased');
  assertEqualOrThrow(erasedOrder.customer_id, 'cust-used', 'the order keeps the id');
  assertEqualOrThrow(erasedOrder.total, 10, 'totals are intact');
  assertEqualOrThrow(
    one('SELECT body || phone_e164 AS text FROM whatsapp_messages').text,
    '',
    'messages erased',
  );
  assertEqualOrThrow(
    count('whatsapp_blocklist', 'phone_e164 = ? AND reason IS NULL', phone),
    1,
    'the opt-out still applies',
  );
  assertEqualOrThrow(count('loyalty_ledger'), ledgerBefore[2] + 1, 'forfeit is a ledger entry');
  assertEqualOrThrow(count('orders'), ledgerBefore[0], 'no order removed');
  assertEqualOrThrow(count('bills'), ledgerBefore[1], 'no bill removed');
  const stored = JSON.stringify([
    db.prepare('SELECT * FROM audit_log').all(),
    db.prepare('SELECT * FROM integration_events').all(),
  ]);
  for (const secret of ['Meera', phone, 'meera@example.com', 'Hidden Road', 'Fresh Person']) {
    assertOrThrow(!stored.includes(secret), `audit and events never hold ${secret}`);
  }
  assertEqualOrThrow(events('customer.anonymized', 'cust-used'), 1, 'anonymize event');
  response = await call(owner, 'put', '/api/customers/cust-used').send({ name: 'Back' });
  assertEqualOrThrow(response.status, 409, 'an anonymized customer cannot be edited');
  assertEqualOrThrow((await impact('customer', 'cust-used')).state, 'anonymized', 'state');
  response = await call(owner, 'get', `/api/orders/${delivery}`);
  assertEqualOrThrow(response.status, 200, 'the order still renders');

  // ── Bulk and import batches ───────────────────────────────────────────────
  response = await call(owner, 'post', '/api/customers/import-csv').send({
    csv: 'name,phone,email\nImport One,,one@example.com\nImport Two,,two@example.com\n',
  });
  assertEqualOrThrow(response.status, 200, `import: ${JSON.stringify(response.body)}`);
  const batches = (await call(owner, 'get', '/api/removal/customer/import-batches')).body.batches;
  assertEqualOrThrow(batches.length, 1, 'one batch');
  assertEqualOrThrow(batches[0].total, 2, 'two customers in it');
  const kept = one(`SELECT id FROM customers WHERE email = 'two@example.com'`).id;
  order(owner.userId, { customer_id: kept });
  response = await call(owner, 'post', '/api/removal/customer/bulk').send({
    action: 'auto',
    import_batch_id: batches[0].batch_id,
    confirmation: '1',
  });
  assertEqualOrThrow(response.status, 400, 'bulk needs the typed count');
  response = await call(owner, 'post', '/api/removal/customer/bulk').send({
    action: 'auto',
    import_batch_id: batches[0].batch_id,
    confirmation: '2',
  });
  assertEqualOrThrow(
    response.body.results
      .map((entry: any) => entry.outcome)
      .sort()
      .join(),
    'anonymized,deleted',
    'the unused import is deleted, the used one anonymized',
  );
  product('b-1');
  product('b-2');
  orderLine(order(owner.userId), 'b-2');
  response = await call(owner, 'post', '/api/removal/product/bulk').send({
    action: 'delete',
    ids: ['b-1', 'b-2'],
    confirmation: '2',
  });
  assertEqualOrThrow(
    response.body.results.map((entry: any) => entry.outcome).join(),
    'deleted,skipped',
    'bulk delete skips used products',
  );
  insert('categories', { id: 'bulk-parent', name: 'Bulk parent' });
  insert('categories', { id: 'bulk-child', name: 'Bulk child', parent_id: 'bulk-parent' });
  product('bulk-in-child', { category_id: 'bulk-child' });
  response = await call(owner, 'post', '/api/removal/category/bulk').send({
    action: 'archive',
    ids: ['bulk-parent', 'bulk-child'],
    resolve: ['archive_products'],
  });
  assertEqualOrThrow(
    response.body.results.map((entry: any) => `${entry.id}:${entry.outcome}`).join(),
    'bulk-child:archived,bulk-parent:archived',
    'categories are archived children first',
  );
  assertOrThrow(
    one('SELECT deleted_at FROM products WHERE id = ?', 'bulk-in-child').deleted_at,
    'their products are archived with them',
  );
  assertEqualOrThrow(
    (await call(owner, 'post', '/api/removal/staff/bulk').send({ action: 'archive', ids: ['x'] }))
      .status,
    400,
    'staff have no bulk action',
  );
  response = await call(owner, 'post', '/api/removal/catalog/clear')
    .set('x-master-pin', '4321')
    .send({ confirmation: 'CLEAR CATALOG' });
  assertEqualOrThrow(response.status, 409, 'the menu cannot be cleared after sales');

  // ── Staff ─────────────────────────────────────────────────────────────────
  const referencing: string[] = [];
  for (const { name } of db
    .prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`)
    .all() as { name: string }[]) {
    for (const key of db.prepare(`PRAGMA foreign_key_list("${name}")`).all() as any[]) {
      if (key.table === 'users') referencing.push(`${name}.${key.from}`);
    }
  }
  const covered = new Set([
    ...STAFF_ACTIVITY_COLUMNS.map((entry: string[]) => entry.join('.')),
    'station_users.user_id',
    'user_permission_overrides.user_id',
    'user_menu_access.user_id',
  ]);
  assertEqualOrThrow(
    referencing.filter((column) => !covered.has(column)).join(),
    '',
    'every staff reference counts as history',
  );

  insert('users', {
    id: 'staff-new',
    name: 'Mistake Account',
    password: 'x',
    role: 'cashier',
  });
  insert('station_users', { station_id: 'k-1', user_id: 'staff-new' });
  assertEqualOrThrow(
    actions(await impact('staff', 'staff-new')),
    'archive,delete',
    'an unused account can be deleted',
  );
  assertEqualOrThrow(
    (await act('staff', 'staff-new', { action: 'delete' })).status,
    403,
    'deleting staff needs the Master PIN',
  );
  response = await call(owner, 'post', '/api/removal/staff/staff-new')
    .set('x-master-pin', '4321')
    .send({ action: 'delete' });
  assertEqualOrThrow(response.status, 200, `delete staff: ${JSON.stringify(response.body)}`);
  assertEqualOrThrow(count('users', `id = 'staff-new'`), 0, 'account removed');
  assertEqualOrThrow(
    one(`SELECT entity_name FROM audit_log WHERE action = 'staff.deleted'`).entity_name,
    'Mistake Account',
    'the audit entry keeps the name',
  );

  order(cashier.userId);
  assertEqualOrThrow(
    actions(await impact('staff', cashier.userId)),
    'archive',
    'staff with history are archived',
  );
  await ok('staff', cashier.userId, { action: 'archive' }, 'archive staff');
  assertEqualOrThrow(
    (await call(cashier, 'get', '/api/customers-search?q=ab')).status,
    401,
    'archiving revokes the session',
  );
  await ok('staff', cashier.userId, { action: 'restore' }, 'restore staff');
  assertEqualOrThrow(
    blockers(await impact('staff', owner.userId)),
    'last_owner,own_account',
    'the only owner cannot remove themselves',
  );
  assertEqualOrThrow(
    (await act('staff', owner.userId, { action: 'archive' })).status,
    409,
    'blocked',
  );
  assertEqualOrThrow(
    (await act('staff', owner.userId, { action: 'restore' }, manager)).status,
    403,
    'a manager cannot change an owner',
  );

  insert('users', {
    id: 'staff-assist',
    name: 'Assist Resolver',
    password: 'x',
    role: 'cashier',
  });
  insert('table_assists', {
    id: 'assist-1',
    request_id: 'req-assist-1',
    kind: 'call_waiter',
    table_id: 't-used',
    requested_at: now(),
    resolved_at: now(),
    resolved_by: 'staff-assist',
  });
  const assistStaffImpact = await impact('staff', 'staff-assist');
  assertEqualOrThrow(
    actions(assistStaffImpact),
    'archive',
    'staff who resolved table assists cannot be hard-deleted',
  );
  assertEqualOrThrow(
    assistStaffImpact.history[0]?.count,
    1,
    'resolved table assists count as staff history',
  );
  response = await call(owner, 'post', '/api/removal/staff/staff-assist')
    .set('x-master-pin', '4321')
    .send({ action: 'delete' });
  assertEqualOrThrow(
    response.status,
    409,
    'hard-deleting staff with resolved table assists is refused',
  );

  // ── Integrity ─────────────────────────────────────────────────────────────
  assertEqualOrThrow(db.prepare('PRAGMA foreign_key_check').all().length, 0, 'foreign keys hold');
  console.log('Removal tests passed');
  process.exit(0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
