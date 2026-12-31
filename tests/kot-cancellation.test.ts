// Cancellation tickets: which cancelled items the kitchen must hear about, which printer gets them,
// and the marker every renderer puts on the ticket.
import assert from 'node:assert/strict';
import net, { type AddressInfo } from 'node:net';
import path from 'node:path';

const Module = require('module');
const fs = require('fs');
const os = require('os');
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-kot-cancellation-'));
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
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-kot-cancellation';

const {
  initTestDb,
  createApp,
  startServer,
  seedOwnerUser,
  seedManagerUser,
  seedCategory,
  seedProduct,
  api,
  closeDatabase,
  now,
} = require('./helpers/test-setup');
const { orderRoutes } = require('../main/routes/orders');
const { printerRoutes } = require('../main/routes/printers');
const { renderKotViaDocument } = require('../main/printers/document-kot');
const { escPosToText } = require('../main/printers/thermal');
const { buildKotBytes } = require('../frontend/src/lib/printer/kot-encoder');
const { generateKotHtml } = require('../frontend/src/lib/printer/kot-web-print');
const { buildFrontendKotDocument } = require('../frontend/src/lib/printer/print-document');
const { kotRequestItems, selectKotItems } = require('../frontend/src/lib/printer/kot-reprint');
const { isKotDocument } = require('../shared/print');

function checkRenderers() {
  const item = (id: number, name: string, status: string) => ({
    id,
    product_name: name,
    quantity: 2,
    status,
    addons: null,
    created_at: '2026-01-01 04:00:00',
  });
  const order: any = {
    id: 1,
    order_number: 'C-1',
    type: 'takeaway',
    created_at: '2026-01-01 03:00:00',
    kot_cancellation: { at: '2026-01-01 05:17:00', by: 'Rosa Díaz' },
    items: [
      item(1, 'Dropped cake', 'cancelled'),
      item(2, 'Voided soup', 'voided'),
      item(3, 'Live salad', 'pending'),
    ],
  };
  const layouts = ['classic', 'compact'] as const;
  const backend = (language: string, layout: string) => {
    const { document, data } = renderKotViaDocument(
      { ...order, is_kot_cancellation: true },
      order.items,
      'Kitchen',
      {
        columns: 42,
        language,
        layout,
        timezone: 'UTC',
        useUnicode: false,
        arabicShaping: false,
        cutMode: 'full',
      },
    );
    assert.equal(isKotDocument(document), true, 'the document stays valid');
    return escPosToText(data);
  };
  const opts = { isCancellation: true, language: 'en', timezone: 'UTC' };
  for (const layout of layouts) {
    const tickets: Record<string, string> = {
      backend: backend('en', layout),
      webusb: Buffer.from(buildKotBytes(order, { ...opts, layout })).toString('latin1'),
      browser: generateKotHtml(order, { ...opts, layout }),
      raster: JSON.stringify(
        buildFrontendKotDocument(order, { ...opts, stationName: 'Kitchen', columns: 42 }),
      ),
    };
    for (const [name, ticket] of Object.entries(tickets)) {
      assert.match(ticket, /CANCELLED/, `${name} ${layout}: the ticket says cancelled`);
      assert.match(ticket, /Dropped cake/, `${name} ${layout}: a cancelled item prints`);
      assert.match(ticket, /Voided soup/, `${name} ${layout}: a voided item prints`);
      assert.doesNotMatch(ticket, /Live salad/, `${name} ${layout}: a live item never prints`);
      assert.doesNotMatch(ticket, /REPRINT/, `${name} ${layout}: it is no reprint`);
      assert.match(ticket, /Cancelled by[^]*Rosa D/, `${name} ${layout}: it names who cancelled`);
      assert.match(ticket, /0?5:17/, `${name} ${layout}: it shows when they cancelled`);
      assert.doesNotMatch(ticket, /0?4:00/, `${name} ${layout}: not the original item time`);
    }
    // A printer that cannot print the label's script must still say the item is cancelled.
    assert.match(backend('hi', layout), /CANCELLED/);
    assert.match(backend('fr', layout), /ANNULE/);
  }
  assert.doesNotMatch(generateKotHtml(order, { language: 'en' }), /CANCELLED|Dropped cake|Rosa/);
  const unnamed = { ...order, kot_cancellation: null };
  assert.doesNotMatch(generateKotHtml(unnamed, opts), /Cancelled by/);
  assert.match(generateKotHtml(unnamed, opts), /4:00/, 'without an audit row the item time stays');

  assert.deepEqual(
    selectKotItems(order.items, false, true).map((entry: any) => entry.id),
    [1, 2],
  );
  assert.deepEqual(kotRequestItems([{ id: 7 }], { isCancellation: true }), {
    cancellation: true,
    itemIds: [7],
  });
}

