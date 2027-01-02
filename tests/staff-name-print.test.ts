/** "Served by": who took the order, on kitchen tickets and receipts, off by default. */
import assert from 'node:assert/strict';
import net from 'node:net';
import path from 'node:path';

const Module = require('module');
const testDir = require('node:fs').mkdtempSync(
  path.join(require('node:os').tmpdir(), 'flo-staff-name-'),
);
const originalLoad = Module._load;
Module._load = function (request: string, ...rest: unknown[]) {
  if (request === 'electron')
    return { app: { isPackaged: true, getPath: () => testDir, getVersion: () => 'test' } };
  return originalLoad.call(this, request, ...rest);
};
const originalResolve = Module._resolveFilename;
Module._resolveFilename = function (request: string, ...rest: unknown[]) {
  let resolved = request;
  if (request === '@countries') resolved = path.resolve(__dirname, '../main/countries.ts');
  else if (request.startsWith('@/'))
    resolved = path.resolve(__dirname, '../frontend/src', request.slice(2));
  else if (request.startsWith('@print/'))
    resolved = path.resolve(__dirname, '../shared/print', request.slice(7));
  else if (request.startsWith('@shared/'))
    resolved = path.resolve(__dirname, '../shared', request.slice(8));
  return originalResolve.call(this, resolved, ...rest);
};
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-staff-name';

const jwt = require('jsonwebtoken');
const {
  initTestDb,
  createApp,
  startServer,
  seedOwnerUser,
  seedCategory,
  seedProduct,
  api,
  closeDatabase,
  now,
} = require('./helpers/test-setup');
const { getJWTSecret } = require('../main/routes/auth');
const { settingsRoutes } = require('../main/routes/settings');
const { printerRoutes } = require('../main/routes/printers');
const { printStaffNameRoutes } = require('../main/routes/print-staff-name');
const { orderStaffName } = require('../main/services/order-staff-name');
const { renderKotViaDocument } = require('../main/printers/document-kot');
const { renderClassicReceiptViaDocument } = require('../main/printers/document-classic');
const { renderCompactReceiptViaDocument } = require('../main/printers/document-compact');
const { escPosToText } = require('../main/printers/thermal');
const { displayCellWidth } = require('../shared/print/width');
const { buildKotBytes } = require('../frontend/src/lib/printer/kot-encoder');
const { generateKotHtml } = require('../frontend/src/lib/printer/kot-web-print');
const { generateBillHtml } = require('../frontend/src/lib/printer/web-print');
const receipt = require('../frontend/src/lib/printer/receipt-encoder');
const { buildTaxBillBytes } = require('../frontend/src/lib/printer/tax-bill-encoder');
const printDocument = require('../frontend/src/lib/printer/print-document');
const { loadLocaleMessages } = require('../frontend/src/lib/i18n/loader');

const NAME = 'Priya Nair';
const items = [
  {
    id: 1,
    product_name: 'Pad Thai',
    quantity: 1,
    unit_price: 100,
    total: 100,
    subtotal: 100,
    status: 'pending',
    addons: [],
  },
];
const order = {
  order_number: 'A-1',
  created_at: '2026-01-01 12:00:00',
  type: 'takeaway',
  items,
};
const bill = { bill_number: 'B-1', subtotal: 100, total: 100, tax_amount: 0 };
const business = { name: 'Cafe', country: 'IN', currency: 'INR' };
const tenant = { country: 'IN', currency: 'INR', timezone: 'Asia/Kolkata' };
const kotOpts = {
  columns: 32,
  language: 'en',
  useUnicode: false,
  arabicShaping: false,
  cutMode: 'full' as const,
};
const text = (bytes: Uint8Array) => escPosToText(Buffer.from(bytes));

type Render = (o: any) => string;

