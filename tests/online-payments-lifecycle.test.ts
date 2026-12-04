/**
 * Online payment lifecycle against a real database: pay-now checkout, verified webhook,
 * re-fetch, inbox acceptance recording the payment through the normal path, duplicate and
 * out-of-order events, amount mismatches, refund on reject, reporting, and Demo mode.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/online-payments-lifecycle.test.ts
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createHmac } = require('crypto');
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-online-payments-'));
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

const {
  seedOwnerUser,
  seedManagerUser,
  assertOrThrow,
  assertEqualOrThrow,
} = require('./helpers/test-setup');
const db_ = require('../main/db');
const { startServer, stopServer } = require('../main/server');
const { runAsChannel } = require('../main/services/change-context');
const channel = require('../main/services/channel-orders');
const lifecycle = require('../main/services/online-payments/lifecycle');
const paymentSettings = require('../main/services/online-payments/settings');
const { paymentMethodBreakdown } = require('../main/services/payment-method-breakdown');
const { activateDemoRuntime, deactivateDemoRuntime } = require('../main/demo/runtime');
const { getServerPort } = require('../main/server-state');

const db = () => db_.getDatabase();
const one = (sql: string, ...params: unknown[]): any =>
  db()
    .prepare(sql)
    .get(...params);
const run = (sql: string, ...params: unknown[]) =>
  db()
    .prepare(sql)
    .run(...params);
const SIMULATOR_SECRET = 'flocafe-simulator';

let sequence = 0;
const receive = (overrides: Record<string, unknown> = {}) =>
  runAsChannel('qr', 'QR ordering', () =>
    channel.receiveChannelOrder({
      gateway_order_id: `pay-${(sequence += 1)}`,
      source: 'qr',
      order_type: 'takeaway',
      items: [{ product_id: 'p1', quantity: 2 }],
      payment_intent: 'pay_now',
      ...overrides,
    }),
  );

const webhook = (reference: string, id: string, state: string) => {
  const rawBody = Buffer.from(JSON.stringify({ id, reference, state }));
  return {
    providerId: 'simulator',
    rawBody,
    headers: {
      'x-flo-simulator-signature': createHmac('sha256', SIMULATOR_SECRET)
        .update(rawBody)
        .digest('hex'),
    },
  };
};

const attempt = (channelOrderId: string) =>
  one('SELECT * FROM online_payment_attempts WHERE channel_order_id = ?', channelOrderId);
const paymentState = (channelOrderId: string) =>
  one('SELECT payment_state AS s FROM channel_orders WHERE id = ?', channelOrderId).s;
const auditCount = (action: string) =>
  one('SELECT COUNT(*) AS n FROM audit_log WHERE action = ?', action).n;

async function payNow() {
  const order = (await receive()).order;
  await lifecycle.createOnlineCheckout(order.id);
  return order.id as string;
}

async function pay(channelOrderId: string, eventId: string) {
  return lifecycle.processOnlinePaymentWebhook(
    webhook(`flo-${channelOrderId}`, eventId, 'succeeded'),
  );
}

async function main() {
  db_.initDatabase();
  await startServer();
  const base = `http://127.0.0.1:${getServerPort()}`;
  const call = async (method: string, url: string, token: string, body?: unknown) => {
    const response = await fetch(`${base}${url}`, {
      method,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: await response.json().catch(() => ({})) };
  };
  const owner = seedOwnerUser(db());
  const manager = seedManagerUser(db());
  db_.upsertSettings({
    country: 'US',
    currency: 'USD',
    timezone: 'America/New_York',
    business_name: 'Pay Cafe',
    service_model: 'qsr',
    onboarding_completed: 'true',
    online_payment_provider: 'simulator',
    online_payment_enabled: '1',
  });
  const past = '2026-01-01 00:00:00';
  run(
    `INSERT INTO categories (id, name, created_at, updated_at) VALUES ('c1', 'Coffee', ?, ?)`,
    past,
    past,
  );
  run(
    `INSERT INTO products (id, name, price, category_id, requires_kitchen, track_inventory,
                           stock_quantity, is_active, created_at, updated_at)
     VALUES ('p1', 'Latte', 4.5, 'c1', 1, 0, 0, 1, ?, ?)`,
    past,
    past,
  );

  // ── Checkout ──────────────────────────────────────────────────────────────
  const first = await payNow();
  assertEqualOrThrow(attempt(first).status, 'pending', 'checkout opens as pending');
  assertEqualOrThrow(attempt(first).amount_minor, '900', 'the POS quoted the total in minor units');
  assertEqualOrThrow(paymentState(first), 'pay_now_pending', 'the inbox entry awaits payment');
  const resumed = await lifecycle.createOnlineCheckout(first);
  assertEqualOrThrow(
    resumed.checkoutUrl,
    attempt(first).checkout_url,
    'a second request reuses the checkout',
  );
  assertEqualOrThrow(
    one('SELECT COUNT(*) AS n FROM online_payment_attempts WHERE channel_order_id = ?', first).n,
    1,
    'and opens no second attempt',
  );

  // ── Verified payment, duplicate, out-of-order ─────────────────────────────
  let outcome = await pay(first, 'evt-paid-1');
  assertEqualOrThrow(outcome.duplicate, false, 'the first event is new');
  assertEqualOrThrow(
    attempt(first).status,
    'succeeded',
    'the provider status was fetched and is paid',
  );
  assertEqualOrThrow(paymentState(first), 'paid', 'the inbox entry is flagged paid');
  outcome = await pay(first, 'evt-paid-1');
  assertEqualOrThrow(outcome.duplicate, true, 'a redelivered event is a duplicate');
  assertEqualOrThrow(auditCount('online_payment.verified'), 1, 'and is audited once');
  await lifecycle.processOnlinePaymentWebhook(
    webhook(`flo-${first}`, 'evt-late-pending', 'pending'),
  );
  assertEqualOrThrow(
    attempt(first).status,
    'succeeded',
    'a late pending event cannot undo a payment',
  );
  assertEqualOrThrow(
    one('SELECT COUNT(*) AS n FROM orders').n,
    0,
    'a paid but unaccepted order is not an order and cannot reach the kitchen',
  );
  let badSignature = '';
  try {
    await lifecycle.processOnlinePaymentWebhook({
      ...webhook(`flo-${first}`, 'evt-x', 'succeeded'),
      headers: {},
    });
  } catch (error: any) {
    badSignature = error.message;
  }
  assertEqualOrThrow(badSignature, 'invalid_signature', 'an unsigned webhook is refused');

  // ── Acceptance records the payment through the normal path ────────────────
  const result = await call('POST', `/api/channel-orders/${first}/accept`, manager.token, {});
  assertEqualOrThrow(result.status, 200, `accept: ${JSON.stringify(result.body)}`);
  const orderId = result.body.order.order_id;
  const bill = one('SELECT * FROM bills WHERE order_id = ?', orderId);
  assertEqualOrThrow(bill.payment_status, 'paid', 'the bill is settled');
  assertEqualOrThrow(
    one(
      'SELECT bill_id AS b FROM payment_transaction_refs WHERE transaction_id = ?',
      `flo-${first}`,
    )?.b,
    String(bill.id),
    'the provider reference is the deduped transaction id',
  );
  const line = JSON.parse(bill.payment_details)[0] ?? JSON.parse(bill.payment_details);
  assertEqualOrThrow(
    one('SELECT name FROM payment_methods WHERE id = ?', line.payment_method_id).name,
    'Online payment',
    'recorded with the managed online method',
  );
  assertEqualOrThrow(
    one(
      `SELECT actor_type AS t FROM audit_log WHERE action = 'bill.payment_recorded' AND entity_id = ?`,
      String(bill.id),
    )?.t,
    'channel',
    'attributed to the channel, not a person',
  );

  // ── Total changed between payment and acceptance ──────────────────────────
  const drifted = await payNow();
  await pay(drifted, 'evt-drift');
  run(
    `UPDATE online_payment_attempts SET amount_minor = '500' WHERE channel_order_id = ?`,
    drifted,
  );
  result.status = (
    await call('POST', `/api/channel-orders/${drifted}/accept`, manager.token, {})
  ).status;
  assertEqualOrThrow(result.status, 409, 'acceptance is refused when the total no longer matches');
  assertEqualOrThrow(attempt(drifted).status, 'needs_attention', 'and the payment is flagged');

  // ── Amount mismatch ───────────────────────────────────────────────────────
  const mismatch = await payNow();
  run(`UPDATE online_payment_attempts SET amount_minor = '1' WHERE channel_order_id = ?`, mismatch);
  await pay(mismatch, 'evt-mismatch');
  assertEqualOrThrow(
    attempt(mismatch).status,
    'needs_attention',
    'a paid amount that differs from the quote needs attention',
  );
  assertEqualOrThrow(paymentState(mismatch), 'needs_attention', 'the inbox shows it');
  assertOrThrow(auditCount('online_payment.mismatch') >= 2, 'and it is audited');

  // ── Reject after paid refunds through the provider ────────────────────────
  const rejected = await payNow();
  await pay(rejected, 'evt-reject');
  await channel.rejectChannelOrder(rejected, manager.userId, { reason: 'closed' });
  assertEqualOrThrow(attempt(rejected).status, 'refunded', 'rejecting a paid order refunds it');
  assertOrThrow(String(attempt(rejected).refund_reference).length > 0, 'with a refund reference');
  assertEqualOrThrow(auditCount('online_payment.refunded'), 1, 'and an audit entry');

  // ── Reconciliation sweep expires an abandoned checkout ────────────────────
  const abandoned = await payNow();
  run(
    `UPDATE online_payment_attempts SET expires_at = '2000-01-01 00:00:00' WHERE channel_order_id = ?`,
    abandoned,
  );
  await lifecycle.reconcileOnlinePayments();
  assertEqualOrThrow(
    attempt(abandoned).status,
    'expired',
    'an abandoned checkout expires without a charge',
  );

  // ── Reporting: its own non-cash method ────────────────────────────────────
  void owner;
  const methodId = lifecycleMethodFor(first);
  if (methodId !== null) {
    const rows = paymentMethodBreakdown(db(), {
      explicitWindow: ['2000-01-01 00:00:00', '2100-01-01 00:00:00'],
      paidOnly: true,
    });
    const online = rows.find((row: any) => row.method === 'Online payment');
    assertOrThrow(online && online.total === 9, 'online payments report as their own method');
    assertEqualOrThrow(
      one(
        `SELECT COUNT(*) AS n FROM payment_methods WHERE id = ? AND lower(trim(name)) = 'cash'`,
        methodId,
      ).n,
      0,
      'and never count as drawer cash',
    );
  }

  // ── Demo forces the simulator ─────────────────────────────────────────────
  run(`UPDATE settings SET value = 'stripe' WHERE key = 'online_payment_provider'`);
  activateDemoRuntime(userData);
  assertEqualOrThrow(
    paymentSettings.readOnlinePaymentSettings().providerId,
    'simulator',
    'Demo selects the simulator',
  );
  assertEqualOrThrow(
    JSON.stringify(paymentSettings.onlinePaymentProviders().map((provider: any) => provider.id)),
    '["simulator"]',
    'and offers nothing else',
  );
  let refused = 0;
  try {
    paymentSettings.updateOnlinePaymentSettings({ providerId: 'stripe' });
  } catch (error: any) {
    refused = error.statusCode;
  }
  assertEqualOrThrow(refused, 403, 'Demo refuses to configure a real provider');
  deactivateDemoRuntime();

  await stopServer();
  db_.closeDatabase();
  console.log('Online payment lifecycle tests passed');
  process.exit(0);
}

function lifecycleMethodFor(channelOrderId: string): number | null {
  const row = one(
    `SELECT b.payment_details AS d FROM channel_orders c JOIN bills b ON b.order_id = c.order_id WHERE c.id = ?`,
    channelOrderId,
  );
  if (!row?.d) return null;
  const lines = JSON.parse(row.d);
  return (Array.isArray(lines) ? lines : [lines])[0]?.payment_method_id ?? null;
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
