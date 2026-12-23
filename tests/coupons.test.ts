/** Coupons: who may use one, what it is worth, and when a use is reserved or handed back. */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-coupons-'));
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
  seedCategory,
  seedProduct,
  seedTable,
  api,
  assertOrThrow,
  assertEqualOrThrow,
  now,
} = require('./helpers/test-setup');
const db_ = require('../main/db');
const { startServer, stopServer } = require('../main/server');
const { getServerPort } = require('../main/server-state');
const { getJWTSecret } = require('../main/routes/auth');
const { currentBusinessDate } = require('../main/services/expenses');
const { eraseCouponPhone } = require('../main/services/coupons');

const { MIGRATIONS, getDatabase, initDatabase, closeDatabase } = db_;

function testUpgrade(): void {
  const original = MIGRATIONS.slice();
  MIGRATIONS.length = 0;
  MIGRATIONS.push(...original.filter((m: any) => m.version <= 166));
  initDatabase();
  const db = getDatabase();
  const tables = () =>
    db
      .prepare(
        "SELECT COUNT(*) AS n FROM sqlite_master WHERE type = 'table' AND name LIKE 'coupon%'",
      )
      .get().n;
  assertEqualOrThrow(tables(), 0, 'no coupon tables before v168');
  db.prepare(
    `INSERT INTO orders (id, order_number, subtotal, discount_amount, discount_type, discount_value, total)
     VALUES (1, 'OLD-1', 100, 10, 'percentage', 10, 90)`,
  ).run();
  const migration = original.find((m: any) => m.version === 168);
  migration.up();
  migration.up();
  assertEqualOrThrow(tables(), 3, 'the coupon tables are added once');
  const old = db.prepare('SELECT * FROM orders WHERE id = 1').get();
  assertEqualOrThrow(
    [old.discount_amount, old.discount_type, old.total, old.coupon_code].join(),
    '10,percentage,90,',
    'an existing discounted order is untouched',
  );
  MIGRATIONS.length = 0;
  MIGRATIONS.push(...original);
  closeDatabase();
  fs.rmSync(testDir, { recursive: true, force: true });
  fs.mkdirSync(testDir, { recursive: true });
}

