// Kitchen tickets that do not print: what is remembered, what FloCafe prints again by itself, and
// what it leaves to staff because the kitchen could otherwise cook an order twice.
import assert from 'node:assert/strict';
import net, { type AddressInfo } from 'node:net';
import path from 'node:path';

const Module = require('module');
const fs = require('fs');
const os = require('os');
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-kot-failures-'));
const originalLoad = Module._load;
Module._load = function (request: string, ...rest: unknown[]) {
  if (request === 'electron') {
    return { app: { isPackaged: true, getPath: () => testDir, getVersion: () => 'test' } };
  }
  return originalLoad.call(this, request, ...rest);
};
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-kot-failures';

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
const { MIGRATIONS, getDatabase, initDatabase } = require('../main/db');
const { printerRoutes, autoPrintReleasedOrderKot } = require('../main/routes/printers');
const { kitchenTicketRoutes } = require('../main/routes/kitchen-tickets');
const { retryMissedTickets } = require('../main/services/kot-retry');
const { selectKotSourceItems } = require('../main/printers/kot-source-items');
const { withWindowsQueueBypass } = require('../main/printers/windows-queue-bypass');

const ONLINE = 0x12;
const OFFLINE = 0x1a;
const PAPER_OUT = 0x72;
type Mode = 'ok' | 'cut' | 'paper_out' | 'blip';

/** A network printer on a real socket. `cut` drops the connection once the job starts. */
class FakePrinter {
  mode: Mode = 'ok';
  tickets: string[] = [];
  port = 0;
  private server: net.Server | null = null;
  private answers = 0;

  async start(): Promise<void> {
    this.answers = 0;
    this.server = net.createServer((socket) => {
      let job = '';
      socket.on('error', () => {});
      socket.on('data', (chunk) => {
        const text = chunk.toString('latin1');
        const query = /\x10\x04([\x01-\x04])$/.exec(text);
        job += query ? text.slice(0, query.index) : text;
        if (this.mode === 'cut') return void socket.resetAndDestroy();
        if (query) socket.write(Buffer.from([this.status(query[1].charCodeAt(0))]));
      });
      socket.on('close', () => {
        if (job && this.mode !== 'cut') this.tickets.push(job);
      });
    });
    await new Promise<void>((resolve) =>
      this.server!.listen(this.port, '127.0.0.1', () => resolve()),
    );
    this.port = (this.server.address() as AddressInfo).port;
  }

  async stop(): Promise<void> {
    await new Promise((resolve) => this.server?.close(resolve) ?? resolve(undefined));
    this.server = null;
  }

  private status(query: number): number {
    this.answers += 1;
    if (this.mode === 'blip') return query === 1 && this.answers === 1 ? OFFLINE : ONLINE;
    if (this.mode !== 'paper_out') return ONLINE;
    return query === 1 ? OFFLINE : query === 4 ? PAPER_OUT : ONLINE;
  }

  take(): string[] {
    return this.tickets.splice(0);
  }
}

function checkMigration() {
  const all = MIGRATIONS.slice();
  const migration = all.find((entry: any) => entry.version === 167);
  assert.ok(migration, 'migration 167 is registered');
  MIGRATIONS.length = 0;
  MIGRATIONS.push(...all.filter((entry: any) => entry.version <= 166));
  initDatabase();
  const db = getDatabase();
  const table = () =>
    db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'kot_print_failures'").get();
  assert.equal(table(), undefined, 'no missed tickets before v167');
  db.prepare("INSERT INTO orders (order_number, status) VALUES ('OLD-1', 'pending')").run();
  migration.up();
  migration.up();
  assert.ok(table());
  assert.equal(db.prepare('SELECT COUNT(*) AS c FROM orders').get().c, 1, 'orders are kept');
  MIGRATIONS.length = 0;
  MIGRATIONS.push(...all);
  closeDatabase();
  fs.rmSync(testDir, { recursive: true, force: true });
  fs.mkdirSync(testDir, { recursive: true });
}

function checkCancelledItems() {
  const stored = [
    { id: 1, status: 'pending' },
    { id: 2, status: 'cancelled' },
    { id: 3, status: 'voided' },
  ];
  const ids = (requested: unknown) =>
    selectKotSourceItems(requested, stored).map((item: any) => item.id);
  assert.deepEqual(ids(undefined), [1], 'a print without a list leaves out cancelled items');
  assert.deepEqual(
    ids(stored.map(({ id }) => ({ id, status: 'pending' }))),
    [1],
    'a stale screen cannot print an item cancelled since',
  );
}

