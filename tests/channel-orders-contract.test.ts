/**
 * The inbox contract as outside systems see it today: whole replies, what gets
 * stored, the POS order made from it, events, limits and refusals. Recorded values
 * live in fixtures/channel-orders-contract.json, so a change to any of them fails
 * here. FLO_UPDATE_CONTRACT=1 rewrites them.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/channel-orders-contract.test.ts
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('node:assert/strict');
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-inbox-contract-'));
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

const FIXTURE = path.join(__dirname, 'fixtures', 'channel-orders-contract.json');
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
const TIME = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(\.\d+)?Z?$/;
const recorded: Record<string, unknown> = {};

/** Replaces what differs between runs; ids keep their identity within one record. */
function record(name: string, value: unknown) {
  const ids = new Map<string, string>();
  const stable = (node: unknown, key: string): unknown => {
    if (Array.isArray(node)) return node.map((child) => stable(child, key));
    if (node && typeof node === 'object') {
      const entries = Object.entries(node).map(([child, inner]) => [child, stable(inner, child)]);
      const out = Object.fromEntries(entries);
      if (out.type === 'api_key' && out.id) out.id = '<key>';
      return out;
    }
    if (['seq', 'next_after', 'oldest_available_seq'].includes(key)) return '<seq>';
    if (key === 'order_number' && node !== null) return '<order_number>';
    if (typeof node !== 'string') return node;
    if (TIME.test(node)) return '<time>';
    return node.replace(UUID, (id) => {
      if (!ids.has(id)) ids.set(id, `<id${ids.size + 1}>`);
      return ids.get(id)!;
    });
  };
  assert.ok(!(name in recorded), `recorded twice: ${name}`);
  recorded[name] = JSON.parse(JSON.stringify(stable(value, '')));
}

let base = '';
let sequence = 0;
const nextKey = () => `contract-${(sequence += 1)}`;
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
  const replayed = response.headers.get('idempotent-replayed');
  return { status: response.status, body: (await response.json()) as any, replayed };
}

const storedRow = (id: string) =>
  one(
    `SELECT id, gateway_order_id, source, order_type, table_id, display_number, customer_name,
            customer_phone, note, payload_json, estimated_subtotal, currency, status, reason,
            reason_note, last_error, payment_state, order_id, edited, via_gateway, received_at,
            expires_at, decided_at, decided_by
       FROM channel_orders WHERE id = ?`,
    id,
  );

const posOrder = (id: number) => ({
  order: one(
    `SELECT id, type, table_id, status, user_id, online_platform, external_order_id,
            fulfilled_by, special_instructions, subtotal, tax_amount, total
       FROM orders WHERE id = ?`,
    id,
  ),
  items: all(
    `SELECT id, product_id, variant_selection, quantity, unit_price, subtotal, total,
            special_instructions
       FROM order_items WHERE order_id = ? ORDER BY id`,
    id,
  ),
  addons: all(
    `SELECT a.order_item_id, a.addon_id, a.quantity, a.price
       FROM order_item_addons a JOIN order_items i ON i.id = a.order_item_id
      WHERE i.order_id = ? ORDER BY a.order_item_id, a.addon_id`,
    id,
  ),
});

