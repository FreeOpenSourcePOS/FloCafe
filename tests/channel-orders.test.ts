/**
 * The inbox for orders from outside the till: intake rules, acceptance through
 * the real order path, appending to an open table, automatic acceptance,
 * expiry, and the actors the audit log records.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/channel-orders.test.ts
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-channel-orders-'));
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
delete process.env.FLO_E2E_DB_PATH;

const jwt = require('jsonwebtoken');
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
const { getJWTSecret } = require('../main/routes/auth');
const { runAsChannel } = require('../main/services/change-context');
const channel = require('../main/services/channel-orders');
const { readAlertFeed } = require('../main/services/sounds');
const { activateDemoRuntime, deactivateDemoRuntime } = require('../main/demo/runtime');

let base = '';
const db = () => db_.getDatabase();
const one = (sql: string, ...params: unknown[]): any =>
  db()
    .prepare(sql)
    .get(...params);
const run = (sql: string, ...params: unknown[]) =>
  db()
    .prepare(sql)
    .run(...params);

async function call(method: string, url: string, token: string, body?: unknown) {
  const response = await fetch(`${base}${url}`, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  let parsed: any = text;
  try {
    parsed = JSON.parse(text);
  } catch {
    // not JSON
  }
  return { status: response.status, body: parsed };
}

function expectStatus(result: { status: number; body: unknown }, status: number, label: string) {
  assertEqualOrThrow(result.status, status, `${label}: ${JSON.stringify(result.body)}`);
}

let sequence = 0;
const submission = (overrides: Record<string, unknown> = {}) => ({
  gateway_order_id: `g-${(sequence += 1)}`,
  source: 'qr',
  order_type: 'dine_in',
  table_id: 't1',
  items: [{ product_id: 'p1', quantity: 2 }],
  ...overrides,
});

/** What the gateway connector does: receive as the channel. */
const receive = (input: unknown, source = 'qr') =>
  runAsChannel(source, 'QR ordering', () => channel.receiveChannelOrder(input));

async function refusal(work: () => Promise<unknown>): Promise<string> {
  try {
    await work();
  } catch (error: any) {
    return error.code ?? error.message;
  }
  return 'accepted';
}

