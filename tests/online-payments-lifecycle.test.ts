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
const electronApp = { isPackaged: false, getPath: () => userData, getVersion: () => 'test' };
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron')
    return {
      app: electronApp,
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
  const ordersBefore = one('SELECT COUNT(*) AS n FROM orders').n;
  result.status = (
    await call('POST', `/api/channel-orders/${drifted}/accept`, manager.token, {})
  ).status;
  assertEqualOrThrow(result.status, 409, 'acceptance is refused when the total no longer matches');
  assertEqualOrThrow(
    one('SELECT COUNT(*) AS n FROM orders').n,
    ordersBefore,
    'before any POS order is created',
  );
  assertEqualOrThrow(attempt(drifted).status, 'succeeded', 'the paid money is left refundable');
  await channel.rejectChannelOrder(drifted, manager.userId, { reason: 'closed' });
  assertEqualOrThrow(attempt(drifted).status, 'refunded', 'so rejecting refunds the customer');

  // A bill that differs only after the order exists still completes the accept, with the money flagged.
  const late = await payNow();
  await pay(late, 'evt-late-drift');
  db().exec(
    'CREATE TRIGGER drift_bill AFTER INSERT ON bills BEGIN UPDATE bills SET total = total + 1 WHERE id = NEW.id; END',
  );
  const lateAccept = await call('POST', `/api/channel-orders/${late}/accept`, manager.token, {});
  db().exec('DROP TRIGGER drift_bill');
  assertEqualOrThrow(
    lateAccept.status,
    200,
    `accept completes: ${JSON.stringify(lateAccept.body)}`,
  );
  assertOrThrow(
    one('SELECT order_id AS o FROM channel_orders WHERE id = ?', late).o !== null,
    'the inbox entry is linked to the POS order it created',
  );
  assertEqualOrThrow(attempt(late).status, 'needs_attention', 'the payment is flagged');
  assertEqualOrThrow(attempt(late).last_error, 'accepted_total_mismatch', 'with its reason');
  assertEqualOrThrow(paymentState(late), 'needs_attention', 'and staff see it');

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
  assertEqualOrThrow(auditCount('online_payment.refunded'), 2, 'and an audit entry');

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

  // ── One reconciliation pass at a time, fair across a busy store ────────────
  const sim = require('../main/services/online-payments/providers').paymentProvider('simulator');
  const realFetch = sim.fetchStatus.bind(sim);
  const polled: string[] = [];
  sim.fetchStatus = async (reference: string) => {
    polled.push(reference);
    return realFetch(reference);
  };
  const lone = await payNow();
  polled.length = 0;
  const [firstPass, secondPass] = [
    lifecycle.reconcileOnlinePayments(),
    lifecycle.reconcileOnlinePayments(),
  ];
  assertOrThrow(firstPass === secondPass, 'overlapping triggers share one pass');
  await firstPass;
  assertEqualOrThrow(
    polled.filter((reference) => reference === `flo-${lone}`).length,
    1,
    'an open reference is fetched once, not once per trigger',
  );
  for (let index = 0; index < 150; index += 1) {
    run(
      `INSERT INTO online_payment_attempts (id, channel_order_id, provider_id, provider_reference,
         amount_minor, currency, status, expires_at, created_at, updated_at)
       VALUES (?, ?, 'simulator', ?, '900', 'USD', 'pending', '2100-01-01 00:00:00',
         '2020-01-01 00:00:00', '2020-01-01 00:00:00')`,
      `bulk-${index}`,
      lone,
      `bulk-${index}`,
    );
  }
  run(`UPDATE online_payment_attempts SET last_checked_at = NULL`);
  polled.length = 0;
  for (let pass = 0; pass < 5 && !polled.includes(`flo-${lone}`); pass += 1) {
    await lifecycle.reconcileOnlinePayments();
  }
  assertOrThrow(
    polled.includes(`flo-${lone}`),
    'a newer open checkout is polled even behind more than a hundred older ones',
  );
  run(`DELETE FROM online_payment_attempts WHERE id LIKE 'bulk-%'`);
  sim.fetchStatus = realFetch;

  // ── Closing a hosted checkout clears the order's pending payment state ────
  const closing = await payNow();
  assertEqualOrThrow(paymentState(closing), 'pay_now_pending', 'a checkout awaits payment');
  await channel.rejectChannelOrder(closing, manager.userId, { reason: 'closed' });
  assertEqualOrThrow(attempt(closing).status, 'expired', 'rejecting closes the checkout');
  assertEqualOrThrow(paymentState(closing), 'pay_later', 'and the order no longer awaits payment');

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

  // ── Auto-accept paid orders ───────────────────────────────────────────────
  const holding = await payNow();
  await pay(holding, 'evt-hold');
  assertEqualOrThrow(
    one('SELECT status FROM channel_orders WHERE id = ?', holding).status,
    'pending_review',
    'a paid order waits for the cashier by default',
  );
  paymentSettings.updateOnlinePaymentSettings({
    providerId: 'simulator',
    allowPayNow: true,
    autoAcceptPaid: true,
  });
  const automatic = await payNow();
  await pay(automatic, 'evt-auto');
  const autoRow = one('SELECT * FROM channel_orders WHERE id = ?', automatic);
  assertEqualOrThrow(autoRow.status, 'accepted', 'the owner option accepts it once paid');
  assertEqualOrThrow(
    one('SELECT payment_status AS p FROM bills WHERE order_id = ?', autoRow.order_id).p,
    'paid',
    'with the payment recorded on its bill',
  );
  assertEqualOrThrow(autoRow.decided_by, null, 'attributed to the channel, not a person');
  paymentSettings.updateOnlinePaymentSettings({ providerId: 'simulator', allowPayNow: true });

  // ── A paid order that expires unattended is refunded; a closed order never keeps a live checkout ──
  const simulator = require('../main/services/online-payments/providers').paymentProvider(
    'simulator',
  );
  const paidIdle = await payNow();
  await pay(paidIdle, 'evt-idle');
  run(`UPDATE channel_orders SET expires_at = '2000-01-01 00:00:00' WHERE id = ?`, paidIdle);
  channel.sweepChannelOrders();
  assertEqualOrThrow(
    one('SELECT status FROM channel_orders WHERE id = ?', paidIdle).status,
    'expired',
    'a paid order that nobody decided expires like any other',
  );
  await lifecycle.retryPendingRefunds();
  assertEqualOrThrow(attempt(paidIdle).status, 'refunded', 'and is refunded through the provider');
  assertOrThrow(auditCount('online_payment.refund_requested') >= 1, 'with an audit entry');
  result.status = (
    await call('POST', `/api/channel-orders/${paidIdle}/accept`, manager.token, {})
  ).status;
  assertEqualOrThrow(result.status, 409, 'an expired order can no longer be accepted');

  const crashed = await payNow();
  await pay(crashed, 'evt-crash');
  const realRefund = simulator.refund.bind(simulator);
  let providerCalls = 0;
  simulator.refund = async (...args: unknown[]) => {
    providerCalls += 1;
    if (providerCalls === 1) throw new Error('provider_offline');
    return realRefund(...args);
  };
  await channel.rejectChannelOrder(crashed, manager.userId, { reason: 'closed' });
  assertEqualOrThrow(
    one('SELECT status FROM channel_orders WHERE id = ?', crashed).status,
    'rejected',
    'an offline provider does not block rejecting',
  );
  assertEqualOrThrow(attempt(crashed).last_error, 'refund_pending', 'the refund stays queued');
  assertEqualOrThrow(paymentState(crashed), 'needs_attention', 'and is shown to staff meanwhile');
  assertOrThrow(channel.channelSummary().payments_attention >= 1, 'the inbox summary counts it');
  await lifecycle.reconcileOnlinePayments();
  assertEqualOrThrow(attempt(crashed).status, 'refunded', 'the sweep completes it once online');
  assertEqualOrThrow(paymentState(crashed), 'paid', 'and the warning clears');
  await lifecycle.reconcileOnlinePayments();
  assertEqualOrThrow(providerCalls, 2, 'a refunded payment is never refunded twice');
  simulator.refund = realRefund;

  const alreadyRefunded = await payNow();
  await pay(alreadyRefunded, 'evt-provider-refunded');
  run(
    `UPDATE online_payment_attempts SET status = 'needs_attention', last_error = 'refund_pending' WHERE channel_order_id = ?`,
    alreadyRefunded,
  );
  await realRefund(`flo-${alreadyRefunded}`);
  simulator.refund = async () => {
    throw new Error('must_not_refund_twice');
  };
  await lifecycle.retryPendingRefunds();
  assertEqualOrThrow(
    attempt(alreadyRefunded).status,
    'refunded',
    'a refund the provider made before a crash is recorded, not repeated',
  );
  simulator.refund = realRefund;

  const manualOnly = await payNow();
  await pay(manualOnly, 'evt-manual-refund');
  run(
    `UPDATE online_payment_attempts SET provider_id = 'manual:test' WHERE channel_order_id = ?`,
    manualOnly,
  );
  run(`UPDATE channel_orders SET expires_at = '2000-01-01 00:00:00' WHERE id = ?`, manualOnly);
  channel.sweepChannelOrders();
  assertEqualOrThrow(
    attempt(manualOnly).last_error,
    'manual_refund_required',
    'an adapter that cannot refund marks it manual refund required',
  );
  assertEqualOrThrow(paymentState(manualOnly), 'needs_attention', 'visible to staff');
  const listed = channel.listChannelOrders('recent').find((entry: any) => entry.id === manualOnly);
  assertEqualOrThrow(listed.payment_state, 'needs_attention', 'on the expired order in the list');
  assertOrThrow(auditCount('online_payment.manual_refund_required') >= 1, 'and is audited');

  const abandonedOnReject = await payNow();
  await channel.rejectChannelOrder(abandonedOnReject, manager.userId, { reason: 'closed' });
  assertEqualOrThrow(
    attempt(abandonedOnReject).status,
    'expired',
    'rejecting closes the live checkout',
  );
  await pay(abandonedOnReject, 'evt-after-reject');
  assertEqualOrThrow(
    attempt(abandonedOnReject).status,
    'refunded',
    'a payment after rejection is refunded, not marked paid',
  );

  const expiredOpen = await payNow();
  run(`UPDATE channel_orders SET expires_at = '2000-01-01 00:00:00' WHERE id = ?`, expiredOpen);
  channel.sweepChannelOrders();
  await pay(expiredOpen, 'evt-after-expiry');
  assertEqualOrThrow(
    attempt(expiredOpen).status,
    'refunded',
    'a payment after the order expired is refunded',
  );

  const lostWebhook = await payNow();
  run(`UPDATE channel_orders SET expires_at = '2000-01-01 00:00:00' WHERE id = ?`, lostWebhook);
  channel.sweepChannelOrders();
  simulator.states.set(`flo-${lostWebhook}`, {
    ...simulator.states.get(`flo-${lostWebhook}`),
    state: 'succeeded',
  });
  await lifecycle.reconcileOnlinePayments();
  assertEqualOrThrow(
    attempt(lostWebhook).status,
    'refunded',
    'a payment found only by the sweep on a closed order is refunded',
  );

  // ── A payment that lands after acceptance is settled or flagged ───────────
  const acceptedFirst = await payNow();
  result.status = (
    await call('POST', `/api/channel-orders/${acceptedFirst}/accept`, manager.token, {})
  ).status;
  assertEqualOrThrow(result.status, 200, 'an order can be accepted while its checkout is open');
  const lateOrder = one('SELECT order_id AS o FROM channel_orders WHERE id = ?', acceptedFirst).o;
  await call('POST', '/api/bills/generate', manager.token, { order_id: lateOrder });
  await pay(acceptedFirst, 'evt-late-settle');
  assertEqualOrThrow(
    one('SELECT payment_status AS s FROM bills WHERE order_id = ?', lateOrder).s,
    'paid',
    'the late payment settles the bill',
  );
  assertEqualOrThrow(attempt(acceptedFirst).status, 'succeeded', 'and stays verified');
  const noBill = await payNow();
  await call('POST', `/api/channel-orders/${noBill}/accept`, manager.token, {});
  await pay(noBill, 'evt-late-nobill');
  assertEqualOrThrow(
    attempt(noBill).status,
    'needs_attention',
    'a late payment that cannot be recorded is flagged for staff',
  );

  // ── Reject cannot overlap another decision or a second refund ─────────────
  const racing = await payNow();
  await pay(racing, 'evt-race');
  const firstReject = channel.rejectChannelOrder(racing, manager.userId, { reason: 'closed' });
  let overlap = '';
  try {
    await channel.rejectChannelOrder(racing, manager.userId, { reason: 'closed' });
  } catch (error: any) {
    overlap = error.code;
  }
  assertEqualOrThrow(overlap, 'in_progress', 'a second reject waits for the first');
  try {
    await channel.acceptChannelOrder(racing, { userId: manager.userId });
  } catch (error: any) {
    overlap = error.code;
  }
  assertEqualOrThrow(overlap, 'not_pending', 'accept finds the order already decided');
  await firstReject;
  assertEqualOrThrow(attempt(racing).status, 'refunded', 'the money is refunded exactly once');

  // ── Retry after a failed attempt starts a clean one ───────────────────────
  const retried = await payNow();
  await lifecycle.processOnlinePaymentWebhook(webhook(`flo-${retried}`, 'evt-fail', 'failed'));
  assertEqualOrThrow(attempt(retried).status, 'failed', 'the first checkout failed');
  run(`UPDATE products SET price = 5 WHERE id = 'p1'`);
  const second = await lifecycle.createOnlineCheckout(retried);
  const attempts = db()
    .prepare('SELECT * FROM online_payment_attempts WHERE channel_order_id = ? ORDER BY rowid')
    .all(retried) as any[];
  assertEqualOrThrow(attempts.length, 2, 'a retry records a new attempt');
  assertEqualOrThrow(attempts[1].status, 'pending', 'which is open');
  assertEqualOrThrow(attempts[1].amount_minor, '1000', 'at the current quote');
  assertEqualOrThrow(second.checkoutUrl, attempts[1].checkout_url, 'with its own checkout');
  assertEqualOrThrow(
    lifecycle.onlinePaymentSummary(retried).status,
    'pending',
    'and the summary shows the live attempt',
  );
  await lifecycle.processOnlinePaymentWebhook(
    webhook(attempts[1].provider_reference, 'evt-retry-paid', 'succeeded'),
  );
  assertEqualOrThrow(
    paymentState(retried),
    'paid',
    'the retried attempt is judged on its own amount',
  );
  const concurrent = (await receive()).order.id as string;
  const [one1, two2] = await Promise.all([
    lifecycle.createOnlineCheckout(concurrent),
    lifecycle.createOnlineCheckout(concurrent),
  ]);
  assertEqualOrThrow(one1.checkoutUrl, two2.checkoutUrl, 'concurrent requests share a checkout');
  assertEqualOrThrow(
    one('SELECT COUNT(*) AS n FROM online_payment_attempts WHERE channel_order_id = ?', concurrent)
      .n,
    1,
    'and open one attempt',
  );
  run(`UPDATE products SET price = 4.5 WHERE id = 'p1'`);

  // ── The simulator exists only in Demo mode or an unpackaged build ─────────
  electronApp.isPackaged = true;
  assertOrThrow(
    (() => {
      try {
        require('../main/services/online-payments/providers').paymentProvider('simulator');
        return false;
      } catch {
        return true;
      }
    })(),
    'a packaged build cannot resolve the simulator',
  );
  let simulatorWebhook = 0;
  try {
    await lifecycle.processOnlinePaymentWebhook(
      webhook(`flo-${first}`, 'evt-sim-prod', 'succeeded'),
    );
  } catch (error: any) {
    simulatorWebhook = error.statusCode;
  }
  assertEqualOrThrow(simulatorWebhook, 409, 'and a simulator webhook is refused');
  assertEqualOrThrow(
    paymentSettings.readOnlinePaymentSettings().allowPayNow,
    false,
    'a restored simulator setting does not advertise Pay now',
  );
  assertOrThrow(
    !paymentSettings.onlinePaymentProviders().some((provider: any) => provider.id === 'simulator'),
    'and it is not offered',
  );
  let unavailable = 0;
  try {
    paymentSettings.updateOnlinePaymentSettings({ providerId: 'simulator', allowPayNow: true });
  } catch (error: any) {
    unavailable = error.statusCode;
  }
  assertEqualOrThrow(unavailable, 400, 'and cannot be selected');
  electronApp.isPackaged = false;

  // ── Pay now needs a hosted checkout ───────────────────────────────────────
  run(`UPDATE settings SET value = 'manual-payment-link' WHERE key = 'online_payment_provider'`);
  let noHosted = 0;
  try {
    lifecycle.assertHostedCheckoutAvailable();
  } catch (error: any) {
    noHosted = error.statusCode;
  }
  assertEqualOrThrow(noHosted, 409, 'a provider without hosted checkout is refused up front');
  run(`UPDATE settings SET value = 'simulator' WHERE key = 'online_payment_provider'`);

  // ── Credentials stay with their provider; the prepaid header is internal ──
  paymentSettings.updateOnlinePaymentSettings({
    providerId: 'stripe',
    secretKey: 'sk_test_aaaa1111',
    webhookSecret: 'whsec_bbbb2222',
  });
  assertEqualOrThrow(
    paymentSettings.readOnlinePaymentSettings().keyLastFour,
    '1111',
    'the provider shows its stored key',
  );
  paymentSettings.updateOnlinePaymentSettings({ providerId: 'mercado-pago' });
  assertEqualOrThrow(
    paymentSettings.readOnlinePaymentSettings().keyLastFour,
    null,
    'switching provider does not carry the old secrets over',
  );
  paymentSettings.updateOnlinePaymentSettings({
    providerId: 'stripe',
    secretKey: 'sk_test_aaaa1111',
    webhookSecret: 'whsec_bbbb2222',
  });
  let notified = 0;
  const stopListening = channel.onChannelSettingsChanged(() => (notified += 1));
  paymentSettings.updateOnlinePaymentSettings({ providerId: 'stripe', allowPayNow: false });
  assertEqualOrThrow(notified, 1, 'turning Pay now on or off tells the gateway at once');
  paymentSettings.updateOnlinePaymentSettings({ providerId: '', allowPayNow: false });
  stopListening();
  const credentials = require('../main/services/online-payments/credentials');
  assertEqualOrThrow(
    credentials.readPaymentCredentials(),
    null,
    'clearing the provider deletes the keys',
  );
  assertEqualOrThrow(
    paymentSettings.readOnlinePaymentSettings().keyLastFour,
    null,
    'and the settings show no key',
  );
  run(`UPDATE settings SET value = 'simulator' WHERE key = 'online_payment_provider'`);
  const spoofed = await fetch(`${base}/api/orders`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${manager.token}`,
      'X-Flo-Channel-Prepaid': '1',
    },
    body: JSON.stringify({
      type: 'takeaway',
      items: [{ product_id: 'p1', quantity: 1 }],
      dispatch_policy: 'on_payment',
      checkout_stage: 'awaiting_payment',
    }),
  });
  assertEqualOrThrow(spoofed.status, 409, 'a staff client cannot bypass the counter setting');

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

  // ── Paid dine-in order on occupied table settles on its own order ─────────
  db_.upsertSettings({
    service_model: 'hybrid',
    online_payment_provider: 'simulator',
    online_payment_enabled: '1',
  });
  run(`INSERT INTO tables (id, number) VALUES ('t-occ', 'T9')`);
  const existingDineIn = await call('POST', '/api/orders', manager.token, {
    type: 'dine_in',
    table_id: 't-occ',
    items: [{ product_id: 'p1', quantity: 1 }],
  });
  assertEqualOrThrow(existingDineIn.status, 201, 'existing unpaid table order created');
  const existingOrderId = existingDineIn.body.order.id;
  const paidDineIn = (
    await receive({
      order_type: 'dine_in',
      table_id: 't-occ',
      items: [{ product_id: 'p1', quantity: 2 }],
    })
  ).order;
  await lifecycle.createOnlineCheckout(paidDineIn.id);
  await pay(paidDineIn.id, 'evt-occupied-table-paid');
  const acceptOccupied = await call(
    'POST',
    `/api/channel-orders/${paidDineIn.id}/accept`,
    manager.token,
    {},
  );
  assertEqualOrThrow(
    acceptOccupied.status,
    409,
    `paid dine-in on occupied table refuses atomically without corrupting existing tab: ${JSON.stringify(acceptOccupied.body)}`,
  );
  assertEqualOrThrow(
    one('SELECT COUNT(*) AS n FROM order_items WHERE order_id = ?', existingOrderId).n,
    1,
    'existing unpaid table order items remain untouched when accept is refused',
  );
  const stillPendingRow = one(
    'SELECT status, payment_state, order_id FROM channel_orders WHERE id = ?',
    paidDineIn.id,
  );
  assertEqualOrThrow(
    stillPendingRow.status,
    'pending_review',
    'channel order stays pending_review',
  );
  assertEqualOrThrow(stillPendingRow.payment_state, 'paid', 'payment stays paid and refundable');
  assertEqualOrThrow(stillPendingRow.order_id, null, 'no partial order link recorded');

  // Once the open tab on the table closes, the paid dine-in order accepts and settles cleanly.
  run(`UPDATE orders SET status = 'completed' WHERE id = ?`, existingOrderId);
  const acceptAfterClose = await call(
    'POST',
    `/api/channel-orders/${paidDineIn.id}/accept`,
    manager.token,
    {},
  );
  assertEqualOrThrow(
    acceptAfterClose.status,
    200,
    `paid dine-in accepts cleanly once table is free: ${JSON.stringify(acceptAfterClose.body)}`,
  );
  const acceptedChannelRow = one(
    'SELECT status, payment_state, order_id FROM channel_orders WHERE id = ?',
    paidDineIn.id,
  );
  assertEqualOrThrow(acceptedChannelRow.status, 'accepted', 'channel order accepted');
  assertEqualOrThrow(acceptedChannelRow.payment_state, 'paid', 'payment settled cleanly');
  assertOrThrow(
    Number(acceptedChannelRow.order_id) !== Number(existingOrderId),
    'paid dine-in order creates a dedicated settled order',
  );

  // ── Database reset & invalidation purge OS safeStorage payment credentials ─
  const { readPaymentCredentials } = require('../main/services/online-payments/credentials');
  paymentSettings.updateOnlinePaymentSettings({
    providerId: 'stripe',
    secretKey: 'sk_live_storeA_secret_9876',
    webhookSecret: 'whsec_storeA_hook_5432',
    allowPayNow: false,
  });
  assertEqualOrThrow(
    paymentSettings.readOnlinePaymentSettings().keyLastFour,
    '9876',
    'Store A live payment credentials saved',
  );
  db_.invalidateIntegrationCredentials(db());
  assertEqualOrThrow(
    paymentSettings.readOnlinePaymentSettings().providerId,
    null,
    'invalidateIntegrationCredentials clears online_payment_provider',
  );
  await db_.resetDatabaseWithBackup();
  assertEqualOrThrow(
    readPaymentCredentials(),
    null,
    'resetDatabaseWithBackup purges online-payment-credentials.bin',
  );
  assertOrThrow(
    !fs.existsSync(path.join(userData, 'online-payment-credentials.bin')),
    'credentials file removed from disk on database reset',
  );
  const storeB = paymentSettings.updateOnlinePaymentSettings({
    providerId: 'stripe',
    allowPayNow: false,
  });
  assertEqualOrThrow(
    storeB.keyLastFour,
    null,
    'Store B selecting same provider cannot reattach Store A secret key',
  );
  assertEqualOrThrow(
    storeB.webhookLastFour,
    null,
    'Store B selecting same provider cannot reattach Store A webhook secret',
  );

  // Failed credential deletion is surfaced (not swallowed) and prevents old secrets from returning.
  {
    const credsModule = require('../main/services/online-payments/credentials');
    const credsFile = path.join(userData, 'online-payment-credentials.bin');
    paymentSettings.updateOnlinePaymentSettings({
      providerId: 'stripe',
      secretKey: 'sk_live_locked_storeA_7777',
      webhookSecret: 'whsec_locked_storeA_8888',
      allowPayNow: false,
    });
    db_.upsertSettings({ online_payment_enabled: '1', online_payment_auto_accept: '1' });
    assertEqualOrThrow(
      paymentSettings.readOnlinePaymentSettings().keyLastFour,
      '7777',
      'locked-file test saved Store A credentials',
    );
    const savedRaw = fs.readFileSync(credsFile);

    const realRmSync = fs.rmSync.bind(fs);
    fs.rmSync = (target: any, options?: any) => {
      if (String(target) === credsFile) {
        const err: any = new Error('EPERM: file locked');
        err.code = 'EPERM';
        throw err;
      }
      return realRmSync(target, options);
    };
    try {
      let clearErr: any = null;
      try {
        paymentSettings.updateOnlinePaymentSettings({ providerId: '', allowPayNow: false });
      } catch (err) {
        clearErr = err;
      }
      assertOrThrow(
        clearErr && clearErr.code === 'EPERM',
        'clearOnlinePaymentSettings surfaces deletion failure instead of hiding it',
      );
      assertEqualOrThrow(
        credsModule.readPaymentCredentials(),
        null,
        'failed deletion blocks in-process reuse of old secrets',
      );
      assertEqualOrThrow(
        db_.getSettingValue('online_payment_enabled'),
        '0',
        'failed clearOnlinePaymentSettings still disables online_payment_enabled in DB',
      );
      assertEqualOrThrow(
        db_.getSettingValue('online_payment_provider'),
        '',
        'failed clearOnlinePaymentSettings still clears online_payment_provider in DB',
      );
      assertEqualOrThrow(
        db_.getSettingValue('online_payment_credential_id'),
        '',
        'failed clearOnlinePaymentSettings still clears online_payment_credential_id in DB',
      );

      const resetRes = await db_.resetDatabaseWithBackup();
      assertEqualOrThrow(
        resetRes.cleanupPending,
        true,
        'resetDatabaseWithBackup reports cleanupPending when credential deletion fails',
      );
      assertOrThrow(fs.existsSync(credsFile), 'locked file still exists on disk');
    } finally {
      fs.rmSync = realRmSync;
    }

    // Simulate a restart where the old locked file survived on disk after the reset:
    // clear the in-process latch via delete+rewrite of the stale payload, then verify
    // selecting the same provider (even twice) cannot reattach the old Store A secrets.
    credsModule.deletePaymentCredentials();
    fs.writeFileSync(credsFile, savedRaw, { mode: 0o600 });
    assertOrThrow(
      credsModule.readPaymentCredentials() !== null,
      'stale Store A file is readable again after simulated restart',
    );
    const afterRestartSelect1 = paymentSettings.updateOnlinePaymentSettings({
      providerId: 'stripe',
      allowPayNow: false,
    });
    assertEqualOrThrow(
      afterRestartSelect1.keyLastFour,
      null,
      'Store B selecting same provider after failed cleanup cannot reuse stale secretKey',
    );
    const afterRestartSelect2 = paymentSettings.updateOnlinePaymentSettings({
      providerId: 'stripe',
      allowPayNow: false,
    });
    assertEqualOrThrow(
      afterRestartSelect2.keyLastFour,
      null,
      'repeated provider selection without keys still cannot reuse stale secretKey',
    );

    // Failed clearOnlinePaymentSettings must not reactivate credentials or Pay now after restart.
    paymentSettings.updateOnlinePaymentSettings({
      providerId: 'stripe',
      secretKey: 'sk_live_clear_restart_3333',
      webhookSecret: 'whsec_clear_restart_4444',
      allowPayNow: false,
    });
    db_.upsertSettings({ online_payment_enabled: '1' });
    const clearedRaw = fs.readFileSync(credsFile);
    fs.rmSync = (target: any, options?: any) => {
      if (String(target) === credsFile) {
        const err: any = new Error('EPERM: file locked');
        err.code = 'EPERM';
        throw err;
      }
      return realRmSync(target, options);
    };
    try {
      let clearErr2: any = null;
      try {
        paymentSettings.updateOnlinePaymentSettings({ providerId: '', allowPayNow: false });
      } catch (err) {
        clearErr2 = err;
      }
      assertOrThrow(
        clearErr2 && clearErr2.code === 'EPERM',
        'second clearOnlinePaymentSettings surfaces deletion failure',
      );
    } finally {
      fs.rmSync = realRmSync;
    }
    credsModule.deletePaymentCredentials();
    fs.writeFileSync(credsFile, clearedRaw, { mode: 0o600 });
    const afterClearRestart = paymentSettings.readOnlinePaymentSettings();
    assertEqualOrThrow(
      afterClearRestart.allowPayNow,
      false,
      'Pay now stays off after restart following failed clearOnlinePaymentSettings',
    );
    assertEqualOrThrow(
      afterClearRestart.keyLastFour,
      null,
      'cleared secrets do not reactivate after restart following failed clearOnlinePaymentSettings',
    );

    // Empty-string credentialId in the file is rejected.
    fs.writeFileSync(
      credsFile,
      JSON.stringify({
        providerId: 'stripe',
        secretKey: 'sk_live_empty_id_5555',
        webhookSecret: 'whsec_empty_id_6666',
        credentialId: '',
      }),
      { mode: 0o600 },
    );
    assertEqualOrThrow(
      credsModule.readPaymentCredentials(),
      null,
      'readPaymentCredentials rejects empty-string credentialId',
    );

    // Legacy pre-upgrade file without credentialId cannot reattach after reset + restart.
    await db_.resetDatabaseWithBackup();
    fs.writeFileSync(
      credsFile,
      JSON.stringify({
        providerId: 'stripe',
        secretKey: 'sk_live_legacy_storeA_1111',
        webhookSecret: 'whsec_legacy_storeA_2222',
      }),
      { mode: 0o600 },
    );
    const legacySelect1 = paymentSettings.updateOnlinePaymentSettings({
      providerId: 'stripe',
      allowPayNow: false,
    });
    assertEqualOrThrow(
      legacySelect1.keyLastFour,
      null,
      'Store B cannot reattach legacy pre-upgrade secretKey on first provider selection',
    );
    const legacySelect2 = paymentSettings.updateOnlinePaymentSettings({
      providerId: 'stripe',
      allowPayNow: false,
    });
    assertEqualOrThrow(
      legacySelect2.keyLastFour,
      null,
      'Store B cannot reattach legacy pre-upgrade secretKey on repeated provider selection',
    );

    // Untouched pre-upgrade install (absent credential_id + legacy file) still reads and upgrades.
    run("DELETE FROM settings WHERE key = 'online_payment_credential_id'");
    assertEqualOrThrow(
      paymentSettings.readOnlinePaymentSettings().keyLastFour,
      '1111',
      'untouched pre-upgrade install still reads legacy credentials',
    );
    // If the SQLite write fails while upgrading a legacy file, previous secrets remain preserved.
    db().exec(
      `CREATE TEMP TRIGGER fail_online_payment_settings_write
       BEFORE INSERT ON settings
       WHEN NEW.key = 'online_payment_credential_id'
       BEGIN
         SELECT RAISE(ABORT, 'simulated_settings_write_failure');
       END;`,
    );
    try {
      let dbWriteErr: any = null;
      try {
        paymentSettings.updateOnlinePaymentSettings({
          providerId: 'stripe',
          allowPayNow: false,
          expiryMinutes: 45,
        });
      } catch (err) {
        dbWriteErr = err;
      }
      assertOrThrow(
        dbWriteErr && String(dbWriteErr.message).includes('simulated_settings_write_failure'),
        'failed SQLite transaction propagates error from updateOnlinePaymentSettings',
      );
      assertEqualOrThrow(
        paymentSettings.readOnlinePaymentSettings().keyLastFour,
        '1111',
        'failed settings save preserves previous legacy credential file instead of hiding secrets',
      );
      assertEqualOrThrow(
        credsModule.readPaymentCredentials()?.credentialId,
        undefined,
        'rolled-back legacy credential file keeps its pre-failure shape',
      );
    } finally {
      db().exec('DROP TRIGGER IF EXISTS temp.fail_online_payment_settings_write');
    }
    const upgraded = paymentSettings.updateOnlinePaymentSettings({
      providerId: 'stripe',
      allowPayNow: false,
    });
    assertEqualOrThrow(
      upgraded.keyLastFour,
      '1111',
      'untouched pre-upgrade install preserves credentials on settings save',
    );
    assertOrThrow(
      Boolean(db_.getSettingValue('online_payment_credential_id')),
      'untouched pre-upgrade install stamps online_payment_credential_id on save',
    );
    credsModule.deletePaymentCredentials();
  }

  // Pre-upgrade JSON import containing literal values for newly redacted settings keys succeeds.
  {
    const { clearJWTSecretCache } = require('../main/security/jwt-secret');
    const { clearUserAuthCache } = require('../main/middleware/security');
    const { resetMasterPin } = require('../main/services/master-pin');
    clearUserAuthCache();
    clearJWTSecretCache();
    const importOwner = seedOwnerUser(db());
    resetMasterPin('1234');
    db_.upsertSettings({
      gateway_url: 'https://local.gateway.example',
      gateway_domain: 'local.example.test',
      online_payment_provider: 'stripe',
      online_payment_enabled: '0',
      online_payment_auto_accept: '1',
      online_payment_expiry_minutes: '45',
    });
    const ts = new Date().toISOString().slice(0, 19).replace('T', ' ');
    const redactedSettings = [
      { key: 'gateway_url', value: 'https://foreign.gateway.example', updated_at: ts },
      { key: 'gateway_domain', value: 'foreign.example.test', updated_at: ts },
      { key: 'online_payment_provider', value: 'square', updated_at: ts },
      { key: 'online_payment_enabled', value: '1', updated_at: ts },
      { key: 'online_payment_auto_accept', value: '1', updated_at: ts },
    ];
    const mergeRes = await call('POST', '/api/db/import', importOwner.token, {
      overwrite: false,
      data: {
        schema_version: String(db_.getCurrentSchemaVersion()),
        data: {
          settings: redactedSettings,
          categories: [],
          products: [],
          users: [],
        },
      },
    });
    assertEqualOrThrow(
      mergeRes.status,
      200,
      `merge import skips literal redacted keys without collision: ${JSON.stringify(mergeRes.body)}`,
    );
    assertEqualOrThrow(
      db_.getSettingValue('online_payment_provider'),
      null,
      'merge import does not adopt foreign online_payment_provider',
    );
    assertEqualOrThrow(
      db_.getSettingValue('online_payment_enabled'),
      '0',
      'merge import keeps online_payment_enabled off',
    );
    assertEqualOrThrow(
      db_.getSettingValue('online_payment_auto_accept'),
      null,
      'merge import does not adopt foreign online_payment_auto_accept',
    );

    db_.upsertSettings({
      gateway_url: 'https://local.gateway.example',
      online_payment_provider: 'stripe',
      online_payment_enabled: '0',
      online_payment_auto_accept: '1',
      online_payment_expiry_minutes: '45',
    });
    const overwriteRes = await call('POST', '/api/db/import', importOwner.token, {
      overwrite: true,
      master_pin: '1234',
      data: {
        schema_version: String(db_.getCurrentSchemaVersion()),
        data: {
          settings: [
            ...redactedSettings,
            { key: 'online_payment_expiry_minutes', value: '15', updated_at: ts },
            { key: 'business_name', value: 'Imported Cafe', updated_at: ts },
          ],
          categories: [],
          products: [],
          users: [],
        },
      },
    });
    assertEqualOrThrow(
      overwriteRes.status,
      200,
      `overwrite import skips literal redacted keys without collision: ${JSON.stringify(overwriteRes.body)}`,
    );
    assertEqualOrThrow(
      db_.getSettingValue('online_payment_expiry_minutes'),
      '15',
      'overwrite import restores non-secret online_payment_expiry_minutes',
    );
    assertEqualOrThrow(
      db_.getSettingValue('online_payment_provider'),
      null,
      'overwrite import does not adopt foreign online_payment_provider',
    );
    assertEqualOrThrow(
      db_.getSettingValue('business_name'),
      'Imported Cafe',
      'overwrite import still imports non-redacted settings',
    );
  }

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