const lastSeq = (): number =>
  one('SELECT COALESCE(MAX(seq), 0) AS n FROM integration_events').n as number;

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
    business_name: 'Contract Cafe',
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
  run(`INSERT INTO tables (id, number) VALUES ('t1', 'T1'), ('t2', 'T2'), ('t3', 'T3')`);

  assert.equal(
    (await call('PUT', '/api/integrations/settings', owner.token, { api_enabled: true })).status,
    200,
  );
  const createKey = async (scopes: string[], system = 'website') => {
    const created = await call('POST', '/api/integrations/keys', owner.token, {
      label: nextKey(),
      external_system: system,
      scopes,
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    return created.body.secret as string;
  };
  const full = await createKey(['orders:write', 'orders:read', 'events:read', 'customers:read']);
  const narrow = await createKey(['orders:write', 'events:read']);

  const send = (body: unknown, key = full, idempotency = nextKey()) =>
    call('POST', '/api/integrations/v1/channel-orders', key, body, idempotency);
  const events = async (after: number) => {
    const reply = await call('GET', `/api/integrations/v1/events?after=${after}&limit=200`, full);
    assert.equal(reply.status, 200);
    return reply.body.data
      .filter((event: any) => event.type.startsWith('channel_order.'))
      .map(({ type, actor, data }: any) => ({ type, actor, data }));
  };
  const staff = async (method: string, url: string, body?: unknown, token = manager.token) => {
    const reply = await call(method, url, token, body);
    assert.equal(reply.status, 200, `${url}: ${JSON.stringify(reply.body)}`);
    return reply.body;
  };
  const accept = async (id: string) =>
    (await staff('POST', `/api/channel-orders/${id}/accept`, {})).order;

  const takeaway = (id: string, extra: Record<string, unknown> = {}) => ({
    gateway_order_id: id,
    order_type: 'takeaway',
    customer: { name: 'Sam', phone: '+12025550123' },
    note: 'No sugar',
    items: [
      {
        product_id: 'p1',
        quantity: 2,
        special_instructions: 'Extra hot',
        addons: [{ id: 'a1', quantity: 1 }],
      },
      { product_id: 'p2', quantity: 1 },
    ],
    ...extra,
  });

  // ── Replies, stored rows and events ─────────────────────────────────────
  let mark = lastSeq();
  const first = await send(takeaway('w-1'));
  record('takeaway reply', first);
  const delivery = await send(takeaway('w-2', { order_type: 'delivery' }));
  record('delivery reply', delivery);
  const dineIn = await send(takeaway('w-3', { order_type: 'dine_in', table_id: 't1' }));
  record('dine-in reply', dineIn);
  record('reply without customers:read', await send(takeaway('w-4'), narrow));
  record('stored row, pending', storedRow(first.body.channel_order.id));
  record('received events', await events(mark));

  mark = lastSeq();
  const accepted = await accept(first.body.channel_order.id);
  record('staff accept: inbox order', accepted);
  record('staff accept: POS order', posOrder(accepted.order_id));
  record('stored row, accepted', storedRow(accepted.id));
  record('accepted events', await events(mark));

  mark = lastSeq();
  await staff('POST', `/api/channel-orders/${delivery.body.channel_order.id}/reject`, {
    reason: 'out_of_stock',
    note: 'No beans',
  });
  record('stored row, rejected', storedRow(delivery.body.channel_order.id));
  record('rejected events', await events(mark));

  // ── A variant with an online price: the inbox charges the till price ────
  const sized = await send({
    gateway_order_id: 'w-5',
    order_type: 'takeaway',
    items: [{ product_id: 'p4', variant_id: 'v1', quantity: 2 }],
  });
  assert.equal(sized.body.channel_order.estimated_subtotal, 5);
  const sizedOrder = await accept(sized.body.channel_order.id);
  record('variant: POS order', posOrder(sizedOrder.order_id));
  assert.equal(one('SELECT total FROM orders WHERE id = ?', sizedOrder.order_id).total, 5);

  // ── A second dine-in order joins the open table ─────────────────────────
  const tableOrder = await accept(dineIn.body.channel_order.id);
  const more = await send({
    gateway_order_id: 'w-6',
    order_type: 'dine_in',
    table_id: 't1',
    items: [{ product_id: 'p2', quantity: 1 }],
  });
  mark = lastSeq();
  const joined = await accept(more.body.channel_order.id);
  assert.equal(joined.order_id, tableOrder.order_id, 'it joins the open table order');
  record('append: POS order', posOrder(joined.order_id));
  record('append: events', await events(mark));

  // ── Automatic acceptance ────────────────────────────────────────────────
  const settings = (acceptance_mode: string, auto_accept_types: string[]) =>
    staff(
      'PUT',
      '/api/channel-orders/settings',
      { acceptance_mode, auto_accept_types },
      owner.token,
    );
  await settings('auto', ['takeaway']);
  mark = lastSeq();
  const automatic = await send(takeaway('w-7'));
  record('auto accept reply', automatic);
  record('auto accept: POS order', posOrder(automatic.body.channel_order.order_id));
  record('auto accept: events', await events(mark));
  await settings('cashier', []);

  // ── Resends ─────────────────────────────────────────────────────────────
  const again = await send(takeaway('w-4'), full, 'contract-fixed');
  record('same order id, new idempotency key', again);
  record('replay of one idempotency key', await send(takeaway('w-4'), full, 'contract-fixed'));
  record('idempotency conflict', await send(takeaway('w-8'), full, 'contract-fixed'));

  // ── Refusals and limits ─────────────────────────────────────────────────
  const refusals = await createKey(['orders:write']);
  const line = (quantity = 1) => ({ product_id: 'p1', quantity });
  const plain = (extra: Record<string, unknown>) => ({
    gateway_order_id: 'r-1',
    order_type: 'takeaway',
    items: [line()],
    ...extra,
  });
  for (const [name, body] of [
    ['unknown field', plain({ foo: 1 })],
    ['unknown item field', plain({ items: [{ ...line(), foo: 1 }] })],
    ['items by external id', plain({ items: [{ external_id: '77', name: 'X', quantity: 1 }] })],
    ['spoofed partner source', plain({ source: 'partner:website' })],
    ['spoofed api source', plain({ source: 'api:other' })],
    ['pay now', plain({ payment_intent: 'pay_now' })],
    ['manual method', plain({ manual_method_id: 'm1' })],
    ['unknown table', plain({ order_type: 'dine_in', table_id: 'nope' })],
    ['table on takeaway', plain({ table_id: 't2' })],
    ['inactive product', plain({ items: [{ product_id: 'p3', quantity: 1 }] })],
    ['no lines', plain({ items: [] })],
    ['quantity 100', plain({ items: [line(100)] })],
    ['51 lines', plain({ items: Array.from({ length: 51 }, () => line()) })],
  ] as const) {
    record(`refused: ${name}`, await send(body, refusals));
  }
  const most = await send(
    plain({ gateway_order_id: 'r-50', items: Array.from({ length: 50 }, () => line()) }),
    refusals,
  );
  assert.equal(most.status, 201, '50 lines are accepted');
  const big = await send(plain({ gateway_order_id: 'r-99', items: [line(99)] }), refusals);
  assert.equal(big.status, 201, 'a quantity of 99 is accepted');

  await staff('PUT', '/api/channel-orders/pause', { paused: true });
  record('refused: paused', await send(plain({}), refusals));
  await staff('PUT', '/api/channel-orders/pause', { paused: false });

  for (const n of [1, 2, 3]) {
    const waiting = plain({ gateway_order_id: `b-${n}`, order_type: 'dine_in', table_id: 't3' });
    assert.equal((await send(waiting, refusals)).status, 201);
  }
  record(
    'refused: table busy',
    await send(plain({ order_type: 'dine_in', table_id: 't3' }), refusals),
  );

  const open = one(`SELECT COUNT(*) AS n FROM channel_orders WHERE status = 'pending_review'`).n;
  for (let n = open; n < 100; n += 1) {
    run(
      `INSERT INTO channel_orders (id, gateway_order_id, source, order_type, display_number,
                                   payload_json, received_at, expires_at)
       VALUES (?, ?, 'api:filler', 'takeaway', 'A-0', '[]', ?, '2099-01-01 00:00:00')`,
      `filler-${n}`,
      `filler-${n}`,
      now(),
    );
  }
  record('refused: inbox full', await send(plain({}), refusals));
  run(`DELETE FROM channel_orders WHERE source = 'api:filler'`);

  // ── The Custom API route ────────────────────────────────────────────────
  run(
    `INSERT INTO partner_connections (provider, enabled, capabilities_json, status, created_at,
                                      updated_at)
     VALUES ('custom_api', 1, '{"inboundOrders":true}', 'connected', ?, ?)`,
    now(),
    now(),
  );
  const custom = await createKey(['orders:write', 'orders:read'], 'custom_api');
  const partnerOrder = (id: string) => ({
    external_order_id: id,
    order_type: 'delivery',
    payment: 'prepaid',
    fulfilled_by: 'platform',
    pickup_code: '81',
    note: 'Ring twice',
    customer: { name: 'Sam' },
    items: [{ external_id: '77', name: 'Pizza', quantity: 1 }],
  });
  const push = (body: unknown) =>
    call('POST', '/api/integrations/v1/partners/custom-api/orders', custom, body, nextKey());
  const held = await push(partnerOrder('c-1'));
  record('custom api: held', held);
  record(
    'custom api: released',
    await staff(
      'POST',
      `/api/partners/mappings/pending/${held.body.pending_id}/resolve`,
      { mappings: [{ kind: 'item', external_id: '77', product_id: 'p2' }] },
      owner.token,
    ),
  );
  record('custom api: resend', await push(partnerOrder('c-1')));
  const received = await push(partnerOrder('c-2'));
  record('custom api: received', received);
  record('custom api: stored row', storedRow(received.body.channel_order_id));
  record(
    'custom api: partner facts',
    one(
      `SELECT provider, external_order_id, fulfilled_by, pickup_code, payment
         FROM partner_order_meta WHERE channel_order_id = ?`,
      received.body.channel_order_id,
    ),
  );
  const partnerAccepted = await accept(received.body.channel_order_id);
  const { fulfilled_by: _writtenLater, ...partnerPos } = posOrder(partnerAccepted.order_id).order;
  record('custom api: POS order', partnerPos);

  // ── What staff screens read ─────────────────────────────────────────────
  const list = await staff('GET', '/api/channel-orders?status=pending_review');
  record('staff list keys', Object.keys(list.orders[0]));
  const single = await staff('GET', `/api/channel-orders/${first.body.channel_order.id}`);
  record('staff detail keys', Object.keys(single.order));

  if (process.env.FLO_UPDATE_CONTRACT === '1') {
    fs.writeFileSync(FIXTURE, `${JSON.stringify(recorded, null, 2)}\n`);
    console.log(`Recorded ${Object.keys(recorded).length} values`);
  } else {
    const expected = JSON.parse(fs.readFileSync(FIXTURE, 'utf8'));
    assert.deepEqual(Object.keys(recorded), Object.keys(expected), 'the same records, in order');
    for (const name of Object.keys(expected)) {
      assert.deepStrictEqual(recorded[name], expected[name], name);
    }
    console.log(`Channel order contract: ${Object.keys(expected).length} records unchanged`);
  }

  await stopServer();
  db_.closeDatabase();
  process.exit(0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