async function main() {
  db_.initDatabase();
  await startServer();
  base = `http://127.0.0.1:${getServerPort()}`;
  const owner = seedOwnerUser(db());
  const manager = seedManagerUser(db());
  const chefId = 'chef-test-001';
  run(
    `INSERT INTO users (id, name, email, password, role, is_active, created_at, updated_at)
     VALUES (?, 'Chef', 'chef@test.local', 'x', 'chef', 1, ?, ?)`,
    chefId,
    now(),
    now(),
  );
  const chefToken = jwt.sign({ userId: chefId, role: 'chef' }, getJWTSecret(), { expiresIn: '1h' });
  db_.upsertSettings({
    country: 'US',
    currency: 'USD',
    timezone: 'America/New_York',
    business_name: 'Inbox Cafe',
    service_model: 'qsr',
    onboarding_completed: 'true',
  });
  const past = '2026-01-01 00:00:00';
  run(
    `INSERT INTO categories (id, name, created_at, updated_at) VALUES ('c1', 'Coffee', ?, ?)`,
    past,
    past,
  );
  for (const [id, name, price] of [
    ['p1', 'Latte', 4.5],
    ['p2', 'Muffin', 3],
    ['p3', 'Scarce', 5],
  ] as const) {
    run(
      `INSERT INTO products (id, name, price, category_id, requires_kitchen, track_inventory,
                             stock_quantity, is_active, created_at, updated_at)
       VALUES (?, ?, ?, 'c1', 1, ?, 0, 1, ?, ?)`,
      id,
      name,
      price,
      id === 'p3' ? 1 : 0,
      past,
      past,
    );
  }
  run(`INSERT INTO tables (id, number) VALUES ('t1', 'T1'), ('t2', 'T2'), ('t3', 'T3')`);

  // ── Schema and access ─────────────────────────────────────────────────────
  assertOrThrow(
    one(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'channel_orders'`),
    'a fresh database has the inbox table',
  );
  expectStatus(
    await call('GET', '/api/channel-orders/summary', chefToken),
    403,
    'a chef has no inbox',
  );
  let result = await call('GET', '/api/channel-orders/summary', manager.token);
  expectStatus(result, 200, 'managers and cashiers open the inbox');
  assertEqualOrThrow(result.body.simulate_available, false, 'a live store has no simulator');
  expectStatus(
    await call('POST', '/api/channel-orders/simulate', owner.token, {}),
    404,
    'live simulate',
  );

  // ── Intake rules ──────────────────────────────────────────────────────────
  const first = await receive(
    submission({ customer: { name: 'Sam', phone: '+12025550123' }, note: 'No sugar' }),
  );
  assertEqualOrThrow(first.duplicate, false, 'a new order');
  assertEqualOrThrow(first.order.status, 'pending_review', 'waits for review');
  assertEqualOrThrow(first.order.estimated_subtotal, 9, 'with an estimate');
  assertEqualOrThrow(first.order.display_number, 'Q-0001', 'and a short number');
  const again = await receive({ ...submission(), gateway_order_id: first.order.gateway_order_id });
  assertEqualOrThrow(again.duplicate, true, 'a resent order is recognised');
  assertEqualOrThrow(again.order.id, first.order.id, 'and is not made twice');
  const otherSource = await receive(
    {
      ...submission({ source: 'api:other' }),
      gateway_order_id: first.order.gateway_order_id,
    },
    'api:other',
  );
  assertEqualOrThrow(otherSource.duplicate, false, 'a different source owns its own id namespace');
  assertOrThrow(
    otherSource.order.id !== first.order.id,
    'a different source creates a distinct channel order',
  );
  assertEqualOrThrow(otherSource.order.source, 'api:other', 'other source is preserved');
  assertEqualOrThrow(count('SELECT COUNT(*) AS n FROM channel_orders'), 2, 'two distinct rows');
  run('DELETE FROM channel_orders WHERE id = ?', otherSource.order.id);
  for (const [input, code] of [
    [submission({ total: 1 }), 'unknown_field'],
    [submission({ order_type: 'drive_thru' }), 'invalid_order_type'],
    [submission({ table_id: null }), 'table_unavailable'],
    [submission({ order_type: 'takeaway' }), 'invalid_table'],
    [submission({ items: [] }), 'invalid_items'],
    [submission({ items: [{ product_id: 'p1', quantity: 0 }] }), 'invalid_items'],
    [submission({ items: [{ product_id: 'p1', quantity: 1, price: 0 }] }), 'invalid_items'],
    [submission({ items: [{ product_id: 'nope', quantity: 1 }] }), 'product_unavailable'],
    [submission({ source: 'Bad Source!' }), 'invalid_source'],
  ] as const) {
    assertEqualOrThrow(await refusal(() => receive(input)), code, `refused: ${code}`);
  }
  assertEqualOrThrow(
    one(`SELECT actor_type AS t FROM audit_log WHERE action = 'channel_order.received'`).t,
    'channel',
    'the audit log names the channel',
  );
  assertEqualOrThrow(
    one(`SELECT actor_type AS t FROM integration_events WHERE type = 'channel_order.received'`).t,
    'channel',
    'and so does the event',
  );
  assertOrThrow(
    !JSON.stringify(db().prepare('SELECT * FROM audit_log').all()).includes('+12025550123'),
    'a customer phone is never audited',
  );
  assertOrThrow(
    readAlertFeed(owner.userId, 0).alerts.some((alert: any) => alert.key === 'channel_order'),
    'staff hear the order arrive',
  );
  for (let index = 0; index < 3; index += 1) await receive(submission({ table_id: 't3' }));
  assertEqualOrThrow(
    await refusal(() => receive(submission({ table_id: 't3' }))),
    'table_busy',
    'a table may not flood the inbox',
  );

  // ── Pause ─────────────────────────────────────────────────────────────────
  expectStatus(
    await call('PUT', '/api/channel-orders/pause', manager.token, { paused: true }),
    200,
    'pause',
  );
  assertEqualOrThrow(
    await refusal(() => receive(submission({ table_id: 't1' }))),
    'ordering_paused',
    'a paused store takes no orders',
  );
  assertEqualOrThrow(
    (await call('GET', '/api/channel-orders/summary', manager.token)).body.paused,
    true,
    'summary',
  );
  await call('PUT', '/api/channel-orders/pause', manager.token, { paused: false });

  // ── Accepting ─────────────────────────────────────────────────────────────
  result = await call('GET', '/api/channel-orders?status=pending_review', manager.token);
  assertEqualOrThrow(result.body.orders.length, 4, 'the inbox lists what waits');
  result = await call('POST', `/api/channel-orders/${first.order.id}/accept`, manager.token, {});
  expectStatus(result, 200, 'accept');
  const accepted = result.body.order;
  assertEqualOrThrow(accepted.status, 'accepted', 'accepted');
  const order = one('SELECT * FROM orders WHERE id = ?', accepted.order_id);
  assertEqualOrThrow(order.table_id, 't1', 'for the table');
  assertEqualOrThrow(order.user_id, manager.userId, 'the accepting staff member took it');
  assertEqualOrThrow(order.special_instructions, 'Sam - No sugar', 'the name reaches the kitchen');
  assertEqualOrThrow(order.subtotal, 9, 'the POS priced it');
  assertEqualOrThrow(
    one(`SELECT status FROM tables WHERE id = 't1'`).status,
    'occupied',
    'the table is taken',
  );
  assertEqualOrThrow(
    count(
      'SELECT COUNT(*) AS n FROM order_items WHERE order_id = ? AND requires_kitchen = 1',
      order.id,
    ),
    1,
    'the kitchen sees it',
  );
  assertEqualOrThrow(
    one(
      `SELECT actor_type || ':' || actor_id AS a FROM audit_log WHERE action = 'channel_order.accepted'`,
    ).a,
    `staff:${manager.userId}`,
    'the accepting person is the audit actor',
  );
  assertEqualOrThrow(
    (await call('POST', `/api/channel-orders/${first.order.id}/accept`, manager.token, {})).body
      .code,
    'not_pending',
    'an order is accepted once',
  );

  // ── Adding to an open table ───────────────────────────────────────────────
  const more = (
    await receive(
      submission({
        customer: { name: 'Alex' },
        note: 'Extra napkins',
        items: [{ product_id: 'p2', quantity: 1 }],
      }),
    )
  ).order;
  const printerRoutes = require('../main/routes/printers');
  const printReleased = printerRoutes.autoPrintReleasedOrderKot;
  const tickets: number[][] = [];
  printerRoutes.autoPrintReleasedOrderKot = async (
    _db: unknown,
    _order: number,
    ids: Set<number>,
  ) => {
    tickets.push([...ids]);
    return true;
  };
  try {
    result = await call('POST', `/api/channel-orders/${more.id}/accept`, manager.token, {});
  } finally {
    printerRoutes.autoPrintReleasedOrderKot = printReleased;
  }
  const appendedId = one('SELECT MAX(id) AS id FROM order_items WHERE order_id = ?', order.id).id;
  assertEqualOrThrow(
    JSON.stringify(tickets),
    JSON.stringify([[appendedId]]),
    'only appended lines go to the kitchen printer',
  );
  assertEqualOrThrow(
    one('SELECT added_by FROM order_items WHERE id = ?', appendedId).added_by,
    manager.userId,
    'the accepting staff member is credited with the lines',
  );
  expectStatus(result, 200, 'accept a second order for the table');
  assertEqualOrThrow(result.body.order.order_id, order.id, 'it joins the open order');
  assertEqualOrThrow(
    one('SELECT special_instructions FROM orders WHERE id = ?', order.id).special_instructions,
    'Sam - No sugar\nAlex - Extra napkins',
    'appending preserves and merges existing special_instructions',
  );
  assertEqualOrThrow(
    count('SELECT COUNT(*) AS n FROM order_items WHERE order_id = ?', order.id),
    2,
    'with its lines',
  );
  assertEqualOrThrow(count('SELECT COUNT(*) AS n FROM orders'), 1, 'and makes no new order');
  const dupNote = (
    await receive(
      submission({
        customer: { name: 'Alex' },
        note: 'Extra napkins',
        items: [{ product_id: 'p2', quantity: 1 }],
      }),
    )
  ).order;
  result = await call('POST', `/api/channel-orders/${dupNote.id}/accept`, manager.token, {});
  expectStatus(result, 200, 'appending duplicate note succeeds');
  assertEqualOrThrow(
    one('SELECT special_instructions FROM orders WHERE id = ?', order.id).special_instructions,
    'Sam - No sugar\nAlex - Extra napkins',
    'duplicate incoming note is not appended twice',
  );
  const shorterNote = (
    await receive(
      submission({
        customer: { name: 'Sam' },
        note: null,
        items: [{ product_id: 'p2', quantity: 1 }],
      }),
    )
  ).order;
  result = await call('POST', `/api/channel-orders/${shorterNote.id}/accept`, manager.token, {});
  expectStatus(result, 200, 'appending shorter substring note succeeds');
  assertEqualOrThrow(
    one('SELECT special_instructions FROM orders WHERE id = ?', order.id).special_instructions,
    'Sam - No sugar\nAlex - Extra napkins\nSam',
    'shorter substring note is not treated as duplicate',
  );
  run(
    `INSERT INTO bills (bill_number, order_id, subtotal, total, paid_amount, balance, payment_status,
                        created_at, updated_at)
     VALUES ('B-1', ?, 12, 12, 12, 0, 'paid', ?, ?)`,
    order.id,
    now(),
    now(),
  );
  const afterPayment = (await receive(submission())).order;
  result = await call('POST', `/api/channel-orders/${afterPayment.id}/accept`, manager.token, {});
  assertEqualOrThrow(result.status, 409, 'a paid active order is never appended to');
  assertEqualOrThrow(result.body.code, 'table_occupied', 'table stays occupied until completed');
  assertEqualOrThrow(
    count('SELECT COUNT(*) AS n FROM order_items WHERE order_id = ?', order.id),
    4,
    'paid order items stay untouched',
  );
  run(`UPDATE orders SET status = 'completed' WHERE id = ?`, order.id);
  result = await call('POST', `/api/channel-orders/${afterPayment.id}/accept`, manager.token, {});
  expectStatus(result, 200, 'accept after previous order completes');
  assertOrThrow(result.body.order.order_id !== order.id, 'a paid order is never added to');
  assertEqualOrThrow(count('SELECT COUNT(*) AS n FROM orders'), 2, 'a new order is made');

  // An unpaid order with a split check is never selected for appending.
  const splitOrderId = result.body.order.order_id;
  run(
    `INSERT INTO bills (bill_number, order_id, subtotal, total, paid_amount, balance, payment_status,
                        split_group_id, created_at, updated_at)
     VALUES ('B-SPLIT-1', ?, 9, 9, 0, 9, 'unpaid', 'sg-1', ?, ?)`,
    splitOrderId,
    now(),
    now(),
  );
  const afterSplit = (await receive(submission())).order;
  result = await call('POST', `/api/channel-orders/${afterSplit.id}/accept`, manager.token, {});
  assertEqualOrThrow(result.status, 409, 'a split-check active order is not appended to');
  assertEqualOrThrow(
    result.body.code,
    'table_occupied',
    'openOrderOnTable skips split checks instead of failing with order_refused',
  );
  run(`UPDATE orders SET status = 'completed' WHERE id = ?`, splitOrderId);
  result = await call('POST', `/api/channel-orders/${afterSplit.id}/accept`, manager.token, {});
  expectStatus(result, 200, 'accept creates a new order once the split-check order completes');
  assertOrThrow(result.body.order.order_id !== splitOrderId, 'new order id after split check');

  // ── Editing, refusing, rejecting ──────────────────────────────────────────
  const edit = (
    await receive(
      submission({
        table_id: 't2',
        items: [
          { product_id: 'p1', quantity: 3 },
          { product_id: 'p2', quantity: 2 },
        ],
      }),
    )
  ).order;
  result = await call('POST', `/api/channel-orders/${edit.id}/accept`, manager.token, {
    edits: [
      { index: 0, remove: true },
      { index: 1, quantity: 1 },
      { index: 7, quantity: 1 },
    ],
  });
  assertEqualOrThrow(result.body.code, 'invalid_edit', 'edits name real lines');
  result = await call('POST', `/api/channel-orders/${edit.id}/accept`, manager.token, {
    edits: [
      { index: 0, remove: true },
      { index: 1, remove: true },
    ],
  });
  assertEqualOrThrow(result.body.code, 'invalid_edit', 'an order keeps a line');
  result = await call('POST', `/api/channel-orders/${edit.id}/accept`, manager.token, {
    edits: [null],
  });
  expectStatus(result, 400, 'null edit entry returns 400');
  assertEqualOrThrow(result.body.code, 'invalid_edit', 'null edit entry is rejected cleanly');
  for (const malformed of [['bad'], [[]]]) {
    const badEdit = await call('POST', `/api/channel-orders/${edit.id}/accept`, manager.token, {
      edits: malformed,
    });
    expectStatus(badEdit, 400, 'non-object edit entry returns 400');
    assertEqualOrThrow(badEdit.body.code, 'invalid_edit', 'non-object edit entry code');
  }
  assertEqualOrThrow(edit.estimated_subtotal, 19.5, 'initial estimate reflects pre-edit items');
  result = await call('POST', `/api/channel-orders/${edit.id}/accept`, manager.token, {
    edits: [
      { index: 0, remove: true },
      { index: 1, quantity: 1 },
    ],
  });
  expectStatus(result, 200, 'edit then accept');
  assertEqualOrThrow(result.body.order.edited, true, 'marked edited');
  assertEqualOrThrow(
    result.body.order.estimated_subtotal,
    3,
    'accepted edited order updates estimated_subtotal',
  );
  assertEqualOrThrow(
    one('SELECT estimated_subtotal FROM channel_orders WHERE id = ?', edit.id).estimated_subtotal,
    3,
    'persisted estimated_subtotal reflects edited items',
  );
  assertEqualOrThrow(
    one(
      'SELECT COUNT(*) AS n, SUM(quantity) AS q FROM order_items WHERE order_id = ?',
      result.body.order.order_id,
    ).q,
    1,
    'the order holds the edited lines',
  );
  assertEqualOrThrow(
    count(`SELECT COUNT(*) AS n FROM audit_log WHERE action = 'channel_order.edited'`),
    1,
    'the edit is audited',
  );

  const scarce = (
    await receive(submission({ table_id: 't2', items: [{ product_id: 'p3', quantity: 5 }] }))
  ).order;
  result = await call('POST', `/api/channel-orders/${scarce.id}/accept`, manager.token, {});
  assertEqualOrThrow(
    result.status >= 400 && result.status < 500,
    true,
    `stock refusal: ${JSON.stringify(result.body)}`,
  );
  assertEqualOrThrow(
    one('SELECT status FROM channel_orders WHERE id = ?', scarce.id).status,
    'pending_review',
    'stays for staff',
  );
  assertEqualOrThrow(
    count('SELECT COUNT(*) AS n FROM orders WHERE external_order_id = ?', scarce.display_number),
    0,
    'no order is made',
  );
  result = await call('POST', `/api/channel-orders/${scarce.id}/reject`, manager.token, {
    reason: 'because',
  });
  assertEqualOrThrow(result.body.code, 'invalid_reason', 'a listed reason is needed');
  result = await call('POST', `/api/channel-orders/${scarce.id}/reject`, manager.token, {
    reason: 'out_of_stock',
    note: 'Sold out',
  });
  expectStatus(result, 200, 'reject');
  assertEqualOrThrow(result.body.order.reason, 'out_of_stock', 'with the reason');
  assertEqualOrThrow(
    (
      await call('POST', `/api/channel-orders/${scarce.id}/reject`, manager.token, {
        reason: 'closed',
      })
    ).body.code,
    'not_pending',
    'a decision is final',
  );

  // ── Expiry and privacy ────────────────────────────────────────────────────
  const stale = (
    await receive(submission({ table_id: 't1', customer: { name: 'Pat', phone: '+12025550177' } }))
  ).order;
  run(`UPDATE channel_orders SET expires_at = ? WHERE id = ?`, past, stale.id);
  result = await call('POST', `/api/channel-orders/${stale.id}/accept`, manager.token, {});
  assertEqualOrThrow(result.body.code, 'expired', 'an expired order cannot be accepted');
  assertEqualOrThrow(
    one('SELECT status FROM channel_orders WHERE id = ?', stale.id).status,
    'expired',
    'and is marked',
  );
  const waiting = (await receive(submission({ table_id: 't2' }))).order;
  run(`UPDATE channel_orders SET expires_at = ? WHERE id = ?`, past, waiting.id);
  assertEqualOrThrow(
    channel.sweepChannelOrders() >= 1,
    true,
    'the sweep expires unattended orders',
  );
  assertEqualOrThrow(
    one('SELECT status FROM channel_orders WHERE id = ?', waiting.id).status,
    'expired',
    'expired',
  );
  assertOrThrow(
    one(`SELECT COUNT(*) AS n FROM integration_events WHERE type = 'channel_order.expired'`).n >= 2,
    'expiry raises an event',
  );
  run(`UPDATE channel_orders SET decided_at = ? WHERE id = ?`, '2026-01-01 00:00:00', stale.id);
  channel.sweepChannelOrders();
  const scrubbed = one(
    'SELECT customer_name AS n, customer_phone AS p FROM channel_orders WHERE id = ?',
    stale.id,
  );
  assertEqualOrThrow(`${scrubbed.n}${scrubbed.p}`, 'nullnull', 'old contact details are erased');
  assertEqualOrThrow(
    one('SELECT customer_name AS n FROM channel_orders WHERE id = ?', first.order.id).n,
    'Sam',
    'recent ones are kept',
  );

  // ── Automatic acceptance ──────────────────────────────────────────────────
  result = await call('PUT', '/api/channel-orders/settings', manager.token, {
    acceptance_mode: 'auto',
    auto_accept_types: ['takeaway'],
    expiry_minutes: 30,
  });
  expectStatus(result, 200, 'settings');
  for (const bad of [
    { acceptance_mode: 'maybe' },
    { expiry_minutes: 0 },
    { auto_accept_types: ['x'] },
    { paused: 'yes' },
  ]) {
    assertEqualOrThrow(
      (await call('PUT', '/api/channel-orders/settings', manager.token, bad)).status,
      400,
      'bad settings',
    );
  }
  const auto = (
    await receive(
      submission({
        order_type: 'takeaway',
        table_id: null,
        customer: { name: 'Lee', phone: null },
      }),
    )
  ).order;
  assertEqualOrThrow(auto.status, 'accepted', 'a takeaway order is accepted without staff');
  assertEqualOrThrow(
    one('SELECT user_id FROM orders WHERE id = ?', auto.order_id).user_id,
    null,
    'no staff member owns it',
  );
  assertEqualOrThrow(
    one('SELECT COUNT(added_by) AS n FROM order_items WHERE order_id = ?', auto.order_id).n,
    0,
    'no staff member is credited with its lines',
  );
  assertEqualOrThrow(
    one(
      `SELECT actor_type || ':' || actor_id AS a FROM audit_log WHERE action = 'channel_order.accepted' ORDER BY id DESC LIMIT 1`,
    ).a,
    'channel:qr',
    'the channel is the audit actor',
  );
  assertEqualOrThrow(
    one(
      `SELECT actor_type AS a FROM audit_log WHERE action = 'order.created' AND order_ref = ?`,
      String(auto.order_id),
    ).a,
    'channel',
    'the order itself is credited to the channel',
  );
  const audit = await call('GET', '/api/audit?limit=100', owner.token);
  assertOrThrow(
    audit.body.entries.some(
      (entry: any) => entry.actor.type === 'channel' && entry.actor.id === 'qr',
    ),
    'the audit screen shows the channel',
  );
  const dine = (await receive(submission({ table_id: 't2' }))).order;
  assertEqualOrThrow(dine.status, 'pending_review', 'a dine-in order still waits');
  const unlucky = (
    await receive(
      submission({
        order_type: 'takeaway',
        table_id: null,
        items: [{ product_id: 'p3', quantity: 9 }],
      }),
    )
  ).order;
  assertEqualOrThrow(
    unlucky.status,
    'pending_review',
    'an automatic order that fails waits for staff',
  );
  assertOrThrow(
    typeof unlucky.last_error === 'string' && unlucky.last_error.length > 0,
    'failed auto-accept exposes last_error on the API model',
  );
  const fetchedUnlucky = await call('GET', `/api/channel-orders/${unlucky.id}`, manager.token);
  expectStatus(fetchedUnlucky, 200, 'fetch failed auto-accept order');
  assertEqualOrThrow(
    fetchedUnlucky.body.order.last_error,
    unlucky.last_error,
    'GET /api/channel-orders/:id returns last_error',
  );
  assertOrThrow(
    String(one('SELECT last_error AS e FROM channel_orders WHERE id = ?', unlucky.id).e).length > 0,
    'with the reason',
  );

  assertEqualOrThrow(
    await refusal(() =>
      receive(
        submission({
          items: [{ product_id: 'p1', quantity: 1, addons: [{ id: 'missing-addon' }] }],
        }),
      ),
    ),
    'addon_unavailable',
    'unknown add-ons are refused at intake',
  );
  await call('PUT', '/api/channel-orders/settings', owner.token, {
    acceptance_mode: 'cashier',
    auto_accept_types: [],
  });
  run(
    `INSERT INTO addon_groups (id, name, is_active, allow_multiple_quantities, max_selection, created_at, updated_at)
     VALUES ('ag-unlinked', 'Unlinked', 1, 1, 5, ?, ?)`,
    now(),
    now(),
  );
  run(
    `INSERT INTO addons (id, addon_group_id, name, price, is_active, created_at, updated_at) VALUES ('ad-unlinked', 'ag-unlinked', 'Sprinkles', 0.5, 1, ?, ?)`,
    now(),
    now(),
  );
  assertEqualOrThrow(
    await refusal(() =>
      receive(
        submission({ items: [{ product_id: 'p1', quantity: 1, addons: [{ id: 'ad-unlinked' }] }] }),
      ),
    ),
    'addon_unavailable',
    'unlinked add-ons are refused at intake',
  );
  run(`INSERT INTO addon_group_product (addon_group_id, product_id) VALUES ('ag-unlinked', 'p1')`);
  run(`UPDATE addons SET is_active = 0 WHERE id = 'ad-unlinked'`);
  assertEqualOrThrow(
    await refusal(() =>
      receive(
        submission({ items: [{ product_id: 'p1', quantity: 1, addons: [{ id: 'ad-unlinked' }] }] }),
      ),
    ),
    'addon_unavailable',
    'inactive add-ons are refused at intake',
  );
  run(`UPDATE addons SET is_active = 1 WHERE id = 'ad-unlinked'`);
  const withAddon = (
    await receive(
      submission({
        order_type: 'takeaway',
        table_id: null,
        items: [{ product_id: 'p1', quantity: 1, addons: [{ id: 'ad-unlinked', quantity: 2 }] }],
      }),
    )
  ).order;
  assertEqualOrThrow(withAddon.estimated_subtotal, 5.5, 'valid linked add-on is priced');
  assertEqualOrThrow(
    JSON.stringify(withAddon.items[0].addons),
    JSON.stringify([{ id: 'ad-unlinked', name: 'Sprinkles', quantity: 2 }]),
    'inbox lines enrich selected add-ons with catalog names and quantities',
  );
  result = await call('POST', `/api/channel-orders/${withAddon.id}/accept`, manager.token, {});
  expectStatus(result, 200, 'valid linked add-on accepts cleanly');
  run(`DELETE FROM addon_group_product WHERE addon_group_id = 'ag-unlinked'`);
  run(`DELETE FROM addons WHERE id = 'ad-unlinked'`);
  run(`DELETE FROM addon_groups WHERE id = 'ag-unlinked'`);
  const withMissingAddon = await call('GET', `/api/channel-orders/${withAddon.id}`, manager.token);
  expectStatus(withMissingAddon, 200, 'order with deleted catalog add-on still loads');
  assertEqualOrThrow(
    JSON.stringify(withMissingAddon.body.order.items[0].addons),
    JSON.stringify([{ id: 'ad-unlinked', name: 'ad-unlinked', quantity: 2 }]),
    'deleted catalog add-ons fall back to addon.id',
  );

  run(
    `INSERT INTO addon_groups (id, name, is_active, is_required, min_selection, max_selection, allow_multiple_quantities, created_at, updated_at)
     VALUES ('ag-rules', 'Milk Choice', 1, 1, 1, 2, 0, ?, ?)`,
    now(),
    now(),
  );
  run(
    `INSERT INTO addons (id, addon_group_id, name, price, is_active, created_at, updated_at)
     VALUES ('ad-oat', 'ag-rules', 'Oat', 0.5, 1, ?, ?),
            ('ad-soy', 'ag-rules', 'Soy', 0.5, 1, ?, ?),
            ('ad-almond', 'ag-rules', 'Almond', 0.5, 1, ?, ?)`,
    now(),
    now(),
    now(),
    now(),
    now(),
    now(),
  );
  run(`INSERT INTO addon_group_product (addon_group_id, product_id) VALUES ('ag-rules', 'p1')`);
  assertEqualOrThrow(
    await refusal(() =>
      receive(
        submission({
          order_type: 'takeaway',
          table_id: null,
          items: [{ product_id: 'p1', quantity: 1, addons: [] }],
        }),
      ),
    ),
    'invalid_items',
    'required add-on group rejects empty addons at intake',
  );
  assertEqualOrThrow(
    await refusal(() =>
      receive(
        submission({
          order_type: 'takeaway',
          table_id: null,
          items: [{ product_id: 'p1', quantity: 1 }],
        }),
      ),
    ),
    'invalid_items',
    'required add-on group rejects omitted addons at intake',
  );
  assertEqualOrThrow(
    await refusal(() =>
      receive(
        submission({
          order_type: 'takeaway',
          table_id: null,
          items: [
            {
              product_id: 'p1',
              quantity: 1,
              addons: [{ id: 'ad-oat' }, { id: 'ad-soy' }, { id: 'ad-almond' }],
            },
          ],
        }),
      ),
    ),
    'invalid_items',
    'summed group selections exceeding max_selection are rejected at intake',
  );
  assertEqualOrThrow(
    await refusal(() =>
      receive(
        submission({
          order_type: 'takeaway',
          table_id: null,
          items: [
            {
              product_id: 'p1',
              quantity: 1,
              addons: [
                { id: 'ad-oat', quantity: 1 },
                { id: 'ad-oat', quantity: 1 },
              ],
            },
          ],
        }),
      ),
    ),
    'invalid_items',
    'duplicate add-on ids violating allow_multiple_quantities are rejected at intake',
  );
  const validRulesOrder = (
    await receive(
      submission({
        order_type: 'takeaway',
        table_id: null,
        items: [
          {
            product_id: 'p1',
            quantity: 1,
            addons: [
              { id: 'ad-oat', quantity: 1 },
              { id: 'ad-soy', quantity: 1 },
            ],
          },
        ],
      }),
    )
  ).order;
  result = await call(
    'POST',
    `/api/channel-orders/${validRulesOrder.id}/accept`,
    manager.token,
    {},
  );
  expectStatus(result, 200, 'valid multi-addon group selection accepts cleanly');
  run(`DELETE FROM addon_group_product WHERE addon_group_id = 'ag-rules'`);
  run(`DELETE FROM addons WHERE addon_group_id = 'ag-rules'`);
  run(`DELETE FROM addon_groups WHERE id = 'ag-rules'`);

  const longOrderNote = 'N'.repeat(260);
  const longItemNote = 'I'.repeat(140);
  const longTakeaway = (
    await receive(
      submission({
        order_type: 'takeaway',
        table_id: null,
        customer: { name: 'Sam' },
        note: longOrderNote,
        items: [{ product_id: 'p1', quantity: 1, special_instructions: longItemNote }],
      }),
    )
  ).order;
  result = await call('POST', `/api/channel-orders/${longTakeaway.id}/accept`, manager.token, {});
  expectStatus(result, 200, 'accept clamps long order and item notes for new order');
  assertEqualOrThrow(
    one('SELECT special_instructions FROM orders WHERE id = ?', result.body.order.order_id)
      .special_instructions,
    `Sam - ${longOrderNote}`.slice(0, 200),
    'new order note clamped to max_order_notes_length',
  );
  assertEqualOrThrow(
    one(
      'SELECT special_instructions FROM order_items WHERE order_id = ?',
      result.body.order.order_id,
    ).special_instructions,
    longItemNote.slice(0, 100),
    'new order item note clamped to max_item_notes_length',
  );

  run(`UPDATE orders SET status = 'completed' WHERE table_id = 't2'`);
  const blankTableOrder = await call('POST', '/api/orders', manager.token, {
    type: 'dine_in',
    table_id: 't2',
    items: [{ product_id: 'p1', quantity: 1 }],
  });
  expectStatus(blankTableOrder, 201, 'open dine-in order without note');
  const blankOrderId = blankTableOrder.body.order.id;
  const longAppend = (
    await receive(
      submission({
        order_type: 'dine_in',
        table_id: 't2',
        customer: { name: 'Alex' },
        note: longOrderNote,
        items: [{ product_id: 'p2', quantity: 1, special_instructions: longItemNote }],
      }),
    )
  ).order;
  result = await call('POST', `/api/channel-orders/${longAppend.id}/accept`, manager.token, {});
  expectStatus(result, 200, 'accept clamps long note on blank open order');
  assertEqualOrThrow(result.body.order.order_id, blankOrderId, 'appended to open dine-in order');
  assertEqualOrThrow(
    one('SELECT special_instructions FROM orders WHERE id = ?', blankOrderId).special_instructions,
    `Alex - ${longOrderNote}`.slice(0, 200),
    'appended order note clamped to max_order_notes_length',
  );
  assertEqualOrThrow(
    one(
      'SELECT special_instructions FROM order_items WHERE order_id = ? ORDER BY id DESC LIMIT 1',
      blankOrderId,
    ).special_instructions,
    longItemNote.slice(0, 100),
    'appended item note clamped to max_item_notes_length',
  );

  // ── Settings read permission matrix ───────────────────────────────────────
  const settingsOnlyId = 'settings-only-001';
  const settingsManageOnlyId = 'settings-manage-only-001';
  const noAccessId = 'no-settings-access-001';
  const inboxOnlyId = 'inbox-only-001';
  for (const [id, role] of [
    [settingsOnlyId, 'manager'],
    [settingsManageOnlyId, 'manager'],
    [noAccessId, 'chef'],
    [inboxOnlyId, 'cashier'],
  ] as const) {
    run(
      `INSERT INTO users (id, name, email, password, role, is_active, created_at, updated_at)
       VALUES (?, ?, ?, 'x', ?, 1, ?, ?)`,
      id,
      id,
      `${id}@test.local`,
      role,
      now(),
      now(),
    );
  }
  run(
    `INSERT INTO user_permission_overrides (user_id, permission_id, effect, updated_by, updated_at)
     VALUES (?, 'channel-orders.manage', 'deny', ?, ?),
            (?, 'channel-orders.manage', 'deny', ?, ?),
            (?, 'settings.view', 'deny', ?, ?),
            (?, 'channel-orders.manage', 'deny', ?, ?),
            (?, 'settings.view', 'deny', ?, ?),
            (?, 'settings.manage', 'deny', ?, ?),
            (?, 'settings.view', 'deny', ?, ?),
            (?, 'settings.manage', 'deny', ?, ?)`,
    settingsOnlyId,
    owner.userId,
    now(),
    settingsManageOnlyId,
    owner.userId,
    now(),
    settingsManageOnlyId,
    owner.userId,
    now(),
    noAccessId,
    owner.userId,
    now(),
    noAccessId,
    owner.userId,
    now(),
    noAccessId,
    owner.userId,
    now(),
    inboxOnlyId,
    owner.userId,
    now(),
    inboxOnlyId,
    owner.userId,
    now(),
  );
  const settingsOnlyToken = jwt.sign({ userId: settingsOnlyId, role: 'manager' }, getJWTSecret(), {
    expiresIn: '1h',
  });
  const settingsManageOnlyToken = jwt.sign(
    { userId: settingsManageOnlyId, role: 'manager' },
    getJWTSecret(),
    { expiresIn: '1h' },
  );
  const noAccessToken = jwt.sign({ userId: noAccessId, role: 'chef' }, getJWTSecret(), {
    expiresIn: '1h',
  });
  const inboxOnlyToken = jwt.sign({ userId: inboxOnlyId, role: 'cashier' }, getJWTSecret(), {
    expiresIn: '1h',
  });
  expectStatus(
    await call('GET', '/api/channel-orders/settings', settingsOnlyToken),
    200,
    'manager with settings.manage and denied channel-orders.manage can read settings',
  );
  expectStatus(
    await call('GET', '/api/channel-orders/settings', settingsManageOnlyToken),
    200,
    'manager with settings.manage and denied settings.view can read channel order settings',
  );
  expectStatus(
    await call('GET', '/api/gateway/status', settingsManageOnlyToken),
    200,
    'manager with settings.manage and denied settings.view can read gateway status',
  );
  const manageOnlyQr = await call('GET', '/api/table-qr', settingsManageOnlyToken);
  expectStatus(
    manageOnlyQr,
    200,
    'manager with settings.manage and denied settings.view can read table QR overview',
  );
  assertOrThrow(
    Array.isArray(manageOnlyQr.body.codes) &&
      manageOnlyQr.body.codes.length > 0 &&
      manageOnlyQr.body.codes.every(
        (code: any) => typeof code.token === 'string' && code.token.length > 0,
      ),
    'manager with settings.manage and denied settings.view receives unredacted QR tokens',
  );
  expectStatus(
    await call('PUT', '/api/channel-orders/settings', settingsOnlyToken, { expiry_minutes: 20 }),
    200,
    'manager with settings.manage can still update settings',
  );
  expectStatus(
    await call('GET', '/api/channel-orders', settingsOnlyToken),
    403,
    'settings-only manager still cannot open inbox orders',
  );
  expectStatus(
    await call('GET', '/api/channel-orders/settings', inboxOnlyToken),
    200,
    'cashier with only channel-orders.manage can read settings',
  );
  expectStatus(
    await call('GET', '/api/gateway/status', inboxOnlyToken),
    403,
    'cashier without settings.view or settings.manage cannot read gateway status',
  );
  expectStatus(
    await call('GET', '/api/table-qr', inboxOnlyToken),
    403,
    'cashier without settings.view or settings.manage cannot read table QR overview',
  );
  expectStatus(
    await call('PUT', '/api/channel-orders/settings', inboxOnlyToken, { expiry_minutes: 20 }),
    403,
    'cashier without settings.manage cannot update settings',
  );
  expectStatus(
    await call('GET', '/api/channel-orders/settings', noAccessToken),
    403,
    'user without channel-orders.manage, settings.view, or settings.manage is refused',
  );
  expectStatus(
    await call('GET', '/api/gateway/status', noAccessToken),
    403,
    'user without settings.view or settings.manage cannot read gateway status',
  );
  expectStatus(
    await call('GET', '/api/table-qr', noAccessToken),
    403,
    'user without settings.view or settings.manage cannot read table QR overview',
  );

  // ── Simulation in Demo mode ───────────────────────────────────────────────
  activateDemoRuntime(userData);
  assertEqualOrThrow(
    (await call('GET', '/api/channel-orders/summary', owner.token)).body.simulate_available,
    true,
    'demo can simulate',
  );
  result = await call('POST', '/api/channel-orders/simulate', owner.token, {
    order_type: 'takeaway',
  });
  expectStatus(result, 201, 'simulate');
  assertEqualOrThrow(result.body.order.source, 'simulator', 'a simulated order says so');
  deactivateDemoRuntime();

  // ── Upgrade ───────────────────────────────────────────────────────────────
  const productsBefore = count('SELECT COUNT(*) AS n FROM products');
  db().exec('DROP TABLE channel_orders');
  db().pragma('user_version = 132');
  db_.closeDatabase();
  db_.initDatabase();
  assertOrThrow(
    one(`SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'channel_orders'`),
    'an upgraded database gains the inbox',
  );
  assertEqualOrThrow(
    count('SELECT COUNT(*) AS n FROM products'),
    productsBefore,
    'and loses nothing',
  );

  await stopServer();
  db_.closeDatabase();
  console.log('Channel order tests passed');
  process.exit(0);
}

function count(sql: string, ...params: unknown[]): number {
  return one(sql, ...params).n;
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
