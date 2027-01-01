/**
 * X-report interim marker and open-order exposure; Z-report discount, void, cancellation and
 * order-type sections stored with the close; old closes without the sections still read.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/cash-report-extras.test.ts
 */
const Module = require('module');
const expressRateLimit = require('express-rate-limit');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-cash-report-extras-'));
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron')
    return { app: { isPackaged: true, getPath: () => testDir, getVersion: () => 'test' } };
  return originalLoad.apply(this, arguments as any);
};
process.env.JWT_SECRET = 'test-secret-cash-report-extras';

const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const { initDatabase, getDatabase, closeDatabase, now } = require('../main/db');
const { getJWTSecret } = require('../main/routes/auth');
const { cashClosureRoutes } = require('../main/routes/cash-closures');
const { reportRoutes } = require('../main/routes/reports');
const {
  computeCashReportExtras,
  computeOpenOrderExposure,
} = require('../main/services/cash-report-extras');
const { assertOrThrow, assertEqualOrThrow } = require('./helpers/test-setup');

const stamp = (date: Date) => date.toISOString().replace('T', ' ').replace(/\..*$/, '');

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

  db.prepare(
    `INSERT INTO users (id, name, email, password, role, is_active, created_at, updated_at)
     VALUES ('owner-x', 'Owner', 'owner-x@test.local', ?, 'owner', 1, ?, ?)`,
  ).run(bcrypt.hashSync('pw', 10), now(), now());
  const app = express();
  app.use(expressRateLimit({ windowMs: 60 * 1000, limit: 1000 }));
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.user = jwt.verify(String(req.headers.authorization).split(' ')[1], getJWTSecret());
    next();
  });
  app.use('/api/cash-closures', cashClosureRoutes);
  app.use('/api/reports', reportRoutes);
  const token = jwt.sign(
    { userId: 'owner-x', email: 'owner-x@test.local', role: 'owner' },
    getJWTSecret(),
    {
      expiresIn: '1h',
    },
  );
  const auth = { Authorization: `Bearer ${token}` };

  const date = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const at = stamp(new Date(`${date}T12:00:00Z`));
  const addOrder = (num: string, type: string, status: string, total: number, extra: any = {}) => {
    db.prepare(
      `INSERT INTO orders (order_number, type, status, subtotal, total, discount_amount, cancelled_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(num, type, status, total, total, extra.discount ?? 0, extra.cancelledAt ?? null, at, at);
    return Number(db.prepare('SELECT id FROM orders WHERE order_number = ?').get(num).id);
  };
  const addBill = (orderId: number, paid: number) =>
    db
      .prepare(
        `INSERT INTO bills (bill_number, order_id, subtotal, total, paid_amount, balance, payment_status, payment_details, paid_at, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 0, 'paid', ?, ?, ?, ?)`,
      )
      .run(
        `B-${orderId}`,
        orderId,
        paid,
        paid,
        paid,
        JSON.stringify([{ method: 'card', amount: paid, timestamp: at }]),
        at,
        at,
        at,
      );

  db.prepare(`INSERT INTO categories (id, name, sort_order) VALUES ('cat-x', 'X', 1)`).run();
  db.prepare(
    `INSERT INTO products (id, category_id, name, price, tax_type, is_active, sort_order, created_at, updated_at)
     VALUES ('prod-x', 'cat-x', 'Dish', 50, 'none', 1, 1, ?, ?)`,
  ).run(now(), now());
  const dineIn = addOrder('X-DINE', 'dine_in', 'completed', 200, { discount: 20 });
  addBill(dineIn, 180);
  const takeaway = addOrder('X-TAKE', 'takeaway', 'completed', 100);
  addBill(takeaway, 100);
  db.prepare(
    `INSERT INTO order_items (order_id, product_id, product_name, unit_price, quantity, subtotal, tax_amount, total, status, voided_at, created_at, updated_at)
     VALUES (?, 'prod-x', 'Voided dish', 50, 1, 50, 0, 50, 'voided', ?, ?, ?)`,
  ).run(dineIn, at, at, at);
  addOrder('X-CANCEL', 'takeaway', 'cancelled', 70, { cancelledAt: at });
  addOrder('X-OPEN', 'dine_in', 'pending', 90);
  db.prepare("UPDATE orders SET created_at = ?, updated_at = ? WHERE order_number = 'X-OPEN'").run(
    stamp(new Date()),
    stamp(new Date()),
  );

  try {
    console.log('extras service');
    const start = `${date} 00:00:00`;
    const end = `${date} 23:59:59`;
    const extras = computeCashReportExtras(db, start, end);
    assertEqualOrThrow(extras.discountCents, 2000, 'order-level discount is summed in cents');
    assertEqualOrThrow(extras.voidCount, 1, 'one voided line');
    assertEqualOrThrow(extras.voidedCents, 5000, 'voided line total in cents');
    assertEqualOrThrow(extras.cancellationCount, 1, 'one cancelled order');
    assertEqualOrThrow(extras.cancelledCents, 7000, 'cancelled order total in cents');
    const types = Object.fromEntries(extras.salesByOrderType.map((r: any) => [r.type, r]));
    assertEqualOrThrow(types.dine_in.total_cents, 18000, 'dine-in sales follow paid amounts');
    assertEqualOrThrow(types.takeaway.count, 1, 'takeaway bill counted once');
    const exposure = computeOpenOrderExposure(db);
    assertEqualOrThrow(exposure.orderCount, 1, 'one open unpaid order');
    assertEqualOrThrow(exposure.amountCents, 9000, 'its amount is the unpaid balance in cents');

    console.log('X report');
    const x = await request(app).get(`/api/reports/x-report?date=${date}`).set(auth);
    assertEqualOrThrow(x.status, 200, 'x-report responds');
    assertEqualOrThrow(x.body.xReport.interim, true, 'X is stamped interim');
    assertEqualOrThrow(x.body.xReport.openExposure.orderCount, 1, 'X carries open-order exposure');
    assertEqualOrThrow(x.body.xReport.extras.discountCents, 2000, 'X carries the Z-style extras');

    console.log('Z report');
    const close = await request(app)
      .post('/api/cash-closures')
      .set(auth)
      .send({ business_date: date, opening_float_cents: 0, counted_cash_cents: 0 });
    assertEqualOrThrow(
      close.status,
      201,
      `day close succeeds (got ${close.status} ${JSON.stringify(close.body)})`,
    );
    const stored = db
      .prepare('SELECT extras_json FROM cash_closures WHERE business_date = ?')
      .get(date);
    assertOrThrow(Boolean(stored.extras_json), 'extras_json is stored with the close');
    const z = await request(app).get(`/api/reports/z-report?date=${date}`).set(auth);
    assertEqualOrThrow(z.status, 200, 'z-report responds');
    const zExtras = z.body.zReport?.extras ?? z.body.extras;
    assertEqualOrThrow(zExtras?.voidedCents, 5000, 'Z returns the stored extras');
    assertOrThrow(!('interim' in (z.body.zReport ?? {})), 'Z is never stamped interim');

    console.log('Exports');
    const xCsv = await request(app)
      .get(`/api/reports/x-report/export?date=${date}&format=csv`)
      .set(auth);
    assertEqualOrThrow(xCsv.status, 200, 'X csv export responds');
    assertOrThrow(xCsv.text.includes('INTERIM'), 'X csv is stamped interim');
    assertOrThrow(/Discounts,,,,20/.test(xCsv.text), 'X csv carries discounts');
    assertOrThrow(xCsv.text.includes('order_type,,dine_in'), 'X csv lists sales by order type');
    assertOrThrow(xCsv.text.includes('Open Orders,'), 'X csv carries open-order exposure');
    const zHtml = await request(app)
      .get(`/api/reports/z-report/export?date=${date}&format=html`)
      .set(auth);
    assertEqualOrThrow(zHtml.status, 200, 'Z html export responds');
    assertOrThrow(zHtml.text.includes('DAY CLOSED'), 'Z html is stamped day closed');
    assertOrThrow(!zHtml.text.includes('INTERIM'), 'Z html is never stamped interim');
    assertOrThrow(
      zHtml.text.includes('data-section="order-types"'),
      'Z html lists sales by order type',
    );

    console.log('Thermal print');
    const thermal = require('../main/printers/thermal');
    const { parseStoredExtras } = require('../main/services/cash-report-extras');
    const storedRow = db
      .prepare(`SELECT * FROM cash_closures WHERE business_date = ?`)
      .get(date) as any;
    const zText = thermal.escPosToText(
      thermal.buildZReportBody({
        ...storedRow,
        payment_methods: [],
        staff_sales: [],
        tax_components: [],
        extras: parseStoredExtras(storedRow.extras_json),
      }),
    );
    assertOrThrow(/day closed/i.test(zText), 'Z print is stamped day closed');
    assertOrThrow(!/interim/i.test(zText), 'Z print is never stamped interim');
    assertOrThrow(zText.includes('Discounts'), 'Z print lists discounts');
    assertOrThrow(zText.includes('Voided items (1)'), 'Z print lists voids with a count');
    assertOrThrow(zText.includes('Cancelled orders (1)'), 'Z print lists cancellations');
    assertOrThrow(zText.includes('Sales by order type'), 'Z print lists order types');
    assertOrThrow(
      zText.includes('Signature') || zText.includes('signature'),
      'Z keeps its signature',
    );

    let received = Buffer.alloc(0);
    const printerServer = net.createServer((socket: any) =>
      socket.on('data', (chunk: Buffer) => (received = Buffer.concat([received, chunk]))),
    );
    await new Promise<void>((resolve) => printerServer.listen(0, '127.0.0.1', resolve));
    db.prepare(
      `INSERT INTO printers (name, connection_type, ip_address, port, is_default) VALUES ('t', 'network', '127.0.0.1', ?, 1)`,
    ).run(printerServer.address().port);
    const sendX = () =>
      request(app).post(`/api/reports/x-report/print?date=${date}`).set(auth).send({});
    const networkX = await sendX();
    assertEqualOrThrow(networkX.status, 200, `X prints on a network printer`);
    await new Promise((resolve) => setTimeout(resolve, 50));
    await new Promise((resolve) => printerServer.close(resolve));
    db.prepare(`UPDATE printers SET connection_type = 'webusb'`).run();
    const webUsbX = await sendX();
    assertEqualOrThrow(webUsbX.status, 200, 'X prints on a WebUSB printer');
    assertEqualOrThrow(webUsbX.body.webusb, true, 'WebUSB bytes go back to the browser');
    for (const bytes of [received, Buffer.from(webUsbX.body.bytes)]) {
      const text = thermal.escPosToText(bytes);
      assertOrThrow(/x report/i.test(text) && /interim/i.test(text), 'a full X report prints');
      assertOrThrow(text.includes('Open orders'), 'the X report prints to its last section');
    }
    db.prepare(`UPDATE printers SET connection_type = 'network'`).run();
    let printedX: any = null;
    thermal.printZReport = async (z: any) => {
      printedX = z;
      return { ok: true, bytes: thermal.buildZReportBody(z) };
    };
    const xPrint = await request(app).post(`/api/reports/x-report/print?date=${date}`).set(auth);
    assertEqualOrThrow(xPrint.status, 200, 'X print responds');
    assertEqualOrThrow(printedX?.__kind, 'x', 'X print is built as the interim report');
    const xText = thermal.escPosToText(thermal.buildZReportBody(printedX));
    assertOrThrow(/x report/i.test(xText), 'X print is titled X');
    assertOrThrow(/interim/i.test(xText), 'X print is stamped interim');
    assertOrThrow(!/day closed/i.test(xText), 'X print is never stamped day closed');
    assertOrThrow(
      !/Z#|Counted cash|Operator signature|Z report/.test(xText),
      'X print has no Z-only lines',
    );
    assertOrThrow(xText.includes('Open orders'), 'X print shows open-order exposure');

    console.log('Z close made before the sections existed');
    db.prepare('UPDATE cash_closures SET extras_json = NULL WHERE business_date = ?').run(date);
    const legacy = await request(app).get(`/api/reports/z-report?date=${date}`).set(auth);
    assertEqualOrThrow(legacy.status, 200, 'a close without extras still opens');
    assertEqualOrThrow(legacy.body.zReport?.extras ?? null, null, 'its extras read as null');
    const legacyCsv = await request(app)
      .get(`/api/reports/z-report/export?date=${date}&format=csv`)
      .set(auth);
    assertEqualOrThrow(legacyCsv.status, 200, 'its export still renders');
    assertOrThrow(!legacyCsv.text.includes('Discounts'), 'and omits the sections it never stored');

    console.log('\nall cash report extras checks passed');
  } finally {
    closeDatabase();
    fs.rmSync(testDir, { recursive: true, force: true });
  }
}

main().catch((error: any) => {
  console.error(error);
  process.exit(1);
});
