/**
 * State-machine regression suite for orders, bills, online/manual payments,
 * channel orders, cash shifts, and day-close transitions.
 */

const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createHmac } = require('crypto');

const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-sm-orders-payments-shifts-'));
const kotPrintCalls: Array<{ orderId: unknown; productIds: string[] }> = [];
const electronApp = { isPackaged: false, getPath: () => userData, getVersion: () => 'test' };
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron') {
    return {
      app: electronApp,
      safeStorage: {
        isEncryptionAvailable: () => true,
        encryptString: (value: string) => Buffer.from(value, 'utf8'),
        decryptString: (value: Buffer) => value.toString('utf8'),
      },
    };
  }
  const loaded = originalLoad.apply(this, [request, parent, isMain]);
  if (
    typeof request === 'string' &&
    (request.endsWith('/printers/thermal') || request.endsWith('\\printers\\thermal')) &&
    loaded &&
    typeof loaded.printKOTDetailed === 'function' &&
    !(loaded as any).__smKotWrapped
  ) {
    loaded.printKOTDetailed = async function (order: any, items: any[]) {
      kotPrintCalls.push({
        orderId: order?.id,
        productIds: Array.isArray(items) ? items.map((i) => String(i.product_id)) : [],
      });
      return { ok: true, warnings: [] };
    };
    (loaded as any).__smKotWrapped = true;
  }
  return loaded;
};

process.env.NODE_ENV = 'test';
process.env.PORT = String(22_000 + Math.floor(Math.random() * 18_000));
delete process.env.JWT_SECRET;
process.env.FLO_E2E_DB_PATH = path.join(userData, 'flo.db');

const {
  seedOwnerUser,
  seedCategory,
  seedProduct,
  seedTable,
  assertOrThrow,
  assertEqualOrThrow,
} = require('./helpers/test-setup');
const db_ = require('../main/db');
const { startServer, stopServer } = require('../main/server');
const { getServerPort } = require('../main/server-state');
const { runAsChannel } = require('../main/services/change-context');
const { releaseScheduledOrder } = require('../main/services/scheduled-orders');
const channel = require('../main/services/channel-orders');
const lifecycle = require('../main/services/online-payments/lifecycle');
const manual = require('../main/services/online-payments/manual');
const { GatewayConnector } = require('../main/services/gateway/connector');
const { NO_CASH_SESSION_ID } = require('../main/services/shift-session-gate');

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
let channelSeq = 0;

function simulatorWebhook(reference: string, id: string, state: string) {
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
}

async function receiveQrOrder(overrides: Record<string, unknown> = {}) {
  return runAsChannel('qr', 'QR ordering', () =>
    channel.receiveChannelOrder({
      gateway_order_id: `sm-pay-${(channelSeq += 1)}`,
      source: 'qr',
      order_type: 'takeaway',
      items: [{ product_id: 'prod-sm-1', quantity: 1 }],
      payment_intent: 'pay_now',
      ...overrides,
    }),
  );
}

function billPaidEventCount(billId: string | number): number {
  const row = one(
    `SELECT COUNT(*) AS n
     FROM integration_events
     WHERE type = 'bill.paid' AND json_extract(data_json, '$.entity_id') = ?`,
    String(billId),
  );
  return Number(row?.n ?? 0);
}

async function expectErrorCode(fn: () => Promise<unknown>, expectedStatus: number, label: string) {
  let caught: any = null;
  try {
    await fn();
  } catch (err) {
    caught = err;
  }
  assertOrThrow(caught !== null, `${label}: expected error to be thrown`);
  assertEqualOrThrow(caught.status ?? caught.statusCode, expectedStatus, `${label}: status`);
  return caught;
}