async function checkWindowsFallback() {
  const refusal = { ok: false, detail: 'printer is offline' };
  const port = 'FLO_PRINTER_PORT={"HostAddress":"192.0.2.9","PortNumber":9100,"Protocol":1}';
  const run = (direct: unknown, stdout = port) =>
    withWindowsQueueBypass(refusal, stdout, Buffer.from('x'), {
      printViaNetwork: async () => direct,
    });
  assert.equal((await run(null, '')).notSent, true, 'a refused queue printed nothing');
  assert.equal((await run({ ok: false, notSent: true })).notSent, true);
  assert.equal(
    (await run({ ok: false })).notSent,
    false,
    'a direct attempt that began sending is not safe to repeat',
  );
}

async function checkMissedTickets() {
  const db = initTestDb();
  seedCategory(db, 'food', 'Food');
  seedCategory(db, 'drinks', 'Drinks');
  seedProduct(db, 'burger', 'food', 'Burger', 9);
  seedProduct(db, 'cola', 'drinks', 'Cola', 2);
  const kitchen = new FakePrinter();
  const bar = new FakePrinter();
  await kitchen.start();
  await bar.start();
  const addPrinter = db.prepare(
    "INSERT INTO printers (id, name, connection_type, ip_address, port, is_default) VALUES (?, ?, 'network', '127.0.0.1', ?, ?)",
  );
  addPrinter.run('p1', 'Kitchen printer', kitchen.port, 1);
  addPrinter.run('p2', 'Bar printer', bar.port, 0);
  db.prepare(
    `INSERT INTO kitchen_stations (id, name, printer_id, routing_mode, category_ids, is_active)
     VALUES ('bar', 'Bar', 'p2', 'selected', '["drinks"]', 1)`,
  ).run();
  let number = 0;
  const addOrder = (...products: string[]): { id: number; items: number[] } => {
    const id = Number(
      db
        .prepare(
          `INSERT INTO orders (order_number, type, status, subtotal, total, created_at, updated_at)
           VALUES (?, 'takeaway', 'pending', 5, 5, ?, ?)`,
        )
        .run(`MT-${(number += 1)}`, now(), now()).lastInsertRowid,
    );
    const items = products.map((product) =>
      Number(
        db
          .prepare(
            `INSERT INTO order_items (order_id, product_id, product_name, unit_price, quantity, subtotal, tax_amount, total, status, requires_kitchen, created_at, updated_at)
             VALUES (?, ?, ?, 5, 1, 5, 0, 5, 'pending', 1, ?, ?)`,
          )
          .run(id, product, product, now(), now()).lastInsertRowid,
      ),
    );
    return { id, items };
  };
  const { authHeader } = seedOwnerUser(db);
  const { baseUrl, server } = await startServer(
    createApp({ '/api/printers': printerRoutes, '/api/kitchen-tickets': kitchenTicketRoutes }),
  );
  const post = (url: string, body: unknown = {}) =>
    api(baseUrl, url, { method: 'POST', body, headers: authHeader });
  const print = (orderId: number, body = {}) =>
    post('/api/printers/print-kot', { orderId, ...body });
  const missed = async () =>
    (await api(baseUrl, '/api/kitchen-tickets/unprinted', { headers: authHeader })).data.tickets;
  const clear = () => db.prepare('DELETE FROM kot_print_failures').run();

  try {
    // One station is unreachable: only its items are missed, and they print once it is back.
    let order = addOrder('burger', 'cola');
    await bar.stop();
    let res = await print(order.id);
    assert.equal(res.status, 502, JSON.stringify(res.data));
    assert.equal(kitchen.take().length, 1, 'the other station still printed');
    let [ticket, ...rest] = await missed();
    assert.equal(rest.length, 0);
    assert.equal(ticket.station_name, 'Bar');
    assert.deepEqual(ticket.item_ids, [order.items[1]]);
    assert.equal(ticket.retrying, true);
    await retryMissedTickets(db);
    const [again] = await missed();
    assert.equal(again.retrying, true, 'a failed retry keeps trying');
    assert.equal(again.created_at, ticket.created_at, 'a retry does not extend the retry window');
    await bar.start();
    await retryMissedTickets(db);
    let sent = bar.take();
    assert.equal(sent.length, 1, 'the ticket prints by itself when the printer is back');
    assert.match(sent[0], /cola/i);
    assert.doesNotMatch(sent[0], /REPRINT|burger/i, 'nothing printed before, so it is no reprint');
    assert.equal(kitchen.take().length, 0, 'the station that printed is left alone');
    assert.deepEqual(await missed(), []);
    await retryMissedTickets(db);
    assert.equal(bar.take().length, 0, 'it prints once');

    // The connection drops mid-ticket: some of it may be on paper, so only staff print it again.
    order = addOrder('cola');
    bar.mode = 'cut';
    assert.equal((await print(order.id)).status, 502);
    [ticket] = await missed();
    assert.equal(ticket.may_have_printed, true);
    assert.equal(ticket.retrying, false);
    bar.mode = 'ok';
    await retryMissedTickets(db);
    assert.equal(bar.take().length, 0, 'a ticket that may have printed is never retried');
    await bar.stop();
    assert.equal((await print(order.id)).status, 502);
    [ticket] = await missed();
    assert.equal(ticket.may_have_printed, true, 'a later clean failure does not make it safe');
    await bar.start();
    res = await post(`/api/kitchen-tickets/unprinted/${ticket.id}/print`);
    assert.equal(res.status, 200, JSON.stringify(res.data));
    assert.deepEqual(res.data.tickets, []);
    sent = bar.take();
    assert.equal(sent.length, 1);
    assert.match(sent[0], /REPRINT/, 'staff printing it again mark it as a reprint');

    // The printer takes the bytes but has no paper.
    order = addOrder('cola');
    bar.mode = 'paper_out';
    res = await print(order.id);
    assert.equal(res.status, 502, 'accepted bytes are not a printed ticket');
    assert.equal(res.data.failure_class, 'needs_attention');
    assert.equal((await missed())[0].may_have_printed, true);
    res = await print(order.id, { reprint: true, itemIds: order.items });
    assert.equal(res.status, 502);
    assert.equal((await missed()).length, 1, 'a failed staff reprint adds no second warning');
    bar.mode = 'ok';
    bar.take();
    assert.equal((await print(order.id, { reprint: true, itemIds: order.items })).status, 200);
    assert.deepEqual(await missed(), [], 'a reprint from Orders settles the warning');
    bar.take();
    await bar.stop();
    bar.mode = 'blip';
    await bar.start();
    order = addOrder('cola');
    assert.equal((await print(order.id)).status, 200, 'a momentary offline answer is no failure');
    bar.mode = 'ok';
    bar.take();

    // Staff reprinting takes a ticket out of automatic retry even when their print fails.
    order = addOrder('cola');
    await bar.stop();
    await print(order.id);
    assert.equal((await missed())[0].retrying, true);
    await print(order.id, { reprint: true, itemIds: order.items });
    assert.equal((await missed())[0].retrying, false);
    clear();

    // Tickets that no longer matter disappear, and are not printed.
    order = addOrder('cola');
    await print(order.id);
    db.prepare("UPDATE order_items SET status = 'ready' WHERE id = ?").run(order.items[0]);
    assert.deepEqual(await missed(), [], 'the kitchen already made it');
    db.prepare("UPDATE order_items SET status = 'pending' WHERE id = ?").run(order.items[0]);
    db.prepare("UPDATE orders SET status = 'cancelled' WHERE id = ?").run(order.id);
    assert.deepEqual(await missed(), [], 'the order was cancelled');
    clear();

    order = addOrder('cola');
    await print(order.id);
    db.prepare('UPDATE kot_print_failures SET created_at = ?').run(
      new Date(Date.now() - 11 * 60_000).toISOString().replace('T', ' ').slice(0, 19),
    );
    [ticket] = await missed();
    assert.equal(ticket.retrying, false, 'after ten minutes only staff print it');
    await bar.start();
    await retryMissedTickets(db);
    assert.equal(bar.take().length, 0);
    res = await post(`/api/kitchen-tickets/unprinted/${ticket.id}/dismiss`);
    assert.deepEqual(res.data.tickets, []);

    // Online and scheduled orders have no till to show an error, so the record is the only trace.
    db.prepare(
      "INSERT OR REPLACE INTO settings (key, value) VALUES ('auto_print_kot', 'true')",
    ).run();
    order = addOrder('cola');
    await bar.stop();
    assert.equal(await autoPrintReleasedOrderKot(db, order.id), false);
    assert.equal((await missed()).length, 1);
    await bar.start();
    await retryMissedTickets(db);
    assert.equal(bar.take().length, 1);

    assert.equal((await api(baseUrl, '/api/kitchen-tickets/unprinted')).status, 401);
    db.prepare(
      "INSERT OR REPLACE INTO settings (key, value) VALUES ('kot_printing_enabled', 'false')",
    ).run();
    res = await api(baseUrl, '/api/kitchen-tickets/unprinted', { headers: authHeader });
    assert.equal(res.data.code, 'KOT_PRINTING_DISABLED');
  } finally {
    server.close();
    await kitchen.stop();
    if (bar) await bar.stop();
    closeDatabase();
  }
}

async function main() {
  checkMigration();
  checkCancelledItems();
  await checkWindowsFallback();
  await checkMissedTickets();
  console.log('kot-failures checks passed');
}

main().then(
  () => process.exit(0),
  (error) => {
    console.error(error);
    process.exit(1);
  },
);
