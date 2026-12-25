// Staff-requested kitchen ticket reprints: which items print, at which station, and the marker
// every renderer puts on the ticket.
import assert from 'node:assert/strict';
import path from 'node:path';

const Module = require('module');
const fs = require('fs');
const os = require('os');
const net = require('net');
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-kot-reprint-'));
const originalLoad = Module._load;
Module._load = function (request: string, ...rest: unknown[]) {
  if (request === 'electron') {
    return { app: { isPackaged: true, getPath: () => testDir, getVersion: () => 'test' } };
  }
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
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-kot-reprint';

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
const { printerRoutes } = require('../main/routes/printers');
const { renderKotViaDocument } = require('../main/printers/document-kot');
const { escPosToText } = require('../main/printers/thermal');
const { buildKotBytes } = require('../frontend/src/lib/printer/kot-encoder');
const { generateKotHtml } = require('../frontend/src/lib/printer/kot-web-print');
const { buildFrontendKotDocument } = require('../frontend/src/lib/printer/print-document');
const { groupKotBatches, kotRequestItems } = require('../frontend/src/lib/printer/kot-reprint');
const { isKotDocument } = require('../shared/print');

function checkRenderers() {
  const item = (id: number, name: string, status: string) => ({
    id,
    product_name: name,
    quantity: 1,
    status,
    addons: null,
    created_at: `2026-01-01 04:0${id}:00`,
  });
  const order: any = {
    id: 1,
    order_number: 'R-1',
    type: 'takeaway',
    created_at: '2026-01-01 03:00:00',
    items: [
      item(1, 'Served soup', 'served'),
      item(2, 'Fresh salad', 'pending'),
      item(3, 'Dropped cake', 'cancelled'),
    ],
  };
  const backend = (isReprint: boolean) => {
    const result = renderKotViaDocument(
      isReprint ? { ...order, is_kot_reprint: true } : order,
      order.items.filter((i: any) => i.status !== 'cancelled'),
      'Kitchen',
      { columns: 42, language: 'en', useUnicode: false, arabicShaping: false, cutMode: 'full' },
    );
    assert.equal(isKotDocument(result.document), true, 'the document stays valid');
    return escPosToText(result.data);
  };
  const document = (isReprint: boolean) =>
    JSON.stringify(
      buildFrontendKotDocument(order, {
        stationName: 'Kitchen',
        columns: 42,
        language: 'en',
        isReprint,
      }),
    );
  const paths: Record<string, (isReprint: boolean) => string> = {
    backend,
    webusb: (isReprint) => Buffer.from(buildKotBytes(order, { isReprint })).toString('latin1'),
    browser: (isReprint) => generateKotHtml(order, { isReprint, language: 'en' }),
    raster: document,
  };
  for (const [name, render] of Object.entries(paths)) {
    const reprint = render(true);
    assert.match(reprint, /REPRINT/, `${name}: the reprint is marked`);
    assert.match(reprint, /Served soup/, `${name}: a served item can print again`);
    assert.match(reprint, /Fresh salad/, `${name}: a pending item prints`);
    assert.doesNotMatch(reprint, /Dropped cake/, `${name}: a cancelled item never prints`);
    const first = render(false);
    assert.doesNotMatch(first, /REPRINT/, `${name}: a first ticket is not marked`);
    assert.doesNotMatch(first, /Served soup/, `${name}: a first ticket leaves out served items`);
  }
}

function checkClientHelpers() {
  const at = (id: number, created_at?: string) => ({ id, created_at });
  const batches = groupKotBatches(
    [
      at(4, '2026-01-01T05:00:00.000Z'),
      at(1, '2026-01-01T04:00:00.900Z'),
      at(2, '2026-01-01T04:00:01.100Z'),
      at(3),
    ],
    (value: string) => Date.parse(value),
  );
  assert.deepEqual(
    batches.map((b: any) => b.items.map((i: any) => i.id)),
    [[3], [1, 2], [4]],
    'items sent together stay together',
  );
  assert.deepEqual(kotRequestItems([{ id: 7 }], { isReprint: true, stationId: null }), {
    reprint: true,
    itemIds: [7],
    stationId: null,
  });
  assert.deepEqual(kotRequestItems([{ id: 7 }], { stationName: 'Bar' }), {
    items: [{ id: 7 }],
    stationName: 'Bar',
  });
}

/** Captures what each fake printer receives, keyed by host. */
function capturePrinters(sent: Map<string, string>) {
  const original = net.Socket.prototype.connect;
  net.Socket.prototype.connect = function (this: any, ...args: any[]) {
    const [, host, listener] = args;
    if (typeof host !== 'string' || !host.startsWith('192.0.2.')) return original.apply(this, args);
    const chunks: Buffer[] = [];
    this.setTimeout = () => this;
    this.write = (chunk: any, a?: any, b?: any) => {
      chunks.push(Buffer.from(chunk));
      const done = typeof a === 'function' ? a : b;
      if (done) process.nextTick(done);
      return true;
    };
    this.end = (done?: () => void) => {
      sent.set(host, Buffer.concat(chunks).toString('latin1'));
      if (typeof done === 'function') process.nextTick(done);
      return this;
    };
    this.destroy = () => this;
    if (typeof listener === 'function') process.nextTick(listener);
    return this;
  };
  return () => {
    net.Socket.prototype.connect = original;
  };
}

async function checkApi() {
  const db = initTestDb();
  seedCategory(db, 'food', 'Food');
  seedCategory(db, 'drinks', 'Drinks');
  seedProduct(db, 'burger', 'food', 'Burger', 9);
  seedProduct(db, 'cola', 'drinks', 'Cola', 2);
  const addPrinter = db.prepare(
    "INSERT INTO printers (id, name, connection_type, ip_address, port, is_default) VALUES (?, ?, 'network', ?, 9100, ?)",
  );
  addPrinter.run('p1', 'Kitchen printer', '192.0.2.81', 1);
  addPrinter.run('p2', 'Bar printer', '192.0.2.82', 0);
  db.prepare(
    `INSERT INTO kitchen_stations (id, name, printer_id, routing_mode, category_ids, is_active)
     VALUES ('bar', 'Bar', 'p2', 'selected', '["drinks"]', 1)`,
  ).run();
  const addOrder = (number: string, status: string): number =>
    Number(
      db
        .prepare(
          `INSERT INTO orders (order_number, type, status, subtotal, total, created_at, updated_at)
           VALUES (?, 'takeaway', ?, 10, 10, ?, ?)`,
        )
        .run(number, status, now(), now()).lastInsertRowid,
    );
  const addItem = (order: number, product: string, name: string, status: string, kitchen = 1) =>
    Number(
      db
        .prepare(
          `INSERT INTO order_items (order_id, product_id, product_name, unit_price, quantity, subtotal, tax_amount, total, status, requires_kitchen, created_at, updated_at)
           VALUES (?, ?, ?, 5, 1, 5, 0, 5, ?, ?, ?, ?)`,
        )
        .run(order, product, name, status, kitchen, now(), now()).lastInsertRowid,
    );
  const orderId = addOrder('RP-1', 'pending');
  const burger = addItem(orderId, 'burger', 'Burger', 'served');
  const cola = addItem(orderId, 'cola', 'Cola', 'pending');
  const gone = addItem(orderId, 'burger', 'Gone', 'cancelled');
  const shelf = addItem(orderId, 'burger', 'Shelf snack', 'served', 0);
  const other = addItem(addOrder('RP-2', 'pending'), 'burger', 'Elsewhere', 'pending');
  const cancelledOrder = addOrder('RP-3', 'cancelled');
  const stray = addItem(cancelledOrder, 'burger', 'Stray', 'pending');

  const sent = new Map<string, string>();
  const restore = capturePrinters(sent);
  const { authHeader } = seedOwnerUser(db);
  const { baseUrl, server } = await startServer(createApp({ '/api/printers': printerRoutes }));
  const print = (body: Record<string, unknown>) => {
    sent.clear();
    return api(baseUrl, '/api/printers/print-kot', {
      method: 'POST',
      body: { orderId, reprint: true, ...body },
      headers: authHeader,
    });
  };
  try {
    let res = await api(baseUrl, `/api/printers/kot-stations/${orderId}`, { headers: authHeader });
    assert.equal(res.status, 200);
    assert.deepEqual(
      res.data.stations,
      [
        { id: 'bar', name: 'Bar', item_ids: [cola] },
        { id: null, name: 'Kitchen', item_ids: [burger] },
      ],
      'stations list only items that can be reprinted',
    );
    res = await api(baseUrl, '/api/printers/kot-stations/999999', { headers: authHeader });
    assert.equal(res.status, 404);

    res = await print({ itemIds: [burger, cola, gone, shelf, other], stationName: 'Ignored' });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    const kitchen = sent.get('192.0.2.81') ?? '';
    assert.match(kitchen, /REPRINT/);
    assert.match(kitchen, /Burger/, 'a served item prints when picked');
    assert.doesNotMatch(kitchen, /Gone|Shelf snack|Elsewhere|Cola|Ignored/);
    assert.match(sent.get('192.0.2.82') ?? '', /Cola/);

    res = await print({ itemIds: [burger, cola], stationId: 'bar' });
    assert.equal(res.status, 200);
    assert.deepEqual([...sent.keys()], ['192.0.2.82'], 'only the chosen station prints');
    res = await print({ itemIds: [burger, cola], stationId: null });
    assert.equal(res.status, 200);
    assert.deepEqual([...sent.keys()], ['192.0.2.81'], 'null is the default kitchen route');

    for (const body of [
      { itemIds: [gone] },
      { itemIds: [cola], stationId: 'missing' },
      { orderId: cancelledOrder, itemIds: [stray] },
    ]) {
      res = await print(body);
      assert.equal(res.status, 409, `nothing to reprint: ${JSON.stringify(body)}`);
      assert.equal(sent.size, 0);
    }
    for (const body of [
      {},
      { itemIds: [] },
      { itemIds: ['1'] },
      { itemIds: [cola], stationId: 4 },
    ]) {
      assert.equal((await print(body)).status, 400, JSON.stringify(body));
    }

    res = await print({
      reprint: undefined,
      items: [
        { id: burger, product_id: 'burger', product_name: 'Burger', quantity: 1, status: 'served' },
        { id: cola, product_id: 'cola', product_name: 'Cola', quantity: 1, status: 'pending' },
      ],
    });
    assert.equal(res.status, 200);
    assert.deepEqual([...sent.keys()], ['192.0.2.82'], 'a normal print still skips served items');
    assert.doesNotMatch(sent.get('192.0.2.82') ?? '', /REPRINT/);
    assert.match(sent.get('192.0.2.82') ?? '', /={8,}/, 'the classic layout is the default');

    db.prepare(
      "INSERT OR REPLACE INTO settings (key, value) VALUES ('kot_layout', 'compact')",
    ).run();
    res = await print({ itemIds: [burger, cola] });
    assert.equal(res.status, 200, JSON.stringify(res.data));
    for (const [host, station, item] of [
      ['192.0.2.81', 'Kitchen', 'Burger'],
      ['192.0.2.82', 'Bar', 'Cola'],
    ]) {
      const ticket = sent.get(host) ?? '';
      for (const text of [station, 'REPRINT', item, 'Order #RP-1'])
        assert.ok(ticket.includes(text));
      assert.doesNotMatch(
        ticket,
        /={8,}|Station:|KITCHEN ORDER TICKET/,
        'the stored layout applies',
      );
      assert.ok(ticket.includes('\x1dv0'), 'the divider prints as a solid bitmap');
    }
  } finally {
    restore();
    server.close();
    closeDatabase();
  }
}

async function main() {
  checkRenderers();
  checkClientHelpers();
  await checkApi();
  console.log('kot-reprint checks passed');
}

main().then(
  () => process.exit(0),
  (error) => {
    console.error(error);
    process.exit(1);
  },
);