async function main() {
  testUpgrade();
  initDatabase();
  await startServer();
  const base = `http://127.0.0.1:${getServerPort()}`;
  const db = getDatabase();
  const owner = seedOwnerUser(db).token;
  const manager = seedManagerUser(db).token;
  const staff = (id: string, role: string): string => {
    db.prepare(
      `INSERT INTO users (id, name, password, role, is_active, created_at, updated_at)
       VALUES (?, ?, 'x', ?, 1, ?, ?)`,
    ).run(id, id, role, now(), now());
    return jwt.sign({ userId: id, role }, getJWTSecret(), { expiresIn: '1h' });
  };
  db.prepare("UPDATE users SET pin_hash = ? WHERE role = 'owner'").run(
    require('bcryptjs').hashSync('4321', 4),
  );
  const cashier = staff('cashier-1', 'cashier');
  const waiter = staff('waiter-1', 'server');
  db_.upsertSettings({
    country: 'IN',
    currency: 'INR',
    timezone: 'Asia/Kolkata',
    business_name: 'Coupon Cafe',
    onboarding_completed: 'true',
    taxes_enabled: 'false',
    split_checks_enabled: 'true',
    // The strictest manual settings: a coupon must work under all of them.
    discount_mode: 'none',
    discount_requires_approval: 'true',
    discount_max_percentage: '5',
  });
  seedCategory(db, 'menu', 'Menu');
  seedProduct(db, 'meal', 'menu', 'Meal', 500);
  seedProduct(db, 'tea', 'menu', 'Tea', 100);
  db.prepare('UPDATE products SET stock_quantity = 0, track_inventory = 0').run();
  seedTable(db, 't1', 1);
  const customer = (id: string, digits: string) =>
    db
      .prepare(
        `INSERT INTO customers (id, name, phone, country_code, is_active, created_at, updated_at)
         VALUES (?, ?, ?, '+91', 1, ?, ?)`,
      )
      .run(id, id, `+${digits}`, now(), now());
  customer('asha', '919876543210');
  customer('ravi', '919876500000');

  let key = 0;
  const call = (method: string, url: string, token: string, body?: unknown) =>
    api(base, `/api${url}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Idempotency-Key': `coupon-test-${(key += 1)}` },
      ...(body === undefined ? {} : { body }),
    });
  const ok = (result: any, label: string, status = 200) => {
    const detail = result.status === status ? '' : `: ${JSON.stringify(result.data)}`;
    assertEqualOrThrow(result.status, status, `${label}${detail}`);
    return result.data;
  };
  const refused = (result: any, code: string, label = code) => {
    const data = ok(result, label, 409);
    assertEqualOrThrow(data.display_code, code, `${label}: ${JSON.stringify(data)}`);
    return data;
  };
  const coupon = async (body: object) =>
    ok(
      await call('POST', '/coupons', manager, {
        name: 'Offer',
        discount_type: 'percentage',
        value: 10,
        shared: true,
        ...body,
      }),
      'create coupon',
      201,
    );
  const order = async (items: Record<string, number>, customer_id?: string, table_id?: string) => {
    const data = ok(
      await call('POST', '/orders', cashier, {
        type: table_id ? 'dine_in' : 'takeaway',
        table_id,
        customer_id,
        items: Object.entries(items).map(([product_id, quantity]) => ({ product_id, quantity })),
      }),
      'create order',
      201,
    );
    return data.order;
  };
  const apply = (orderId: number, code: string, extra: object = {}, token = cashier) =>
    call('POST', `/orders/${orderId}/coupon`, token, { code, ...extra });
  const applied = async (orderId: number, code: string, extra: object = {}) =>
    ok(await apply(orderId, code, extra), `apply ${code}`).applied;
  const row = (id: number) => db.prepare('SELECT * FROM orders WHERE id = ?').get(id);
  const bill = async (orderId: number) =>
    ok(await call('POST', '/bills/generate', cashier, { order_id: orderId }), 'bill', 201).bill;
  const billRow = (id: number) => db.prepare('SELECT * FROM bills WHERE id = ?').get(id);
  const pay = async (id: number, amount: number) =>
    ok(await call('POST', `/bills/${id}/payment`, cashier, { method: 'cash', amount }), 'payment');
  const uses = async (id: string) =>
    ok(await call('GET', '/coupons', manager), 'list').coupons.find((c: any) => c.id === id).uses;
  const cancel = async (id: number) =>
    ok(
      await call('PATCH', `/orders/${id}/status`, owner, { status: 'cancelled', reason: 'test' }),
      'cancel',
    );
  const day = (offset: number) => {
    const date = new Date(`${currentBusinessDate()}T00:00:00Z`);
    date.setUTCDate(date.getUTCDate() + offset);
    return date.toISOString().slice(0, 10);
  };

  try {
    // ── Management ──────────────────────────────────────────────────────────
    const offered = async () => ok(await call('GET', '/coupons/status', cashier), 'status').enabled;
    assertEqualOrThrow(await offered(), false, 'the till hides coupons until one exists');
    ok(await call('GET', '/coupons/status', waiter), 'waiters do not redeem', 403);
    for (const token of [cashier, waiter]) {
      ok(await call('GET', '/coupons', token), 'only managers manage coupons', 403);
      ok(await call('POST', '/coupons', token, {}), 'only managers create coupons', 403);
    }
    for (const [body, code] of [
      [{ name: '' }, 'invalid_name'],
      [{ value: 0 }, 'invalid_value'],
      [{ value: 101 }, 'invalid_value'],
      [{ value: '10' }, 'invalid_value'],
      [{ discount_type: 'free' }, 'invalid_discount_type'],
      [{ max_discount: 0 }, 'invalid_max_discount'],
      [{ min_subtotal: -1 }, 'invalid_min_subtotal'],
      [{ total_limit: 0 }, 'invalid_total_limit'],
      [{ per_customer_limit: 1.5 }, 'invalid_per_customer_limit'],
      [{ starts_on: '2026-02-30' }, 'invalid_starts_on'],
      [{ starts_on: '2026-03-02', ends_on: '2026-03-01' }, 'invalid_dates'],
      [{ code: 'A' }, 'invalid_code'],
      [{ code: 'TWENTY-ONE-CHARACTERS' }, 'invalid_code'],
      [{ code: 'CAFÉ10' }, 'invalid_code'],
    ] as [object, string][]) {
      const result = await call('POST', '/coupons', manager, {
        name: 'Bad',
        discount_type: 'percentage',
        value: 10,
        shared: true,
        ...body,
      });
      assertEqualOrThrow(ok(result, code, 400).code, code, 'validation code');
    }
    assertEqualOrThrow(
      ok(await call('GET', '/coupons', manager), 'list').coupons.length,
      0,
      'a refused coupon leaves nothing behind',
    );

    const capped = await coupon({
      name: 'Capped 20%',
      value: 20,
      max_discount: 150,
      min_subtotal: 500,
      code: ' welcome 20 ',
    });
    assertEqualOrThrow(capped.shared_code, 'WELCOME20', 'codes are stored in capitals');
    const taken = await call('POST', '/coupons', manager, {
      name: 'Copy',
      discount_type: 'amount',
      value: 5,
      shared: true,
      code: 'Welcome20',
    });
    assertEqualOrThrow(ok(taken, 'duplicate', 409).code, 'code_taken', 'codes are unique');
    const generated = await coupon({ name: 'Random' });
    assertOrThrow(
      /^[2-9A-HJKMNP-TW-Z]{8}$/.test(generated.shared_code),
      'a random code is readable',
    );

    assertEqualOrThrow(await offered(), true, 'the till shows coupons once one is on');

    // ── Value, minimum, cap, and edits ───────────────────────────────────────
    const o1 = await order({ tea: 3 });
    const low = refused(await apply(o1.id, 'welcome20'), 'coupon_minimum');
    assertEqualOrThrow(low.coupon.shortfall, 200, 'the cashier sees how much is missing');
    assertEqualOrThrow(await uses(capped.id), 0, 'a refusal reserves nothing');
    refused(await apply(o1.id, 'NOPE'), 'coupon_not_found');
    ok(await apply(o1.id, 'WELCOME20', {}, waiter), 'waiters do not take payment', 403);

    ok(
      await call('POST', `/orders/${o1.id}/items`, cashier, {
        items: [{ product_id: 'meal', quantity: 1 }],
      }),
      'add a meal',
    );
    const got = await applied(o1.id, 'welcome 20');
    assertEqualOrThrow(got.discount_amount, 150, '20% of 800 is capped at 150');
    assertEqualOrThrow(row(o1.id).total, 650, 'order total');
    assertEqualOrThrow(await uses(capped.id), 1, 'applying reserves a use');
    await applied(o1.id, 'WELCOME20');
    assertEqualOrThrow(await uses(capped.id), 1, 'a retry does not use it twice');
    refused(await apply(o1.id, generated.shared_code), 'coupon_on_order', 'one coupon per order');

    const b1 = await bill(o1.id);
    assertEqualOrThrow(
      [b1.discount_amount, b1.total, b1.coupon_code].join(),
      '150,650,WELCOME20',
      'bill',
    );
    const items = () =>
      db
        .prepare("SELECT * FROM order_items WHERE order_id = ? AND status != 'cancelled'")
        .all(o1.id);
    const tea = items().find((item: any) => item.product_id === 'tea');
    // 500 of meals is exactly the minimum: 20% is 100, under the cap.
    ok(
      await call('PATCH', `/orders/${o1.id}/items/${tea.id}/cancel`, owner, { reason: 'x' }),
      'drop tea',
    );
    assertEqualOrThrow(row(o1.id).discount_amount, 100, 'the discount follows the edited order');
    assertEqualOrThrow(billRow(b1.id).total, 400, 'and so does the open bill');

    ok(
      await call('POST', `/orders/${o1.id}/items`, cashier, {
        items: [{ product_id: 'tea', quantity: 1 }],
      }),
      'add tea',
    );
    const meal = items().find((item: any) => item.product_id === 'meal');
    ok(
      await call('PATCH', `/orders/${o1.id}/items/${meal.id}/cancel`, owner, { reason: 'x' }),
      'drop meal',
    );
    const dropped = row(o1.id);
    assertEqualOrThrow(
      [dropped.discount_amount, dropped.discount_type, dropped.coupon_code, dropped.total].join(),
      '0,,,100',
      'below the minimum the coupon comes off',
    );
    const openBill = billRow(b1.id);
    assertEqualOrThrow(
      [openBill.discount_amount, openBill.coupon_code, openBill.total].join(),
      '0,,100',
      'bill too',
    );
    const state = ok(await call('GET', `/orders/${o1.id}/coupon`, cashier), 'state');
    assertEqualOrThrow(state.removed?.reason, 'below_minimum', 'the cashier is told why');
    assertEqualOrThrow(await uses(capped.id), 0, 'and the use is handed back');

    // ── A coupon that is changed later keeps the terms it was given ──────────
    const fixed = await coupon({
      name: '₹50 off',
      discount_type: 'amount',
      value: 50,
      code: 'FLAT50',
    });
    const o2 = await order({ tea: 2 });
    await applied(o2.id, 'FLAT50');
    ok(
      await call('PUT', `/coupons/${fixed.id}`, manager, {
        value: 90,
        is_active: false,
        ends_on: day(-1),
      }),
      'change and stop the coupon',
    );
    ok(
      await call('POST', `/orders/${o2.id}/items`, cashier, {
        items: [{ product_id: 'tea', quantity: 1 }],
      }),
      'edit after the change',
    );
    assertEqualOrThrow(row(o2.id).discount_amount, 50, 'the order keeps ₹50 off');
    refused(await apply((await order({ tea: 1 })).id, 'FLAT50'), 'coupon_inactive');
    ok(await call('PUT', `/coupons/${fixed.id}`, manager, { is_active: true }), 'switch on');
    refused(await apply((await order({ tea: 1 })).id, 'FLAT50'), 'coupon_expired');
    ok(
      await call('PUT', `/coupons/${fixed.id}`, manager, { starts_on: day(1), ends_on: day(2) }),
      'later',
    );
    refused(await apply((await order({ tea: 1 })).id, 'FLAT50'), 'coupon_not_started');
    ok(
      await call('PUT', `/coupons/${fixed.id}`, manager, { starts_on: day(0), ends_on: day(0) }),
      'today',
    );
    const o3 = await order({ tea: 1 });
    assertEqualOrThrow(
      (await applied(o3.id, 'FLAT50')).discount_amount,
      90,
      'valid on its last day',
    );
    ok(await call('PUT', `/coupons/${fixed.id}`, manager, { value: 500 }), 'more than the order');
    const free = await order({ tea: 1 });
    assertEqualOrThrow(
      (await applied(free.id, 'FLAT50')).discount_amount,
      100,
      'never more than the order',
    );
    assertEqualOrThrow(row(free.id).total, 0, 'the order is free, not negative');

    // ── No double dipping ────────────────────────────────────────────────────
    db_.upsertSettings({
      discount_mode: 'both',
      discount_requires_approval: 'false',
      discount_max_percentage: '50',
    });
    const plain = await coupon({ name: 'Ten', value: 10, code: 'TEN' });
    const discount = (id: number, body: object) =>
      call('PATCH', `/orders/${id}/discount`, cashier, { discount_type: 'percentage', ...body });
    const o4 = await order({ tea: 4 });
    ok(await discount(o4.id, { discount_value: 25 }), 'manual discount');
    refused(await apply(o4.id, 'TEN'), 'coupon_replaces_discount');
    assertEqualOrThrow(row(o4.id).discount_amount, 100, 'the manual discount is still there');
    assertEqualOrThrow(
      (await applied(o4.id, 'TEN', { replace_discount: true })).discount_amount,
      40,
      'replaced',
    );
    refused(
      await discount(o4.id, { discount_value: 25 }),
      'coupon_on_order',
      'and the other way round',
    );
    const b4 = await bill(o4.id);
    refused(
      await call('POST', `/bills/${b4.id}/applyDiscount`, owner, { type: 'percentage', value: 25 }),
      'coupon_on_order',
      'the bill discount cannot stack either',
    );
    ok(await discount(o4.id, { discount_value: 25, replace_coupon: true }), 'confirmed');
    assertEqualOrThrow(
      [row(o4.id).discount_amount, row(o4.id).coupon_code].join(),
      '100,',
      'only the manual one',
    );
    assertEqualOrThrow(await uses(plain.id), 0, 'the coupon use is handed back');
    ok(await call('DELETE', `/orders/${o4.id}/coupon`, cashier), 'nothing to remove');
    assertEqualOrThrow(
      row(o4.id).discount_amount,
      100,
      'removing a coupon leaves a manual discount',
    );

    const o5 = await order({ tea: 1, meal: 1 });
    const o5Tea = db
      .prepare("SELECT id FROM order_items WHERE order_id = ? AND product_id = 'tea'")
      .get(o5.id);
    const itemDiscount = () =>
      call('PATCH', `/orders/${o5.id}/items/${o5Tea.id}/discount`, cashier, {
        discount_type: 'percentage',
        discount_value: 50,
      });
    await applied(o5.id, 'TEN');
    assertEqualOrThrow(row(o5.id).discount_amount, 60, 'both lines count');
    ok(await itemDiscount(), 'discount the tea');
    assertEqualOrThrow(row(o5.id).discount_amount, 50, 'a discounted line earns no coupon on top');
    ok(await call('DELETE', `/orders/${o5.id}/coupon`, cashier), 'remove');
    assertEqualOrThrow(
      [row(o5.id).discount_amount, row(o5.id).total].join(),
      '0,550',
      'removed by the cashier',
    );

    // ── Coupons issued to a phone number ─────────────────────────────────────
    const personal = await coupon({ name: 'Come back', value: 10, shared: false });
    const issue = (body: object) => call('POST', `/coupons/${personal.id}/codes`, manager, body);
    const badPhone = ok(await issue({ phones: ['98765 43210', '12'] }), 'bad phone', 400);
    assertEqualOrThrow(badPhone.invalid.join(), '12', 'the wrong number is named');
    const issued = ok(
      await issue({ customer_ids: ['asha'], phones: ['98765 43210', '90000 00001'] }),
      'issue',
      201,
    );
    assertEqualOrThrow(issued.codes.length, 2, 'the same person gets one code');
    const mine = issued.codes.find((c: any) => c.customer_name === 'asha').code;
    const stranger = issued.codes.find((c: any) => c.code !== mine).code;
    assertEqualOrThrow(
      ok(await issue({ customer_ids: ['asha'] }), 'again', 201).skipped,
      1,
      'an unused code is not duplicated',
    );

    const o6 = await order({ tea: 1 });
    refused(await apply(o6.id, mine), 'coupon_customer_required');
    refused(await apply(o6.id, mine, { phone: '98765 00000' }), 'coupon_wrong_customer');
    await applied(o6.id, mine, { phone: '098765 43210' });
    const o7 = await order({ tea: 1 }, 'asha');
    refused(await apply(o7.id, mine), 'coupon_used', 'one use, even while the first order is open');
    await cancel(o6.id);
    await applied(o7.id, mine);
    refused(
      await apply((await order({ tea: 1 }, 'ravi')).id, stranger, { phone: '90000 00001' }),
      'coupon_wrong_customer',
      "the order's own customer wins over a typed number",
    );
    ok(
      await call('PATCH', `/orders/${o7.id}/customer`, manager, { customer_id: 'ravi' }),
      'change customer',
    );
    assertEqualOrThrow(row(o7.id).coupon_code, null, 'a personal coupon does not follow the order');
    assertEqualOrThrow(
      ok(await call('GET', `/orders/${o7.id}/coupon`, cashier), 'state').removed.reason,
      'customer_changed',
      'the cashier is told',
    );

    const available = async (body: object) =>
      ok(await call('POST', '/coupons/available', cashier, body), 'available');
    assertEqualOrThrow(
      (await available({ phone: '9876543210', subtotal: 100 })).coupons
        .map((c: any) => `${c.code}:${c.refusal}`)
        .join(),
      `${mine}:null`,
      'the phone number finds the coupon',
    );
    assertEqualOrThrow(
      (await available({ customer_id: 'ravi' })).coupons.length,
      0,
      'nobody else sees it',
    );
    assertEqualOrThrow((await available({})).known_phone, false, 'no number, no list');
    ok(
      await call('POST', '/coupons/available', waiter, { phone: '9876543210' }),
      'waiters cannot browse',
      403,
    );

    const quote = (body: object) => call('POST', '/coupons/quote', cashier, body);
    const quoted = ok(await quote({ code: mine, customer_id: 'asha', subtotal: 235 }), 'quote');
    assertEqualOrThrow(quoted.discount_amount, 23.5, 'a cart is quoted before it is an order');
    assertEqualOrThrow(await uses(personal.id), 0, 'a quote reserves nothing');

    const codeRow = ok(
      await call('GET', `/coupons/${personal.id}/codes?search=asha`, manager),
      'codes',
    ).codes[0];
    assertEqualOrThrow(
      [codeRow.code, codeRow.status].join(),
      `${mine},unused`,
      'managers can find a code',
    );
    ok(await call('DELETE', `/coupons/${personal.id}/codes/${codeRow.id}`, manager), 'withdraw');
    refused(
      await apply((await order({ tea: 1 }, 'asha')).id, mine),
      'coupon_inactive',
      'withdrawn',
    );
    eraseCouponPhone(db, '+919000000001');
    refused(
      await apply((await order({ tea: 1 })).id, stranger, { phone: '90000 00001' }),
      'coupon_inactive',
      "an erased customer's code is not left open to others",
    );

    // Taking the customer off must not leave their personal coupon behind.
    const withoutPhone = async (id: number, customer_id: string | null) =>
      ok(await call('PATCH', `/orders/${id}/customer`, manager, { customer_id }), 'customer');
    db.prepare(
      `INSERT INTO customers (id, name, is_active, created_at, updated_at) VALUES ('nophone', 'nophone', 1, ?, ?)`,
    ).run(now(), now());
    const [ownCode] = ok(await issue({ phones: ['98111 11111'] }), 'issue', 201).codes;
    for (const next of [null, 'nophone']) {
      const own = await order({ tea: 1 }, 'ravi');
      db.prepare('UPDATE coupon_codes SET phone_digits = ? WHERE id = ?').run(
        db.prepare("SELECT phone_digits FROM customers WHERE id = 'ravi'").get().phone_digits,
        ownCode.id,
      );
      await applied(own.id, ownCode.code);
      await withoutPhone(own.id, next);
      assertEqualOrThrow(row(own.id).coupon_code, null, `released for customer ${next}`);
    }
    const typed = await order({ tea: 1 });
    await applied(typed.id, ownCode.code, {
      phone: db.prepare("SELECT phone FROM customers WHERE id = 'ravi'").get().phone,
    });
    await withoutPhone(typed.id, null);
    assertEqualOrThrow(row(typed.id).coupon_code, ownCode.code, 'nothing changed, so it stays');
    await cancel(typed.id);

    // ── Limits, refunds and splits ───────────────────────────────────────────
    const once = await coupon({
      name: 'Once each',
      value: 10,
      code: 'ONCE',
      per_customer_limit: 1,
      total_limit: 2,
    });
    const o8 = await order({ meal: 1 }, 'asha');
    refused(
      await apply((await order({ meal: 1 })).id, 'ONCE'),
      'coupon_customer_required',
      'needs a phone',
    );
    await applied(o8.id, 'ONCE');
    refused(await apply((await order({ meal: 1 }, 'asha')).id, 'ONCE'), 'coupon_customer_limit');
    const o9 = await order({ meal: 1 }, 'ravi');
    const o10 = await order({ meal: 1 });
    const race = await Promise.all([
      apply(o9.id, 'ONCE'),
      apply(o10.id, 'ONCE', { phone: '90000 00002' }),
    ]);
    assertEqualOrThrow(
      race
        .map((r: any) => r.status)
        .sort()
        .join(),
      '200,409',
      'two tills, one use left',
    );
    refused(
      race.find((r: any) => r.status === 409),
      'coupon_used_up',
    );

    const b8 = await bill(o8.id);
    await pay(b8.id, b8.total);
    ok(await apply(o8.id, 'TEN'), 'a paid order is closed to coupons', 400);
    const refund = (amount: number) =>
      call('POST', '/refunds', owner, {
        bill_id: b8.id,
        amount,
        method: 'cash',
        reason: 'test',
        approver_id: 'owner-test-001',
        override_pin: '4321',
      });
    ok(await refund(100), 'partial refund', 201);
    assertEqualOrThrow(await uses(once.id), 2, 'a partial refund keeps the use');
    const report = async () => ok(await call('GET', '/coupons/report', manager), 'report');
    const line = (await report()).coupons.find((c: any) => c.coupon_id === once.id);
    assertEqualOrThrow(
      [line.uses, line.discount_total, line.sales_total].join(),
      '1,50,450',
      'paid bills are reported',
    );
    assertEqualOrThrow((await report()).staff[0].name, 'cashier-1', 'with who applied them');
    ok(await refund(350), 'refund the rest', 201);
    assertEqualOrThrow(await uses(once.id), 1, 'a full refund hands it back');
    assertOrThrow(
      !(await report()).coupons.some((c: any) => c.coupon_id === once.id),
      'and leaves the report',
    );
    ok(await call('GET', '/coupons/report', waiter), 'reports need permission', 403);

    const o11 = await order({ tea: 2, meal: 1 }, undefined, 't1');
    await applied(o11.id, 'TEN');
    const before = await uses(plain.id);
    const b11 = await bill(o11.id);
    const checkItems = db
      .prepare('SELECT id, quantity FROM order_items WHERE order_id = ?')
      .all(o11.id);
    const split = ok(
      await call('POST', `/bills/${b11.id}/split-check`, cashier, {
        checks: checkItems.map((item: any) => ({
          items: [{ order_item_id: item.id, quantity: item.quantity }],
        })),
      }),
      'split',
      201,
    ).bills;
    assertEqualOrThrow(
      split.reduce((sum: number, b: any) => sum + b.discount_amount, 0),
      70,
      'the checks share one discount',
    );
    assertOrThrow(
      split.every((b: any) => b.coupon_code === 'TEN'),
      'every check shows the code',
    );
    assertEqualOrThrow(await uses(plain.id), before, 'a split is one use');
    refused(
      await call('DELETE', `/orders/${o11.id}/coupon`, cashier),
      'split_check',
      'locked after a split',
    );

    // Checks paid on different days: the money lands on each day, the use only on the first.
    const paidOn = db.prepare(
      "UPDATE bills SET payment_status = 'paid', paid_amount = total, balance = 0, paid_at = ? WHERE id = ?",
    );
    paidOn.run(`${day(-3)} 06:00:00`, split[0].id);
    paidOn.run(`${day(-2)} 06:00:00`, split[1].id);
    const usesOn = async (from: string, to: string) => {
      const query = `/coupons/report?from=${from}&to=${to}`;
      const found = ok(await call('GET', query, manager), 'report');
      return [found.coupons[0].uses, found.staff[0].uses, found.coupons[0].discount_total].join();
    };
    const [first, second] = split.map((b: any) => b.discount_amount);
    assertEqualOrThrow(await usesOn(day(-3), day(-3)), `1,1,${first}`, 'the first day has the use');
    assertEqualOrThrow(await usesOn(day(-2), day(-2)), `0,0,${second}`, 'the second only money');
    assertEqualOrThrow(await usesOn(day(-3), day(-2)), `1,1,${first + second}`, 'one use in all');

    // ── Removal, audit, export and import ────────────────────────────────────
    assertEqualOrThrow(
      ok(await call('DELETE', `/coupons/${generated.id}`, manager), 'delete').archived,
      false,
      'unused: deleted',
    );
    assertEqualOrThrow(
      ok(await call('DELETE', `/coupons/${plain.id}`, manager), 'archive').archived,
      true,
      'used: archived',
    );
    refused(await apply((await order({ tea: 1 })).id, 'TEN'), 'coupon_inactive', 'archived');
    const audited = (action: string) =>
      db.prepare('SELECT COUNT(*) AS n FROM audit_log WHERE action = ?').get(action).n;
    for (const action of [
      'created',
      'updated',
      'archived',
      'deleted',
      'codes_issued',
      'code_withdrawn',
    ]) {
      assertOrThrow(audited(`coupon.${action}`) > 0, `coupon.${action} is audited`);
    }
    const orderActions = db
      .prepare(
        "SELECT DISTINCT action FROM order_audit_log WHERE action LIKE 'coupon%' ORDER BY action",
      )
      .all()
      .map((r: any) => r.action);
    assertEqualOrThrow(orderActions.join(), 'coupon_applied,coupon_removed', 'order history');
    const exported = ok(await call('GET', '/db/export', owner), 'export');
    for (const table of ['coupons', 'coupon_codes', 'coupon_redemptions']) {
      assertOrThrow(exported.data[table].length > 0, `${table} is exported`);
    }
    db.prepare('DELETE FROM coupon_redemptions').run();
    db.prepare('DELETE FROM coupon_codes').run();
    db.prepare('DELETE FROM coupons').run();
    const { users, coupons, coupon_codes, coupon_redemptions } = exported.data;
    ok(
      await call('POST', '/db/import', owner, {
        overwrite: false,
        data: {
          ...exported,
          data: {
            settings: [],
            categories: [],
            products: [],
            users,
            coupons,
            coupon_codes,
            coupon_redemptions,
          },
        },
      }),
      'import',
    );
    assertEqualOrThrow(await uses(once.id), 1, 'an import restores coupons and their uses');
    console.log('coupon tests passed');
  } finally {
    await stopServer();
    closeDatabase();
    fs.rmSync(testDir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