async function main() {
  db_.initDatabase();
  await startServer();
  const base = `http://127.0.0.1:${getServerPort()}`;

  const owner = seedOwnerUser(db());
  const call = async (method: string, url: string, body?: unknown) => {
    const response = await fetch(`${base}${url}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        Connection: 'close',
        Authorization: `Bearer ${owner.token}`,
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: response.status, body: await response.json().catch(() => ({})) };
  };

  db_.upsertSettings({
    country: 'US',
    currency: 'USD',
    taxes_enabled: 'false',
    discount_mode: 'both',
    discount_max_amount: '0',
    discount_max_percentage: '0',
    discount_requires_approval: 'false',
    kds_enabled: 'false',
    kitchen_delivery_enforcement: 'false',
    require_open_shift: 'false',
    scheduled_orders_enabled: 'true',
    split_checks_enabled: 'true',
    multi_counter_enabled: 'true',
    timezone: 'UTC',
    online_payment_provider: 'simulator',
    online_payment_enabled: '1',
    onboarding_completed: 'true',
  });

  seedCategory(db(), 'cat-sm', 'State Machine Menu');
  seedProduct(db(), 'prod-sm-1', 'cat-sm', 'Espresso', 100, {
    track_inventory: 1,
    stock_quantity: 50,
  });
  seedProduct(db(), 'prod-sm-2', 'cat-sm', 'Croissant', 60, {
    track_inventory: 1,
    stock_quantity: 50,
  });
  seedProduct(db(), 'prod-sm-3', 'cat-sm', 'Tea', 40, {
    track_inventory: 1,
    stock_quantity: 50,
  });
  seedTable(db(), 'tbl-sm-1', 11);
  seedTable(db(), 'tbl-sm-2', 12);
  seedTable(db(), 'tbl-sm-3', 13);
  seedTable(db(), 'tbl-sm-4', 14);

  // Scheduled order release skips refunded & void_adjustment items and excludes them from KOT printing
  console.log('Running scheduled release terminal-item & KOT checks...');
  {
    const future = new Date(Date.now() + 2 * 60 * 60 * 1000).toISOString().slice(0, 16);
    const created = await call('POST', '/api/orders', {
      type: 'takeaway',
      scheduled_for: future,
      items: [
        { product_id: 'prod-sm-1', quantity: 2 },
        { product_id: 'prod-sm-2', quantity: 3 },
        { product_id: 'prod-sm-3', quantity: 4 },
      ],
    });
    assertEqualOrThrow(created.status, 201, 'SM-1: create scheduled order');
    const orderId = created.body.order.id;

    // Mark prod-sm-2 as refunded and prod-sm-3 as void_adjustment before release
    const items = db()
      .prepare('SELECT id, product_id FROM order_items WHERE order_id = ?')
      .all(orderId) as Array<{ id: string; product_id: string }>;
    const item1 = items.find((i) => i.product_id === 'prod-sm-1')!;
    const item2 = items.find((i) => i.product_id === 'prod-sm-2')!;
    const item3 = items.find((i) => i.product_id === 'prod-sm-3')!;
    run("UPDATE order_items SET status = 'refunded' WHERE id = ?", item2.id);
    run("UPDATE order_items SET status = 'void_adjustment' WHERE id = ?", item3.id);

    const stockBefore1 = one(
      'SELECT stock_quantity AS q FROM products WHERE id = ?',
      'prod-sm-1',
    ).q;
    const stockBefore2 = one(
      'SELECT stock_quantity AS q FROM products WHERE id = ?',
      'prod-sm-2',
    ).q;
    const stockBefore3 = one(
      'SELECT stock_quantity AS q FROM products WHERE id = ?',
      'prod-sm-3',
    ).q;

    // Seed a backend printer and enable auto KOT printing to verify terminal items never reach KOT.
    db_.upsertSettings({ kot_printing_enabled: 'true', auto_print_kot: 'true' });
    run(
      `INSERT INTO printers (id, name, connection_type, ip_address, port, paper_width, text_size, is_default, cash_drawer_pulse_enabled, created_at, updated_at)
       VALUES ('prt-sm-1', 'Kitchen Thermal', 'network', '127.0.0.1', 9100, 'cols-42', 'normal', 1, 0, datetime('now'), datetime('now'))`,
    );
    kotPrintCalls.length = 0;

    const release = await releaseScheduledOrder(db(), orderId, {
      trigger: 'manual',
      actorUserId: owner.userId,
      autoPrintKot: true,
    });
    assertEqualOrThrow(release.outcome, 'released', 'SM-1: scheduled order releases');
    assertEqualOrThrow(release.kotAutoPrinted, true, 'SM-1: active kitchen item auto-printed KOT');
    const printedProducts = kotPrintCalls
      .filter((callEntry) => Number(callEntry.orderId) === Number(orderId))
      .flatMap((callEntry) => callEntry.productIds);
    assertEqualOrThrow(
      printedProducts.join(','),
      'prod-sm-1',
      'SM-1: KOT includes only active kitchen item, excluding refunded and void_adjustment items',
    );
    db_.upsertSettings({ auto_print_kot: 'false' });

    const after1 = one('SELECT status FROM order_items WHERE id = ?', item1.id).status;
    const after2 = one('SELECT status FROM order_items WHERE id = ?', item2.id).status;
    const after3 = one('SELECT status FROM order_items WHERE id = ?', item3.id).status;
    assertOrThrow(
      after1 === 'pending' || after1 === 'served',
      `SM-1: active item released (got ${after1})`,
    );
    assertEqualOrThrow(after2, 'refunded', 'SM-1: refunded item NOT resurrected');
    assertEqualOrThrow(after3, 'void_adjustment', 'SM-1: void_adjustment item NOT resurrected');

    const stockAfter1 = one('SELECT stock_quantity AS q FROM products WHERE id = ?', 'prod-sm-1').q;
    const stockAfter2 = one('SELECT stock_quantity AS q FROM products WHERE id = ?', 'prod-sm-2').q;
    const stockAfter3 = one('SELECT stock_quantity AS q FROM products WHERE id = ?', 'prod-sm-3').q;
    assertEqualOrThrow(stockAfter1, stockBefore1 - 2, 'SM-1: active item stock deducted once');
    assertEqualOrThrow(stockAfter2, stockBefore2, 'SM-1: refunded item stock untouched');
    assertEqualOrThrow(stockAfter3, stockBefore3, 'SM-1: void_adjustment item stock untouched');
  }

  // Terminal order guards on bill generate, split-check, and charges
  console.log('Running terminal order guards on bills routes...');
  {
    // (a) Cancelled dine-in order with existing bill: POST /api/bills/generate returns existing untouched
    const ord = await call('POST', '/api/orders', {
      type: 'dine_in',
      table_id: 'tbl-sm-3',
      items: [{ product_id: 'prod-sm-1', quantity: 1 }],
    });
    assertEqualOrThrow(ord.status, 201, 'SM-2a: create order');
    const billRes = await call('POST', '/api/bills/generate', { order_id: ord.body.order.id });
    assertEqualOrThrow(billRes.status, 201, 'SM-2a: initial bill generate');
    const billId = billRes.body.bill.id;

    // Cancel order directly (simulating cancelled order that already had an unpaid bill)
    run(
      "UPDATE orders SET status = 'cancelled', total = 0, subtotal = 0 WHERE id = ?",
      ord.body.order.id,
    );

    const regen = await call('POST', '/api/bills/generate', { order_id: ord.body.order.id });
    assertEqualOrThrow(regen.status, 200, 'SM-2a: regenerate on cancelled returns existing 200');
    assertEqualOrThrow(regen.body.bill.id, billId, 'SM-2a: returns same bill id');
    const billAfter = one('SELECT payment_status, total FROM bills WHERE id = ?', billId);
    assertEqualOrThrow(
      billAfter.payment_status,
      'unpaid',
      'SM-2a: cancelled order bill NOT auto-settled',
    );
    assertEqualOrThrow(billAfter.total, 100, 'SM-2a: cancelled order bill total NOT mutated');

    // (b) Split-check rejected on cancelled dine-in order
    const splitCancelled = await call('POST', `/api/bills/${billId}/split-check`, {
      checks: [
        { label: 'Guest 1', amount: 50 },
        { label: 'Guest 2', amount: 50 },
      ],
    });
    assertEqualOrThrow(splitCancelled.status, 409, 'SM-2b: split-check on cancelled returns 409');

    // (c) Completed dine-in order: split-check and PATCH /charges both rejected with 409
    const ord2 = await call('POST', '/api/orders', {
      type: 'dine_in',
      table_id: 'tbl-sm-4',
      items: [{ product_id: 'prod-sm-1', quantity: 2 }],
    });
    const bill2 = await call('POST', '/api/bills/generate', { order_id: ord2.body.order.id });
    run("UPDATE orders SET status = 'completed' WHERE id = ?", ord2.body.order.id);

    const splitCompleted = await call('POST', `/api/bills/${bill2.body.bill.id}/split-check`, {
      checks: [
        { label: 'Guest 1', amount: 100 },
        { label: 'Guest 2', amount: 100 },
      ],
    });
    assertEqualOrThrow(splitCompleted.status, 409, 'SM-2b: split-check on completed returns 409');

    const patchCharges = await call('PATCH', `/api/bills/${bill2.body.bill.id}/charges`, {
      charge_id: 'service_charge',
      waived: true,
    });
    assertEqualOrThrow(patchCharges.status, 409, 'SM-2c: PATCH charges on completed returns 409');
    assertEqualOrThrow(
      patchCharges.body.error,
      'Charges cannot be changed on a completed order',
      'SM-2c: PATCH charges reports completed-order rejection',
    );
  }

  // Active order with paid bill rejects item/discount mutations & paid dine-in rejects convert-to-takeaway
  console.log('Running paid-bill guards on active orders & convert-to-takeaway...');
  {
    const ord = await call('POST', '/api/orders', {
      type: 'takeaway',
      items: [{ product_id: 'prod-sm-1', quantity: 1 }],
    });
    assertEqualOrThrow(ord.status, 201, 'SM-3a: create order');
    const billRes = await call('POST', '/api/bills/generate', { order_id: ord.body.order.id });
    assertEqualOrThrow(billRes.status, 201, 'SM-3a: generate bill');

    // Simulate active kitchen order whose bill is already paid (pay-first flow)
    run(
      "UPDATE bills SET payment_status = 'paid', paid_amount = total, balance = 0, paid_at = datetime('now') WHERE id = ?",
      billRes.body.bill.id,
    );
    const itemId = one('SELECT id FROM order_items WHERE order_id = ?', ord.body.order.id).id;

    const addItem = await call('POST', `/api/orders/${ord.body.order.id}/items`, {
      items: [{ product_id: 'prod-sm-2', quantity: 1 }],
    });
    assertEqualOrThrow(addItem.status, 409, 'SM-3a: add items to order with paid bill -> 409');

    const orderDisc = await call('POST', `/api/orders/${ord.body.order.id}/discount`, {
      discount_type: 'amount',
      discount_value: 10,
    });
    assertEqualOrThrow(orderDisc.status, 409, 'SM-3a: order discount with paid bill -> 409');

    const itemDisc = await call(
      'POST',
      `/api/orders/${ord.body.order.id}/items/${itemId}/discount`,
      {
        discount_type: 'amount',
        discount_value: 10,
      },
    );
    assertEqualOrThrow(itemDisc.status, 409, 'SM-3a: item discount with paid bill -> 409');

    // (b) Partially paid dine-in awaiting-payment order cannot convert to takeaway
    const dineIn = await call('POST', '/api/orders', {
      type: 'dine_in',
      table_id: 'tbl-sm-1',
      dispatch_policy: 'on_payment',
      items: [{ product_id: 'prod-sm-1', quantity: 2 }],
    });
    assertEqualOrThrow(dineIn.status, 201, 'SM-3b: create on_payment dine-in order');
    const dineBill = await call('POST', '/api/bills/generate', { order_id: dineIn.body.order.id });
    assertOrThrow(
      dineBill.status === 200 || dineBill.status === 201,
      `SM-3b: generate/fetch bill for dine-in order (got ${dineBill.status})`,
    );
    const partPay = await call('POST', `/api/bills/${dineBill.body.bill.id}/payment`, {
      amount: 50,
      method: 'cash',
    });
    assertEqualOrThrow(partPay.status, 200, 'SM-3b: partial payment recorded');

    const convert = await call(
      'PATCH',
      `/api/orders/${dineIn.body.order.id}/convert-to-takeaway`,
      {},
    );
    assertEqualOrThrow(
      convert.status,
      409,
      'SM-3b: partially paid on_payment dine-in convert-to-takeaway -> 409',
    );
    assertEqualOrThrow(
      convert.body.code,
      'SCHEDULED_ORDER_PAID',
      'SM-3b: returns SCHEDULED_ORDER_PAID error code',
    );
  }

  // Exact-balance settlement emits `bill.paid` across bill, order, and item discount paths
  console.log('Running exact-balance settlement bill.paid checks...');
  {
    // Path 1: POST /api/bills/:id/applyDiscount
    const o1 = await call('POST', '/api/orders', {
      type: 'takeaway',
      items: [{ product_id: 'prod-sm-1', quantity: 1 }],
    });
    const b1 = await call('POST', '/api/bills/generate', { order_id: o1.body.order.id });
    await call('POST', `/api/bills/${b1.body.bill.id}/payment`, {
      amount: 60,
      method: 'cash',
    });
    const d1 = await call('POST', `/api/bills/${b1.body.bill.id}/applyDiscount`, {
      type: 'amount',
      value: 40,
      reason: 'SM-4 test',
    });
    assertEqualOrThrow(d1.status, 200, 'SM-4 (bill discount): exact-balance settles');
    assertEqualOrThrow(
      one('SELECT payment_status FROM bills WHERE id = ?', b1.body.bill.id).payment_status,
      'paid',
      'SM-4 (bill discount): bill marked paid',
    );
    assertEqualOrThrow(
      billPaidEventCount(b1.body.bill.id),
      1,
      'SM-4 (bill discount): bill.paid domain event emitted',
    );

    // Path 2: POST /api/orders/:id/discount
    const o2 = await call('POST', '/api/orders', {
      type: 'takeaway',
      items: [{ product_id: 'prod-sm-1', quantity: 1 }],
    });
    const b2 = await call('POST', '/api/bills/generate', { order_id: o2.body.order.id });
    await call('POST', `/api/bills/${b2.body.bill.id}/payment`, {
      amount: 70,
      method: 'cash',
    });
    const d2 = await call('POST', `/api/orders/${o2.body.order.id}/discount`, {
      discount_type: 'amount',
      discount_value: 30,
    });
    assertEqualOrThrow(d2.status, 200, 'SM-4 (order discount): exact-balance settles');
    assertEqualOrThrow(
      one('SELECT payment_status FROM bills WHERE id = ?', b2.body.bill.id).payment_status,
      'paid',
      'SM-4 (order discount): bill marked paid',
    );
    assertEqualOrThrow(
      billPaidEventCount(b2.body.bill.id),
      1,
      'SM-4 (order discount): bill.paid domain event emitted',
    );

    // Path 3: POST /api/orders/:id/items/:itemId/discount
    const o3 = await call('POST', '/api/orders', {
      type: 'takeaway',
      items: [{ product_id: 'prod-sm-1', quantity: 1 }],
    });
    const b3 = await call('POST', '/api/bills/generate', { order_id: o3.body.order.id });
    await call('POST', `/api/bills/${b3.body.bill.id}/payment`, {
      amount: 80,
      method: 'cash',
    });
    const item3Id = one('SELECT id FROM order_items WHERE order_id = ?', o3.body.order.id).id;
    const d3 = await call('POST', `/api/orders/${o3.body.order.id}/items/${item3Id}/discount`, {
      discount_type: 'amount',
      discount_value: 20,
    });
    assertEqualOrThrow(d3.status, 200, 'SM-4 (item discount): exact-balance settles');
    assertEqualOrThrow(
      one('SELECT payment_status FROM bills WHERE id = ?', b3.body.bill.id).payment_status,
      'paid',
      'SM-4 (item discount): bill marked paid',
    );
    assertEqualOrThrow(
      billPaidEventCount(b3.body.bill.id),
      1,
      'SM-4 (item discount): bill.paid domain event emitted',
    );
  }

  // Online payment lifecycle state-machine invariants
  console.log('Running online payment lifecycle guards...');
  {
    const futureExp = new Date(Date.now() + 60 * 60 * 1000)
      .toISOString()
      .slice(0, 19)
      .replace('T', ' ');

    // Refunding a paid attempt while another attempt is needs_attention keeps payment_state = 'needs_attention'
    const ordA = (await receiveQrOrder()).order;
    await lifecycle.createOnlineCheckout(ordA.id);
    await lifecycle.processOnlinePaymentWebhook(
      simulatorWebhook(`flo-${ordA.id}`, `ev-a1-pay`, 'succeeded'),
    );
    const attA1 = one('SELECT * FROM online_payment_attempts WHERE channel_order_id = ?', ordA.id);
    // Insert an older unresolved needs_attention attempt before queuing refund on attA1
    run(
      `INSERT INTO online_payment_attempts
         (id, channel_order_id, provider_id, provider_reference, amount_minor, currency, status, expires_at, last_error, created_at, updated_at)
       VALUES (?, ?, 'simulator', ?, ?, 'USD', 'needs_attention', ?, 'duplicate_payment', datetime('now', '-5 seconds'), datetime('now', '-5 seconds'))`,
      'att-a0',
      ordA.id,
      `sim-a0-${ordA.id}`,
      attA1.amount_minor,
      futureExp,
    );
    run("UPDATE channel_orders SET payment_state = 'needs_attention' WHERE id = ?", ordA.id);
    db_.withTxn(() => lifecycle.requestRefund(ordA.id, 'reconcile first'));
    const refOutcome = await lifecycle.refundOnlinePayment(ordA.id);
    assertEqualOrThrow(refOutcome, 'refunded', 'SM-5a: first attempt refunded');
    assertEqualOrThrow(
      one('SELECT payment_state FROM channel_orders WHERE id = ?', ordA.id).payment_state,
      'needs_attention',
      'SM-5a: channel order remains needs_attention while another attempt still needs_attention',
    );

    // openCheckout checks all attempts (older needs_attention blocks even if newer attempt expired)
    run(
      `INSERT INTO online_payment_attempts
         (id, channel_order_id, provider_id, provider_reference, amount_minor, currency, status, expires_at, created_at, updated_at)
       VALUES (?, ?, 'simulator', ?, ?, 'USD', 'expired', ?, datetime('now', '+5 seconds'), datetime('now', '+5 seconds'))`,
      'att-a3-expired',
      ordA.id,
      `sim-a3-${ordA.id}`,
      attA1.amount_minor,
      futureExp,
    );
    await expectErrorCode(
      () => lifecycle.createOnlineCheckout(ordA.id),
      409,
      'SM-5b: createOnlineCheckout blocked by older needs_attention attempt',
    );
    assertEqualOrThrow(
      one('SELECT payment_state FROM channel_orders WHERE id = ?', ordA.id).payment_state,
      'needs_attention',
      'SM-5b: channel order payment_state preserved',
    );

    // Duplicate payment succeeding while an earlier attempt is needs_attention keeps payment_state = 'needs_attention'
    const ordC = (await receiveQrOrder()).order;
    await lifecycle.createOnlineCheckout(ordC.id);
    const attC1 = one('SELECT * FROM online_payment_attempts WHERE channel_order_id = ?', ordC.id);
    run(
      `INSERT INTO online_payment_attempts
         (id, channel_order_id, provider_id, provider_reference, amount_minor, currency, status, expires_at, last_error, created_at, updated_at)
       VALUES (?, ?, 'simulator', ?, ?, 'USD', 'needs_attention', ?, 'amount_mismatch', datetime('now', '-5 seconds'), datetime('now', '-5 seconds'))`,
      'att-c0-attention',
      ordC.id,
      `sim-c0-${ordC.id}`,
      attC1.amount_minor,
      futureExp,
    );
    run("UPDATE channel_orders SET payment_state = 'needs_attention' WHERE id = ?", ordC.id);

    await lifecycle.processOnlinePaymentWebhook(
      simulatorWebhook(`flo-${ordC.id}`, `ev-c2-${ordC.id}`, 'succeeded'),
    );
    assertEqualOrThrow(
      one('SELECT status FROM online_payment_attempts WHERE id = ?', attC1.id).status,
      'needs_attention',
      'SM-5c: second attempt flagged needs_attention (duplicate_payment)',
    );
    assertEqualOrThrow(
      one('SELECT payment_state FROM channel_orders WHERE id = ?', ordC.id).payment_state,
      'needs_attention',
      'SM-5c: channel order payment_state NOT downgraded to paid',
    );

    // External provider refund webhook on pending_review vs accepted order
    const ordD1 = (await receiveQrOrder()).order;
    await lifecycle.createOnlineCheckout(ordD1.id);
    await lifecycle.processOnlinePaymentWebhook(
      simulatorWebhook(`flo-${ordD1.id}`, `ev-d1-pay`, 'succeeded'),
    );
    assertEqualOrThrow(
      one('SELECT payment_state FROM channel_orders WHERE id = ?', ordD1.id).payment_state,
      'paid',
      'SM-5d1: paid before external refund',
    );
    await lifecycle.processOnlinePaymentWebhook(
      simulatorWebhook(`flo-${ordD1.id}`, `ev-d1-ref`, 'refunded'),
    );
    assertEqualOrThrow(
      one('SELECT status FROM online_payment_attempts WHERE channel_order_id = ?', ordD1.id).status,
      'refunded',
      'SM-5d1: pending_review attempt transitions to refunded',
    );
    assertEqualOrThrow(
      one('SELECT payment_state FROM channel_orders WHERE id = ?', ordD1.id).payment_state,
      'pay_later',
      'SM-5d1: pending_review payment_state resets to pay_later after external refund',
    );

    // Now test external refund AFTER acceptance
    const ordD2 = (await receiveQrOrder()).order;
    await lifecycle.createOnlineCheckout(ordD2.id);
    await lifecycle.processOnlinePaymentWebhook(
      simulatorWebhook(`flo-${ordD2.id}`, `ev-d2-pay`, 'succeeded'),
    );
    await channel.acceptChannelOrder(ordD2.id, { userId: owner.userId });
    assertEqualOrThrow(
      one('SELECT status FROM channel_orders WHERE id = ?', ordD2.id).status,
      'accepted',
      'SM-5d2: channel order accepted',
    );
    await lifecycle.processOnlinePaymentWebhook(
      simulatorWebhook(`flo-${ordD2.id}`, `ev-d2-ref`, 'refunded'),
    );
    const attD2 = one(
      'SELECT status, last_error FROM online_payment_attempts WHERE channel_order_id = ?',
      ordD2.id,
    );
    assertEqualOrThrow(
      attD2.status,
      'needs_attention',
      'SM-5d2: external refund after accept flags attempt needs_attention',
    );
    assertEqualOrThrow(
      attD2.last_error,
      'refunded_after_accept',
      'SM-5d2: records refunded_after_accept reason',
    );
    assertEqualOrThrow(
      one('SELECT payment_state FROM channel_orders WHERE id = ?', ordD2.id).payment_state,
      'needs_attention',
      'SM-5d2: channel order flagged needs_attention',
    );

    // Out-of-order / duplicate webhook on already-accepted order does not overwrite last_error
    run("UPDATE channel_orders SET last_error = 'prior_note' WHERE id = ?", ordD2.id);
    await lifecycle.processOnlinePaymentWebhook(
      simulatorWebhook(`flo-${ordD2.id}`, `ev-d2-replay`, 'succeeded'),
    );
    assertEqualOrThrow(
      one('SELECT last_error FROM channel_orders WHERE id = ?', ordD2.id).last_error,
      'prior_note',
      'SM-5e: no-op webhook does not clobber channel_orders.last_error',
    );

    // Late payment on rejected order with offline refund-capable provider surfaces refund_failed audit
    const simProvider = require('../main/services/online-payments/providers').paymentProvider(
      'simulator',
    );
    const origRefund = simProvider.refund.bind(simProvider);
    const ordF = (await receiveQrOrder()).order;
    await lifecycle.createOnlineCheckout(ordF.id);
    await channel.rejectChannelOrder(ordF.id, owner.userId, { reason: 'closed' });
    const refundFailedBefore = Number(
      one(
        "SELECT COUNT(*) AS n FROM audit_log WHERE action = 'online_payment.refund_failed' AND entity_id = ?",
        `flo-${ordF.id}`,
      )?.n ?? 0,
    );
    simProvider.refund = async () => {
      throw new Error('provider_offline');
    };
    try {
      await lifecycle.processOnlinePaymentWebhook(
        simulatorWebhook(`flo-${ordF.id}`, `ev-f-late`, 'succeeded'),
      );
    } finally {
      simProvider.refund = origRefund;
    }
    assertEqualOrThrow(
      one('SELECT payment_state FROM channel_orders WHERE id = ?', ordF.id).payment_state,
      'needs_attention',
      'SM-5f: failed auto-refund surfaces needs_attention',
    );
    assertEqualOrThrow(
      Number(
        one(
          "SELECT COUNT(*) AS n FROM audit_log WHERE action = 'online_payment.refund_failed' AND entity_id = ?",
          `flo-${ordF.id}`,
        )?.n ?? 0,
      ),
      refundFailedBefore + 1,
      'SM-5f: failed auto-refund records online_payment.refund_failed audit event',
    );

    // createOnlineCheckout refuses resuming pending attempt when earlier expired attempt succeeded
    const ordG = (await receiveQrOrder()).order;
    await lifecycle.createOnlineCheckout(ordG.id);
    run("UPDATE online_payment_attempts SET status = 'expired' WHERE id = ?", `flo-${ordG.id}`);
    await lifecycle.createOnlineCheckout(ordG.id);
    await lifecycle.processOnlinePaymentWebhook(
      simulatorWebhook(`flo-${ordG.id}`, `ev-g-late`, 'succeeded'),
    );
    await expectErrorCode(
      () => lifecycle.createOnlineCheckout(ordG.id),
      409,
      'SM-5g: createOnlineCheckout refuses pending resume after earlier attempt succeeded',
    );
    // Two late verified charges on a rejected order both receive automatic refund intents and per-attempt failure audits
    const ordTwoLate = (await receiveQrOrder()).order;
    await lifecycle.createOnlineCheckout(ordTwoLate.id);
    const lateRef1 = `flo-${ordTwoLate.id}`;
    run("UPDATE online_payment_attempts SET status = 'expired' WHERE id = ?", lateRef1);
    const lateRef2 = `flo-${ordTwoLate.id}-late2`;
    await simProvider.createCheckout({
      reference: lateRef2,
      amountMinor: '10000',
      currency: 'USD',
      description: 'Second checkout',
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    });
    run(
      `INSERT INTO online_payment_attempts
         (id, channel_order_id, provider_id, provider_reference, amount_minor, currency, status, checkout_url, expires_at, created_at, updated_at)
       VALUES (?, ?, 'simulator', ?, '10000', 'USD', 'expired', ?, ?, datetime('now', '+2 seconds'), datetime('now', '+2 seconds'))`,
      lateRef2,
      ordTwoLate.id,
      lateRef2,
      `flocafe-simulator://checkout/${lateRef2}`,
      futureExp,
    );
    await channel.rejectChannelOrder(ordTwoLate.id, owner.userId, { reason: 'out_of_stock' });

    // Simulate offline refund provider so first attempt stays refund_pending when second late success arrives
    simProvider.refund = async () => {
      throw new Error('provider_temporarily_unavailable');
    };
    try {
      await lifecycle.processOnlinePaymentWebhook(
        simulatorWebhook(lateRef1, `ev-twolate-1`, 'succeeded'),
      );
      await lifecycle.processOnlinePaymentWebhook(
        simulatorWebhook(lateRef2, `ev-twolate-2`, 'succeeded'),
      );
    } finally {
      simProvider.refund = origRefund;
    }

    const lateAtt1 = one(
      'SELECT status, last_error FROM online_payment_attempts WHERE id = ?',
      lateRef1,
    );
    const lateAtt2 = one(
      'SELECT status, last_error FROM online_payment_attempts WHERE id = ?',
      lateRef2,
    );
    assertEqualOrThrow(
      lateAtt1.last_error,
      'refund_pending',
      'first late charge queued refund_pending',
    );
    assertEqualOrThrow(
      lateAtt2.last_error,
      'refund_pending',
      'second late charge queued refund_pending instead of duplicate_payment',
    );
    assertEqualOrThrow(
      Number(
        one(
          "SELECT COUNT(*) AS n FROM audit_log WHERE action = 'online_payment.refund_failed' AND entity_id = ?",
          lateRef1,
        )?.n ?? 0,
      ),
      1,
      'first late charge recorded its own refund_failed audit',
    );
    assertEqualOrThrow(
      Number(
        one(
          "SELECT COUNT(*) AS n FROM audit_log WHERE action = 'online_payment.refund_failed' AND entity_id = ?",
          lateRef2,
        )?.n ?? 0,
      ),
      1,
      'second late charge recorded its own refund_failed audit',
    );
    await lifecycle.retryPendingRefunds();
    assertEqualOrThrow(
      one('SELECT status FROM online_payment_attempts WHERE id = ?', lateRef1).status,
      'refunded',
      'first late charge refunded on retry',
    );
    assertEqualOrThrow(
      one('SELECT status FROM online_payment_attempts WHERE id = ?', lateRef2).status,
      'refunded',
      'second late charge refunded on retry',
    );

    // Gateway duplicate order.submit replay never returns a stale pending checkout URL once an older attempt succeeded
    db_.upsertSettings({
      ordering_site_settings: JSON.stringify({ mode: 'ordering', counter_ordering: true }),
    });
    const gwGatewayId = `gw-replay-${Date.now()}`;
    const gwSubmission = {
      gateway_order_id: gwGatewayId,
      source: 'qr',
      order_type: 'takeaway',
      customer: { name: 'Gateway Guest' },
      items: [{ product_id: 'prod-sm-1', quantity: 1 }],
      payment_intent: 'pay_now',
    };
    const gwConnector: any = new GatewayConnector();
    const firstSubmit = await gwConnector.handle({
      id: 'req-gw-1',
      type: 'order.submit',
      payload: gwSubmission,
    });
    assertOrThrow(Boolean(firstSubmit.checkout_url), 'initial gateway submit returns checkout_url');
    const gwOrder = one(
      'SELECT id, status FROM channel_orders WHERE gateway_order_id = ?',
      gwGatewayId,
    );
    run("UPDATE online_payment_attempts SET status = 'expired' WHERE id = ?", `flo-${gwOrder.id}`);
    run(
      `INSERT INTO online_payment_attempts
         (id, channel_order_id, provider_id, provider_reference, amount_minor, currency, status, checkout_url, expires_at, created_at, updated_at)
       VALUES (?, ?, 'simulator', ?, '10000', 'USD', 'pending', ?, ?, datetime('now', '+5 seconds'), datetime('now', '+5 seconds'))`,
      `flo-${gwOrder.id}-newer-pending`,
      gwOrder.id,
      `flo-${gwOrder.id}-newer-pending`,
      'flocafe-simulator://checkout/stale-link',
      futureExp,
    );
    await lifecycle.processOnlinePaymentWebhook(
      simulatorWebhook(`flo-${gwOrder.id}`, `ev-gw-late-success`, 'succeeded'),
    );
    const replaySubmit = await gwConnector.handle({
      id: 'req-gw-2',
      type: 'order.submit',
      payload: gwSubmission,
    });
    assertEqualOrThrow(replaySubmit.duplicate, true, 'gateway replay recognized as duplicate');
    assertEqualOrThrow(
      replaySubmit.checkout_url,
      undefined,
      'gateway replay omits stale pending checkout_url after earlier attempt succeeded',
    );
    assertEqualOrThrow(
      one('SELECT status FROM channel_orders WHERE id = ?', gwOrder.id).status,
      'pending_review',
      'gateway replay does not expire existing paid channel order',
    );

    // Duplicate hosted pay_now replay against a live order with a pending manual payment does not expire it
    const gwManualMethod = manual.saveManualMethod({
      name: 'Manual Gateway Guard',
      instructions: 'Send transfer',
      enabled: true,
    });
    const gwManualId = `gw-manual-dup-${Date.now()}`;
    const manualInitial = await gwConnector.handle({
      id: 'req-gw-m1',
      type: 'order.submit',
      payload: {
        gateway_order_id: gwManualId,
        source: 'qr',
        order_type: 'takeaway',
        customer: { name: 'Manual Guest' },
        items: [{ product_id: 'prod-sm-1', quantity: 1 }],
        payment_intent: 'pay_now',
        manual_method_id: gwManualMethod.id,
      },
    });
    assertOrThrow(Boolean(manualInitial.manual_payment), 'initial manual gateway submit succeeds');
    const gwManualOrder = one(
      'SELECT id FROM channel_orders WHERE gateway_order_id = ?',
      gwManualId,
    );
    await expectErrorCode(
      () =>
        gwConnector.handle({
          id: 'req-gw-m2',
          type: 'order.submit',
          payload: {
            gateway_order_id: gwManualId,
            source: 'qr',
            order_type: 'takeaway',
            customer: { name: 'Manual Guest' },
            items: [{ product_id: 'prod-sm-1', quantity: 1 }],
            payment_intent: 'pay_now',
          },
        }),
      409,
      'duplicate hosted pay_now against pending manual payment returns 409',
    );
    assertEqualOrThrow(
      one('SELECT status FROM channel_orders WHERE id = ?', gwManualOrder.id).status,
      'pending_review',
      'duplicate hosted pay_now does not expire live order with pending manual payment',
    );
    assertEqualOrThrow(
      one('SELECT status FROM online_payment_attempts WHERE channel_order_id = ?', gwManualOrder.id)
        .status,
      'pending',
      'duplicate hosted pay_now leaves active manual payment attempt pending',
    );
  }

  // Manual payment & channel-order cross-provider & stale closeAttempt guards
  console.log('Running manual payment & acceptChannelOrder integrity checks...');
  {
    const futureExp = new Date(Date.now() + 60 * 60 * 1000)
      .toISOString()
      .slice(0, 19)
      .replace('T', ' ');
    const method = manual.saveManualMethod({
      name: 'Bank Transfer',
      instructions: 'Transfer to acct 123',
      enabled: true,
    });

    // startManualPayment blocked when an older hosted attempt is succeeded/needs_attention
    // even if a newer attempt is expired
    const ordM1 = (await receiveQrOrder()).order;
    await lifecycle.createOnlineCheckout(ordM1.id);
    await lifecycle.processOnlinePaymentWebhook(
      simulatorWebhook(`flo-${ordM1.id}`, `ev-m1-pay`, 'succeeded'),
    );
    run(
      `INSERT INTO online_payment_attempts
         (id, channel_order_id, provider_id, provider_reference, amount_minor, currency, status, expires_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, '10000', 'USD', 'expired', ?, datetime('now', '+5 seconds'), datetime('now', '+5 seconds'))`,
      'att-m1-expired',
      ordM1.id,
      `manual:${method.id}`,
      `man-exp-${ordM1.id}`,
      futureExp,
    );
    await expectErrorCode(
      () => manual.startManualPayment(ordM1.id, method.id),
      409,
      'SM-6a: startManualPayment blocked by earlier succeeded hosted attempt',
    );

    // acceptChannelOrder refuses desynced payment_state = 'paid' with no succeeded attempt
    const ordM2 = (await receiveQrOrder()).order;
    run("UPDATE channel_orders SET payment_state = 'paid' WHERE id = ?", ordM2.id);
    const acceptErr = await expectErrorCode(
      () => channel.acceptChannelOrder(ordM2.id, { userId: owner.userId }),
      409,
      'SM-6b: acceptChannelOrder rejects desynced payment_state=paid with no succeeded attempt',
    );
    assertEqualOrThrow(
      acceptErr.code,
      'payment_not_open',
      'SM-6b: returns payment_not_open error code',
    );

    // Declining a stale pending manual attempt does not overwrite payment_state = 'paid'
    const ordM3 = (await receiveQrOrder()).order;
    await manual.startManualPayment(ordM3.id, method.id);
    manual.claimManualPayment(ordM3.gateway_order_id, 'TXN-999');
    // Simulate concurrent hosted payment succeeding while manual claim was pending
    run("UPDATE channel_orders SET payment_state = 'paid' WHERE id = ?", ordM3.id);
    manual.declineManualPayment(ordM3.id, owner.userId);
    assertEqualOrThrow(
      one('SELECT payment_state FROM channel_orders WHERE id = ?', ordM3.id).payment_state,
      'paid',
      'SM-6c: stale declineManualPayment preserves payment_state=paid',
    );

    // Late hosted webhook succeeding/flagging blocks manual resume, claim, and confirm
    const ordM4 = (await receiveQrOrder()).order;
    await lifecycle.createOnlineCheckout(ordM4.id);
    run("UPDATE online_payment_attempts SET status = 'expired' WHERE id = ?", `flo-${ordM4.id}`);
    await manual.startManualPayment(ordM4.id, method.id);
    manual.claimManualPayment(ordM4.gateway_order_id, 'TXN-RACE-4');
    await lifecycle.processOnlinePaymentWebhook(
      simulatorWebhook(`flo-${ordM4.id}`, `ev-m4-late`, 'succeeded'),
    );
    const confirmRaceErr = await expectErrorCode(
      () => manual.confirmManualPayment(ordM4.id, { userId: owner.userId, request: {} as any }),
      409,
      'SM-6d: confirmManualPayment rejects when another attempt already succeeded',
    );
    assertEqualOrThrow(confirmRaceErr.code, 'payment_not_open', 'SM-6d: confirm error code');
    assertEqualOrThrow(
      Number(
        one(
          "SELECT COUNT(*) AS n FROM online_payment_attempts WHERE channel_order_id = ? AND status = 'succeeded'",
          ordM4.id,
        )?.n ?? 0,
      ),
      1,
      'SM-6d: only one succeeded attempt exists',
    );
    const resumeRaceErr = await expectErrorCode(
      () => manual.startManualPayment(ordM4.id, method.id),
      409,
      'SM-6d: startManualPayment refuses pending resume when another attempt succeeded',
    );
    assertEqualOrThrow(resumeRaceErr.code, 'payment_not_open', 'SM-6d: resume error code');

    // Same sequence with late mismatch (needs_attention) and unclaimed manual attempt
    const ordM5 = (await receiveQrOrder()).order;
    await lifecycle.createOnlineCheckout(ordM5.id);
    run(
      "UPDATE online_payment_attempts SET status = 'expired', amount_minor = '1' WHERE id = ?",
      `flo-${ordM5.id}`,
    );
    await manual.startManualPayment(ordM5.id, method.id);
    await lifecycle.processOnlinePaymentWebhook(
      simulatorWebhook(`flo-${ordM5.id}`, `ev-m5-mismatch`, 'succeeded'),
    );
    assertEqualOrThrow(
      one('SELECT payment_state FROM channel_orders WHERE id = ?', ordM5.id).payment_state,
      'needs_attention',
      'SM-6d: mismatch sets needs_attention',
    );
    const claimRaceErr = await expectErrorCode(
      async () => manual.claimManualPayment(ordM5.gateway_order_id, 'TXN-RACE-5'),
      409,
      'SM-6d: claimManualPayment rejects when another attempt needs_attention',
    );
    assertEqualOrThrow(claimRaceErr.code, 'payment_not_open', 'SM-6d: claim error code');
    run(
      "UPDATE online_payment_attempts SET customer_reference = 'TXN-PRE-5' WHERE id = ?",
      `flo-manual-${ordM5.id}`,
    );
    const confirmAttnErr = await expectErrorCode(
      () => manual.confirmManualPayment(ordM5.id, { userId: owner.userId, request: {} as any }),
      409,
      'SM-6d: confirmManualPayment rejects and does not overwrite needs_attention',
    );
    assertEqualOrThrow(confirmAttnErr.code, 'payment_not_open', 'SM-6d: confirm attention code');
    assertEqualOrThrow(
      one('SELECT payment_state FROM channel_orders WHERE id = ?', ordM5.id).payment_state,
      'needs_attention',
      'SM-6d: channel order remains needs_attention',
    );

    // confirmManualPayment rollback preserves needs_attention from concurrent attempt
    const ordM6 = (await receiveQrOrder()).order;
    await lifecycle.createOnlineCheckout(ordM6.id);
    run("UPDATE online_payment_attempts SET status = 'expired' WHERE id = ?", `flo-${ordM6.id}`);
    await manual.startManualPayment(ordM6.id, method.id);
    await channel.acceptChannelOrder(ordM6.id, { userId: owner.userId });
    const posOrderId6 = one('SELECT order_id FROM channel_orders WHERE id = ?', ordM6.id).order_id;
    await call('POST', '/api/bills/generate', { order_id: posOrderId6 });
    manual.claimManualPayment(ordM6.gateway_order_id, 'TXN-ROLLBACK-6');
    run(
      "UPDATE bills SET payment_status = 'paid', paid_amount = total, balance = 0 WHERE order_id = ?",
      posOrderId6,
    );
    db().exec(`
      CREATE TRIGGER sm6e_concurrent_attention
      AFTER INSERT ON audit_log
      WHEN NEW.action = 'online_payment.manual_confirmed' AND NEW.entity_id = 'flo-manual-${ordM6.id}'
      BEGIN
        UPDATE online_payment_attempts
        SET status = 'needs_attention', last_error = 'duplicate_payment'
        WHERE id = 'flo-${ordM6.id}';
        UPDATE channel_orders
        SET payment_state = 'needs_attention'
        WHERE id = '${ordM6.id}';
      END
    `);
    let rollbackRes: { status: number; body: any };
    try {
      rollbackRes = await call('POST', `/api/channel-orders/${ordM6.id}/payment/confirm`, {});
    } finally {
      db().exec('DROP TRIGGER IF EXISTS sm6e_concurrent_attention');
    }
    assertOrThrow(
      rollbackRes.status >= 400,
      `SM-6e: confirmManualPayment fails on already-paid bill (got ${rollbackRes.status})`,
    );
    assertEqualOrThrow(
      one('SELECT status FROM online_payment_attempts WHERE id = ?', `flo-${ordM6.id}`).status,
      'needs_attention',
      'SM-6e: concurrent attempt is needs_attention',
    );
    assertEqualOrThrow(
      one('SELECT status FROM online_payment_attempts WHERE id = ?', `flo-manual-${ordM6.id}`)
        .status,
      'pending',
      'SM-6e: failed settlement reopened manual attempt to pending',
    );
    assertEqualOrThrow(
      one('SELECT payment_state FROM channel_orders WHERE id = ?', ordM6.id).payment_state,
      'needs_attention',
      'SM-6e: rollback preserves needs_attention instead of restoring stale pay_now_pending',
    );
    // Provider refund arriving after POS order creation during paid acceptance surfaces needs_attention
    const ordRefRace = (await receiveQrOrder()).order;
    await lifecycle.createOnlineCheckout(ordRefRace.id);
    await lifecycle.processOnlinePaymentWebhook(
      simulatorWebhook(`flo-${ordRefRace.id}`, `ev-refrace-pay`, 'succeeded'),
    );
    const refRaceAttId = one(
      'SELECT id FROM online_payment_attempts WHERE channel_order_id = ?',
      ordRefRace.id,
    ).id;
    // Simulate a provider refund landing right after POST /api/orders commits, before settlement.
    db().exec(`
      CREATE TRIGGER tr_refund_during_accept
      AFTER INSERT ON orders
      WHEN NEW.external_order_id = '${ordRefRace.display_number}'
      BEGIN
        UPDATE online_payment_attempts
        SET status = 'refunded', updated_at = datetime('now')
        WHERE id = '${refRaceAttId}' AND status = 'succeeded';
        UPDATE channel_orders
        SET payment_state = 'pay_later'
        WHERE id = '${ordRefRace.id}' AND status = 'pending_review';
      END
    `);
    let acceptedAfterRefund: any;
    try {
      acceptedAfterRefund = await channel.acceptChannelOrder(ordRefRace.id, {
        userId: owner.userId,
      });
    } finally {
      db().exec('DROP TRIGGER IF EXISTS tr_refund_during_accept');
    }
    assertEqualOrThrow(
      acceptedAfterRefund.status,
      'accepted',
      'channel order links committed POS order',
    );
    assertEqualOrThrow(
      one('SELECT payment_state FROM channel_orders WHERE id = ?', ordRefRace.id).payment_state,
      'needs_attention',
      'refund during accept surfaces needs_attention on channel order',
    );
    const refRaceAttAfter = one(
      'SELECT status, last_error FROM online_payment_attempts WHERE id = ?',
      refRaceAttId,
    );
    assertEqualOrThrow(
      refRaceAttAfter.status,
      'needs_attention',
      'refunded attempt upgraded to needs_attention when POS order already committed',
    );
    assertEqualOrThrow(
      refRaceAttAfter.last_error,
      'refunded_after_accept',
      'attempt records refunded_after_accept reason',
    );
    assertOrThrow(
      Number(
        one(
          "SELECT COUNT(*) AS n FROM audit_log WHERE action = 'online_payment.mismatch' AND entity_id = ?",
          refRaceAttId,
        )?.n ?? 0,
      ) >= 1,
      'refund during accept records online_payment.mismatch audit entry',
    );

    // Provider refund arriving after POS bill settlement commits but before final accept linking still flags needs_attention
    const ordPostBillRef = (await receiveQrOrder()).order;
    await lifecycle.createOnlineCheckout(ordPostBillRef.id);
    await lifecycle.processOnlinePaymentWebhook(
      simulatorWebhook(`flo-${ordPostBillRef.id}`, `ev-postbill-pay`, 'succeeded'),
    );
    const postBillAttId = one(
      'SELECT id FROM online_payment_attempts WHERE channel_order_id = ?',
      ordPostBillRef.id,
    ).id;
    db().exec(`
      CREATE TRIGGER tr_refund_after_bill_paid
      AFTER UPDATE OF payment_status ON bills
      WHEN NEW.payment_status = 'paid' AND EXISTS (
        SELECT 1 FROM orders WHERE id = NEW.order_id AND external_order_id = '${ordPostBillRef.display_number}'
      )
      BEGIN
        UPDATE online_payment_attempts
        SET status = 'refunded', updated_at = datetime('now')
        WHERE id = '${postBillAttId}' AND status = 'succeeded';
        UPDATE channel_orders
        SET payment_state = 'pay_later'
        WHERE id = '${ordPostBillRef.id}' AND status = 'pending_review';
      END
    `);
    let acceptedPostBillRefund: any;
    try {
      acceptedPostBillRefund = await channel.acceptChannelOrder(ordPostBillRef.id, {
        userId: owner.userId,
      });
    } finally {
      db().exec('DROP TRIGGER IF EXISTS tr_refund_after_bill_paid');
    }
    assertEqualOrThrow(
      acceptedPostBillRefund.status,
      'accepted',
      'channel order links settled POS order',
    );
    const settledPosBill = one(
      'SELECT payment_status FROM bills WHERE order_id = ?',
      acceptedPostBillRefund.order_id,
    );
    assertEqualOrThrow(
      settledPosBill.payment_status,
      'paid',
      'POS bill payment committed before refund raced final accept',
    );
    assertEqualOrThrow(
      one('SELECT payment_state FROM channel_orders WHERE id = ?', ordPostBillRef.id).payment_state,
      'needs_attention',
      'refund after bill settlement surfaces needs_attention on channel order',
    );
    const postBillAttAfter = one(
      'SELECT status, last_error FROM online_payment_attempts WHERE id = ?',
      postBillAttId,
    );
    assertEqualOrThrow(
      postBillAttAfter.status,
      'needs_attention',
      'attempt upgraded to needs_attention when refunded after bill settlement',
    );
    assertEqualOrThrow(
      postBillAttAfter.last_error,
      'refunded_after_accept',
      'attempt records refunded_after_accept reason after bill settlement race',
    );
    assertOrThrow(
      Number(
        one(
          "SELECT COUNT(*) AS n FROM audit_log WHERE action = 'online_payment.mismatch' AND entity_id = ?",
          postBillAttId,
        )?.n ?? 0,
      ) >= 1,
      'refund after bill settlement records online_payment.mismatch audit entry',
    );

    // confirmManualPayment and declineManualPayment reject with 409 in_progress during active acceptChannelOrder
    const ordInProg = (await receiveQrOrder()).order;
    await manual.startManualPayment(ordInProg.id, method.id);
    manual.claimManualPayment(ordInProg.gateway_order_id, 'TXN-INPROG');
    const pendingAccept = channel.acceptChannelOrder(ordInProg.id, { userId: owner.userId });
    const confirmInProgErr = await expectErrorCode(
      () => manual.confirmManualPayment(ordInProg.id, { userId: owner.userId, request: {} as any }),
      409,
      'confirmManualPayment rejects while acceptChannelOrder is in flight',
    );
    assertEqualOrThrow(confirmInProgErr.code, 'in_progress', 'confirm in_progress error code');
    const declineInProgErr = await expectErrorCode(
      async () => manual.declineManualPayment(ordInProg.id, owner.userId),
      409,
      'declineManualPayment rejects while acceptChannelOrder is in flight',
    );
    assertEqualOrThrow(declineInProgErr.code, 'in_progress', 'decline in_progress error code');
    await pendingAccept;
  }

  // Prior-day cash closure opening_float never leaks into today's open shift
  console.log('Running prior-day cash closure opening_float isolation checks...');
  {
    const today = new Date().toISOString().slice(0, 10);
    const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString().slice(0, 10);

    // Open today's shift with $100 opening float
    const openShift = await call('POST', '/api/cash-sessions/open', {
      opening_float_cents: 10_000,
    });
    assertOrThrow(
      openShift.status === 200 || openShift.status === 201,
      `SM-7: open today shift (got ${openShift.status})`,
    );
    const todaySessionId = openShift.body.id ?? openShift.body.session?.id;
    assertOrThrow(Boolean(todaySessionId), 'SM-7: opened shift id present');

    // Close yesterday's day-close with a $50 opening float while today's shift is open
    const closeYesterday = await call('POST', '/api/cash-closures', {
      business_date: yesterday,
      opening_float_cents: 5_000,
      counted_cash_cents: 5_000,
    });
    assertOrThrow(
      closeYesterday.status === 200 || closeYesterday.status === 201,
      `SM-7: close yesterday while today shift is open (got ${closeYesterday.status}: ${JSON.stringify(closeYesterday.body)})`,
    );

    // Verify yesterday's opening_float movement carries cash_session_id = NO_CASH_SESSION_ID (0), NOT NULL
    const yFloat = one(
      `SELECT cash_session_id, amount_cents
       FROM cash_drawer_movements
       WHERE business_date = ? AND movement_type = 'opening_float' AND voided_at IS NULL`,
      yesterday,
    );
    assertOrThrow(Boolean(yFloat), 'SM-7: yesterday opening_float movement exists');
    assertEqualOrThrow(
      yFloat.cash_session_id,
      NO_CASH_SESSION_ID,
      'SM-7: prior-day opening_float tagged with NO_CASH_SESSION_ID (0), not NULL',
    );

    // Verify today's current shift summary does NOT include yesterday's $50 float
    const currentShift = await call('GET', '/api/cash-sessions/current');
    assertEqualOrThrow(currentShift.status, 200, 'SM-7: fetch current shift');
    assertEqualOrThrow(currentShift.body.id, todaySessionId, 'SM-7: same active shift');
    assertEqualOrThrow(
      currentShift.body.expected_cash_cents,
      10_000,
      'SM-7: today shift expected cash remains $100 (10000 cents) without prior-day float leak',
    );
    assertOrThrow(today !== yesterday, 'SM-7: distinct business dates verified');
  }

  console.log('✓ All state-machine regression checks passed!');
}

main()
  .catch((err) => {
    console.error('State-machine regression test FAILED:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    try {
      await stopServer();
    } catch {
      // ignore
    }
    try {
      db_.closeDatabase();
    } catch {
      // ignore
    }
    try {
      fs.rmSync(userData, { recursive: true, force: true });
    } catch {
      // ignore
    }
  });