function renderPaths(columns: number): Record<string, Render> {
  const paths: Record<string, Render> = {};
  const opts = { ...kotOpts, columns };
  for (const layout of ['classic', 'compact'] as const) {
    paths[`main KOT ${layout}`] = (o) =>
      text(renderKotViaDocument(o, items, 'Kitchen', { ...opts, layout }).data);
    paths[`WebUSB KOT ${layout}`] = (o) => text(buildKotBytes(o, { ...opts, layout }));
    paths[`browser KOT ${layout}`] = (o) => generateKotHtml(o, { layout });
  }
  const receiptOpts = { ...opts, isReprint: false };
  paths['main receipt classic'] = (o) =>
    text(renderClassicReceiptViaDocument(o, bill, business, receiptOpts).data);
  paths['main receipt compact'] = (o) =>
    text(renderCompactReceiptViaDocument(o, bill, business, receiptOpts).data);
  const withOrder = (o: any) => ({ ...bill, order: o });
  paths['browser receipt'] = (o) => generateBillHtml(withOrder(o), tenant, { language: 'en' });
  for (const name of [
    'buildClassicReceiptBytes',
    'buildCompactReceiptBytes',
    'buildDetailedReceiptBytes',
  ])
    paths[name] = (o) => text(receipt[name](withOrder(o), tenant, { language: 'en', columns }));
  paths['tax bill'] = (o) =>
    text(buildTaxBillBytes(withOrder(o), tenant, { language: 'en', columns }));
  return paths;
}

function checkRenderers() {
  for (const [path_, render] of Object.entries(renderPaths(32))) {
    const on = render({ ...order, staff_name: NAME });
    assert.equal(on.split(NAME).length - 1, 1, `${path_}: the name prints once`);
    assert.match(on, /Served by/, `${path_}: labelled`);
    assert.ok(on.indexOf(NAME) < on.indexOf('Pad Thai'), `${path_}: above the items`);
    const off = render(order);
    assert.doesNotMatch(off, /Served by/, `${path_}: nothing without a name`);
    for (const blank of ['', '   ', '\n'])
      assert.equal(render({ ...order, staff_name: blank }), off, `${path_}: blank is unchanged`);

    const long = render({ ...order, staff_name: `${'Venkata '.repeat(6)}TAIL` });
    assert.match(long, /TAIL/, `${path_}: a long name is not cut off`);
    if (!path_.startsWith('browser'))
      for (const line of long.split('\n').filter((l) => /Served by|Venkata|TAIL/.test(l)))
        assert.ok(displayCellWidth(line.trim()) <= 32, `${path_}: fits 32 columns: ${line}`);

    const hostile = render({ ...order, staff_name: '<b>x</b>\u001b@{CUT}\nBob' });
    assert.ok(!hostile.includes('<b>x</b>\u001b'), `${path_}: no control characters`);
    if (path_.startsWith('browser')) assert.ok(!hostile.includes('<b>x</b>'), `${path_}: escaped`);

    // A name the printer cannot represent never costs the ticket or receipt.
    for (const name of ['प्रिया', 'مريم']) {
      const out = render({ ...order, staff_name: name });
      assert.match(out, /Pad Thai/, `${path_}: still prints with ${name}`);
    }
  }

  const kot = printDocument.buildFrontendKotDocument(
    { ...order, staff_name: NAME },
    { stationName: 'Kitchen', columns: 32, language: 'en' },
  );
  assert.equal(kot.blocks[0].servedBy.name.text, NAME, 'KOT raster document');
  const raster = printDocument.buildFrontendBillDocument(
    { ...bill, order: { ...order, staff_name: NAME } },
    tenant,
    { languages: ['en'] },
  );
  assert.match(JSON.stringify(raster), /"servedBy".*Priya Nair/, 'receipt raster document');

  const injected = renderKotViaDocument(
    { ...order, staff_name: 'A{CUT}B' },
    items,
    'Kitchen',
    kotOpts,
  );
  assert.equal(injected.lines.filter((line: string) => line === '{CUT}').length, 1, 'no extra cut');
  console.log('ok renderers');
}

/** Captures what the fake network printer receives. */
function capturePrinter(sent: string[]) {
  const original = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function (this: any, ...args: any[]) {
    const [, host, listener] = args;
    if (host !== '192.0.2.91') return original.apply(this, args as any);
    const chunks: Buffer[] = [];
    this.setTimeout = () => this;
    this.write = (chunk: any, a?: any, b?: any) => {
      chunks.push(Buffer.from(chunk));
      const done = typeof a === 'function' ? a : b;
      if (done) process.nextTick(done);
      return true;
    };
    this.end = (done?: () => void) => {
      sent.push(Buffer.concat(chunks).toString('latin1'));
      if (typeof done === 'function') process.nextTick(done);
      return this;
    };
    this.destroy = () => this;
    if (typeof listener === 'function') process.nextTick(listener);
    return this;
  } as any;
  return () => {
    net.Socket.prototype.connect = original;
  };
}

