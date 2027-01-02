/**
 * Integration API: keys and scopes, strict input, idempotency, orders through
 * the POS rules, menu sync conflicts and echo suppression, the events feed, and
 * what a restore, an export and Demo mode do to credentials.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/integrations.test.ts
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-integrations-'));
const electronApp = {
  isPackaged: true,
  getPath: () => userData,
  getVersion: () => 'test',
};
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron')
    return {
      app: electronApp,
      safeStorage: {
        isEncryptionAvailable: () => true,
        encryptString: (value: string) => Buffer.from(`sealed:${value}`, 'utf8'),
        decryptString: (value: Buffer) => value.toString('utf8').slice('sealed:'.length),
      },
    };
  return originalLoad.apply(this, [request, parent, isMain]);
};
process.env.NODE_ENV = 'test';
process.env.PORT = String(20_000 + Math.floor(Math.random() * 20_000));
delete process.env.JWT_SECRET;
process.env.FLO_E2E_DB_PATH = path.join(userData, 'flo.db');
delete process.env.FLO_E2E_SKIP_OPTIONAL_NETWORK;
delete process.env.FLO_MATRIX_OFFLINE;

const {
  seedOwnerUser,
  seedManagerUser,
  assertOrThrow,
  assertEqualOrThrow,
  now,
} = require('./helpers/test-setup');
const db_ = require('../main/db');
const { startServer, stopServer } = require('../main/server');
const { getServerPort } = require('../main/server-state');
const { dispatchPendingEvents } = require('../main/services/domain-events');
const { activateDemoRuntime, deactivateDemoRuntime } = require('../main/demo/runtime');
const { INTEGRATION_ROUTES, isIntegrationApiRoute } = require('../main/routes/integration-api');
const { INTEGRATION_SCOPES, WEBHOOK_RETRY_DELAYS } = require('../shared/integrations');
const webhooks = require('../main/services/integrations/webhooks');
const outbound = require('../main/security/outbound-url');
const { sanitizeLogTail } = require('../main/lib/log-sanitizer');
const http = require('http');
const dns = require('dns');
const crypto = require('crypto');

let base = '';

function one(sql: string, ...params: unknown[]): any {
  return db_
    .getDatabase()
    .prepare(sql)
    .get(...params);
}

function run(sql: string, ...params: unknown[]) {
  return db_
    .getDatabase()
    .prepare(sql)
    .run(...params);
}

function count(sql: string, ...params: unknown[]): number {
  return one(sql, ...params).n;
}

async function call(
  method: string,
  url: string,
  options: { token?: string; body?: unknown; idempotency?: string; raw?: string } = {},
) {
  const response = await fetch(`${base}${url}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(options.token ? { Authorization: `Bearer ${options.token}` } : {}),
      ...(options.idempotency ? { 'Idempotency-Key': options.idempotency } : {}),
    },
    body: options.raw ?? (options.body === undefined ? undefined : JSON.stringify(options.body)),
  });
  const text = await response.text();
  let body: any = text;
  try {
    body = JSON.parse(text);
  } catch {
    // Images are not JSON.
  }
  return { status: response.status, body, headers: response.headers };
}

function expectStatus(result: { status: number; body: unknown }, status: number, label: string) {
  assertEqualOrThrow(result.status, status, `${label}: ${JSON.stringify(result.body)}`);
}

let sequence = 0;
const nextKey = () => `test-${(sequence += 1)}`;

type Received = { path: string; headers: Record<string, string>; body: string };

function outboundRules() {
  assertEqualOrThrow(
    webhooks.signWebhook('whsec_test', 1700000000, '{"a":1}'),
    'v1=38877139021993b830af32feea6e18a8da83eb2f6e49ee50bd9e4cf4ca4d3789',
    'the signature test vector',
  );
  for (const url of [
    'http://example.com/hook',
    'ftp://example.com/hook',
    'https://localhost/hook',
    'https://printer.local/hook',
    'https://10.0.0.4/hook',
    'https://100.64.0.1/hook',
    'https://169.254.169.254/latest',
    'https://2130706433/hook',
    'https://[::1]/hook',
    'https://[fd00::1]/hook',
    'https://[fe80::1]/hook',
    'https://[::ffff:127.0.0.1]/hook',
    'https://[64:ff9b::a00:1]/hook',
    'https://user:pass@example.com/hook',
    'http://localhost:9/hook',
  ]) {
    let refused = false;
    try {
      outbound.parseOutboundUrl(url, false);
    } catch {
      refused = true;
    }
    assertOrThrow(refused, `${url} is refused`);
  }
  assertOrThrow(outbound.parseOutboundUrl('https://example.com/hook', false), 'public HTTPS');
  assertOrThrow(
    outbound.parseOutboundUrl('http://127.0.0.1:9/hook', true),
    'a development build may call itself',
  );
  for (const [address, expected] of [
    ['8.8.8.8', true],
    ['2606:4700::1111', true],
    ['172.31.255.255', false],
    ['192.168.1.1', false],
    ['0.0.0.0', false],
    ['2002:7f00:1::1', false],
    ['::', false],
    ['::ffff:10.0.0.1', false],
  ] as const) {
    assertEqualOrThrow(outbound.isPublicAddress(address), expected, address);
  }
  const redacted = sanitizeLogTail(
    `failed flo_ik_0123456789ab_${'a'.repeat(48)} and whsec_${'b'.repeat(64)}`,
  );
  assertOrThrow(!redacted.includes('a'.repeat(48)), 'keys are redacted from logs');
  assertOrThrow(!redacted.includes('b'.repeat(64)), 'signing secrets are redacted from logs');
}

/** Both callback shapes Node uses, against stubbed name resolution. */
async function lookupRules() {
  const original = dns.lookup;
  const answerWith = (addresses: { address: string; family: number }[]) => {
    dns.lookup = (_host: string, _options: unknown, callback: any) => callback(null, addresses);
  };
  const resolve = (all: boolean) =>
    new Promise<any>((done) =>
      outbound.publicLookup('shop.example', { all }, (error: unknown, result: unknown) =>
        done(error ? 'refused' : result),
      ),
    );
  try {
    answerWith([{ address: '93.184.216.34', family: 4 }]);
    assertEqualOrThrow(await resolve(false), '93.184.216.34', 'a public name resolves');
    assertEqualOrThrow((await resolve(true))[0].address, '93.184.216.34', 'in list form too');
    answerWith([
      { address: '93.184.216.34', family: 4 },
      { address: '10.0.0.7', family: 4 },
    ]);
    assertEqualOrThrow(await resolve(true), 'refused', 'one private answer refuses the name');
    answerWith([]);
    assertEqualOrThrow(await resolve(false), 'refused', 'no answer is refused');
  } finally {
    dns.lookup = original;
  }
}

