/**
 * Platform orders on the integration inbox route: the `platform` block, holding
 * until items are linked, reading an order back by the sender's id, and how it
 * lives beside the older order format.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/channel-orders-platform.test.ts
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('node:assert/strict');
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-inbox-platform-'));
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron')
    return {
      app: { isPackaged: true, getPath: () => userData, getVersion: () => 'test' },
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
process.env.FLO_E2E_DB_PATH = path.join(userData, 'flo.db');

const { seedOwnerUser, seedManagerUser, now } = require('./helpers/test-setup');
const db_ = require('../main/db');
const { startServer, stopServer } = require('../main/server');
const { getServerPort } = require('../main/server-state');
const { dispatchPendingEvents, toDomainEvent } = require('../main/services/domain-events');
const { autoDispatch } = require('../main/services/partners/auto-dispatch');
const { PARTNERS } = require('../shared/partners');

let base = '';
let sequence = 0;
const nextKey = () => `platform-${(sequence += 1)}`;
const db = () => db_.getDatabase();
const all = (sql: string, ...params: unknown[]): any[] =>
  db()
    .prepare(sql)
    .all(...params);
const one = (sql: string, ...params: unknown[]): any => all(sql, ...params)[0];
const run = (sql: string, ...params: unknown[]) =>
  db()
    .prepare(sql)
    .run(...params);
const count = (table: string, where = '1', ...params: unknown[]): number =>
  one(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`, ...params).n;

async function call(
  method: string,
  url: string,
  token: string,
  body?: unknown,
  idempotency?: string,
) {
  const response = await fetch(`${base}${url}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${token}`,
      ...(idempotency ? { 'Idempotency-Key': idempotency } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let parsed: any = text;
  try {
    parsed = JSON.parse(text);
  } catch {
    // A route that does not exist answers in HTML.
  }
  return { status: response.status, body: parsed };
}

function expect(
  reply: { status: number; body: any },
  status: number,
  label: string,
  code?: string,
) {
  const shown = `${label}: ${reply.status} ${JSON.stringify(reply.body)}`;
  assert.equal(reply.status, status, shown);
  if (code) assert.equal(reply.body.error?.code, code, shown);
}

const link = (
  provider: string,
  externalId: string,
  productId: string | null,
  variantId: string | null = null,
) =>
  run(
    `INSERT INTO partner_menu_mappings (id, provider, kind, external_id, product_id, variant_id,
                                        created_at) VALUES (?, ?, 'item', ?, ?, ?, ?)`,
    `${provider}-${externalId}`,
    provider,
    externalId,
    productId,
    variantId,
    now(),
  );

const item = (externalId: string, extra: Record<string, unknown> = {}) => ({
  external_id: externalId,
  name: `Item ${externalId}`,
  quantity: 1,
  ...extra,
});

const order = (id: string, extra: Record<string, unknown> = {}) => ({
  gateway_order_id: id,
  order_type: 'delivery',
  platform: { payment: 'prepaid', fulfilled_by: 'platform', pickup_code: '81' },
  customer: { name: 'Ana Private', phone: '+12025550123' },
  note: 'Ring twice',
  items: [item('77')],
  ...extra,
});

/** The older body: FloCafe product ids. */
const older = (id: string, extra: Record<string, unknown> = {}) => ({
  gateway_order_id: id,
  order_type: 'takeaway',
  items: [{ product_id: 'p2', quantity: 1 }],
  ...extra,
});

