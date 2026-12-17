/**
 * Rider cash as drawer movements: delta posting, no double count with cash payments, shift and
 * closed-day rules, permissions, void protection and expected cash on shift and day close.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/partner-rider-cash.test.ts
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const express = require('express');
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-rider-cash-'));
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron')
    return { app: { isPackaged: true, getPath: () => testDir, getVersion: () => 'test' } };
  return originalLoad.apply(this, arguments as any);
};
process.env.JWT_SECRET = 'test-secret-rider-cash';

const { initDatabase, getDatabase, closeDatabase, now, withTxn } = require('../main/db');
const { seedOwnerUser, assertOrThrow, assertEqualOrThrow } = require('./helpers/test-setup');
const { partnerRoutes } = require('../main/routes/partners');
const { billRoutes } = require('../main/routes/bills');
const { cashSessionRoutes } = require('../main/routes/cash-sessions');
const { cashClosureRoutes } = require('../main/routes/cash-closures');
const { reconcileRiderCash } = require('../main/services/partners/rider-cash');

async function main() {
  initDatabase();
  const db = getDatabase();
  const upsert = db.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  );
  upsert.run('timezone', 'UTC', now());
  upsert.run('country', 'IN', now());
  upsert.run('currency', 'INR', now());
  const owner = seedOwnerUser(db);
  const ts = now();
  db.prepare(
    `INSERT INTO users (id, name, email, password, role, is_active, created_at, updated_at)
     VALUES ('srv', 'srv', 'srv@test.local', 'x', 'server', 1, ?, ?)`,
  ).run(ts, ts);

  let n = 0;
  const addOrder = (partner = true) => {
    n += 1;
    const orderId = Number(
      db
        .prepare(
          `INSERT INTO orders (order_number, user_id, type, status, subtotal, tax_amount, total, created_at, updated_at)
           VALUES (?, ?, 'delivery', 'pending', 100, 0, 100, ?, ?)`,
        )
        .run(`RC-${n}`, owner.userId, now(), now()).lastInsertRowid,
    );
    if (partner)
      db.prepare(
        `INSERT INTO channel_orders (id, gateway_order_id, source, order_type, display_number, payload_json,
           status, order_id, received_at, expires_at)
         VALUES (?, ?, 'partner:mock', 'delivery', ?, '{}', 'accepted', ?, ?, ?)`,
      ).run(`co-${n}`, `g-${n}`, `D${n}`, orderId, now(), now());
    const billId = Number(
      db
        .prepare(
          `INSERT INTO bills (bill_number, order_id, subtotal, total, paid_amount, balance, payment_status, created_at, updated_at)
           VALUES (?, ?, 100, 100, 0, 100, 'unpaid', ?, ?)`,
        )
        .run(`RCB-${n}`, orderId, now(), now()).lastInsertRowid,
    );
    return { orderId, billId };
  };

  const app = express();
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    const isOwner = req.headers['x-test-user'] !== 'srv';
    req.user = {
      userId: isOwner ? owner.userId : 'srv',
      role: isOwner ? 'owner' : 'server',
      name: 'x',
    };
    next();
  });
  app.use('/api/partners', partnerRoutes);
  app.use('/api/bills', billRoutes);
  app.use('/api/cash-sessions', cashSessionRoutes);
  app.use('/api/cash-closures', cashClosureRoutes);
  const server: any = await new Promise((resolve) => {
    const s = app.listen(0, () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}/api`;
  const call = async (method: string, url: string, body?: unknown, user = 'owner') => {
    const res = await fetch(base + url, {
      method,
      headers: { 'x-test-user': user, 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json()) as any };
  };
  const rider = (orderId: number, amount: unknown, user?: string) =>
    call('PUT', `/partners/orders/${orderId}/rider-cash`, { amount_minor: amount }, user);
  const movements = () =>
    db
      .prepare(
        `SELECT m.id, m.movement_type AS type, m.amount_cents AS cents, m.cash_session_id AS session
         FROM partner_rider_cash_movements r JOIN cash_drawer_movements m ON m.id = r.cash_movement_id
         ORDER BY m.id`,
      )
      .all() as { id: number; type: string; cents: number; session: number }[];
  const expected = async () =>
    (await call('GET', '/cash-sessions/current')).body.expected_cash_cents as number;

  try {
    const opened = await call('POST', '/cash-sessions/open', { opening_float_cents: 1000 });
    assertEqualOrThrow(opened.status, 200, 'shift opens');
    const sessionId = opened.body.id;

    const a = addOrder();
    let res = await rider(a.orderId, 10000);
    assertEqualOrThrow(res.status, 200, 'rider cash saved');
    assertEqualOrThrow(res.body.drawer_minor, 10000, 'posted to the drawer');
    assertEqualOrThrow(movements()[0].session, sessionId, 'owned by the open shift');
    assertEqualOrThrow(await expected(), 11000, 'counts in expected cash');
    assertEqualOrThrow(
      db.prepare('SELECT rider_cash_returned_minor AS v FROM partner_order_money').get().v,
      10000,
      'partner money row follows',
    );

    await rider(a.orderId, 10000);
    assertEqualOrThrow(movements().length, 1, 're-saving the same amount posts nothing');
    await rider(a.orderId, 9000);
    assertEqualOrThrow(movements()[1].type, 'pay_out', 'a lower amount posts the difference');
    assertEqualOrThrow(movements()[1].cents, 1000, 'difference only');
    assertEqualOrThrow(await expected(), 10000, 'expected follows the correction');

    res = await call('PUT', `/partners/orders/${a.orderId}/money`, {
      commission_minor: 500,
      rider_cash_returned_minor: 10000,
    });
    assertEqualOrThrow(res.status, 200, 'money route still saves');
    assertEqualOrThrow(res.body.money.commission_minor, 500, 'fees saved');
    assertEqualOrThrow(await expected(), 11000, 'money route moves the drawer too');

    // The same money recorded as a cash payment is not counted a second time.
    const paid = await call('POST', `/bills/${a.billId}/payment`, { method: 'cash', amount: 100 });
    assertEqualOrThrow(paid.status, 200, 'cash payment taken');
    assertEqualOrThrow(await expected(), 11000, 'no double count after payment');
    res = await call('GET', `/partners/orders/${a.orderId}/rider-cash`);
    assertEqualOrThrow(res.body.paid_cash_minor, 10000, 'reports the cash payment');
    assertEqualOrThrow(res.body.drawer_minor, 0, 'rider movements net to zero');

    const b = addOrder();
    await call('POST', `/bills/${b.billId}/payment`, { method: 'cash', amount: 100 });
    const count = movements().length;
    res = await rider(b.orderId, 10000);
    assertEqualOrThrow(res.status, 200, 'recorded after payment');
    assertEqualOrThrow(movements().length, count, 'already counted cash posts nothing');
    assertEqualOrThrow(await expected(), 21000, 'only the payment counts');

    // A payment-method correction away from cash puts the rider cash back in the drawer.
    db.prepare('UPDATE bills SET payment_details = ? WHERE id = ?').run(
      JSON.stringify([{ method: 'card', amount: 100, cash_session_id: sessionId }]),
      b.billId,
    );
    withTxn(() => reconcileRiderCash(db, b.orderId, owner.userId));
    assertEqualOrThrow(await expected(), 21000, 'correction keeps the physical cash');
    assertEqualOrThrow(movements().at(-1)!.cents, 10000, 'rider pay-in posted');

    // Own delivery orders qualify only once a partner rider is involved.
    const own = addOrder(false);
    assertEqualOrThrow((await rider(own.orderId, 100)).status, 404, 'no rider, no rider cash');
    db.prepare(
      `INSERT INTO delivery_jobs (id, order_id, provider, status, created_at, updated_at)
       VALUES ('job-1', ?, 'mock', 'delivered', ?, ?)`,
    ).run(own.orderId, now(), now());
    assertEqualOrThrow((await rider(own.orderId, 100)).status, 200, 'dispatched own order');

    assertEqualOrThrow((await rider(a.orderId, -1)).status, 400, 'negative');
    assertEqualOrThrow((await rider(a.orderId, 1.5)).status, 400, 'fraction');
    assertEqualOrThrow((await rider(a.orderId, 5, 'srv')).status, 403, 'servers cannot');

    const voided = await call('POST', `/cash-closures/movements/${movements()[0].id}/void`, {
      reason: 'x',
    });
    assertEqualOrThrow(voided.status, 409, 'rider movements are not voided by hand');

    upsert.run('require_open_shift', 'true', now());
    const before = movements().length;
    const current = await expected();
    const close = await call('POST', `/cash-sessions/${sessionId}/close`, {
      counted_cash_cents: current,
    });
    assertEqualOrThrow(close.body.variance_cents, 0, 'shift closes clean');
    const c = addOrder();
    res = await rider(c.orderId, 100);
    assertEqualOrThrow(res.status, 409, 'no open shift is refused when required');
    assertEqualOrThrow(res.body.code, 'cash_session_required', 'code');
    assertEqualOrThrow(movements().length, before, 'nothing posted');
    assertEqualOrThrow(
      db.prepare('SELECT COUNT(*) AS n FROM partner_rider_cash WHERE order_id = ?').get(c.orderId)
        .n,
      0,
      'nothing saved either',
    );
    upsert.run('require_open_shift', 'false', now());

    const today = new Date().toISOString().slice(0, 10);
    const day = await call('POST', '/cash-closures', {
      business_date: today,
      opening_float_cents: 1000,
      counted_cash_cents: 0,
    });
    assertEqualOrThrow(day.status, 201, `day closes: ${JSON.stringify(day.body)}`);
    const stored = () => db.prepare("SELECT * FROM cash_closures WHERE scope = 'day'").get();
    const snapshot = JSON.stringify(stored());
    assertOrThrow(stored().pay_in_cents > 0, 'day close includes rider pay-ins');
    res = await rider(c.orderId, 100);
    assertEqualOrThrow(res.status, 409, 'closed day refuses drawer changes');
    assertEqualOrThrow(res.body.code, 'day_already_closed', 'code');
    assertEqualOrThrow(
      (await rider(a.orderId, 10000)).status,
      200,
      'an unchanged amount is still accepted',
    );
    assertEqualOrThrow(JSON.stringify(stored()), snapshot, 'the Z report never changes');

    // Amounts saved before rider cash moved the drawer are left alone until saved again.
    const d = addOrder();
    db.prepare(
      `INSERT INTO partner_order_money (channel_order_id, rider_cash_returned_minor, source, updated_at)
       VALUES (?, 700, 'owner', ?)`,
    ).run(`co-${n}`, now());
    withTxn(() => reconcileRiderCash(db, d.orderId, owner.userId));
    res = await call('GET', `/partners/orders/${d.orderId}/rider-cash`);
    assertEqualOrThrow(res.body.recorded_only, true, 'marked as recorded only');
    assertEqualOrThrow(res.body.drawer_minor, 0, 'not backfilled');
    console.log('partner rider cash tests passed');
  } finally {
    server.close();
    closeDatabase();
    fs.rmSync(testDir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