async function main() {
  outboundRules();
  await lookupRules();
  await new Promise<void>((resolve, reject) =>
    outbound.publicLookup('localhost', {}, (error: unknown) =>
      error ? resolve() : reject(new Error('a name resolving to this computer was allowed')),
    ),
  );
  db_.initDatabase();
  const db = db_.getDatabase();
  await startServer();
  base = `http://127.0.0.1:${getServerPort()}`;
  const owner = seedOwnerUser(db);
  const manager = seedManagerUser(db);
  db_.upsertSettings({
    country: 'US',
    currency: 'USD',
    timezone: 'America/New_York',
    business_name: 'Sync Cafe',
    service_model: 'qsr',
    onboarding_completed: 'true',
  });
  const past = '2026-01-01 00:00:00';
  run(
    `INSERT INTO categories (id, name, created_at, updated_at) VALUES ('c1', 'Coffee', ?, ?)`,
    past,
    past,
  );
  for (const [id, name, price, tracked] of [
    ['p1', 'Latte', 4.5, 0],
    ['p2', 'Muffin', 3, 1],
    ['p3', 'Off menu', 2, 0],
    ['p4', 'Sized tea', 2.5, 0],
  ] as const) {
    run(
      `INSERT INTO products (id, name, price, category_id, requires_kitchen, track_inventory,
                             stock_quantity, is_active, created_at, updated_at)
       VALUES (?, ?, ?, 'c1', 1, ?, ?, ?, ?, ?)`,
      id,
      name,
      price,
      tracked,
      tracked ? 10 : 0,
      id === 'p3' ? 0 : 1,
      past,
      past,
    );
  }
  for (const [id, name, price] of [
    ['v1', 'Small', 2.5],
    ['v2', 'Large', 3.5],
  ] as const) {
    run(
      `INSERT INTO product_variants (id, product_id, name, price, online_price, track_inventory,
                                     stock_quantity, recipe_multiplier, is_active, created_at,
                                     updated_at)
       VALUES (?, 'p4', ?, ?, NULL, 1, 5, 2, 1, ?, ?)`,
      id,
      name,
      price,
      past,
      past,
    );
  }
  // Restore validates the ledger, so seeded stock needs its opening movements.
  const opening = db.prepare(
    `INSERT INTO inventory_movements (product_id, variant_id, quantity_delta, movement_type,
                                      reference_type, reference_id, actor_user_id, stock_after,
                                      created_at)
     VALUES (?, ?, ?, 'adjustment', 'opening_balance', ?, ?, ?, ?)`,
  );
  opening.run('p2', null, 10, 'p2', owner.userId, 10, past);
  for (const id of ['v1', 'v2']) opening.run('p4', id, 5, id, owner.userId, 5, past);
  run(`INSERT INTO tables (id, number) VALUES ('t1', 'T1')`);
  run(
    `INSERT INTO customers (id, name, phone, address, is_active, created_at, updated_at)
     VALUES ('cust-1', 'Private Person', '+12025550134', '9 Secret Lane', 1, ?, ?)`,
    past,
    past,
  );

  const staff = (method: string, url: string, body?: unknown, token = owner.token) =>
    call(method, `/api/integrations${url}`, { token, body });

  // ── Keys ──────────────────────────────────────────────────────────────────
  let result = await staff('GET', '/keys', undefined, manager.token);
  expectStatus(result, 403, 'managing keys is owner only by default');
  const grant = (permission: string, effect: 'allow' | 'deny', user = manager.userId) =>
    run(
      `INSERT OR REPLACE INTO user_permission_overrides
         (user_id, permission_id, effect, updated_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      user,
      permission,
      effect,
      owner.userId,
      now(),
      now(),
    );
  grant('integrations.manage', 'allow');
  grant('catalog.manage', 'deny');
  result = await staff(
    'POST',
    '/keys',
    { label: 'Too much', external_system: 'x', scopes: ['menu:write'] },
    manager.token,
  );
  expectStatus(result, 403, 'nobody grants a scope they lack');
  assertEqualOrThrow(result.body.code, 'scope_not_permitted', 'with a stable code');

  const createKey = async (
    label: string,
    scopes: string[],
    system = 'website',
    token = owner.token,
  ) => {
    const created = await staff('POST', '/keys', { label, external_system: system, scopes }, token);
    expectStatus(created, 201, `create ${label}`);
    return { id: created.body.key.id as string, secret: created.body.secret as string };
  };
  const all = await createKey('Website', [...INTEGRATION_SCOPES]);
  assertOrThrow(/^flo_ik_[0-9a-f]{12}_[0-9a-f]{48}$/.test(all.secret), 'the key format');
  const stored = one('SELECT * FROM api_keys WHERE id = ?', all.id);
  assertOrThrow(!JSON.stringify(stored).includes(all.secret), 'only a hash is stored');
  result = await staff('GET', '/keys');
  assertOrThrow(!JSON.stringify(result.body).includes(all.secret), 'the secret is shown once');
  assertEqualOrThrow(
    count(`SELECT COUNT(*) AS n FROM audit_log WHERE action = 'api_key.created'`),
    1,
    'key creation is audited',
  );
  assertOrThrow(
    !JSON.stringify(db.prepare('SELECT * FROM audit_log').all()).includes(all.secret),
    'the audit log never holds a secret',
  );

  // ── The gate ──────────────────────────────────────────────────────────────
  const api = (method: string, url: string, body?: unknown, key = all.secret, idem?: string) =>
    call(method, `/api/integrations/v1${url}`, {
      token: key,
      body,
      idempotency: method === 'GET' ? undefined : (idem ?? nextKey()),
    });
  result = await api('GET', '/store');
  expectStatus(result, 403, 'the API is off by default');
  assertEqualOrThrow(result.body.error.code, 'integrations_disabled', 'and says so');
  expectStatus(await staff('PUT', '/settings', { api_enabled: true }), 200, 'enable');
  result = await api('GET', '/store');
  expectStatus(result, 200, 'store info');
  assertEqualOrThrow(result.body.currency, 'USD', 'currency');
  assertEqualOrThrow(result.body.fraction_digits, 2, 'fraction digits');
  expectStatus(await api('GET', '/store', undefined, ''), 401, 'a key is required');
  expectStatus(
    await api('GET', '/store', undefined, `flo_ik_${all.id}_${'0'.repeat(48)}`),
    401,
    'a wrong secret',
  );
  expectStatus(await api('GET', '/store', undefined, owner.token), 401, 'a staff token');
  expectStatus(
    await call('GET', '/api/orders', { token: all.secret }),
    401,
    'a key reaches no staff route',
  );
  expectStatus(
    await call('GET', '/api/integrations/keys', { token: all.secret }),
    401,
    'nor key management',
  );
  expectStatus(
    await api('GET', '/not-a-route'),
    401,
    'only listed routes skip staff authentication',
  );
  expectStatus(
    await call('GET', '/API/Integrations/V1/Store', { token: all.secret }),
    200,
    'paths match without regard to case',
  );
  assertEqualOrThrow(
    isIntegrationApiRoute('POST', '/api/integrations/v1/store'),
    false,
    'the exemption is per method',
  );
  assertEqualOrThrow(
    isIntegrationApiRoute('GET', '/api/integrations/v1/store/extra'),
    false,
    'and exact',
  );
  result = await api('GET', '/openapi.json');
  const documented = Object.values(result.body.paths).reduce(
    (total: number, methods: any) => total + Object.keys(methods).length,
    0,
  );
  assertEqualOrThrow(documented, INTEGRATION_ROUTES.length, 'every route is documented');

  const readOnly = await createKey('Menu reader', ['menu:read'], 'reader');
  result = await api('GET', '/orders', undefined, readOnly.secret);
  expectStatus(result, 403, 'a missing scope');
  assertEqualOrThrow(result.body.error.details.scope, 'orders:read', 'is named');
  expectStatus(
    await api('POST', '/orders', { type: 'takeaway', items: [] }, readOnly.secret),
    403,
    'writes need their scope',
  );

  // ── Menu reads ────────────────────────────────────────────────────────────
  result = await api('GET', '/products?limit=3');
  assertEqualOrThrow(result.body.data.length, 3, 'page size');
  const rest = await api('GET', `/products?limit=3&cursor=${result.body.next_cursor}`);
  assertEqualOrThrow(rest.body.data.length, 1, 'the cursor continues');
  assertEqualOrThrow(rest.body.next_cursor, null, 'and ends');
  assertEqualOrThrow(rest.body.data[0].stock.tracked, false, 'stock with inventory:read');
  result = await api('GET', '/products/p2', undefined, readOnly.secret);
  assertEqualOrThrow(result.body.product.stock, undefined, 'no stock without the scope');
  assertOrThrow(!('cost' in result.body.product), 'cost never leaves');
  expectStatus(await api('GET', '/products?limit=1000'), 400, 'page size is bounded');
  expectStatus(await api('GET', '/products?cursor=%27'), 400, 'cursors are validated');

  // ── Orders ────────────────────────────────────────────────────────────────
  const orderBody = {
    type: 'takeaway',
    external_order_id: 'web-1',
    items: [{ product_id: 'p1', quantity: 2 }],
    special_instructions: 'Ring twice',
  };
  result = await call('POST', '/api/integrations/v1/orders', {
    token: all.secret,
    body: orderBody,
  });
  expectStatus(result, 400, 'writes need an Idempotency-Key');
  result = await api('POST', '/orders', orderBody, all.secret, 'order-web-1');
  expectStatus(result, 201, 'create order');
  const orderId = result.body.order.id;
  assertEqualOrThrow(result.body.order.subtotal, 9, 'the POS prices the order');
  assertEqualOrThrow(result.body.order.platform, 'website', 'the platform is the key system');
  assertEqualOrThrow(
    one('SELECT user_id FROM orders WHERE id = ?', orderId).user_id,
    null,
    'no staff member is credited',
  );
  assertEqualOrThrow(
    one('SELECT COUNT(added_by) AS n FROM order_items WHERE order_id = ?', orderId).n,
    0,
    'nor with its lines',
  );
  assertEqualOrThrow(
    one(
      `SELECT actor_type || ':' || actor_id || ':' || source AS actor FROM audit_log
       WHERE action = 'order.created' AND order_ref = ?`,
      String(orderId),
    ).actor,
    `api_key:${all.id}:api`,
    'the audit log names the key',
  );
  assertEqualOrThrow(
    one(`SELECT actor_type FROM integration_events WHERE type = 'order.created'`).actor_type,
    'api_key',
    'so does the event',
  );
  const replay = await api('POST', '/orders', orderBody, all.secret, 'order-web-1');
  expectStatus(replay, 201, 'replay');
  assertEqualOrThrow(replay.headers.get('idempotent-replayed'), 'true', 'is marked');
  assertEqualOrThrow(replay.body.order.id, orderId, 'and creates nothing');
  result = await api(
    'POST',
    '/orders',
    { ...orderBody, items: [{ product_id: 'p1', quantity: 3 }] },
    all.secret,
    'order-web-1',
  );
  assertEqualOrThrow(result.body.error.code, 'idempotency_conflict', 'a reused key');
  result = await api('POST', '/orders', orderBody);
  assertEqualOrThrow(result.body.error.code, 'duplicate_external_order', 'a resent order');
  assertEqualOrThrow(count('SELECT COUNT(*) AS n FROM orders'), 1, 'one order exists');
  const racers = await Promise.all(
    [1, 2].map(() => api('POST', '/orders', { ...orderBody, external_order_id: 'web-race' })),
  );
  assertEqualOrThrow(
    racers
      .map((racer) => racer.status)
      .sort()
      .join(),
    '201,409',
    'two simultaneous sends make one order',
  );
  for (const [body, code] of [
    [{ ...orderBody, external_order_id: 'a', total: 1 }, 'unknown_field'],
    [
      {
        type: 'takeaway',
        items: [{ product_id: 'p1', quantity: 1, price_override: { price: 0 } }],
      },
      'unknown_field',
    ],
    [{ type: 'takeaway', items: [{ product_id: 'p3', quantity: 1 }] }, 'product_unavailable'],
    [{ type: 'takeaway', items: [] }, 'invalid_request'],
  ] as const) {
    result = await api('POST', '/orders', body);
    assertEqualOrThrow(result.body.error.code, code, `refused: ${code}`);
  }
  result = await call('POST', '/api/integrations/v1/orders', {
    token: all.secret,
    raw: '{broken',
    idempotency: nextKey(),
  });
  assertEqualOrThrow(result.body.error.code, 'invalid_json', 'malformed JSON');
  result = await call('POST', '/api/integrations/v1/orders', {
    token: all.secret,
    body: { note: 'x'.repeat(300_000) },
    idempotency: nextKey(),
  });
  expectStatus(result, 413, 'bodies are bounded');

  const reader = await createKey('Order reader', ['orders:read'], 'reader');
  result = await api('GET', `/orders/${orderId}`, undefined, reader.secret);
  assertOrThrow(!JSON.stringify(result.body).includes('Ring twice'), 'free text is personal');
  result = await api('GET', `/orders/${orderId}`);
  assertEqualOrThrow(result.body.order.special_instructions, 'Ring twice', 'with the scope');
  result = await api('GET', '/orders?external_order_id=web-1');
  assertEqualOrThrow(result.body.data.length, 1, 'orders are filterable');

  // ── Cancel requests ───────────────────────────────────────────────────────
  const other = await createKey('Other site', ['orders:write', 'orders:read'], 'other');
  result = await api('POST', `/orders/${orderId}/cancel-request`, {}, other.secret);
  assertEqualOrThrow(result.body.error.code, 'cancel_refused', "another system's order");
  result = await api('POST', `/orders/${orderId}/cancel-request`, { reason: 'changed mind' });
  expectStatus(result, 200, 'cancel');
  assertEqualOrThrow(result.body.order.status, 'cancelled', 'is cancelled');
  assertEqualOrThrow(
    one(
      `SELECT json_extract(details_json, '$.api_key_id') AS key FROM order_audit_log
       WHERE order_id = ? AND action = 'status_changed'`,
      orderId,
    ).key,
    all.id,
    'the order history names the key',
  );
  result = await call('GET', `/api/audit?limit=100`, { token: owner.token });
  assertOrThrow(
    result.body.entries.some(
      (entry: any) =>
        entry.action === 'order.status_changed' &&
        entry.actor.type === 'api_key' &&
        entry.actor.name === 'Website',
    ),
    'the audit screen shows the key as actor',
  );
  const started = await api('POST', '/orders', { ...orderBody, external_order_id: 'web-2' });
  run(`UPDATE order_items SET status = 'preparing' WHERE order_id = ?`, started.body.order.id);
  run(`UPDATE orders SET status = 'preparing' WHERE id = ?`, started.body.order.id);
  result = await api('POST', `/orders/${started.body.order.id}/cancel-request`, {});
  assertEqualOrThrow(result.body.error.code, 'cancel_refused', 'work in progress needs staff');

  // ── Paid orders ───────────────────────────────────────────────────────────
  const paid = (reference: string, amount: number, externalId: string) => ({
    type: 'takeaway',
    external_order_id: externalId,
    items: [{ product_id: 'p1', quantity: 1 }],
    payment: { method_name: 'card', transaction_id: reference, amount },
  });
  const noMoney = await createKey('No money', ['orders:write'], 'nomoney');
  result = await api('POST', '/orders', paid('ref-0', 4.5, 'n-1'), noMoney.secret);
  assertEqualOrThrow(result.body.error.details.scope, 'payments:record', 'payments need a scope');
  result = await api('POST', '/orders', paid('ref-0', 4.5, 'web-p0'));
  assertEqualOrThrow(result.body.error.code, 'prepayment_disabled', 'needs multi-counter');
  db_.upsertSettings({ multi_counter_enabled: 'true' });
  result = await api('POST', '/orders', {
    ...paid('ref-0', 4.5, 'web-p0'),
    payment: { method_name: 'cash', transaction_id: 'ref-0', amount: 4.5 },
  });
  assertEqualOrThrow(result.body.error.code, 'unknown_payment_method', 'never drawer cash');
  const before = count('SELECT COUNT(*) AS n FROM orders');
  result = await api('POST', '/orders', paid('ref-1', 4.5, 'web-p1'));
  expectStatus(result, 201, 'paid order');
  assertEqualOrThrow(result.body.payment.recorded, true, JSON.stringify(result.body.payment));
  assertEqualOrThrow(result.body.order.payment_status, 'paid', 'is paid');
  assertEqualOrThrow(result.body.order.release_status, 'released', 'goes to the kitchen');
  assertOrThrow(result.body.order.status !== 'completed', 'without completing');
  assertEqualOrThrow(count('SELECT COUNT(*) AS n FROM orders'), before + 1, 'one order');
  result = await api('POST', '/orders', paid('ref-1', 4.5, 'web-p2'));
  assertEqualOrThrow(result.body.payment.code, 'payment_refused', 'a transaction pays once');
  assertEqualOrThrow(result.body.order.release_status, 'scheduled', 'and unpaid work waits');
  result = await api('POST', '/orders', paid('ref-2', 1, 'web-p3'));
  assertEqualOrThrow(result.body.payment.code, 'amount_mismatch', 'the POS total rules');
  assertEqualOrThrow(result.body.payment.expected_amount, 4.5, 'and is reported');
  const waiting = result.body.order.id;
  result = await api('POST', `/orders/${waiting}/payment`, {
    payment: { method_name: 'card', transaction_id: 'ref-3', amount: 4.5 },
  });
  expectStatus(result, 200, 'pay later');
  assertEqualOrThrow(result.body.order.release_status, 'released', 'then released');
  result = await api('POST', `/orders/${started.body.order.id}/payment`, {
    payment: { method_name: 'card', transaction_id: 'ref-4', amount: 9 },
  });
  assertEqualOrThrow(result.body.error.code, 'payment_not_supported', 'not for POS dispatch');
  result = await api('POST', `/orders/${waiting}/cancel-request`, {});
  assertEqualOrThrow(result.body.error.code, 'cancel_refused', 'collected money needs staff');

  // ── Menu sync ─────────────────────────────────────────────────────────────
  const later = () => new Date(Date.now() + 1000).toISOString();
  result = await api('PATCH', '/products/p1', { price: 5, updated_at: later() });
  assertEqualOrThrow(result.body.error.code, 'field_group_disabled', 'POS authoritative');
  expectStatus(
    await staff('PUT', '/settings', { menu_write_groups: ['price'] }),
    200,
    'allow prices',
  );
  const events = () =>
    count(`SELECT COUNT(*) AS n FROM integration_events WHERE type LIKE 'menu.%'`);
  let eventCount = events();
  result = await api('PATCH', '/products/p1', { price: 4.5, name: 'Latte' });
  expectStatus(result, 200, 'an echo');
  assertEqualOrThrow(result.body.changed.length, 0, 'changes nothing');
  assertEqualOrThrow(events(), eventCount, 'and raises no event');
  result = await api('PATCH', '/products/p1', { price: 5 });
  assertEqualOrThrow(result.body.error.code, 'invalid_timestamp', 'changes are dated');
  result = await api('PATCH', '/products/p1', {
    price: 5,
    updated_at: new Date(Date.now() + 3_600_000).toISOString(),
  });
  assertEqualOrThrow(result.body.error.code, 'invalid_timestamp', 'not in the future');
  result = await api('PATCH', '/products/p1', {
    price: 5,
    updated_at: '2025-12-31T00:00:00Z',
  });
  assertEqualOrThrow(result.body.error.code, 'stale_write', 'older than the record');
  result = await api('PATCH', '/products/p1', {
    price: 5,
    updated_at: '2026-02-01T00:00:00Z',
  });
  expectStatus(result, 200, 'a newer price');
  assertEqualOrThrow(result.body.product.price, 5, 'is applied');
  assertEqualOrThrow(events() > eventCount, true, 'and published');
  assertEqualOrThrow(
    one(
      `SELECT actor_type FROM audit_log WHERE action = 'product.price_changed'
       AND entity_id = 'p1'`,
    ).actor_type,
    'api_key',
    'audited as the key',
  );
  result = await api('PATCH', '/products/p1', {
    price: 5.5,
    updated_at: '2026-02-02T00:00:00Z',
  });
  expectStatus(result, 200, 'a later website change follows the website clock');
  expectStatus(
    await call('PUT', '/api/products/p1', { token: owner.token, body: { price: 6 } }),
    200,
    'the POS changes the price',
  );
  result = await api('PATCH', '/products/p1', {
    price: 7,
    updated_at: '2026-02-03T00:00:00Z',
  });
  assertEqualOrThrow(result.body.error.code, 'stale_write', 'the newer POS change wins');
  assertEqualOrThrow(result.body.error.details.field_group, 'price', 'for that group');
  result = await api('PATCH', '/products/p1', { description: 'Web copy', updated_at: later() });
  assertEqualOrThrow(result.body.error.code, 'field_group_disabled', 'other groups stay shut');
  // Selling stock changes the record but not the price.
  run(`UPDATE products SET updated_at = ? WHERE id = 'p2'`, now());
  result = await api('PATCH', '/products/p2', {
    price: 3.25,
    updated_at: '2026-02-01T00:00:00Z',
  });
  expectStatus(result, 200, 'a sale does not make a price write stale');

  result = await api('PATCH', '/products/p4/variants/v2', {
    price: 4,
    updated_at: later(),
  });
  expectStatus(result, 200, 'variant price');
  const variants = db
    .prepare(`SELECT * FROM product_variants WHERE product_id = 'p4' ORDER BY id`)
    .all();
  assertEqualOrThrow(
    variants
      .map((v: any) => `${v.price}/${v.stock_quantity}/${v.recipe_multiplier}/${v.is_active}`)
      .join(),
    '2.5/5/2/1,4/5/2/1',
    'only the written variant field changes',
  );

  const fresh = { external_id: 'sku-9', name: 'Web cake', price: 6, description: 'New' };
  result = await api('POST', '/products', fresh);
  assertEqualOrThrow(result.body.error.code, 'field_group_disabled', 'creating needs both');
  await staff('PUT', '/settings', { menu_write_groups: ['price', 'description'] });
  result = await api('POST', '/products', fresh);
  expectStatus(result, 201, 'create product');
  assertEqualOrThrow(result.body.product.available, false, 'staff put it on sale');
  const cakeId = result.body.product.id;
  eventCount = events();
  result = await api('POST', '/products', fresh);
  assertEqualOrThrow(result.body.created, false, 'the same external id updates');
  assertEqualOrThrow(result.body.changed.length, 0, 'nothing changed');
  assertEqualOrThrow(events(), eventCount, 'no echo');
  result = await api('GET', '/mappings');
  assertEqualOrThrow(result.body.data.length, 1, 'mapped');
  assertEqualOrThrow(result.body.data[0].in_sync, true, 'in sync');
  await call('PUT', `/api/products/${cakeId}`, { token: owner.token, body: { price: 8 } });
  result = await api('GET', '/mappings');
  assertEqualOrThrow(result.body.data[0].in_sync, false, 'a POS change shows');
  expectStatus(
    await api('GET', '/mappings', undefined, readOnly.secret),
    200,
    'each system reads its own',
  );
  result = await api('GET', '/mappings', undefined, readOnly.secret);
  assertEqualOrThrow(result.body.data.length, 0, 'and no other');
  expectStatus(
    await api('PUT', '/mappings', {
      entity_type: 'category',
      entity_id: 'c1',
      external_id: 'cat-1',
    }),
    200,
    'map a category',
  );
  expectStatus(
    await call('DELETE', `/api/products/${cakeId}`, { token: owner.token }),
    200,
    'archive in the POS',
  );
  dispatchPendingEvents();
  await new Promise((resolve) => setImmediate(resolve));
  assertEqualOrThrow(
    count(`SELECT COUNT(*) AS n FROM integration_mappings WHERE entity_type = 'product'`),
    0,
    'archiving clears the mapping',
  );

  result = await api('POST', '/products/p2/stock', { action: 'increase', quantity: 5 });
  expectStatus(result, 200, 'stock');
  assertEqualOrThrow(result.body.product.stock.quantity, 15, 'stock level');
  assertOrThrow(
    one(
      `SELECT reason FROM inventory_movements WHERE product_id = 'p2' ORDER BY id DESC LIMIT 1`,
    ).reason.startsWith('Integration Website'),
    'the movement names the integration',
  );
  result = await api('POST', '/products/p4/stock', {
    variant_id: 'v1',
    action: 'set',
    quantity: 20,
  });
  expectStatus(result, 200, 'variant stock');
  assertEqualOrThrow(
    one(`SELECT stock_quantity FROM product_variants WHERE id = 'v1'`).stock_quantity,
    20,
    'variant level',
  );
  // Variant stock increase/decrease applies atomically without disturbing sibling variants.
  result = await api('POST', '/products/p4/stock', {
    variant_id: 'v1',
    action: 'increase',
    quantity: 3,
  });
  expectStatus(result, 200, 'variant stock increase');
  assertEqualOrThrow(
    one(`SELECT stock_quantity FROM product_variants WHERE id = 'v1'`).stock_quantity,
    23,
    'variant stock increased',
  );
  assertEqualOrThrow(
    one(`SELECT stock_quantity FROM product_variants WHERE id = 'v2'`).stock_quantity,
    5,
    'sibling variant stock untouched',
  );
  // Variant price/availability edits and stock updates make the parent product visible to updated_since.
  run(`UPDATE products SET updated_at = '2026-01-01 00:00:00' WHERE id = 'p4'`);
  run(`UPDATE product_variants SET updated_at = '2026-01-01 00:00:00' WHERE product_id = 'p4'`);
  const variantPollCursor = new Date(Date.now() - 2_000).toISOString();
  assertOrThrow(
    !(
      await api('GET', `/products?updated_since=${encodeURIComponent(variantPollCursor)}`)
    ).body.data.some((item: any) => item.id === 'p4'),
    'stale product excluded before variant update',
  );
  expectStatus(
    await api('PATCH', '/products/p4/variants/v1', {
      price: 2.9,
      updated_at: later(),
    }),
    200,
    'variant price edit for updated_since check',
  );
  assertOrThrow(
    (
      await api('GET', `/products?updated_since=${encodeURIComponent(variantPollCursor)}`)
    ).body.data.some((item: any) => item.id === 'p4'),
    'variant edit makes parent product visible to products updated_since',
  );
  assertOrThrow(
    (
      await api('GET', `/inventory?updated_since=${encodeURIComponent(variantPollCursor)}`)
    ).body.data.some((item: any) => item.product_id === 'p4'),
    'variant edit makes parent product visible to inventory updated_since',
  );
  run(`UPDATE products SET updated_at = '2026-01-01 00:00:00' WHERE id = 'p4'`);
  run(`UPDATE product_variants SET updated_at = '2026-01-01 00:00:00' WHERE product_id = 'p4'`);
  expectStatus(
    await api('POST', '/products/p4/stock', {
      variant_id: 'v1',
      action: 'decrease',
      quantity: 1,
    }),
    200,
    'variant stock decrease for updated_since check',
  );
  assertOrThrow(
    (
      await api('GET', `/inventory?updated_since=${encodeURIComponent(variantPollCursor)}`)
    ).body.data.some((item: any) => item.product_id === 'p4'),
    'variant stock update makes parent product visible to inventory updated_since',
  );
  // Even when only product_variants.updated_at moves (e.g. POS stock deduction), updated_since finds it.
  run(`UPDATE products SET updated_at = '2026-01-01 00:00:00' WHERE id = 'p4'`);
  assertOrThrow(
    (
      await api('GET', `/products?updated_since=${encodeURIComponent(variantPollCursor)}`)
    ).body.data.some((item: any) => item.id === 'p4'),
    'variant-only updated_at bump visible to products updated_since',
  );
  assertOrThrow(
    (
      await api('GET', `/inventory?updated_since=${encodeURIComponent(variantPollCursor)}`)
    ).body.data.some((item: any) => item.product_id === 'p4'),
    'variant-only updated_at bump visible to inventory updated_since',
  );
  expectStatus(
    await api('POST', '/products/p2/stock', { action: 'decrease', quantity: 500 }),
    400,
    'stock rules apply',
  );
  // Variant mapping cleanup on variant removal.
  expectStatus(
    await api('PUT', '/mappings', {
      entity_type: 'product_variant',
      entity_id: 'v2',
      external_id: 'ext-v2',
    }),
    200,
    'map product variant',
  );
  assertEqualOrThrow(
    count(`SELECT COUNT(*) AS n FROM integration_mappings WHERE entity_type = 'product_variant'`),
    1,
    'variant mapping stored',
  );
  expectStatus(
    await call('POST', '/api/removal/product_variant/v2', {
      token: owner.token,
      body: { action: 'archive' },
    }),
    200,
    'archive mapped variant',
  );
  dispatchPendingEvents();
  await new Promise((resolve) => setImmediate(resolve));
  assertEqualOrThrow(
    count(`SELECT COUNT(*) AS n FROM integration_mappings WHERE entity_type = 'product_variant'`),
    0,
    'archiving a variant clears its mapping',
  );
  // Archived variants are hidden from Integration API reads and reject stock or variant mutations.
  const prodAfterArchive = await api('GET', '/products/p4');
  expectStatus(prodAfterArchive, 200, 'read product after variant archive');
  assertEqualOrThrow(
    prodAfterArchive.body.product.variants.some((v: any) => v.id === 'v2'),
    false,
    'archived variant is omitted from GET /products/:id',
  );
  const invAfterArchive = await api('GET', '/inventory');
  expectStatus(invAfterArchive, 200, 'read inventory after variant archive');
  const p4Inv = invAfterArchive.body.data.find((entry: any) => entry.product_id === 'p4');
  assertEqualOrThrow(
    p4Inv.variants.some((v: any) => v.variant_id === 'v2'),
    false,
    'archived variant is omitted from GET /inventory',
  );
  const v2StockBefore = one(
    `SELECT stock_quantity FROM product_variants WHERE id = 'v2'`,
  ).stock_quantity;
  const archivedStockRes = await api('POST', '/products/p4/stock', {
    variant_id: 'v2',
    action: 'increase',
    quantity: 5,
  });
  expectStatus(archivedStockRes, 404, 'stock mutation on archived variant returns 404');
  assertEqualOrThrow(
    one(`SELECT stock_quantity FROM product_variants WHERE id = 'v2'`).stock_quantity,
    v2StockBefore,
    'archived variant stock stays unchanged',
  );
  const archivedPatchRes = await api('PATCH', '/products/p4/variants/v2', {
    available: true,
    updated_at: new Date(Date.now() + 60_000).toISOString(),
  });
  expectStatus(archivedPatchRes, 404, 'patching archived variant returns 404');
  const v2State = one(`SELECT is_active, archived_at FROM product_variants WHERE id = 'v2'`);
  assertEqualOrThrow(v2State.is_active, 0, 'archived variant remains inactive');
  assertOrThrow(v2State.archived_at !== null, 'archived variant cannot be silently unarchived');
  // Permanent deletion of an unused variant also clears its mapping.
  run(
    `INSERT INTO product_variants (id, product_id, name, price, track_inventory, stock_quantity, is_active, created_at, updated_at)
     VALUES ('v3', 'p4', 'Extra', 5, 0, 0, 1, ?, ?)`,
    now(),
    now(),
  );
  expectStatus(
    await api('PUT', '/mappings', {
      entity_type: 'product_variant',
      entity_id: 'v3',
      external_id: 'ext-v3',
    }),
    200,
    'map unused product variant',
  );
  expectStatus(
    await call('POST', '/api/removal/product_variant/v3', {
      token: owner.token,
      body: { action: 'delete' },
    }),
    200,
    'delete mapped variant',
  );
  dispatchPendingEvents();
  await new Promise((resolve) => setImmediate(resolve));
  assertEqualOrThrow(
    count(`SELECT COUNT(*) AS n FROM integration_mappings WHERE entity_type = 'product_variant'`),
    0,
    'deleting a variant clears its mapping',
  );

  // Add-on and add-on group mapping cleanup on archive and deletion.
  run(
    `INSERT INTO addon_groups (id, name, is_active, is_required, min_selection, max_selection, allow_multiple_quantities, created_at, updated_at)
     VALUES ('ag-sync', 'Syrups', 1, 0, 0, 2, 1, ?, ?)`,
    past,
    past,
  );
  run(
    `INSERT INTO addons (id, addon_group_id, name, price, is_active, created_at, updated_at)
     VALUES ('ad-sync-1', 'ag-sync', 'Vanilla', 0.5, 1, ?, ?),
            ('ad-sync-2', 'ag-sync', 'Caramel', 0.5, 1, ?, ?)`,
    past,
    past,
    past,
    past,
  );
  expectStatus(
    await api('PUT', '/mappings', {
      entity_type: 'addon_group',
      entity_id: 'ag-sync',
      external_id: 'ext-ag-sync',
    }),
    200,
    'map addon group',
  );
  expectStatus(
    await api('PUT', '/mappings', {
      entity_type: 'addon',
      entity_id: 'ad-sync-1',
      external_id: 'ext-ad-1',
    }),
    200,
    'map first addon',
  );
  expectStatus(
    await api('PUT', '/mappings', {
      entity_type: 'addon',
      entity_id: 'ad-sync-2',
      external_id: 'ext-ad-2',
    }),
    200,
    'map second addon',
  );
  expectStatus(
    await call('POST', '/api/removal/addon/ad-sync-1', {
      token: owner.token,
      body: { action: 'archive' },
    }),
    200,
    'archive mapped addon',
  );
  dispatchPendingEvents();
  await new Promise((resolve) => setImmediate(resolve));
  assertEqualOrThrow(
    count(
      `SELECT COUNT(*) AS n FROM integration_mappings WHERE entity_type = 'addon' AND entity_id = 'ad-sync-1'`,
    ),
    0,
    'archiving an addon clears its mapping',
  );
  assertEqualOrThrow(
    count(
      `SELECT COUNT(*) AS n FROM integration_mappings WHERE entity_type = 'addon' AND entity_id = 'ad-sync-2'`,
    ),
    1,
    'sibling active addon mapping remains',
  );
  expectStatus(
    await api('PUT', '/mappings', {
      entity_type: 'addon',
      entity_id: 'ad-sync-1',
      external_id: 'ext-ad-1-again',
    }),
    404,
    'archived addon cannot be mapped',
  );
  expectStatus(
    await call('POST', '/api/removal/addon_group/ag-sync', {
      token: owner.token,
      body: { action: 'archive' },
    }),
    200,
    'archive mapped addon group',
  );
  dispatchPendingEvents();
  await new Promise((resolve) => setImmediate(resolve));
  assertEqualOrThrow(
    count(
      `SELECT COUNT(*) AS n FROM integration_mappings WHERE entity_type IN ('addon_group', 'addon')`,
    ),
    0,
    'archiving an addon group clears both group and child addon mappings',
  );
  expectStatus(
    await api('PUT', '/mappings', {
      entity_type: 'addon',
      entity_id: 'ad-sync-2',
      external_id: 'ext-ad-2-again',
    }),
    404,
    'addon inside archived group cannot be mapped',
  );

  // Drive-through: the type is accepted; the car and plate need customers:read.
  const writerOnly = await createKey('Writer only', ['orders:write'], 'writer-only');
  const dtBody = {
    type: 'drive_through',
    items: [{ product_id: 'p1', quantity: 1 }],
    drive_through: {
      lane: '3',
      call_out_name: 'Kim',
      vehicle_colour: 'Red',
      vehicle_plate: 'KM 1',
    },
  };
  expectStatus(
    await api('POST', '/orders', dtBody, writerOnly.secret, 'dt-no-scope'),
    403,
    'drive_through details need customers:read',
  );
  const dtPlain = await api(
    'POST',
    '/orders',
    { type: 'drive_through', items: dtBody.items },
    writerOnly.secret,
    'dt-plain',
  );
  expectStatus(dtPlain, 201, 'a drive_through order without details needs no extra scope');
  assertEqualOrThrow(dtPlain.body.order.type, 'drive_through', 'the type is emitted');
  assertOrThrow(!('drive_through' in dtPlain.body.order), 'details hidden without customers:read');
  const dtFull = await api('POST', '/orders', dtBody, all.secret, 'dt-full');
  expectStatus(dtFull, 201, 'drive_through with details and customers:read');
  assertEqualOrThrow(dtFull.body.order.drive_through?.call_out_name, 'Kim', 'details read back');
  assertEqualOrThrow(
    dtFull.body.order.drive_through?.vehicle_plate,
    'KM 1',
    'plate with the scope',
  );

  // Idempotency replay strips fields for scopes removed after the original write.
  const scopedKey = await createKey(
    'Scoped Replay',
    ['orders:write', 'customers:read'],
    'scoped-replay',
  );
  const replayKey = `replay-scope-${Date.now()}`;
  const firstReply = await api(
    'POST',
    '/orders',
    {
      type: 'delivery',
      customer_id: 'cust-1',
      delivery_address: '99 Secret Lane',
      delivery_note: 'Leave at side door',
      special_instructions: 'Private note',
      items: [{ product_id: 'p1', quantity: 1, special_instructions: 'No foam' }],
    },
    scopedKey.secret,
    replayKey,
  );
  expectStatus(firstReply, 201, 'initial scoped order');
  assertEqualOrThrow(
    firstReply.body.order.customer?.name,
    'Private Person',
    'initial reply includes customer with customers:read',
  );
  expectStatus(
    await staff('PATCH', `/keys/${scopedKey.id}`, { scopes: ['orders:write'] }),
    200,
    'remove customers:read scope',
  );
  const replayed = await api(
    'POST',
    '/orders',
    {
      type: 'delivery',
      customer_id: 'cust-1',
      delivery_address: '99 Secret Lane',
      delivery_note: 'Leave at side door',
      special_instructions: 'Private note',
      items: [{ product_id: 'p1', quantity: 1, special_instructions: 'No foam' }],
    },
    scopedKey.secret,
    replayKey,
  );
  expectStatus(replayed, 201, 'idempotent replay after scope removal');
  assertEqualOrThrow(replayed.body.order.id, firstReply.body.order.id, 'same order replayed');
  assertEqualOrThrow(replayed.body.order.customer, undefined, 'customer stripped on replay');
  assertEqualOrThrow(
    replayed.body.order.delivery_address,
    undefined,
    'delivery_address stripped on replay',
  );
  assertEqualOrThrow(
    replayed.body.order.special_instructions,
    undefined,
    'special_instructions stripped on replay',
  );
  assertEqualOrThrow(
    replayed.body.order.items[0].special_instructions,
    undefined,
    'item special_instructions stripped on replay',
  );
  expectStatus(await staff('DELETE', `/keys/${scopedKey.id}`), 200, 'cleanup scoped key');

  // Integration key cannot cancel a staff order that merely carries a matching online_platform tag.
  const staffTagged = await call('POST', '/api/orders', {
    token: owner.token,
    body: {
      type: 'takeaway',
      online_platform: 'website',
      items: [{ product_id: 'p1', quantity: 1 }],
    },
  });
  expectStatus(staffTagged, 201, 'staff order tagged with website platform');
  result = await api('POST', `/orders/${staffTagged.body.order.id}/cancel-request`, {
    reason: 'attempt',
  });
  expectStatus(result, 409, 'cannot cancel staff-created order');
  assertEqualOrThrow(
    result.body.error.code,
    'cancel_refused',
    'cancel refused for non-integration order',
  );

  // External clients can submit channel orders via /api/integrations/v1/channel-orders,
  // with source bound server-side to api:<external_system> and cross-source collisions refused.
  for (const badSource of ['qr', 'simulator', 'orderflow:ubereats', 'api:other-system']) {
    const spoofed = await api('POST', '/channel-orders', {
      gateway_order_id: `ext-ch-spoof-${badSource}`,
      source: badSource,
      order_type: 'takeaway',
      items: [{ product_id: 'p1', quantity: 1 }],
    });
    expectStatus(spoofed, 400, `reject spoofed channel source ${badSource}`);
    assertEqualOrThrow(
      spoofed.body.error.code,
      'invalid_source',
      `invalid_source for ${badSource}`,
    );
  }
  const channelSubmitted = await api('POST', '/channel-orders', {
    gateway_order_id: 'ext-ch-1',
    order_type: 'takeaway',
    customer: { name: 'Channel Guest', phone: '+12025550177' },
    note: 'Extra napkins',
    items: [{ product_id: 'p1', quantity: 1 }],
  });
  expectStatus(channelSubmitted, 201, 'submit channel order via integration API');
  assertEqualOrThrow(channelSubmitted.body.duplicate, false, 'first channel submission');
  assertEqualOrThrow(
    channelSubmitted.body.channel_order.source,
    'api:website',
    'channel order source bound server-side to key external_system',
  );
  assertOrThrow(
    String(channelSubmitted.body.channel_order.display_number).startsWith('A-'),
    'api-bound channel order uses A- display prefix',
  );
  assertEqualOrThrow(
    channelSubmitted.body.channel_order.status,
    'pending_review',
    'channel order waits in inbox',
  );
  const channelDup = await api('POST', '/channel-orders', {
    gateway_order_id: 'ext-ch-1',
    source: 'api:website',
    order_type: 'takeaway',
    customer: { name: 'Channel Guest', phone: '+12025550177' },
    note: 'Extra napkins',
    items: [{ product_id: 'p1', quantity: 1 }],
  });
  expectStatus(channelDup, 201, 'same-source duplicate channel order returns existing');
  assertEqualOrThrow(channelDup.body.duplicate, true, 'marked as duplicate');
  assertEqualOrThrow(
    channelDup.body.channel_order.id,
    channelSubmitted.body.channel_order.id,
    'same channel order id',
  );
  const otherChannelKey = await createKey(
    'Other Channel',
    ['orders:write', 'customers:read'],
    'other-partner',
  );
  const otherPartnerOrder = await api(
    'POST',
    '/channel-orders',
    {
      gateway_order_id: 'ext-ch-1',
      order_type: 'takeaway',
      items: [{ product_id: 'p1', quantity: 1 }],
    },
    otherChannelKey.secret,
  );
  expectStatus(
    otherPartnerOrder,
    201,
    'separate integration can reuse the same gateway_order_id without conflict',
  );
  assertEqualOrThrow(otherPartnerOrder.body.duplicate, false, 'not a duplicate across sources');
  assertEqualOrThrow(
    otherPartnerOrder.body.channel_order.source,
    'api:other-partner',
    'other integration gets its own server-bound source',
  );
  assertOrThrow(
    otherPartnerOrder.body.channel_order.id !== channelSubmitted.body.channel_order.id,
    'distinct channel order id across sources',
  );
  const otherPartnerJson = JSON.stringify(otherPartnerOrder.body);
  assertOrThrow(
    !otherPartnerJson.includes('Channel Guest'),
    'cross-source submission never discloses first source customer name',
  );
  assertOrThrow(
    !otherPartnerJson.includes('+12025550177'),
    'cross-source submission never discloses first source customer phone',
  );
  assertOrThrow(
    !otherPartnerJson.includes('Extra napkins'),
    'cross-source submission never discloses first source note',
  );
  assertOrThrow(
    !otherPartnerJson.includes(channelSubmitted.body.channel_order.id),
    'cross-source submission never discloses first source order id',
  );
  assertOrThrow(
    !otherPartnerJson.includes(channelSubmitted.body.channel_order.display_number),
    'cross-source submission never discloses first source display number',
  );
  expectStatus(
    await staff('DELETE', `/keys/${otherChannelKey.id}`),
    200,
    'cleanup other channel key',
  );

  // ── Events ────────────────────────────────────────────────────────────────
  run(`DELETE FROM integration_events WHERE type = 'customer.created'`);
  await call('POST', '/api/customers', {
    token: owner.token,
    body: { name: 'Another Person', phone: '+12025550188' },
  });
  result = await api('GET', '/events?after=0&limit=200');
  expectStatus(result, 200, 'events');
  const feed = JSON.stringify(result.body);
  assertOrThrow(!feed.includes('Another Person'), 'no customer names in events');
  assertOrThrow(!feed.includes('Ring twice'), 'no free text in events');
  assertOrThrow(
    result.body.data.some((event: any) => event.type === 'customer.created'),
    'customer events with the scope',
  );
  const eventsOnly = await createKey('Events', ['events:read', 'menu:read'], 'events');
  const filtered = await api('GET', '/events?after=0&limit=200', undefined, eventsOnly.secret);
  assertOrThrow(
    filtered.body.data.every(
      (event: any) => !event.type.startsWith('order.') && !event.type.startsWith('customer.'),
    ),
    'events follow read scopes',
  );
  assertEqualOrThrow(filtered.body.next_after, result.body.next_after, 'the position advances');
  expectStatus(await api('GET', '/events?after=-1'), 400, 'position is validated');

  // ── Accountability ────────────────────────────────────────────────────────
  grant('integrations.manage', 'allow');
  const byManager = await createKey(
    'Manager key',
    ['orders:write', 'inventory:read'],
    'mgr',
    manager.token,
  );
  expectStatus(
    await api('GET', '/inventory', undefined, byManager.secret),
    200,
    'while the creator may',
  );
  // Cancel request requires orders.status.update when creator can only create orders.
  const mgrOrder = await api(
    'POST',
    '/orders',
    { type: 'takeaway', items: [{ product_id: 'p1', quantity: 1 }] },
    byManager.secret,
  );
  expectStatus(mgrOrder, 201, 'manager key creates order');
  grant('orders.status.update', 'deny');
  result = await api(
    'POST',
    `/orders/${mgrOrder.body.order.id}/cancel-request`,
    { reason: 'no status perm' },
    byManager.secret,
  );
  expectStatus(result, 403, 'cancel denied when accountable user lacks orders.status.update');
  assertEqualOrThrow(
    result.body.error.code,
    'scope_not_permitted',
    'clear scope_not_permitted error for missing orders.status.update',
  );
  grant('orders.status.update', 'allow');
  grant('inventory.view', 'deny');
  result = await api('GET', '/inventory', undefined, byManager.secret);
  assertEqualOrThrow(result.body.error.code, 'missing_scope', 'a lost permission ends it');
  run('UPDATE users SET is_active = 0 WHERE id = ?', manager.userId);
  expectStatus(
    await api('GET', '/inventory', undefined, byManager.secret),
    401,
    'deactivated creator key stops working and never escalates to owner',
  );
  expectStatus(await staff('DELETE', `/keys/${byManager.id}`), 200, 'revoke');
  expectStatus(await api('GET', '/store', undefined, byManager.secret), 401, 'revoked');
  // Reactivate manager, create a fresh key, and verify staff deactivation endpoint revokes it.
  run('UPDATE users SET is_active = 1 WHERE id = ?', manager.userId);
  const byManager2 = await createKey('Manager key 2', ['orders:read'], 'mgr2', manager.token);
  expectStatus(
    await call('POST', `/api/staff/${manager.userId}/deactivate`, { token: owner.token }),
    200,
    'deactivate manager via staff API',
  );
  expectStatus(
    await api('GET', '/orders', undefined, byManager2.secret),
    401,
    'staff deactivation revokes keys created by that user',
  );
  assertOrThrow(
    Boolean(one('SELECT revoked_at FROM api_keys WHERE id = ?', byManager2.id)?.revoked_at),
    'revoked_at recorded on deactivated creator key',
  );
  expectStatus(
    await call('POST', `/api/removal/staff/${manager.userId}`, {
      token: owner.token,
      body: { action: 'restore' },
    }),
    200,
    'restore manager via removal API',
  );
  const managerLogin = await call('POST', '/api/auth/login', {
    body: { email: 'manager@test.local', password: 'testpass123' },
  });
  expectStatus(managerLogin, 200, 'restored manager logs in for fresh token');
  const byManager3 = await createKey(
    'Manager key 3',
    ['orders:read', 'orders:write'],
    'mgr3',
    managerLogin.body.access_token,
  );
  expectStatus(
    await api(
      'POST',
      '/orders',
      { type: 'takeaway', items: [{ product_id: 'p1', quantity: 1 }] },
      byManager3.secret,
      'mgr3-archive-check',
    ),
    201,
    'manager key 3 creates order with idempotency record',
  );
  assertEqualOrThrow(
    one('SELECT COUNT(*) AS n FROM integration_idempotency WHERE api_key_id = ?', byManager3.id).n,
    1,
    'idempotency record exists before archive',
  );
  expectStatus(
    await call('POST', `/api/removal/staff/${manager.userId}`, {
      token: owner.token,
      body: { action: 'archive' },
    }),
    200,
    'archive manager via removal API',
  );
  assertOrThrow(
    Boolean(one('SELECT revoked_at FROM api_keys WHERE id = ?', byManager3.id)?.revoked_at),
    'revoked_at recorded on archived creator key',
  );
  assertEqualOrThrow(
    one('SELECT COUNT(*) AS n FROM integration_idempotency WHERE api_key_id = ?', byManager3.id).n,
    0,
    'idempotency records cleared on staff archive',
  );
  assertOrThrow(
    !(await staff('GET', '/keys')).body.keys.some((k: any) => k.id === byManager3.id),
    'archived creator key removed from active key listing',
  );
  expectStatus(
    await call('POST', `/api/removal/staff/${manager.userId}`, {
      token: owner.token,
      body: { action: 'restore' },
    }),
    200,
    'restore manager again after archive',
  );
  expectStatus(
    await api('GET', '/orders', undefined, byManager3.secret),
    401,
    'archived creator key stays revoked after staff restore',
  );

  // ── Guessing ──────────────────────────────────────────────────────────────
  let limited = 0;
  for (let attempt = 0; attempt < 25; attempt += 1) {
    const guess = await api(
      'GET',
      '/store',
      undefined,
      `flo_ik_${'0'.repeat(12)}_${'1'.repeat(48)}`,
    );
    if (guess.status === 429) limited += 1;
  }
  assertOrThrow(limited > 0, 'guessing keys is limited, even on the local network');

  // ── Webhooks ──────────────────────────────────────────────────────────────
  const received: Received[] = [];
  let answer = 200;
  let hang = false;
  let onReceive: (() => void) | null = null;
  let holdResponse: ((release: () => void) => void) | null = null;
  const receiver = http.createServer((incoming: any, outgoing: any) => {
    let body = '';
    incoming.on('data', (chunk: Buffer) => (body += chunk));
    incoming.on('end', () => {
      received.push({ path: incoming.url, headers: incoming.headers, body });
      if (onReceive) onReceive();
      if (holdResponse) {
        const hold = holdResponse;
        holdResponse = null;
        hold(() => {
          if (outgoing.writableEnded || outgoing.destroyed) return;
          outgoing.writeHead(answer);
          outgoing.end('ok');
        });
        return;
      }
      if (hang) return;
      if (answer === 302) outgoing.writeHead(302, { Location: '/followed' });
      else outgoing.writeHead(answer);
      outgoing.end(answer === 200 ? 'x'.repeat(200_000) : 'no');
    });
  });
  await new Promise<void>((resolve) => receiver.listen(0, '127.0.0.1', resolve));
  const hook = `http://127.0.0.1:${(receiver.address() as any).port}/hook?token=private-path`;
  const webhook = {
    label: 'Site',
    url: hook,
    event_types: ['order.created', 'menu.product.price_changed', 'customer.created'],
    api_key_id: all.id,
  };
  result = await staff('POST', '/webhooks', webhook);
  assertEqualOrThrow(result.body.code, 'invalid_url', 'a release build requires HTTPS');
  electronApp.isPackaged = false;
  result = await staff('POST', '/webhooks', webhook);
  expectStatus(result, 201, 'add webhook');
  const secret: string = result.body.secret;
  const hookId: string = result.body.webhook.id;
  assertOrThrow(/^whsec_[0-9a-f]{64}$/.test(secret), 'a signing secret');
  assertOrThrow(
    !JSON.stringify(one('SELECT * FROM webhook_endpoints')).includes(secret),
    'the secret is stored encrypted',
  );
  assertOrThrow(
    !JSON.stringify((await staff('GET', '/webhooks')).body).includes(secret),
    'and shown once',
  );
  assertOrThrow(
    !JSON.stringify(
      db.prepare(`SELECT * FROM audit_log WHERE action LIKE 'webhook.%'`).all(),
    ).includes('private-path'),
    'the audit log keeps only the origin',
  );

  const posOrder = async () => {
    const created = await call('POST', '/api/orders', {
      token: owner.token,
      body: { type: 'takeaway', items: [{ product_id: 'p1', quantity: 1 }] },
    });
    expectStatus(created, 201, 'POS order');
    return created.body.order.id as number;
  };
  const deliveries = () =>
    db.prepare('SELECT * FROM webhook_deliveries ORDER BY id').all() as any[];
  const due = () =>
    run(`UPDATE webhook_deliveries SET next_attempt_at = ? WHERE status = 'pending'`, past);
  const flush = async () => {
    webhooks.enqueueWebhookEvents();
    await webhooks.deliverDueWebhooks();
  };

  webhooks.enqueueWebhookEvents();
  assertEqualOrThrow(deliveries().length, 0, 'earlier events are not sent');
  await api('POST', '/orders', { ...orderBody, external_order_id: 'web-own' });
  webhooks.enqueueWebhookEvents();
  assertEqualOrThrow(deliveries().length, 0, "a system's own change is not sent back");
  await posOrder();
  await flush();
  assertEqualOrThrow(received.length, 1, 'delivered');
  const first = received[0];
  const timestamp = Number(first.headers['x-flo-timestamp']);
  assertOrThrow(Math.abs(Date.now() / 1000 - timestamp) < 60, 'a current timestamp');
  assertEqualOrThrow(
    first.headers['x-flo-signature'],
    `v1=${crypto.createHmac('sha256', secret).update(`${timestamp}.${first.body}`).digest('hex')}`,
    'the receiver can verify the signature',
  );
  assertEqualOrThrow(
    JSON.parse(first.body).id,
    first.headers['x-flo-webhook-id'],
    'the id identifies the event',
  );
  assertEqualOrThrow(deliveries()[0].status, 'delivered', 'recorded');
  await flush();
  assertEqualOrThrow(received.length, 1, 'once');

  answer = 500;
  await posOrder();
  await flush();
  let failed = deliveries().at(-1);
  assertEqualOrThrow(failed.status, 'pending', 'a failure is retried');
  assertEqualOrThrow(failed.attempts, 1, 'counted');
  assertOrThrow(failed.next_attempt_at > now(), 'after a delay');
  await flush();
  assertEqualOrThrow(received.length, 2, 'not before it is due');
  answer = 302;
  due();
  await flush();
  assertEqualOrThrow(received.at(-1)!.path.startsWith('/hook'), true, 'no redirect is followed');
  assertEqualOrThrow(
    new Set(received.slice(1).map((entry) => entry.headers['x-flo-webhook-id'])).size,
    1,
    'a retry carries the same id',
  );
  for (let index = 0; index <= WEBHOOK_RETRY_DELAYS.length; index += 1) {
    due();
    await webhooks.deliverDueWebhooks();
  }
  failed = deliveries().at(-1);
  assertEqualOrThrow(failed.status, 'dead', 'retries end');
  assertEqualOrThrow(failed.attempts, WEBHOOK_RETRY_DELAYS.length + 1, 'after the schedule');
  answer = 200;
  result = await staff('GET', `/webhooks/${hookId}/deliveries`);
  assertEqualOrThrow(result.body.deliveries[0].status, 'dead', 'the log shows it');
  expectStatus(await staff('POST', `/deliveries/${failed.id}/replay`), 200, 'replay');
  await webhooks.deliverDueWebhooks();
  assertEqualOrThrow(deliveries().at(-1).status, 'delivered', 'replayed');
  assertEqualOrThrow(
    received.at(-1)!.headers['x-flo-webhook-id'],
    failed.event_id,
    'with the original id',
  );

  let sent = received.length;
  expectStatus(
    await call('PUT', '/api/settings/offline-mode', {
      token: owner.token,
      body: { offline_mode: true },
    }),
    200,
    'offline',
  );
  await posOrder();
  await flush();
  assertEqualOrThrow(received.length, sent, 'Offline mode pauses delivery');
  assertEqualOrThrow(deliveries().at(-1).status, 'pending', 'and keeps the event');
  result = await staff('POST', `/webhooks/${hookId}/test`);
  assertEqualOrThrow(result.body.code, 'offline', 'tests wait too');
  await call('PUT', '/api/settings/offline-mode', {
    token: owner.token,
    body: { offline_mode: false },
  });
  await flush();
  assertEqualOrThrow(received.length, sent + 1, 'delivery resumes');
  process.env.FLO_E2E_SKIP_OPTIONAL_NETWORK = '1';
  assertEqualOrThrow(webhooks.webhookDeliveryBlocked(), 'offline', 'test runs stay offline');
  delete process.env.FLO_E2E_SKIP_OPTIONAL_NETWORK;

  result = await staff('POST', `/webhooks/${hookId}/test`);
  expectStatus(result, 200, 'test event');
  assertEqualOrThrow(result.body.delivery.status, 'delivered', 'test delivered');
  assertEqualOrThrow(JSON.parse(received.at(-1)!.body).type, 'webhook.test', 'test type');
  answer = 500;
  result = await staff('POST', `/webhooks/${hookId}/test`);
  assertEqualOrThrow(result.body.delivery.status, 'dead', 'a failed test is not retried');
  answer = 200;

  // Deleting a webhook while a test event is in flight returns 404 instead of 500.
  const delHookRes = await staff('POST', '/webhooks', {
    label: 'Delete Mid-Flight',
    url: hook,
    event_types: ['order.created'],
  });
  expectStatus(delHookRes, 201, 'create mid-flight delete webhook');
  const delHookId: string = delHookRes.body.webhook.id;
  let releaseDeleteTest!: () => void;
  let arrivedDeleteTest!: () => void;
  const deleteTestArrived = new Promise<void>((resolve) => {
    arrivedDeleteTest = resolve;
  });
  holdResponse = (release) => {
    releaseDeleteTest = release;
    arrivedDeleteTest();
  };
  const pendingDeleteTest = staff('POST', `/webhooks/${delHookId}/test`);
  await deleteTestArrived;
  expectStatus(await staff('DELETE', `/webhooks/${delHookId}`), 200, 'delete webhook mid-flight');
  releaseDeleteTest();
  const deleteTestRes = await pendingDeleteTest;
  expectStatus(deleteTestRes, 404, 'mid-flight deleted webhook test returns 404');
  assertEqualOrThrow(deleteTestRes.body.code, 'webhook_not_found', 'clean webhook_not_found code');

  // Enabling offline mode while a test event is in flight returns 409 offline without dead-lettering.
  const offlineHookRes = await staff('POST', '/webhooks', {
    label: 'Offline Mid-Flight',
    url: hook,
    event_types: ['order.created'],
  });
  expectStatus(offlineHookRes, 201, 'create mid-flight offline webhook');
  const offlineHookId: string = offlineHookRes.body.webhook.id;
  let releaseOfflineTest!: () => void;
  let arrivedOfflineTest!: () => void;
  const offlineTestArrived = new Promise<void>((resolve) => {
    arrivedOfflineTest = resolve;
  });
  holdResponse = (release) => {
    releaseOfflineTest = release;
    arrivedOfflineTest();
  };
  const pendingOfflineTest = staff('POST', `/webhooks/${offlineHookId}/test`);
  await offlineTestArrived;
  expectStatus(
    await call('PUT', '/api/settings/offline-mode', {
      token: owner.token,
      body: { offline_mode: true },
    }),
    200,
    'enable offline mode during in-flight test',
  );
  const offlineTestRes = await pendingOfflineTest;
  releaseOfflineTest();
  expectStatus(offlineTestRes, 409, 'mid-flight offline abort returns 409');
  assertEqualOrThrow(offlineTestRes.body.code, 'offline', 'clean offline code');
  assertEqualOrThrow(
    count('SELECT COUNT(*) AS n FROM webhook_deliveries WHERE endpoint_id = ?', offlineHookId),
    0,
    'aborted test does not leave a dead delivery with null error',
  );
  expectStatus(
    await call('PUT', '/api/settings/offline-mode', {
      token: owner.token,
      body: { offline_mode: false },
    }),
    200,
    'restore online mode',
  );
  expectStatus(
    await staff('DELETE', `/webhooks/${offlineHookId}`),
    200,
    'cleanup mid-flight offline webhook',
  );

  const disconnectHookRes = await staff('POST', '/webhooks', {
    label: 'Disconnect Mid-Flight',
    url: hook,
    event_types: ['customer.created'],
  });
  expectStatus(disconnectHookRes, 201, 'create mid-flight disconnect webhook');
  const disconnectHookId: string = disconnectHookRes.body.webhook.id;
  let releaseDisconnectTest!: () => void;
  let arrivedDisconnectTest!: () => void;
  const disconnectTestArrived = new Promise<void>((resolve) => {
    arrivedDisconnectTest = resolve;
  });
  holdResponse = (release) => {
    releaseDisconnectTest = release;
    arrivedDisconnectTest();
  };
  const disconnectReq = http.request(`${base}/api/integrations/webhooks/${disconnectHookId}/test`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${owner.token}` },
  });
  disconnectReq.on('error', () => {});
  disconnectReq.end();
  await disconnectTestArrived;
  disconnectReq.destroy();
  const releaseDeadline = Date.now() + 2_000;
  while (db_.getActiveDatabaseRequestsCount() > 0 && Date.now() < releaseDeadline) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assertEqualOrThrow(
    db_.getActiveDatabaseRequestsCount(),
    0,
    'client disconnect releases request admission',
  );
  await db_.withDatabaseMaintenanceLock(async () => {
    releaseDisconnectTest();
    await new Promise((resolve) => setTimeout(resolve, 50));
    assertEqualOrThrow(
      one('SELECT status FROM webhook_deliveries WHERE endpoint_id = ?', disconnectHookId).status,
      'pending',
      'post-disconnect webhook test waits for maintenance lock before writing',
    );
  });
  const writeDeadline = Date.now() + 2_000;
  let disconnectDelivery = one(
    'SELECT status, attempts FROM webhook_deliveries WHERE endpoint_id = ?',
    disconnectHookId,
  );
  while (
    (disconnectDelivery.status !== 'delivered' || disconnectDelivery.attempts !== 1) &&
    Date.now() < writeDeadline
  ) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    disconnectDelivery = one(
      'SELECT status, attempts FROM webhook_deliveries WHERE endpoint_id = ?',
      disconnectHookId,
    );
  }
  assertEqualOrThrow(
    disconnectDelivery.status,
    'delivered',
    'post-disconnect webhook test writes once maintenance finishes',
  );
  assertEqualOrThrow(
    disconnectDelivery.attempts,
    1,
    'post-disconnect webhook test finalizes attempts after maintenance',
  );
  expectStatus(
    await staff('DELETE', `/webhooks/${disconnectHookId}`),
    200,
    'cleanup mid-flight disconnect webhook',
  );

  await staff('PATCH', `/webhooks/${hookId}`, { enabled: false });
  await posOrder();
  await staff('PATCH', `/webhooks/${hookId}`, { enabled: true });
  sent = received.length;
  await flush();
  assertEqualOrThrow(received.length, sent, 'events while off are not sent');

  // Disabling a webhook mid-batch stops subsequent pending deliveries in the same pass.
  await posOrder();
  await posOrder();
  webhooks.enqueueWebhookEvents();
  const beforeMidBatch = received.length;
  onReceive = () => {
    onReceive = null;
    run('UPDATE webhook_endpoints SET enabled = 0 WHERE id = ?', hookId);
  };
  await webhooks.deliverDueWebhooks();
  assertEqualOrThrow(
    received.length,
    beforeMidBatch + 1,
    'disabling webhook mid-batch stops later sends immediately',
  );
  run('UPDATE webhook_endpoints SET enabled = 1 WHERE id = ?', hookId);
  await webhooks.deliverDueWebhooks();
  assertEqualOrThrow(
    received.length,
    beforeMidBatch + 2,
    'remaining delivery sends once re-enabled',
  );
  sent = received.length;

  // A receiver that never answers holds up neither a sale nor shutdown.
  hang = true;
  webhooks.startWebhooks();
  const waitingOrder = await posOrder();
  const arrival = Date.now() + 5_000;
  while (received.length === sent && Date.now() < arrival) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assertOrThrow(received.length > sent, 'the scheduler sends committed events');
  const startedAt = Date.now();
  const bill = await call('POST', '/api/bills/generate', {
    token: owner.token,
    body: { order_id: waitingOrder },
  });
  assertOrThrow(bill.status < 300, `bill: ${JSON.stringify(bill.body)}`);
  expectStatus(
    await call('POST', `/api/bills/${bill.body.bill.id}/payment`, {
      token: owner.token,
      body: { method: 'card', amount: bill.body.bill.total },
    }),
    200,
    'payment',
  );
  const shutdownHookRes = await staff('POST', '/webhooks', {
    label: 'Shutdown Mid-Flight',
    url: hook,
    event_types: ['customer.created'],
  });
  expectStatus(shutdownHookRes, 201, 'create mid-flight shutdown webhook');
  const shutdownHookId: string = shutdownHookRes.body.webhook.id;
  let releaseShutdownTest!: () => void;
  let arrivedShutdownTest!: () => void;
  const shutdownTestArrived = new Promise<void>((resolve) => {
    arrivedShutdownTest = resolve;
  });
  holdResponse = (release) => {
    releaseShutdownTest = release;
    arrivedShutdownTest();
  };
  const pendingShutdownTest = staff('POST', `/webhooks/${shutdownHookId}/test`);
  await shutdownTestArrived;
  await webhooks.stopWebhooks();
  const shutdownTestRes = await pendingShutdownTest;
  releaseShutdownTest();
  expectStatus(shutdownTestRes, 503, 'mid-flight shutdown abort returns 503');
  assertEqualOrThrow(shutdownTestRes.body.code, 'shutting_down', 'clean shutting_down code');
  assertEqualOrThrow(
    count('SELECT COUNT(*) AS n FROM webhook_deliveries WHERE endpoint_id = ?', shutdownHookId),
    0,
    'shutdown-aborted test does not orphan a pending delivery',
  );
  const shutdownSummary = (await staff('GET', '/webhooks')).body.webhooks.find(
    (entry: any) => entry.id === shutdownHookId,
  );
  assertEqualOrThrow(shutdownSummary.pending, 0, 'shutdown-aborted test does not inflate pending');
  expectStatus(
    await staff('DELETE', `/webhooks/${shutdownHookId}`),
    200,
    'cleanup mid-flight shutdown webhook',
  );
  assertOrThrow(Date.now() - startedAt < 5_000, 'nothing waits on delivery');
  const interrupted = deliveries().find((row) => row.status === 'pending');
  assertEqualOrThrow(interrupted.attempts, 0, 'an interrupted attempt is not a failure');
  hang = false;

  // ── Demo mode ─────────────────────────────────────────────────────────────
  activateDemoRuntime(userData);
  result = await call('GET', '/api/integrations/v1/store', { token: all.secret });
  assertEqualOrThrow(result.body.error.code, 'demo_mode', 'no API in Demo mode');
  result = await call('POST', '/api/integrations/keys', {
    token: owner.token,
    body: { label: 'x', external_system: 'x', scopes: ['menu:read'] },
  });
  assertEqualOrThrow(result.body.code, 'demo_mode', 'no keys in Demo mode');
  assertEqualOrThrow(webhooks.webhookDeliveryBlocked(), 'demo', 'no webhooks in Demo mode');
  const heldBack = received.length;
  due();
  await flush();
  assertEqualOrThrow(received.length, heldBack, 'nothing is sent from Demo mode');
  deactivateDemoRuntime();

  // ── Export and restore ────────────────────────────────────────────────────
  const exported = await call('GET', '/api/db/export', { token: owner.token });
  assertEqualOrThrow(exported.status, 200, 'export');
  for (const table of ['api_keys', 'integration_idempotency', 'webhook_endpoints']) {
    assertEqualOrThrow(exported.body.data[table], undefined, `${table} is not exported`);
  }
  assertOrThrow(
    !JSON.stringify(exported.body).includes(stored.key_hash),
    'no key hash leaves in an export',
  );
  const backup = await db_.createBackup();
  const restored = await db_.restoreBackup(backup.path);
  assertEqualOrThrow(restored.success, true, JSON.stringify(restored));
  assertEqualOrThrow(count('SELECT COUNT(*) AS n FROM api_keys'), 0, 'restore revokes keys');
  assertEqualOrThrow(
    count('SELECT COUNT(*) AS n FROM integration_idempotency'),
    0,
    'and forgets their requests',
  );
  const kept = one('SELECT * FROM webhook_endpoints');
  assertEqualOrThrow(kept.secret_encrypted, null, 'restore discards signing secrets');
  assertEqualOrThrow(kept.enabled, 0, 'and pauses webhooks');
  assertEqualOrThrow(count('SELECT COUNT(*) AS n FROM webhook_deliveries'), 0, 'with their queues');
  receiver.closeAllConnections();
  receiver.close();

  // ── Migrations ────────────────────────────────────────────────────────────
  const tables = [
    'api_keys',
    'integration_idempotency',
    'webhook_endpoints',
    'webhook_deliveries',
    'integration_mappings',
    'menu_field_changes',
    'integration_order_origins',
  ];
  const upgraded = db_.getDatabase();
  for (const table of tables) upgraded.exec(`DROP TABLE ${table}`);
  for (const { name } of upgraded
    .prepare(`SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'trg_menu%'`)
    .all() as { name: string }[]) {
    upgraded.exec(`DROP TRIGGER ${name}`);
  }
  upgraded
    .prepare(
      `UPDATE products SET created_at = '2025-01-01 00:00:00', updated_at = '2026-06-01 00:00:00' WHERE id = 'p1'`,
    )
    .run();
  upgraded.prepare("DELETE FROM _flo_meta WHERE key = 'schema_version'").run();
  upgraded.pragma('user_version = 131');
  const productsBefore = count('SELECT COUNT(*) AS n FROM products');
  db_.closeDatabase();
  // Clear prior restore-test journals so initDatabase actually runs v131 -> v133 migrations.
  const backupsDir = path.join(userData, 'backups');
  if (fs.existsSync(backupsDir)) {
    for (const file of fs.readdirSync(backupsDir)) {
      if (file.includes('restore')) fs.rmSync(path.join(backupsDir, file), { force: true });
    }
  }
  db_.initDatabase();
  for (const table of tables) {
    assertOrThrow(
      one(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?`, table),
      `upgrade creates ${table}`,
    );
  }
  assertEqualOrThrow(
    one(
      `SELECT changed_at FROM menu_field_changes WHERE entity_type = 'product' AND entity_id = 'p1' AND field_group = 'price'`,
    )?.changed_at,
    '2026-06-01 00:00:00',
    'upgrade seeds menu_field_changes from pre-upgrade updated_at',
  );
  assertEqualOrThrow(
    count(`SELECT COUNT(*) AS n FROM sqlite_master WHERE name LIKE 'trg_menu_change_%'`),
    6,
    'upgrade creates the change triggers',
  );
  assertEqualOrThrow(db_.getCurrentSchemaVersion() >= 132, true, 'schema version');
  assertEqualOrThrow(
    count('SELECT COUNT(*) AS n FROM products'),
    productsBefore,
    'no data is lost',
  );

  await stopServer();
  db_.closeDatabase();
  console.log('Integration tests passed');
  process.exit(0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