async function main() {
  db_.initDatabase();
  await startServer();
  base = `http://127.0.0.1:${getServerPort()}`;
  const owner = seedOwnerUser(db());
  const manager = seedManagerUser(db());
  db_.upsertSettings({
    country: 'US',
    currency: 'USD',
    timezone: 'America/New_York',
    business_name: 'Platform Cafe',
    service_model: 'qsr',
    onboarding_completed: 'true',
  });
  const past = '2026-01-01 00:00:00';
  run(
    `INSERT INTO categories (id, name, created_at, updated_at) VALUES ('c1', 'Coffee', ?, ?)`,
    past,
    past,
  );
  for (const [id, name, price, active] of [
    ['p1', 'Latte', 4.5, 1],
    ['p2', 'Muffin', 3, 1],
    ['p3', 'Off menu', 2, 0],
    ['p4', 'Sized tea', 2.5, 1],
    ['p5', 'Gone', 1, 1],
  ] as const) {
    run(
      `INSERT INTO products (id, name, price, category_id, requires_kitchen, track_inventory,
                             stock_quantity, is_active, created_at, updated_at)
       VALUES (?, ?, ?, 'c1', 1, 0, 0, ?, ?, ?)`,
      id,
      name,
      price,
      active,
      past,
      past,
    );
  }
  for (const [id, name, price, online] of [
    ['v1', 'Small', 2.5, 4],
    ['v2', 'Large', 3.5, null],
  ] as const) {
    run(
      `INSERT INTO product_variants (id, product_id, name, price, online_price, track_inventory,
                                     stock_quantity, recipe_multiplier, is_active, created_at,
                                     updated_at)
       VALUES (?, 'p4', ?, ?, ?, 0, 0, 1, 1, ?, ?)`,
      id,
      name,
      price,
      online,
      past,
      past,
    );
  }
  run(
    `INSERT INTO addon_groups (id, name, min_selection, max_selection, is_active, created_at,
                               updated_at) VALUES ('g1', 'Extras', 0, 3, 1, ?, ?)`,
    past,
    past,
  );
  run(
    `INSERT INTO addons (id, addon_group_id, name, price, is_active, created_at, updated_at)
     VALUES ('a1', 'g1', 'Oat milk', 0.5, 1, ?, ?)`,
    past,
    past,
  );
  run(`INSERT INTO addon_group_product (product_id, addon_group_id) VALUES ('p1', 'g1')`);
  run(`INSERT INTO tables (id, number) VALUES ('t1', 'T1')`);

  expect(
    await call('PUT', '/api/integrations/settings', owner.token, { api_enabled: true }),
    200,
    'enable the API',
  );
  const createKey = async (
    system: string,
    scopes = ['orders:write', 'orders:read', 'customers:read'],
  ) => {
    const created = await call('POST', '/api/integrations/keys', owner.token, {
      label: nextKey(),
      external_system: system,
      scopes,
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    return { id: created.body.key.id as string, secret: created.body.secret as string };
  };
  const rappi = (await createKey('rappi')).secret;
  const send = (body: unknown, key = rappi, idempotency = nextKey()) =>
    call('POST', '/api/integrations/v1/channel-orders', key, body, idempotency);
  const readList = (id: string, key = rappi) =>
    call(
      'GET',
      `/api/integrations/v1/channel-orders?gateway_order_id=${encodeURIComponent(id)}`,
      key,
    );
  /** The one order of a read-back, so assertions look at it directly. */
  const read = async (id: string, key = rappi) => {
    const reply = await readList(id, key);
    return reply.status === 200 ? { status: 200, body: reply.body.data?.[0] } : reply;
  };
  const unknownHere = async (id: string, key: string, label: string) => {
    const reply = await readList(id, key);
    expect(reply, 200, label);
    assert.deepEqual(reply.body, { data: [], next_cursor: null }, label);
  };
  const staff = async (method: string, url: string, body?: unknown, token = manager.token) => {
    const reply = await call(method, url, token, body);
    expect(reply, 200, url);
    return reply.body;
  };
  const accept = async (id: string) =>
    (await staff('POST', `/api/channel-orders/${id}/accept`, {})).order;
  const posOrder = (id: number) => one('SELECT * FROM orders WHERE id = ?', id);
  const resolve = async (externalOrderId: string, externalId: string, productId: string) => {
    const pending = one(
      `SELECT id FROM partner_pending_orders WHERE external_order_id = ?`,
      externalOrderId,
    );
    await staff(
      'POST',
      `/api/partners/mappings/pending/${pending.id}/resolve`,
      { mappings: [{ kind: 'item', external_id: externalId, product_id: productId }] },
      owner.token,
    );
  };

  // ── A key alone is enough for a new connector name ──────────────────────
  link('rappi', '77', 'p2');
  const first = await send(order('R-1'));
  expect(first, 201, 'platform order');
  assert.equal(first.body.duplicate, false);
  assert.equal(first.body.held, null);
  assert.equal(first.body.channel_order.source, 'partner:rappi');
  assert.equal(count('partner_connections', `provider = 'rappi'`), 0);
  assert.deepEqual(
    one(
      `SELECT payment, fulfilled_by, pickup_code FROM partner_order_meta WHERE channel_order_id = ?`,
      first.body.channel_order.id,
    ),
    { payment: 'prepaid', fulfilled_by: 'platform', pickup_code: '81' },
  );
  let got = await read('R-1');
  expect(got, 200, 'read back');
  assert.equal(got.body.channel_order.id, first.body.channel_order.id);
  assert.equal(got.body.progress, 'received');
  const resent = await send(order('R-1'));
  assert.equal(resent.body.duplicate, true);
  assert.equal(count('channel_orders', `gateway_order_id = 'R-1'`), 1);

  link('ifood', '77', 'p2');
  const ifood = (await createKey('ifood')).secret;
  const theirs = await send(order('R-1'), ifood);
  assert.equal(theirs.body.duplicate, false, 'each connector owns its ids');
  assert.notEqual(theirs.body.channel_order.id, first.body.channel_order.id);
  const stranger = (await createKey('stranger')).secret;
  await unknownHere('R-1', stranger, 'another connector');
  await unknownHere('R:1', rappi, 'unknown id with a colon');

  // ── Read-back is a list, like GET /orders ───────────────────────────────
  const listed = await readList('R-1');
  assert.deepEqual(Object.keys(listed.body).sort(), ['data', 'next_cursor']);
  assert.equal(listed.body.next_cursor, null);
  assert.equal(listed.body.data.length, 1);
  assert.deepEqual(Object.keys(listed.body.data[0]).sort(), [
    'channel_order',
    'gateway_order_id',
    'held',
    'progress',
  ]);
  assert.equal(listed.body.data[0].gateway_order_id, 'R-1');
  const store = await call('GET', '/api/integrations/v1/store', rappi);
  assert.equal(store.body.platform_orders_version, 1);
  expect(await send(order('R:1')), 201, 'an id with a colon');
  expect(await read('R:1'), 200, 'read an id with a colon');
  expect(
    await call('GET', '/api/integrations/v1/channel-orders', rappi),
    400,
    'the id is required',
    'invalid_request',
  );

  // ── A connector cannot take a built-in partner's name ───────────────────
  const custom = (await createKey('custom_api', ['orders:write', 'orders:read', 'menu:write']))
    .secret;
  for (const { id } of PARTNERS) {
    const key = id === 'custom_api' ? custom : (await createKey(id)).secret;
    expect(await send(order(`B-${id}`), key), 400, id, 'reserved_name');
  }
  assert.equal(count('channel_orders', `gateway_order_id LIKE 'B-%'`), 0);
  const customOrder = (id: string, externalId: string) =>
    call(
      'POST',
      '/api/integrations/v1/partners/custom-api/orders',
      custom,
      {
        external_order_id: id,
        order_type: 'delivery',
        payment: 'cod',
        items: [{ external_id: externalId, name: `Item ${externalId}`, quantity: 1 }],
      },
      nextKey(),
    );
  run(
    `INSERT INTO partner_connections (provider, enabled, capabilities_json, status, created_at,
                                      updated_at)
     VALUES ('custom_api', 1, '{"inboundOrders":true}', 'connected', ?, ?)`,
    now(),
    now(),
  );
  link('custom_api', '77', 'p2');
  const connected = await customOrder('C-1', '77');
  expect(connected, 201, 'connected Custom API');
  assert.equal(connected.body.state, 'received');

  // ── Held until linked ───────────────────────────────────────────────────
  const unknown = order('R-2', { items: [item('88')] });
  const held = await send(unknown);
  expect(held, 201, 'held');
  assert.equal(held.body.channel_order, null);
  assert.deepEqual(held.body.held.unmapped, [{ kind: 'item', external_id: '88', name: 'Item 88' }]);
  got = await read('R-2');
  assert.equal(got.body.progress, 'held');
  assert.equal(got.body.held.gateway_order_id, 'R-2');
  assert.equal((await send(unknown)).body.duplicate, true);
  assert.equal(count('partner_pending_orders', `external_order_id = 'R-2'`), 1);
  await resolve('R-2', '88', 'p2');
  got = await read('R-2');
  assert.equal(got.body.progress, 'received');
  assert.equal(got.body.held, null);
  run(`DELETE FROM partner_menu_mappings WHERE external_id = '88'`);
  const afterUnlink = await send(unknown);
  assert.equal(afterUnlink.body.duplicate, true);
  assert.equal(afterUnlink.body.channel_order.id, got.body.channel_order.id);
  assert.equal(afterUnlink.body.held, null);

  // ── Links made by menu sync count too ───────────────────────────────────
  const menu = (await createKey('rappi', ['orders:write', 'menu:write'])).secret;
  const put = async (type: string, entityId: string, externalId: string, key = menu) =>
    expect(
      await call(
        'PUT',
        '/api/integrations/v1/mappings',
        key,
        { entity_type: type, entity_id: entityId, external_id: externalId },
        nextKey(),
      ),
      200,
      `link ${externalId}`,
    );
  await put('product', 'p1', 'SKU-LATTE');
  await put('product_variant', 'v2', 'SKU-LARGE');
  await put('addon', 'a1', 'SKU-OAT');
  const synced = await send(
    order('S-1', {
      items: [
        item('SKU-LATTE', { addons: [{ external_id: 'SKU-OAT', name: 'Oat' }] }),
        item('SKU-LARGE'),
      ],
    }),
  );
  expect(synced, 201, 'menu links');
  assert.equal(synced.body.held, null, JSON.stringify(synced.body.held));
  assert.deepEqual(
    synced.body.channel_order.items.map((line: any) => [
      line.product_id,
      line.variant_id,
      line.addons.map((addon: any) => addon.id),
    ]),
    [
      ['p1', null, ['a1']],
      ['p4', 'v2', []],
    ],
  );
  link('rappi', 'SKU-LATTE', 'p2');
  const preferred = await send(order('S-2', { items: [item('SKU-LATTE')] }));
  assert.equal(preferred.body.channel_order.items[0].product_id, 'p2', 'the partner link wins');
  run(`DELETE FROM partner_menu_mappings WHERE external_id = 'SKU-LATTE'`);
  await put('product', 'p2', 'DUP');
  await put('product_variant', 'v1', 'DUP');
  await put('product', 'p5', 'SKU-GONE');
  run(`UPDATE products SET deleted_at = ? WHERE id = 'p5'`, now());
  await put('product', 'p4', 'SKU-TEA');
  for (const [id, externalId] of [
    ['S-3', 'DUP'],
    ['S-4', 'SKU-GONE'],
    ['S-5', 'SKU-TEA'],
  ]) {
    const reply = await send(order(id, { items: [item(externalId)] }));
    assert.equal(reply.body.held?.unmapped[0]?.external_id, externalId, `${externalId} is held`);
  }
  await put('product', 'p1', 'SKU-CUSTOM', custom);
  const builtIn = await customOrder('C-2', 'SKU-CUSTOM');
  assert.equal(builtIn.body.unmapped?.[0]?.external_id, 'SKU-CUSTOM');

  // ── "Already paid" survives a long customer note ────────────────────────
  const long = 'x'.repeat(500);
  const noted = await send(order('N-1', { note: long }));
  const notedOrder = await accept(noted.body.channel_order.id);
  const printed = posOrder(notedOrder.order_id).special_instructions as string;
  assert.match(printed, /Prepaid on the platform/);
  assert.match(printed, /Pickup code 81/);
  await send(order('N-2', { note: long, items: [item('89')] }));
  await resolve('N-2', '89', 'p2');
  const releasedOrder = await accept((await read('N-2')).body.channel_order.id);
  assert.match(
    posOrder(releasedOrder.order_id).special_instructions,
    /Prepaid on the platform · Pickup code 81/,
  );

  // ── Platform orders are priced as online orders ─────────────────────────
  link('rappi', '99', 'p4', 'v1');
  const priced = await send(order('O-1', { items: [item('99', { quantity: 2 })] }));
  assert.equal(priced.body.channel_order.estimated_subtotal, 5, 'the inbox estimate');
  const pricedOrder = await accept(priced.body.channel_order.id);
  assert.equal(posOrder(pricedOrder.order_id).total, 8, 'the online price');
  const tillPriced = await send(
    older('O-2', { items: [{ product_id: 'p4', variant_id: 'v1', quantity: 2 }] }),
  );
  const tillOrder = await accept(tillPriced.body.channel_order.id);
  assert.equal(posOrder(tillOrder.order_id).total, 5, 'the till price');
  const report = await staff('GET', '/api/reports/partners', undefined, owner.token);
  const channels = report.channels.map((row: any) => row.channel);
  assert.ok(channels.includes('api:rappi') && channels.includes('partner:rappi'), `${channels}`);

  // ── Progress ────────────────────────────────────────────────────────────
  const progress = async (id: string) => (await read(id)).body.progress;
  const track = await send(order('P-1'));
  const tracked = await accept(track.body.channel_order.id);
  assert.equal(await progress('P-1'), 'accepted');
  const advance = (id: number, status: string) =>
    staff('PATCH', `/api/orders/${id}/status`, { status }, owner.token);
  await advance(tracked.order_id, 'preparing');
  assert.equal(await progress('P-1'), 'preparing');
  await advance(tracked.order_id, 'ready');
  await advance(tracked.order_id, 'served');
  assert.equal(await progress('P-1'), 'completed');
  const dropped = await send(order('P-2'));
  await advance((await accept(dropped.body.channel_order.id)).order_id, 'cancelled');
  assert.equal(await progress('P-2'), 'cancelled');
  const refused = await send(order('P-3'));
  await staff('POST', `/api/channel-orders/${refused.body.channel_order.id}/reject`, {
    reason: 'closed',
  });
  assert.equal(await progress('P-3'), 'rejected');

  // ── Both formats share the sender's ids ─────────────────────────────────
  const mixedKey = (await createKey('rappi')).secret;
  const sendMixed = (body: unknown) => send(body, mixedKey);
  const oldFirst = await sendMixed(older('X-1'));
  const newSecond = await sendMixed(order('X-1'));
  expect(newSecond, 201, 'platform resend of an older order');
  assert.equal(newSecond.body.duplicate, true);
  assert.equal(newSecond.body.channel_order.id, oldFirst.body.channel_order.id);
  assert.equal(count('channel_orders', `gateway_order_id = 'X-1'`), 1);
  const newFirst = await sendMixed(order('X-2'));
  const oldSecond = await sendMixed(older('X-2'));
  expect(oldSecond, 201, 'older resend of a platform order');
  assert.equal(oldSecond.body.duplicate, true);
  assert.equal(oldSecond.body.channel_order.id, newFirst.body.channel_order.id);
  assert.equal(count('channel_orders', `gateway_order_id = 'X-2'`), 1);
  await sendMixed(order('X-3', { items: [item('90')] }));
  expect(await sendMixed(older('X-3')), 409, 'older resend of a held order', 'order_held');
  assert.equal(count('channel_orders', `gateway_order_id = 'X-3'`), 0);
  expect(
    await sendMixed(older('X-2', { source: 'partner:rappi' })),
    400,
    'the source check comes first',
    'invalid_source',
  );
  expect(
    await sendMixed(older('X-2', { payment_intent: 'pay_now' })),
    400,
    'the payment check comes first',
    'invalid_payment_intent',
  );
  for (const id of ['X-2', 'X-3']) {
    expect(await sendMixed(older(id, { foo: 1 })), 400, `${id} unknown field`, 'unknown_field');
    const badLine = older(id, { items: [{ product_id: 'p2', quantity: 0 }] });
    expect(await sendMixed(badLine), 400, `${id} bad line`, 'invalid_items');
  }

  // ── Never a table ───────────────────────────────────────────────────────
  const tableKey = (await createKey('rappi')).secret;
  const seated = await send(older('T-1', { order_type: 'dine_in', table_id: 't1' }), tableKey);
  const seatedOrder = await accept(seated.body.channel_order.id);
  const lines = count('order_items', 'order_id = ?', seatedOrder.order_id);
  expect(
    await send(order('T-2', { order_type: 'dine_in', table_id: 't1' }), tableKey),
    400,
    'dine-in',
  );
  expect(await send(order('T-3', { table_id: 't1' }), tableKey), 400, 'a table', 'invalid_table');
  expect(
    await send(order('T-4', { order_type: 'dine_in' }), tableKey),
    400,
    'dine-in without a table',
    'invalid_request',
  );
  assert.equal(count('order_items', 'order_id = ?', seatedOrder.order_id), lines);

  // ── Input and limits ────────────────────────────────────────────────────
  for (const [name, body] of [
    ['no payment', order('I-1', { platform: { fulfilled_by: 'platform' } })],
    ['no fulfilled_by', order('I-2', { platform: { payment: 'cod' } })],
    ['51 lines', order('I-3', { items: Array.from({ length: 51 }, () => item('77')) })],
    ['quantity 100', order('I-4', { items: [item('77', { quantity: 100 })] })],
    ['long name', order('I-5', { customer: { name: 'n'.repeat(81) } })],
  ] as const) {
    expect(await send(body, tableKey), 400, name, 'invalid_request');
  }
  expect(
    await send(order('I-6', { payment_intent: 'pay_later' }), tableKey),
    400,
    'no payment intent',
    'unknown_field',
  );
  expect(
    await send(order('I-7', { source: 'api:rappi' }), tableKey),
    400,
    'source',
    'invalid_source',
  );
  await staff('PUT', '/api/channel-orders/pause', { paused: true });
  const before = [count('channel_orders'), count('partner_pending_orders')];
  expect(await send(order('Z-1'), tableKey), 409, 'paused', 'ordering_paused');
  expect(
    await send(order('Z-2', { items: [item('91')] }), tableKey),
    409,
    'paused, unlinked',
    'ordering_paused',
  );
  assert.deepEqual([count('channel_orders'), count('partner_pending_orders')], before);
  const pausedResend = await send(order('R-1'), tableKey);
  expect(pausedResend, 201, 'a resend while paused');
  assert.equal(pausedResend.body.duplicate, true);
  await staff('PUT', '/api/channel-orders/pause', { paused: false });
  link('rappi', '66', 'p3');
  expect(
    await send(order('Z-3', { items: [item('66')] }), tableKey),
    409,
    'inactive',
    'product_unavailable',
  );
  for (let n = 0; n < 100; n += 1) {
    run(
      `INSERT INTO partner_pending_orders (id, provider, external_order_id, payload_json,
                                           unmapped_json, created_at)
       VALUES (?, 'rappi', ?, '{"items":[]}', '[]', ?)`,
      `filler-${n}`,
      `filler-${n}`,
      now(),
    );
  }
  expect(
    await send(order('Z-4', { items: [item('92')] }), tableKey),
    429,
    'too many held',
    'inbox_full',
  );
  run(`DELETE FROM partner_pending_orders WHERE id LIKE 'filler-%'`);

  // ── A link without a size never releases an order ───────────────────────
  expect(await send(order('L-1', { items: [item('95')] }), tableKey), 201, 'unlinked item');
  const waiting = one(`SELECT id FROM partner_pending_orders WHERE external_order_id = 'L-1'`);
  const noSize = await call(
    'POST',
    `/api/partners/mappings/pending/${waiting.id}/resolve`,
    owner.token,
    { mappings: [{ kind: 'item', external_id: '95', product_id: 'p4' }] },
  );
  assert.equal(noSize.status, 400, JSON.stringify(noSize.body));
  assert.equal(noSize.body.code, 'invalid_mapping');
  assert.equal(count('partner_menu_mappings', `external_id = '95'`), 0, 'not remembered');
  assert.equal((await read('L-1')).body.progress, 'held');
  link('rappi', '96', 'p4');
  const remembered = await send(order('L-2', { items: [item('96')] }), tableKey);
  assert.equal(remembered.body.held?.unmapped[0]?.external_id, '96', 'an older link holds');
  await put('product_variant', 'v2', '96');
  const rescued = await send(order('L-3', { items: [item('96')] }), tableKey);
  assert.equal(rescued.body.channel_order?.items[0].variant_id, 'v2', 'a sized link is used');
  await accept(rescued.body.channel_order.id);
  run(
    `INSERT INTO product_variants (id, product_id, name, price, track_inventory, stock_quantity,
                                   recipe_multiplier, is_active, created_at, updated_at)
     VALUES ('v3', 'p4', 'Retired', 1, 0, 0, 1, 0, ?, ?)`,
    past,
    past,
  );
  await put('product_variant', 'v3', 'SKU-OLD');
  const retired = await send(order('L-4', { items: [item('SKU-OLD')] }), tableKey);
  assert.equal(retired.body.held?.unmapped[0]?.external_id, 'SKU-OLD', 'a switched-off size');

  // ── Delivery terms that agree ───────────────────────────────────────────
  let pair = 0;
  for (const [type, fulfilledBy, status] of [
    ['delivery', 'platform', 201],
    ['delivery', 'own', 201],
    ['delivery', 'customer_pickup', 400],
    ['takeaway', 'customer_pickup', 201],
    ['takeaway', 'platform', 400],
    ['takeaway', 'own', 400],
  ] as const) {
    const reply = await send(
      order(`F-${(pair += 1)}`, {
        order_type: type,
        platform: { payment: 'prepaid', fulfilled_by: fulfilledBy },
      }),
      tableKey,
    );
    const code = status === 400 ? 'invalid_fulfillment' : undefined;
    expect(reply, status, `${type} by ${fulfilledBy}`, code);
  }

  // ── A held order can be discarded ───────────────────────────────────────
  const unlinked = order('X-9', { items: [item('97')] });
  await send(unlinked, tableKey);
  const stuck = one(`SELECT id FROM partner_pending_orders WHERE external_order_id = 'X-9'`);
  const discard = (id: string, token = manager.token) =>
    call('POST', `/api/partners/mappings/pending/${id}/discard`, token, {});
  run(
    `INSERT INTO user_permission_overrides (user_id, permission_id, effect, updated_by)
     VALUES (?, 'orders.status.update', 'deny', ?)`,
    manager.userId,
    owner.userId,
  );
  const resolveUrl = `/api/partners/mappings/pending/${stuck.id}/resolve`;
  expect(await call('POST', resolveUrl, manager.token, { mappings: [] }), 403, 'linking');
  expect(await discard(stuck.id), 403, 'the same permission as linking');
  run('DELETE FROM user_permission_overrides WHERE user_id = ?', manager.userId);
  expect(await discard(stuck.id), 200, 'discard');
  const stillWaiting = await staff('GET', '/api/partners/mappings/pending');
  assert.ok(!stillWaiting.pending.some((entry: any) => entry.id === stuck.id));
  expect(await discard(stuck.id), 404, 'discarded once');
  got = await read('X-9');
  assert.deepEqual(got.body, {
    gateway_order_id: 'X-9',
    channel_order: null,
    held: null,
    progress: 'rejected',
  });
  link('rappi', '97', 'p2');
  const again = await send(unlinked, tableKey);
  expect(again, 201, 'resend of a discarded order');
  assert.deepEqual(
    [again.body.duplicate, again.body.channel_order, again.body.held],
    [true, null, null],
  );
  expect(await send(older('X-9'), tableKey), 409, 'older resend', 'order_discarded');
  assert.equal(count('channel_orders', `gateway_order_id = 'X-9'`), 0);
  assert.equal(
    count('audit_log', `action = 'channel_order.rejected' AND entity_id = ?`, stuck.id),
    1,
  );
  assert.equal(
    count(
      'integration_events',
      `type = 'channel_order.rejected' AND data_json LIKE ?`,
      `%${stuck.id}%`,
    ),
    1,
  );

  await customOrder('C-9', '98');
  const theirs9 = one(`SELECT id FROM partner_pending_orders WHERE external_order_id = 'C-9'`);
  expect(await discard(theirs9.id), 200, 'discard a Custom API order');
  link('custom_api', '98', 'p2');
  const resentCustom = await customOrder('C-9', '98');
  assert.equal(resentCustom.body.state, 'discarded', JSON.stringify(resentCustom.body));
  assert.equal(count('channel_orders', `gateway_order_id = 'C-9'`), 0);

  // ── A held order that reached the inbox cannot be discarded ─────────────
  await customOrder('C-10', '101');
  const late = one(`SELECT id FROM partner_pending_orders WHERE external_order_id = 'C-10'`);
  const lateStatus = () =>
    one('SELECT status FROM partner_pending_orders WHERE id = ?', late.id).status;
  link('custom_api', '101', 'p2');
  assert.equal((await customOrder('C-10', '101')).body.state, 'received');
  assert.equal(lateStatus(), 'released');
  expect(await discard(late.id), 404, 'no longer held');
  // A row left behind before receiving an order closed it.
  run(`UPDATE partner_pending_orders SET status = 'needs_mapping' WHERE id = ?`, late.id);
  const tooLate = await discard(late.id);
  assert.deepEqual([tooLate.status, tooLate.body.code], [409, 'already_received']);
  assert.equal(lateStatus(), 'released');
  assert.equal(
    one(`SELECT status FROM channel_orders WHERE gateway_order_id = 'C-10'`).status,
    'pending_review',
  );
  assert.equal((await customOrder('C-10', '101')).body.state, 'received');

  const inbound = require('../main/services/partners/inbound');
  await send(order('X-10', { items: [item('100')] }), tableKey);
  const leaving = one(`SELECT id FROM partner_pending_orders WHERE external_order_id = 'X-10'`);
  const release = inbound.resolvePendingOrder(leaving.id, [
    { kind: 'item', external_id: '100', product_id: 'p2' },
  ]);
  assert.throws(() => inbound.discardPendingOrder(leaving.id), /being released/);
  assert.equal((await release).state, 'received');

  // ── A staff link that stopped working is asked for again ────────────────
  run(
    `INSERT INTO products (id, name, price, category_id, requires_kitchen, track_inventory,
                           stock_quantity, is_active, created_at, updated_at)
     VALUES ('p7', 'Scone', 2, 'c1', 1, 0, 0, 1, ?, ?)`,
    past,
    past,
  );
  link('rappi', '110', 'p7');
  link('rappi', '111', 'p4', 'v1');
  const askedFor = async (externalOrderId: string) =>
    (await staff('GET', '/api/partners/mappings/pending')).pending
      .find((entry: any) => entry.external_order_id === externalOrderId)
      .unmapped.map((ref: any) => ref.external_id);
  const matchAndRelease = (externalOrderId: string, mappings: Record<string, unknown>[]) => {
    const held = one(
      'SELECT id FROM partner_pending_orders WHERE external_order_id = ?',
      externalOrderId,
    );
    return call('POST', `/api/partners/mappings/pending/${held.id}/resolve`, owner.token, {
      mappings,
    });
  };
  const match = (externalId: string, productId: string, variantId?: string) => ({
    kind: 'item',
    external_id: externalId,
    product_id: productId,
    variant_id: variantId,
  });
  await send(order('G-1', { items: [item('110'), item('111'), item('112')] }), tableKey);
  assert.deepEqual(await askedFor('G-1'), ['112']);
  run(`UPDATE products SET deleted_at = ? WHERE id = 'p7'`, now());
  run(`UPDATE product_variants SET is_active = 0 WHERE id = 'v1'`);
  assert.deepEqual(await askedFor('G-1'), ['110', '111', '112'], 'held before the link broke');
  for (const [id, externalId] of [
    ['G-2', '110'],
    ['G-3', '111'],
  ]) {
    const reply = await send(order(id, { items: [item(externalId)] }), tableKey);
    expect(reply, 201, `a new order on the broken link ${externalId}`);
    assert.equal(reply.body.held?.unmapped[0]?.external_id, externalId);
  }
  const offSize = await matchAndRelease('G-3', [match('111', 'p4', 'v1')]);
  assert.deepEqual([offSize.status, offSize.body.code], [409, 'product_unavailable']);
  assert.equal(
    one(`SELECT variant_id FROM partner_menu_mappings WHERE external_id = '111'`).variant_id,
    'v1',
    'a refused choice is not remembered',
  );
  await put('product', 'p2', 'SKU-BACK');
  link('rappi', 'SKU-BACK', 'p7');
  const behind = await send(order('G-4', { items: [item('SKU-BACK')] }), tableKey);
  assert.equal(
    behind.body.channel_order?.items[0].product_id,
    'p2',
    'menu sync behind a gone link',
  );
  link('rappi', '113', 'p2', 'v2');
  await send(order('G-5', { items: [item('113'), item('114')] }), tableKey);
  assert.deepEqual(await askedFor('G-5'), ['113', '114'], "another product's size");
  for (const [productId, status, code] of [
    ['p3', 409, 'product_unavailable'],
    ['p7', 400, 'invalid_mapping'],
  ] as const) {
    const reply = await matchAndRelease('G-5', [match('114', productId)]);
    assert.deepEqual([reply.status, reply.body.code], [status, code], `choosing ${productId}`);
  }
  assert.equal(count('partner_menu_mappings', `external_id = '114'`), 0, 'not remembered');
  run(`UPDATE product_variants SET is_active = 1 WHERE id = 'v1'`);
  assert.deepEqual(await askedFor('G-3'), [], 'the size is back, and so is its link');
  expect(await matchAndRelease('G-3', []), 200, 'released with the link it had');
  run(`UPDATE product_variants SET is_active = 0 WHERE id = 'v1'`);
  const relinked = await matchAndRelease('G-1', [
    match('110', 'p2'),
    match('111', 'p4', 'v2'),
    match('112', 'p2'),
  ]);
  expect(relinked, 200, 'relinked');
  assert.equal(relinked.body.result.state, 'received');
  assert.deepEqual(await askedFor('G-2'), [], 'the new link is remembered');
  expect(await matchAndRelease('G-2', []), 200, 'released with the new link');
  run(`UPDATE product_variants SET is_active = 1 WHERE id = 'v1'`);

  run(
    `INSERT INTO products (id, name, price, category_id, requires_kitchen, track_inventory,
                           stock_quantity, is_active, created_at, updated_at)
     VALUES ('p8', 'Wrap', 5, 'c1', 1, 0, 0, 1, ?, ?)`,
    past,
    past,
  );
  link('custom_api', '120', 'p8');
  assert.equal((await customOrder('C-12', '120')).body.state, 'received');
  run(`UPDATE products SET deleted_at = ? WHERE id = 'p8'`, now());
  const late12 = await customOrder('C-12', '120');
  assert.deepEqual(
    [late12.body.state, late12.body.duplicate],
    ['received', true],
    'a resend after its link broke',
  );
  assert.equal(count('partner_pending_orders', `external_order_id = 'C-12'`), 0);

  // ── What answers with an error instead of holding ───────────────────────
  run(
    `INSERT INTO products (id, name, price, category_id, requires_kitchen, track_inventory,
                           stock_quantity, is_active, created_at, updated_at)
     VALUES ('p6', 'Bagel', 2, 'c1', 1, 0, 0, 1, ?, ?)`,
    past,
    past,
  );
  run(
    `INSERT INTO addon_groups (id, name, min_selection, max_selection, is_active, created_at,
                               updated_at) VALUES ('g2', 'Spread', 1, 1, 1, ?, ?)`,
    past,
    past,
  );
  run(
    `INSERT INTO addons (id, addon_group_id, name, price, is_active, created_at, updated_at)
     VALUES ('a2', 'g2', 'Butter', 0, 1, ?, ?)`,
    past,
    past,
  );
  run(`INSERT INTO addon_group_product (product_id, addon_group_id) VALUES ('p6', 'g2')`);
  link('rappi', '94', 'p6');
  expect(
    await send(order('L-6', { items: [item('94')] }), tableKey),
    400,
    'a missing required add-on',
    'invalid_items',
  );
  assert.equal(count('channel_orders', `gateway_order_id = 'L-6'`), 0);
  assert.equal(count('partner_pending_orders', `external_order_id = 'L-6'`), 0);

  // ── Held orders belong to their connector ───────────────────────────────
  await unknownHere('X-3', stranger, "another connector's held order");
  const ownHeld = await send(order('X-3', { items: [item('90')] }), stranger);
  assert.equal(ownHeld.body.duplicate, false);
  const unrelated = await send(older('X-3'), ifood);
  expect(unrelated, 201, "older format beside another connector's held order");
  assert.equal(unrelated.body.duplicate, false);

  // ── Built-in partners keep the two formats apart ────────────────────────
  const apart = await send(older('C-1'), custom);
  expect(apart, 201, 'older format after a Custom API order');
  assert.equal(apart.body.duplicate, false);
  assert.equal(apart.body.channel_order.source, 'api:custom_api');

  // ── The held cap does not reach the Custom API route ────────────────────
  for (let n = 0; n < 100; n += 1) {
    run(
      `INSERT INTO partner_pending_orders (id, provider, external_order_id, payload_json,
                                           unmapped_json, created_at)
       VALUES (?, 'custom_api', ?, '{"items":[]}', '[]', ?)`,
      `legacy-${n}`,
      `legacy-${n}`,
      now(),
    );
  }
  const legacy = await call(
    'POST',
    '/api/integrations/v1/partners/custom-api/orders',
    custom,
    {
      external_order_id: 'G-1',
      order_type: 'delivery',
      payment: 'cod',
      items: [{ external_id: '97', name: 'Unlinked', quantity: 1 }],
    },
    nextKey(),
  );
  expect(legacy, 201, 'the older partner route has no held cap');
  assert.equal(legacy.body.state, 'needs_mapping');
  run(`DELETE FROM partner_pending_orders WHERE id LIKE 'legacy-%'`);

  // ── Scopes, revocation and customer data ────────────────────────────────
  const readOnly = (await createKey('rappi', ['orders:read'])).secret;
  expect(await send(order('K-1'), readOnly), 403, 'read-only key', 'missing_scope');
  const writeOnly = await createKey('rappi', ['orders:write']);
  expect(await read('R-1', writeOnly.secret), 403, 'write-only key', 'missing_scope');
  const narrow = (await createKey('rappi', ['orders:write', 'orders:read'])).secret;
  const hidden = [
    await send(order('K-2'), narrow, 'narrow-1'),
    await send(order('K-2'), narrow, 'narrow-1'),
    await readList('K-2', narrow),
    await send(older('K-2'), narrow),
  ];
  assert.equal(hidden[3].body.duplicate, true);
  for (const reply of hidden) {
    assert.ok(reply.status < 300, JSON.stringify(reply.body));
    assert.doesNotMatch(JSON.stringify(reply.body), /Ana Private|2025550123|Ring twice/);
  }
  await call('DELETE', `/api/integrations/keys/${writeOnly.id}`, owner.token);
  expect(await send(order('K-3'), writeOnly.secret), 401, 'revoked key', 'invalid_key');

  // ── Own delivery carries no address, so no rider is called on its own ───
  run(
    `INSERT INTO partner_connections (provider, enabled, capabilities_json, status, created_at,
                                      updated_at)
     VALUES ('mock', 1, '{"outboundDispatch":true}', 'connected', ?, ?)`,
    now(),
    now(),
  );
  db_.upsertSettings({
    partner_dispatch_default: 'mock',
    partner_dispatch_policy: 'when_accepted',
    partner_dispatch_unpaid: '1',
  });
  const own = await send(
    order('D-1', { platform: { payment: 'cod', fulfilled_by: 'own' } }),
    narrow,
  );
  const ownOrder = await accept(own.body.channel_order.id);
  dispatchPendingEvents(db());
  await new Promise((done) => setTimeout(done, 200));
  assert.equal(count('delivery_jobs'), 0);
  // With an address the same event does call one, so the setup above was live.
  const accepted = toDomainEvent(
    one(`SELECT * FROM integration_events WHERE type = 'channel_order.accepted' ORDER BY seq DESC`),
  );
  run(`UPDATE orders SET delivery_address = '1 Main St' WHERE id = ?`, ownOrder.order_id);
  assert.ok(await autoDispatch(db(), accepted), 'a rider is called once there is an address');

  // ── Two sends at once, and automatic acceptance ─────────────────────────
  const racing = (await createKey('rappi')).secret;
  const both = await Promise.all([send(order('A-1'), racing), send(order('A-1'), racing)]);
  assert.deepEqual(both.map((reply) => reply.body.duplicate).sort(), [false, true]);
  assert.equal(count('channel_orders', `gateway_order_id = 'A-1'`), 1);
  await staff(
    'PUT',
    '/api/channel-orders/settings',
    { acceptance_mode: 'auto', auto_accept_types: ['delivery'] },
    owner.token,
  );
  const automatic = await send(order('A-2'), racing);
  assert.equal(automatic.body.channel_order.status, 'accepted');
  dispatchPendingEvents(db());
  await new Promise((done) => setTimeout(done, 200));
  const automaticOrder = posOrder(automatic.body.channel_order.order_id);
  assert.equal(automaticOrder.fulfilled_by, 'platform', 'who delivers is kept');
  assert.equal(automaticOrder.user_id, null);
  assert.equal(automaticOrder.online_platform, 'rappi');

  await stopServer();
  db_.closeDatabase();
  console.log('Channel order platform tests passed');
  process.exit(0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