async function checkBackend() {
  const db = initTestDb();
  const owner = seedOwnerUser(db);
  seedCategory(db, 'food', 'Food');
  seedProduct(db, 'burger', 'food', 'Burger', 9);
  const addUser = (id: string, name: string, role: string) =>
    db
      .prepare(
        `INSERT INTO users (id, name, email, password, role, is_active, created_at, updated_at)
         VALUES (?, ?, ?, 'x', ?, 1, ?, ?)`,
      )
      .run(id, name, `${id}@test.local`, role, now(), now());
  addUser('taker', NAME, 'server');
  addUser('blank', '   ', 'server');
  addUser('marker', 'Bo{CUT}\nLee', 'server');

  let sequence = 0;
  const addOrder = (userId: string | null, externalId: string | null = null): number => {
    sequence += 1;
    const id = Number(
      db
        .prepare(
          `INSERT INTO orders (order_number, user_id, type, status, subtotal, total,
             external_order_id, created_at, updated_at)
           VALUES (?, ?, 'takeaway', 'pending', 10, 10, ?, ?, ?)`,
        )
        .run(`SN-${sequence}`, userId, externalId, now(), now()).lastInsertRowid,
    );
    db.prepare(
      `INSERT INTO order_items (order_id, product_id, product_name, unit_price, quantity, subtotal,
         tax_amount, total, status, requires_kitchen, created_at, updated_at)
       VALUES (?, 'burger', 'Burger', 10, 1, 10, 0, 10, 'pending', 1, ?, ?)`,
    ).run(id, now(), now());
    return id;
  };
  const channel = (orderId: number, displayNumber: string) =>
    db
      .prepare(
        `INSERT INTO channel_orders (id, gateway_order_id, source, order_type, display_number,
           payload_json, status, order_id, received_at, expires_at)
         VALUES (?, ?, 'qr', 'takeaway', ?, '[]', 'accepted', ?, ?, ?)`,
      )
      .run(`c-${orderId}`, `g-${orderId}`, displayNumber, orderId, now(), now());

  const staffOrder = addOrder('taker');
  assert.equal(orderStaffName(db, staffOrder), NAME);
  const autoOrder = addOrder(null, 'Q1');
  channel(autoOrder, 'Q1');
  assert.equal(orderStaffName(db, autoOrder), null, 'automatic QR or online order');
  const acceptedOrder = addOrder('taker', 'Q2');
  channel(acceptedOrder, 'Q2');
  assert.equal(orderStaffName(db, acceptedOrder), null, 'channel order accepted by staff');
  const appended = addOrder('taker');
  channel(appended, 'Q3');
  assert.equal(orderStaffName(db, appended), NAME, 'a channel round added to a staff order');
  const apiOrder = addOrder('taker');
  db.prepare(
    `INSERT INTO integration_order_origins (order_id, external_system, api_key_id, created_at)
     VALUES (?, 'x', 'k', ?)`,
  ).run(apiOrder, now());
  assert.equal(orderStaffName(db, apiOrder), null, 'integration API order');
  assert.equal(orderStaffName(db, addOrder(null)), null, 'no user');
  assert.equal(orderStaffName(db, addOrder('blank')), null, 'blank name');
  assert.equal(orderStaffName(db, addOrder('marker')), 'Bo{ CUT } Lee', 'markers neutralised');
  db.pragma('foreign_keys = OFF');
  assert.equal(orderStaffName(db, addOrder('gone')), null, 'user row removed');
  db.pragma('foreign_keys = ON');

  db.prepare(
    `INSERT INTO printers (id, name, connection_type, ip_address, port, is_default)
     VALUES ('p1', 'Printer', 'network', '192.0.2.91', 9100, 1)`,
  ).run();
  const billId = Number(
    db
      .prepare(
        `INSERT INTO bills (bill_number, order_id, subtotal, total, balance, created_at, updated_at)
         VALUES ('B-SN', ?, 10, 10, 10, ?, ?)`,
      )
      .run(staffOrder, now(), now()).lastInsertRowid,
  );

  const sent: string[] = [];
  const restore = capturePrinter(sent);
  const { baseUrl, server } = await startServer(
    createApp({
      '/api/settings': settingsRoutes,
      '/api/printers': require('express').Router().use(printStaffNameRoutes).use(printerRoutes),
    }),
  );
  const call = (url: string, method = 'GET', body?: unknown, headers = owner.authHeader) =>
    api(baseUrl, url, { method, body, headers });
  const printBoth = async () => {
    sent.length = 0;
    const kot = await call('/api/printers/print-kot', 'POST', { orderId: staffOrder });
    assert.equal(kot.status, 200, JSON.stringify(kot.data));
    const printed = await call('/api/printers/print-bill', 'POST', { billId });
    assert.equal(printed.status, 200, JSON.stringify(printed.data));
    assert.equal(sent.length, 2);
    return { kot: sent[0], bill: sent[1] };
  };
  const lookup = async (document: string) =>
    (await call(`/api/printers/staff-name/${staffOrder}?document=${document}`)).data;

  try {
    const keys = ['bill_show_staff_name', 'kot_show_staff_name'] as const;
    for (const key of keys) {
      assert.equal((await call('/api/settings/business')).data[key], false, `${key} default`);
      assert.equal((await call('/api/settings/printing')).data[key], false);
      assert.equal((await call(`/api/settings/${key}`)).data.setting.value, 'false');
    }
    const off = await printBoth();
    assert.doesNotMatch(off.kot + off.bill, /Served by|Priya/, 'off by default');
    assert.deepEqual(await lookup('kot'), { staff_name: null });

    const serverToken = jwt.sign(
      { userId: 'taker', email: 'taker@test.local', role: 'server' },
      getJWTSecret(),
      { expiresIn: '1h' },
    );
    const serverHeaders = { Authorization: `Bearer ${serverToken}` };
    for (const key of [...keys, 'kot_layout']) {
      const denied = await call(`/api/settings/${key}`, 'PUT', { value: true }, serverHeaders);
      assert.equal(denied.status, 403, `${key}: a server cannot change it`);
    }
    for (const key of keys) {
      assert.equal((await call(`/api/settings/${key}`, 'PUT', { value: 'yes' })).status, 400);
    }

    assert.equal(
      (await call('/api/settings/kot_show_staff_name', 'PUT', { value: true })).status,
      200,
    );
    let printed = await printBoth();
    assert.match(printed.kot, /Served by: Priya Nair/);
    assert.doesNotMatch(printed.bill, /Served by/, 'the two settings are separate');
    assert.equal(printed.bill, off.bill);
    assert.deepEqual(await lookup('kot'), { staff_name: NAME }, 'only the name is exposed');
    assert.deepEqual(await lookup('receipt'), { staff_name: null });

    assert.equal(
      (await call('/api/settings/business', 'PUT', { bill_show_staff_name: true })).status,
      200,
    );
    assert.equal((await call('/api/settings/business')).data.bill_show_staff_name, true);
    printed = await printBoth();
    assert.match(printed.bill, /Served by: Priya Nair/);
    const preview = await call('/api/printers/print-bill', 'POST', { billId, preview: true });
    assert.match(preview.data.text, /Served by: Priya Nair/, 'preview matches the print');
    assert.doesNotMatch(printed.bill + printed.kot, /taker@test\.local/);

    db.prepare('UPDATE users SET name = ? WHERE id = ?').run('प्रिया', 'taker');
    const indic = await printBoth();
    assert.match(indic.kot, /Burger/, 'a name the printer cannot print blocks nothing');
    assert.match(indic.bill, /B-SN/);
  } finally {
    restore();
    server.close();
    closeDatabase();
  }
  console.log('ok backend');
}

async function main() {
  initTestDb();
  await loadLocaleMessages('en');
  checkRenderers();
  closeDatabase();
  await checkBackend();
  console.log('staff name print checks passed');
}

main().then(
  () => process.exit(0),
  (error) => {
    console.error(error);
    process.exit(1);
  },
);
