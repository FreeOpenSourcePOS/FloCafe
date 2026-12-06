/**
 * Manual-confirm payments against a real database (temporary userData, never the repo database):
 * configuration, the customer's instructions and claim, the cashier's confirmation recorded through
 * the normal payment path, and the guarantee that nothing is ever marked paid automatically.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/online-payments-manual.test.ts
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-manual-payments-'));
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
const manual = require('../main/services/online-payments/manual');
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

let sequence = 0;
const receive = (overrides: Record<string, unknown> = {}) =>
  runAsChannel('qr', 'QR ordering', () =>
    channel.receiveChannelOrder({
      gateway_order_id: `manual-${(sequence += 1)}`,
      source: 'qr',
      order_type: 'takeaway',
      items: [{ product_id: 'p1', quantity: 2 }],
      payment_intent: 'pay_now',
      ...overrides,
    }),
  );

const attempt = (channelOrderId: string) =>
  one('SELECT * FROM online_payment_attempts WHERE channel_order_id = ?', channelOrderId);
const paymentState = (channelOrderId: string) =>
  one('SELECT payment_state AS s FROM channel_orders WHERE id = ?', channelOrderId).s;
const auditCount = (action: string) =>
  one('SELECT COUNT(*) AS n FROM audit_log WHERE action = ?', action).n;
const bills = () => one('SELECT COUNT(*) AS n FROM bills').n;
const orders = () => one('SELECT COUNT(*) AS n FROM orders').n;

async function refusal(work: () => unknown): Promise<string> {
  try {
    await work();
  } catch (error: any) {
    return String(error.code ?? error.message);
  }
  return 'none';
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
    business_name: 'Manual Cafe',
    service_model: 'qsr',
    onboarding_completed: 'true',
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

  // ── Configuration ─────────────────────────────────────────────────────────
  assertEqualOrThrow(
    await refusal(() =>
      manual.saveManualMethod({ name: 'Bank', paymentUrl: 'http://pay.example/x' }),
    ),
    'invalid_payment_url',
    'a payment link must be https',
  );
  assertEqualOrThrow(
    await refusal(() => manual.saveManualMethod({ name: 'Empty' })),
    'nothing_to_show',
    'a method needs something to show the customer',
  );
  assertEqualOrThrow(
    await refusal(() =>
      manual.saveManualMethod({
        name: 'UPI',
        qrKind: 'upi',
        qrAccount: 'cafe@bank',
        qrPayeeName: 'Cafe',
      }),
    ),
    'qr_currency_mismatch',
    'a UPI QR needs INR as the store currency',
  );
  const bank = manual.saveManualMethod({
    name: 'Bank transfer',
    instructions: 'Send to IBAN 123 and quote your order number',
    paymentUrl: 'https://pay.example.com/cafe',
  });
  const hidden = manual.saveManualMethod({
    name: 'Hidden',
    instructions: 'Not offered',
    enabled: false,
  });
  assertEqualOrThrow(
    JSON.stringify(manual.publicManualMethods().map((method: any) => method.name)),
    '["Bank transfer"]',
    'customers see enabled methods only',
  );
  const asRoute = await call('POST', '/api/online-payments/manual-methods', manager.token, {
    name: 'X',
    instructions: 'y',
  });
  assertEqualOrThrow(asRoute.status, 403, 'only the owner configures payment methods');
  const created = await call('POST', '/api/online-payments/manual-methods', owner.token, {
    name: 'Wallet',
    instructions: 'Pay @cafe',
  });
  assertEqualOrThrow(created.status, 201, 'the owner can add one through the route');
  assertEqualOrThrow(
    (await call('GET', '/api/online-payments/manual-methods', owner.token)).body.methods.length,
    3,
    'and list them',
  );
  assertEqualOrThrow(
    (
      await call(
        'DELETE',
        `/api/online-payments/manual-methods/${created.body.method.id}`,
        owner.token,
      )
    ).status,
    200,
    'and remove one',
  );

  // ── Instructions: never paid, never charged ───────────────────────────────
  const first = (await receive()).order;
  const shown = await runAsChannel('qr', 'test', () =>
    manual.startManualPayment(first.id, bank.id),
  );
  assertEqualOrThrow(shown.amount, '9.00', 'the POS quoted the exact total');
  assertEqualOrThrow(shown.qr_svg_base64, null, 'no QR without a standard format');
  assertEqualOrThrow(shown.payment_url, 'https://pay.example.com/cafe', 'the link is shown');
  assertEqualOrThrow(attempt(first.id).status, 'pending', 'the payment is pending');
  assertEqualOrThrow(attempt(first.id).amount_minor, '900', 'in minor units');
  assertEqualOrThrow(attempt(first.id).provider_id, `manual:${bank.id}`, 'under the manual method');
  await runAsChannel('qr', 'test', () => manual.startManualPayment(first.id, bank.id));
  assertEqualOrThrow(
    one('SELECT COUNT(*) AS n FROM online_payment_attempts WHERE channel_order_id = ?', first.id).n,
    1,
    'a resubmission reuses the attempt',
  );
  assertEqualOrThrow(paymentState(first.id), 'pay_now_pending', 'the inbox entry awaits payment');
  assertEqualOrThrow(
    await refusal(() =>
      runAsChannel('qr', 'test', () => manual.startManualPayment(first.id, hidden.id)),
    ),
    'none',
    'resuming an open payment ignores a different method',
  );
  const other = (await receive()).order;
  assertEqualOrThrow(
    await refusal(() =>
      runAsChannel('qr', 'test', () => manual.startManualPayment(other.id, hidden.id)),
    ),
    'pay_now_unavailable',
    'a disabled method cannot be chosen',
  );
  assertEqualOrThrow(
    await refusal(() =>
      lifecycle.processOnlinePaymentWebhook({
        providerId: `manual:${bank.id}`,
        rawBody: Buffer.from('{}'),
        headers: {},
      }),
    ),
    'provider_unverified',
    'a webhook cannot settle a manual payment',
  );
  await lifecycle.reconcileOnlinePayments();
  assertEqualOrThrow(
    attempt(first.id).status,
    'pending',
    'the reconciliation sweep never touches it',
  );

  // ── The customer says they paid ───────────────────────────────────────────
  assertEqualOrThrow(
    await refusal(() => manual.claimManualPayment(first.gateway_order_id, 'x')),
    'invalid_reference',
    'a short reference is refused',
  );
  assertEqualOrThrow(
    await refusal(() => manual.claimManualPayment('unknown', 'REF-123456')),
    'unknown_order',
    'an unknown order is refused',
  );
  assertEqualOrThrow(
    await refusal(() =>
      runAsChannel('manual', 'claim', () =>
        manual.confirmManualPayment(first.id, { userId: manager.userId, request: {} }),
      ),
    ),
    'no_claim',
    'a cashier cannot confirm before the customer sends a reference',
  );
  const claimed = runAsChannel('manual', 'claim', () =>
    manual.claimManualPayment(first.gateway_order_id, '  REF-123456 '),
  );
  assertEqualOrThrow(claimed.reference, 'REF-123456', 'the reference is trimmed');
  assertEqualOrThrow(
    manual.manualPaymentSummary(first.id).state,
    'customer_says_paid',
    'the inbox reads: customer says paid',
  );
  assertEqualOrThrow(attempt(first.id).status, 'pending', 'but the payment is still pending');
  assertEqualOrThrow(paymentState(first.id), 'pay_now_pending', 'and the order is not paid');
  assertEqualOrThrow(bills(), 0, 'no bill exists');
  assertEqualOrThrow(orders(), 0, 'no order reaches the kitchen');
  assertEqualOrThrow(auditCount('online_payment.manual_confirmed'), 0, 'nothing was confirmed');
  assertEqualOrThrow(
    await refusal(() => manual.claimManualPayment(first.gateway_order_id, 'REF-OTHER-1')),
    'reference_already_sent',
    'a second, different reference is refused',
  );
  run(
    `UPDATE online_payment_attempts SET expires_at = datetime(expires_at, '-10 minutes') WHERE channel_order_id = ?`,
    first.id,
  );
  run(
    `UPDATE channel_orders SET expires_at = datetime(expires_at, '-10 minutes') WHERE id = ?`,
    first.id,
  );
  const expBeforeRepeat = attempt(first.id).expires_at;
  const orderExpBeforeRepeat = one(
    'SELECT expires_at FROM channel_orders WHERE id = ?',
    first.id,
  ).expires_at;
  const claimedAuditsBefore = auditCount('online_payment.manual_claimed');
  const repeatClaim = runAsChannel('manual', 'claim', () =>
    manual.claimManualPayment(first.gateway_order_id, 'ref-123456'),
  );
  assertEqualOrThrow(repeatClaim.claimed, true, 'identical repeat claim succeeds idempotently');
  assertEqualOrThrow(
    repeatClaim.expires_at,
    `${expBeforeRepeat.replace(' ', 'T')}Z`,
    'identical repeat claim returns original payment expiry',
  );
  assertEqualOrThrow(
    attempt(first.id).expires_at,
    expBeforeRepeat,
    'identical repeat claim does not extend payment expiry',
  );
  assertEqualOrThrow(
    one('SELECT expires_at FROM channel_orders WHERE id = ?', first.id).expires_at,
    orderExpBeforeRepeat,
    'identical repeat claim does not extend channel order expiry',
  );
  assertEqualOrThrow(
    auditCount('online_payment.manual_claimed'),
    claimedAuditsBefore,
    'identical repeat claim does not spam audit_log',
  );
  await runAsChannel('qr', 'test', () => manual.startManualPayment(other.id, bank.id));
  assertEqualOrThrow(
    await refusal(() => manual.claimManualPayment(other.gateway_order_id, 'ref-123456')),
    'reference_in_use',
    'a reference already claimed (any case) is refused',
  );
  const list = await call('GET', '/api/channel-orders?status=pending_review', manager.token);
  const row = list.body.orders.find((entry: any) => entry.id === first.id);
  assertEqualOrThrow(
    row.manual_payment.state,
    'customer_says_paid',
    'the inbox API exposes the claim',
  );
  assertEqualOrThrow(row.manual_payment.reference, 'REF-123456', 'with the reference');

  // ── Cashier confirms; accept records through the normal path ──────────────
  const confirm = await call(
    'POST',
    `/api/channel-orders/${first.id}/payment/confirm`,
    manager.token,
  );
  assertEqualOrThrow(confirm.status, 200, `confirm: ${JSON.stringify(confirm.body)}`);
  assertEqualOrThrow(attempt(first.id).status, 'succeeded', 'confirmed');
  assertEqualOrThrow(paymentState(first.id), 'paid', 'the inbox entry is flagged paid');
  assertEqualOrThrow(auditCount('online_payment.manual_confirmed'), 1, 'and audited');
  assertEqualOrThrow(
    orders(),
    0,
    'a confirmed but unaccepted order still cannot reach the kitchen',
  );
  const accepted = await call('POST', `/api/channel-orders/${first.id}/accept`, manager.token, {});
  assertEqualOrThrow(accepted.status, 200, `accept: ${JSON.stringify(accepted.body)}`);
  const bill = one('SELECT * FROM bills WHERE order_id = ?', accepted.body.order.order_id);
  assertEqualOrThrow(bill.payment_status, 'paid', 'the bill is settled');
  assertEqualOrThrow(
    one('SELECT bill_id AS b FROM payment_transaction_refs WHERE transaction_id = ?', 'REF-123456')
      ?.b,
    String(bill.id),
    'the customer reference is the deduped transaction id',
  );
  const recorded = one(
    `SELECT actor_type AS t, actor_id AS a FROM audit_log WHERE action = 'bill.payment_recorded' AND entity_id = ?`,
    String(bill.id),
  );
  assertEqualOrThrow(recorded.t, 'channel', 'attributed to a channel');
  assertEqualOrThrow(recorded.a, 'manual', 'named manual');

  // ── Decline: requires payments.take; nothing is charged, the order carries on as pay later ──
  const declined = (await receive()).order;
  await runAsChannel('qr', 'test', () => manual.startManualPayment(declined.id, bank.id));
  runAsChannel('manual', 'claim', () =>
    manual.claimManualPayment(declined.gateway_order_id, 'REF-DECLINE-1'),
  );
  run(
    `INSERT INTO user_permission_overrides (user_id, permission_id, effect, updated_by, updated_at)
     VALUES (?, 'payments.take', 'deny', ?, ?)`,
    manager.userId,
    owner.userId,
    db_.now(),
  );
  const deniedDecline = await call(
    'POST',
    `/api/channel-orders/${declined.id}/payment/decline`,
    manager.token,
  );
  assertEqualOrThrow(deniedDecline.status, 403, 'decline requires payments.take');
  assertEqualOrThrow(
    attempt(declined.id).status,
    'pending',
    'denied decline leaves the manual payment claim pending',
  );
  run(
    `DELETE FROM user_permission_overrides WHERE user_id = ? AND permission_id = 'payments.take'`,
    manager.userId,
  );
  const decline = await call(
    'POST',
    `/api/channel-orders/${declined.id}/payment/decline`,
    manager.token,
  );
  assertEqualOrThrow(decline.status, 200, 'decline');
  assertEqualOrThrow(attempt(declined.id).status, 'failed', 'the attempt failed');
  assertEqualOrThrow(paymentState(declined.id), 'pay_later', 'the order is pay later');
  const unpaid = await call('POST', `/api/channel-orders/${declined.id}/accept`, manager.token, {});
  assertEqualOrThrow(unpaid.status, 200, 'it can still be accepted');
  assertEqualOrThrow(
    one(
      `SELECT COUNT(*) AS n FROM bills WHERE order_id = ? AND payment_status = 'paid'`,
      unpaid.body.order.order_id,
    ).n,
    0,
    'and stays unpaid',
  );
  assertEqualOrThrow(
    one(`SELECT COUNT(*) AS n FROM payment_transaction_refs WHERE transaction_id = 'REF-DECLINE-1'`)
      .n,
    0,
    'no payment was recorded',
  );

  // ── Reject while claimed never charges ────────────────────────────────────
  const rejected = (await receive()).order;
  await runAsChannel('qr', 'test', () => manual.startManualPayment(rejected.id, bank.id));
  runAsChannel('manual', 'claim', () =>
    manual.claimManualPayment(rejected.gateway_order_id, 'REF-REJECT-1'),
  );
  const billsBefore = bills();
  await channel.rejectChannelOrder(rejected.id, manager.userId, { reason: 'closed' });
  assertEqualOrThrow(attempt(rejected.id).status, 'expired', 'the open payment is closed');
  assertEqualOrThrow(bills(), billsBefore, 'no bill was created');
  assertEqualOrThrow(
    one(`SELECT COUNT(*) AS n FROM payment_transaction_refs WHERE transaction_id = 'REF-REJECT-1'`)
      .n,
    0,
    'and nothing was charged',
  );

  // ── Expiry never charges ──────────────────────────────────────────────────
  const stale = (await receive()).order;
  await runAsChannel('qr', 'test', () => manual.startManualPayment(stale.id, bank.id));
  runAsChannel('manual', 'claim', () =>
    manual.claimManualPayment(stale.gateway_order_id, 'REF-STALE-1'),
  );
  run(
    `UPDATE online_payment_attempts SET expires_at = '2000-01-01 00:00:00' WHERE channel_order_id = ?`,
    stale.id,
  );
  run(`UPDATE channel_orders SET expires_at = '2000-01-01 00:00:00' WHERE id = ?`, stale.id);
  channel.sweepChannelOrders();
  assertEqualOrThrow(attempt(stale.id).status, 'expired', 'an unconfirmed claim expires');
  assertEqualOrThrow(
    one('SELECT status AS s FROM channel_orders WHERE id = ?', stale.id).s,
    'expired',
    'with its order',
  );
  assertEqualOrThrow(
    await refusal(() => manual.claimManualPayment(stale.gateway_order_id, 'REF-STALE-2')),
    'payment_not_open',
    'and cannot be claimed again',
  );

  // ── Reject after confirmation needs a manual refund, never a provider call ─
  const paid = (await receive()).order;
  await runAsChannel('qr', 'test', () => manual.startManualPayment(paid.id, bank.id));
  runAsChannel('manual', 'claim', () =>
    manual.claimManualPayment(paid.gateway_order_id, 'REF-PAID-1'),
  );
  await call('POST', `/api/channel-orders/${paid.id}/payment/confirm`, manager.token);
  await channel.rejectChannelOrder(paid.id, manager.userId, { reason: 'closed' });
  assertEqualOrThrow(
    attempt(paid.id).status,
    'needs_attention',
    'a confirmed payment on a rejected order is flagged',
  );
  assertEqualOrThrow(attempt(paid.id).last_error, 'manual_refund_required', 'for a manual refund');

  // ── Confirm after the order was already accepted records immediately ──────
  const late = (await receive()).order;
  await runAsChannel('qr', 'test', () => manual.startManualPayment(late.id, bank.id));
  const lateAccepted = await call(
    'POST',
    `/api/channel-orders/${late.id}/accept`,
    manager.token,
    {},
  );
  assertEqualOrThrow(lateAccepted.status, 200, 'accepted unpaid');
  runAsChannel('manual', 'claim', () =>
    manual.claimManualPayment(late.gateway_order_id, 'REF-LATE-1'),
  );
  const early = await call('POST', `/api/channel-orders/${late.id}/payment/confirm`, manager.token);
  assertEqualOrThrow(early.status, 409, 'confirming before the bill exists is refused');
  assertEqualOrThrow(attempt(late.id).status, 'pending', 'and leaves the claim open');
  const generated = await call('POST', '/api/bills/generate', manager.token, {
    order_id: lateAccepted.body.order.order_id,
  });
  assertEqualOrThrow(
    generated.status < 300,
    true,
    `bill generated: ${JSON.stringify(generated.body)}`,
  );
  const lateConfirm = await call(
    'POST',
    `/api/channel-orders/${late.id}/payment/confirm`,
    manager.token,
  );
  assertEqualOrThrow(lateConfirm.status, 200, `late confirm: ${JSON.stringify(lateConfirm.body)}`);
  assertEqualOrThrow(
    one(
      'SELECT payment_status AS s FROM bills WHERE order_id = ?',
      lateAccepted.body.order.order_id,
    ).s,
    'paid',
    'the payment is recorded as soon as it is confirmed',
  );

  // ── Two requests starting the same payment open one attempt ───────────────
  const racing = (await receive()).order;
  const [startedA, startedB] = await runAsChannel('qr', 'test', () =>
    Promise.all([
      manual.startManualPayment(racing.id, bank.id),
      manual.startManualPayment(racing.id, bank.id),
    ]),
  );
  assertEqualOrThrow(startedA.amount, startedB.amount, 'both get the same instructions');
  assertEqualOrThrow(
    one('SELECT COUNT(*) AS n FROM online_payment_attempts WHERE channel_order_id = ?', racing.id)
      .n,
    1,
    'and only one attempt exists',
  );

  // ── Accepting keeps the payment open for the customer's reference ─────────
  const sqlTime = (ms: number) => new Date(ms).toISOString().slice(0, 19).replace('T', ' ');
  const waiting = (await receive()).order;
  await runAsChannel('qr', 'test', () => manual.startManualPayment(waiting.id, bank.id));
  const soon = sqlTime(Date.now() + 60_000);
  run(
    `UPDATE online_payment_attempts SET expires_at = ? WHERE channel_order_id = ?`,
    soon,
    waiting.id,
  );
  run(`UPDATE channel_orders SET expires_at = ? WHERE id = ?`, soon, waiting.id);
  const waitingAccepted = await call(
    'POST',
    `/api/channel-orders/${waiting.id}/accept`,
    manager.token,
    {},
  );
  assertEqualOrThrow(waitingAccepted.status, 200, 'accepted before the customer sent a reference');
  assertOrThrow(
    attempt(waiting.id).expires_at > sqlTime(Date.now() + 5 * 60_000),
    'the payment outlives the inbox review deadline',
  );
  assertEqualOrThrow(
    runAsChannel('manual', 'claim', () =>
      manual.claimManualPayment(waiting.gateway_order_id, 'REF-WAIT-1'),
    ).claimed,
    true,
    'and the customer can still send a reference',
  );

  // ── A refused settlement keeps a mismatch flagged ─────────────────────────
  const drift = (await receive()).order;
  await runAsChannel('qr', 'test', () => manual.startManualPayment(drift.id, bank.id));
  const driftAccepted = await call(
    'POST',
    `/api/channel-orders/${drift.id}/accept`,
    manager.token,
    {},
  );
  await call('POST', '/api/bills/generate', manager.token, {
    order_id: driftAccepted.body.order.order_id,
  });
  runAsChannel('manual', 'claim', () =>
    manual.claimManualPayment(drift.gateway_order_id, 'REF-DRIFT-1'),
  );
  run(`UPDATE bills SET total = total + 1 WHERE order_id = ?`, driftAccepted.body.order.order_id);
  const driftConfirm = await call(
    'POST',
    `/api/channel-orders/${drift.id}/payment/confirm`,
    manager.token,
  );
  assertEqualOrThrow(driftConfirm.status, 409, 'the cashier is told it was refused');
  assertEqualOrThrow(attempt(drift.id).status, 'needs_attention', 'the money stays flagged');
  assertEqualOrThrow(paymentState(drift.id), 'needs_attention', 'and staff keep seeing it');

  // ── A standard QR carries the exact amount ────────────────────────────────
  db_.upsertSettings({ currency: 'INR' });
  const upi = manual.saveManualMethod({
    name: 'UPI',
    qrKind: 'upi',
    qrAccount: 'cafe@okbank',
    qrPayeeName: 'Manual Cafe',
  });
  const inr = (await receive()).order;
  const upiShown = await runAsChannel('qr', 'test', () =>
    manual.startManualPayment(inr.id, upi.id),
  );
  const svg = Buffer.from(upiShown.qr_svg_base64, 'base64').toString('utf8');
  assertOrThrow(svg.startsWith('<?xml') || svg.startsWith('<svg'), 'the QR is an SVG image');
  assertEqualOrThrow(upiShown.amount, '9.00', 'with the exact POS amount');
  assertEqualOrThrow(
    await refusal(() =>
      manual.saveManualMethod({ name: 'Bad', qrKind: 'upi', qrAccount: 'nope', qrPayeeName: 'X' }),
    ),
    'invalid_qr_account',
    'a malformed account is refused',
  );
  db_.upsertSettings({ currency: 'USD' });

  // ── Migration: fresh and upgrade path ─────────────────────────────────────
  const migration = db_.MIGRATIONS.find((entry: any) => entry.name === 'add_online_payments');
  const columns = (table: string) =>
    db()
      .prepare(`PRAGMA table_info(${table})`)
      .all()
      .map((column: any) => column.name);
  for (const column of ['customer_reference', 'claimed_at']) {
    assertOrThrow(
      columns('online_payment_attempts').includes(column),
      `fresh database has attempts.${column}`,
    );
  }
  for (const column of ['qr_kind', 'qr_account', 'qr_payee_name', 'sort_order']) {
    assertOrThrow(
      columns('manual_payment_methods').includes(column),
      `fresh database has methods.${column}`,
    );
  }
  db().exec('DROP TABLE online_payment_attempts');
  db().exec('DROP TABLE online_payment_events');
  db().exec('DROP TABLE manual_payment_methods');
  migration.up();
  assertOrThrow(
    columns('online_payment_attempts').includes('customer_reference'),
    'the migration creates attempts.customer_reference',
  );
  assertOrThrow(
    columns('manual_payment_methods').includes('qr_kind'),
    'the migration creates methods.qr_kind',
  );
  migration.up();
  assertEqualOrThrow(
    one('SELECT COUNT(*) AS n FROM manual_payment_methods').n,
    0,
    'running the migration again keeps what exists',
  );

  // ── Migration v140: pre-3-decimal LYD minor units scale x10 on upgrade ────
  const { fromMinorUnits } = require('../main/services/online-payments/money');
  const nowTs = db_.now();
  run(
    `INSERT INTO online_payment_attempts
       (id, channel_order_id, provider_id, provider_reference, amount_minor, currency, status, expires_at, created_at, updated_at)
     VALUES
       ('lyd-legacy', ?, 'manual', 'man-lyd-legacy', '125', 'LYD', 'pending', ?, ?, ?),
       ('lyd-zero', ?, 'manual', 'man-lyd-zero', '0', 'LYD', 'pending', ?, ?, ?),
       ('usd-legacy', ?, 'manual', 'man-usd-legacy', '125', 'USD', 'pending', ?, ?, ?)`,
    first.id,
    nowTs,
    nowTs,
    nowTs,
    first.id,
    nowTs,
    nowTs,
    nowTs,
    first.id,
    nowTs,
    nowTs,
    nowTs,
  );
  db().pragma('user_version = 139');
  db_.closeDatabase();
  db_.initDatabase();
  assertEqualOrThrow(
    one(`SELECT amount_minor FROM online_payment_attempts WHERE id = 'lyd-legacy'`).amount_minor,
    '1250',
    'v140 scales existing LYD minor units from 2 decimals to 3 decimals',
  );
  assertEqualOrThrow(
    fromMinorUnits(
      one(`SELECT amount_minor FROM online_payment_attempts WHERE id = 'lyd-legacy'`).amount_minor,
      'LYD',
    ),
    '1.250',
    'migrated LYD amount formats back to the original 1.250 value',
  );
  assertEqualOrThrow(
    one(`SELECT amount_minor FROM online_payment_attempts WHERE id = 'lyd-zero'`).amount_minor,
    '0',
    'v140 keeps zero LYD amount_minor as 0',
  );
  assertEqualOrThrow(
    one(`SELECT amount_minor FROM online_payment_attempts WHERE id = 'usd-legacy'`).amount_minor,
    '125',
    'v140 leaves non-LYD currencies untouched',
  );
  const latestVersion = db_.MIGRATIONS[db_.MIGRATIONS.length - 1].version;
  const upgradedVersion = db().pragma('user_version', { simple: true });
  assertOrThrow(upgradedVersion >= 140, 'v140 advances user_version to at least 140');
  assertEqualOrThrow(
    upgradedVersion,
    latestVersion,
    'v140 advances user_version to the latest registered migration version',
  );

  // ── Demo mode offers the simulator only ───────────────────────────────────
  activateDemoRuntime(userData);
  assertEqualOrThrow(manual.publicManualMethods().length, 0, 'Demo offers no manual method');
  assertEqualOrThrow(
    await refusal(() => manual.saveManualMethod({ name: 'Demo', instructions: 'x' })),
    'demo_mode',
    'and refuses to configure one',
  );
  deactivateDemoRuntime();

  await stopServer();
  db_.closeDatabase();
  console.log('Manual-confirm payment tests passed');
  process.exit(0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