/** A network printer on a real socket that keeps each ticket it receives. */
async function startPrinter() {
  const tickets: string[] = [];
  const server = net.createServer((socket) => {
    let job = '';
    socket.on('error', () => {});
    socket.on('data', (chunk) => {
      const text = chunk.toString('latin1');
      const query = /\x10\x04[\x01-\x04]$/.exec(text);
      job += query ? text.slice(0, query.index) : text;
      if (query) socket.write(Buffer.from([0x12]));
    });
    socket.on('close', () => job && tickets.push(job));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  return {
    port: (server.address() as AddressInfo).port,
    take: () => tickets.splice(0),
    stop: () => new Promise((resolve) => server.close(resolve)),
  };
}

async function checkApi() {
  const db = initTestDb();
  seedCategory(db, 'food', 'Food');
  seedCategory(db, 'drinks', 'Drinks');
  seedProduct(db, 'burger', 'food', 'Burger', 9);
  seedProduct(db, 'cola', 'drinks', 'Cola', 2);
  const kitchen = await startPrinter();
  const bar = await startPrinter();
  const addPrinter = db.prepare(
    "INSERT INTO printers (id, name, connection_type, ip_address, port, is_default) VALUES (?, ?, 'network', '127.0.0.1', ?, ?)",
  );
  addPrinter.run('p1', 'Kitchen printer', kitchen.port, 1);
  addPrinter.run('p2', 'Bar printer', bar.port, 0);
  db.prepare(
    `INSERT INTO kitchen_stations (id, name, printer_id, routing_mode, category_ids, is_active)
     VALUES ('bar', 'Bar', 'p2', 'selected', '["drinks"]', 1)`,
  ).run();
  const set = (key: string, value: string) =>
    db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(key, value);
  set('auto_print_kot', 'true');

  let number = 0;
  type Line = [product: string, status?: string, requiresKitchen?: number];
  const addOrder = (lines: Line[], release = 'released') => {
    const id = Number(
      db
        .prepare(
          `INSERT INTO orders (order_number, type, status, release_status, subtotal, total, created_at, updated_at)
           VALUES (?, 'takeaway', 'pending', ?, 5, 5, ?, ?)`,
        )
        .run(`KC-${(number += 1)}`, release, now(), now()).lastInsertRowid,
    );
    const items = lines.map(([product, status = 'pending', requiresKitchen = 1]) =>
      Number(
        db
          .prepare(
            `INSERT INTO order_items (order_id, product_id, product_name, unit_price, quantity, subtotal, tax_amount, total, status, requires_kitchen, created_at, updated_at)
             VALUES (?, ?, ?, 5, 1, 5, 0, 5, ?, ?, ?, ?)`,
          )
          .run(id, product, product, status, requiresKitchen, now(), now()).lastInsertRowid,
      ),
    );
    return { id, items };
  };
  const { authHeader, userId: ownerId } = seedOwnerUser(db);
  db.prepare("UPDATE users SET name = 'Rosa Owner' WHERE id = ?").run(ownerId);
  const { userId: managerId } = seedManagerUser(db);
  const { baseUrl, server } = await startServer(
    createApp({ '/api/printers': printerRoutes, '/api/orders': orderRoutes }),
  );
  const call = async (method: string, url: string, body: unknown) => {
    const res = await api(baseUrl, url, { method, body, headers: authHeader });
    return { status: res.status, data: res.data };
  };
  let lastCancellation: { at: string; by: string } | null | undefined;
  const change = async (url: string, body: unknown = {}): Promise<number[]> => {
    const res = await call('PATCH', `/api/orders/${url}`, body);
    assert.equal(res.status, 200, JSON.stringify(res.data));
    lastCancellation = res.data.kot_cancellation;
    return res.data.kitchen_ticket_item_ids;
  };
  const print = (orderId: number, itemIds: number[]) =>
    call('POST', '/api/printers/print-kot', { orderId, cancellation: true, itemIds });
  const cancelOrder = { status: 'cancelled', override_pin: '1234', approver_id: managerId };

  try {
    // One item.
    let order = addOrder([['burger'], ['cola']]);
    const [burger, cola] = order.items;
    assert.deepEqual(await change(`${order.id}/items/${cola}/cancel`), [cola]);
    let res = await print(order.id, [burger, cola]);
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.deepEqual(kitchen.take(), [], 'a station with no cancelled item prints nothing');
    let [ticket, ...others] = bar.take();
    assert.equal(others.length, 0);
    assert.match(ticket, /CANCELLED/);
    assert.match(ticket, /cola/);
    assert.equal(lastCancellation?.by, 'Rosa Owner');
    assert.match(ticket, /Cancelled by: Rosa Owner/, 'the ticket names who cancelled');
    assert.doesNotMatch(ticket, /burger/, 'a live item the client names is not cancelled');
    assert.deepEqual(
      await change(`${order.id}/items/${cola}/cancel`),
      [],
      'a repeated request does not print twice',
    );

    // Restoring it: the kitchen was told to stop, so it needs an ordinary ticket.
    assert.deepEqual(await change(`${order.id}/items/${cola}/restore`), [cola]);
    assert.equal((await print(order.id, [cola])).status, 409, 'a restored item is live again');
    assert.deepEqual(bar.take(), []);

    // An item in preparation is voided, and that is still news to the kitchen.
    order = addOrder([['burger', 'preparing'], ['cola']]);
    assert.deepEqual(
      await change(`${order.id}/items/${order.items[0]}/cancel`, {
        override_pin: '1234',
        approver_id: managerId,
      }),
      [order.items[0]],
    );
    assert.equal((await print(order.id, [order.items[0]])).status, 200);
    [ticket] = kitchen.take();
    assert.match(ticket, /CANCELLED/);
    // The approving manager did not cancel it.
    assert.match(ticket, /Cancelled by: Rosa Owner/);
    assert.equal(ticket.match(/burger/g)?.length, 1, 'the void adjustment row does not print');

    // A whole order: only what the kitchen still has to make, each at its own station.
    order = addOrder([
      ['burger'],
      ['cola', 'preparing'],
      ['burger', 'ready'],
      ['burger', 'served'],
      ['cola', 'served', 0],
      ['cola', 'cancelled'],
    ]);
    const told = await change(`${order.id}/status`, cancelOrder);
    assert.deepEqual(told, order.items.slice(0, 2));
    assert.equal((await print(order.id, told)).status, 200, 'a cancelled order can print');
    assert.match(kitchen.take().join(), /CANCELLED[^]*Cancelled by: Rosa Owner[^]*burger/);
    assert.match(bar.take().join(), /CANCELLED[^]*cola/);

    // One station missed its ticket: another may have it, so the cancellation still goes out.
    order = addOrder([['burger'], ['cola']]);
    db.prepare(
      `INSERT INTO kot_print_failures (order_id, station_id, station_name, item_ids, not_sent, created_at)
       VALUES (?, 'bar', 'Bar', ?, 1, ?)`,
    ).run(order.id, JSON.stringify([order.items[1]]), now());
    assert.deepEqual(await change(`${order.id}/status`, cancelOrder), order.items);
    order = addOrder([['burger']], 'blocked');
    assert.deepEqual(await change(`${order.id}/status`, cancelOrder), [], 'not released');

    // A failed ticket is reported to the person who cancelled, and is never retried by itself.
    order = addOrder([['cola']]);
    const failing = await change(`${order.id}/status`, cancelOrder);
    await bar.stop();
    db.prepare('DELETE FROM kot_print_failures').run();
    res = await print(order.id, failing);
    assert.equal(res.status, 502);
    assert.equal(db.prepare('SELECT COUNT(*) AS c FROM kot_print_failures').get().c, 0);

    for (const itemIds of [undefined, [], ['1']]) {
      res = await call('POST', '/api/printers/print-kot', {
        orderId: order.id,
        cancellation: true,
        itemIds,
      });
      assert.equal(res.status, 400);
    }

    // Stores that do not print tickets automatically get no cancellation tickets either.
    for (const [key, value] of [
      ['auto_print_kot', 'false'],
      ['kot_printing_enabled', 'false'],
    ]) {
      set('auto_print_kot', 'true');
      set(key, value);
      order = addOrder([['burger']]);
      assert.deepEqual(await change(`${order.id}/status`, cancelOrder), [], key);
    }
  } finally {
    server.close();
    await kitchen.stop();
    closeDatabase();
  }
}

async function main() {
  checkRenderers();
  await checkApi();
  console.log('kot-cancellation checks passed');
}

main().then(
  () => process.exit(0),
  (error) => {
    console.error(error);
    process.exit(1);
  },
);
