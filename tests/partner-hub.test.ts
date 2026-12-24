/**
 * Partner hub: registry and country filter, encrypted credentials, capability limits, inbound
 * orders through the channel-order inbox with a needs-mapping hold, status push-back, and
 * delivery dispatch with idempotent events.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/partner-hub.test.ts
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-partners-'));
const scramble = (b: Buffer) =>
  Buffer.from(b.toString('utf8').split('').reverse().join('') + '~enc');
const unscramble = (b: Buffer) =>
  Buffer.from(b.toString('utf8').slice(0, -4).split('').reverse().join(''));
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron')
    return {
      app: { isPackaged: true, getPath: () => testDir, getVersion: () => 'test' },
      safeStorage: {
        isEncryptionAvailable: () => true,
        encryptString: (s: string) => scramble(Buffer.from(s)),
        decryptString: (b: Buffer) => unscramble(b).toString(),
      },
    };
  return originalLoad.apply(this, arguments as any);
};
process.env.JWT_SECRET = 'test-secret-partners';

const { initDatabase, getDatabase, closeDatabase, now, upsertSettings } = require('../main/db');
const { seedOwnerUser, assertOrThrow, assertEqualOrThrow } = require('./helpers/test-setup');
const hub = require('../main/services/partners/connections');
const inbound = require('../main/services/partners/inbound');
const dispatch = require('../main/services/partners/dispatch');
const mock = require('../main/services/partners/mock-adapter');
const { startPartnerStatusPush } = require('../main/services/partners/status-push');
const { dispatchPendingEvents } = require('../main/services/domain-events');
const channel = require('../main/services/channel-orders');
const { processPartnerWebhook } = require('../main/services/partners/webhooks');
const availability = require('../main/services/partners/availability');
const { isKnownWebhookProvider } = require('../gateway/src/webhooks');
const { partnersForCountry } = require('../shared/partners');

async function refuses(fn: () => unknown, status: number, label: string) {
  try {
    await fn();
  } catch (e: any) {
    assertEqualOrThrow(e.statusCode, status, label);
    return;
  }
  throw new Error(`${label}: expected an error`);
}

async function main() {
  initDatabase();
  const db = getDatabase();
  const owner = seedOwnerUser(db);
  const ts = now();
  for (const [k, v] of [
    ['country', 'NG'],
    ['currency', 'NGN'],
    ['timezone', 'Africa/Lagos'],
  ]) {
    db.prepare(
      'INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
    ).run(k, v, ts);
  }
  db.prepare(`INSERT INTO categories (id, name, sort_order) VALUES ('c1', 'Drinks', 1)`).run();
  for (const [id, name] of [
    ['latte', 'Latte'],
    ['croissant', 'Croissant'],
    ['special', 'Special'],
  ]) {
    db.prepare(
      `INSERT INTO products (id, category_id, name, price, is_active, sort_order) VALUES (?, 'c1', ?, 4, 1, 1)`,
    ).run(id, name);
  }
  assertOrThrow(
    !!db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'delivery_jobs'").get(),
    'migration 145 tables exist on a fresh database',
  );

  // Registry
  const ng = partnersForCountry('NG').map((p: any) => p.id);
  assertOrThrow(
    ng.includes('chowdeck') && ng.includes('mock') && !ng.includes('zomato'),
    'country filter',
  );
  await refuses(
    () => hub.connectPartner(db, 'chowdeck', { credentials: {} }),
    409,
    'unverified partners need approved access',
  );
  await refuses(() => hub.connectPartner(db, 'nope', {}), 404, 'unknown partner');

  // Credentials stay out of the database and the disk file is not plaintext
  await refuses(
    () => hub.connectPartner(db, 'mock', { credentials: { store_id: 's1' } }),
    400,
    'a missing secret is refused',
  );
  const conn = await hub.connectPartner(db, 'mock', {
    credentials: { store_id: 'store-9', api_key: 'SECRET-KEY-1234' },
    store_ref: 'store-9',
  });
  assertEqualOrThrow(conn.status, 'connected', 'connected');
  const dump = JSON.stringify(db.prepare('SELECT * FROM partner_connections').all());
  assertOrThrow(!dump.includes('SECRET-KEY'), 'no secret in the database');
  const file = fs.readFileSync(path.join(testDir, 'partner-credentials.enc'), 'utf8');
  assertOrThrow(!file.includes('SECRET-KEY-1234'), 'credential file is encrypted');
  const listed = hub.listPartners(db, 'NG').find((p: any) => p.id === 'mock');
  assertEqualOrThrow(listed.credentials.api_key, '••••1234', 'secrets are masked for the form');

  // Capabilities never exceed the definition
  await refuses(
    async () => {
      await hub.connectPartner(db, 'custom_api', {
        credentials: {
          webhook_url: 'https://erp.example.com/hook',
          webhook_secret: 'a-long-enough-secret',
        },
      });
      hub.setPartnerCapabilities(db, 'custom_api', { menuSync: true });
    },
    400,
    'a capability the partner lacks is refused',
  );
  await refuses(
    () => inbound.ingestPartnerOrder('mock', mock.nextMockOrder()),
    409,
    'nothing is accepted before capabilities are on',
  );
  hub.setPartnerCapabilities(db, 'mock', {
    inboundOrders: true,
    orderStatusPush: true,
    outboundDispatch: true,
    quote: true,
  });
  startPartnerStatusPush();

  // Inbound: an unmapped item is held, not dropped or guessed
  const held = await inbound.ingestPartnerOrder('mock', mock.nextMockOrder(true));
  assertEqualOrThrow(held.state, 'needs_mapping', 'held for mapping');
  assertEqualOrThrow(held.unmapped.length, 2, 'both unmapped items are listed');
  assertEqualOrThrow(
    db.prepare('SELECT COUNT(*) c FROM channel_orders').get().c,
    0,
    'nothing reached the inbox',
  );
  assertEqualOrThrow(inbound.listPendingMappings(db).length, 1, 'one held order');
  await refuses(
    () =>
      inbound.resolvePendingOrder(held.pending_id, [
        { kind: 'item', external_id: 'mock-latte', product_id: 'missing' },
      ]),
    400,
    'a mapping to a missing product is refused',
  );
  const released = await inbound.resolvePendingOrder(held.pending_id, [
    { kind: 'item', external_id: 'mock-latte', product_id: 'latte' },
    { kind: 'item', external_id: 'mock-unmapped', product_id: 'special' },
  ]);
  assertEqualOrThrow(released.state, 'received', 'released into the inbox');
  const row = db
    .prepare('SELECT * FROM channel_orders WHERE id = ?')
    .get(released.channel_order_id);
  assertEqualOrThrow(row.source, 'partner:mock', 'partner source');
  assertOrThrow(String(row.note).includes('Pickup code'), 'pickup code reaches staff');
  assertEqualOrThrow(inbound.listPendingMappings(db).length, 0, 'nothing left to fix');

  // Held orders follow the inbox rule: name and phone are erased after 14 days, the order stays
  const sent = {
    order_type: 'delivery' as const,
    customer: { name: 'Held Customer', phone: '+2348000000000' },
    note: 'Ring twice',
    payment: 'cod' as const,
    fulfilled_by: 'platform' as const,
    pickup_code: '77',
    items: [{ external_id: 'never-mapped', name: 'Mystery', quantity: 1 }],
  };
  const hold = async (externalId: string, days: number, releasedDays?: number) => {
    const result = await inbound.ingestPartnerOrder('mock', {
      ...sent,
      external_order_id: externalId,
    });
    const ago = (n: number) => `-${n} days`;
    db.prepare(
      "UPDATE partner_pending_orders SET created_at = datetime('now', ?) WHERE id = ?",
    ).run(ago(days), result.pending_id);
    if (releasedDays !== undefined) {
      db.prepare(
        "UPDATE partner_pending_orders SET status = 'released', released_at = datetime('now', ?) WHERE id = ?",
      ).run(ago(releasedDays), result.pending_id);
    }
    return result.pending_id;
  };
  const payloadOf = (id: string) =>
    JSON.parse(
      db.prepare('SELECT payload_json FROM partner_pending_orders WHERE id = ?').get(id)
        .payload_json,
    );
  const old = await hold('OLD-1', 15);
  const recent = await hold('NEW-1', 13);
  const releasedOld = await hold('REL-1', 30, 15);
  const releasedRecent = await hold('REL-2', 30, 13);
  // A broken row must not stop the sweep
  const broken = await hold('BAD-1', 15);
  db.prepare(
    "UPDATE partner_pending_orders SET payload_json = '{', status = 'discarded' WHERE id = ?",
  ).run(broken);
  channel.sweepChannelOrders();
  const { customer: _erased, ...kept } = { ...sent, external_order_id: 'OLD-1' };
  assertEqualOrThrow(
    JSON.stringify(payloadOf(old)),
    JSON.stringify(kept),
    'only the customer is erased from an old held order',
  );
  assertOrThrow(!payloadOf(releasedOld).customer, 'erased 14 days after release');
  assertEqualOrThrow(payloadOf(recent).customer.name, 'Held Customer', 'kept for 14 days');
  assertEqualOrThrow(
    payloadOf(releasedRecent).customer.phone,
    '+2348000000000',
    'kept for 14 days after release',
  );

  // The mapping is remembered, and a repeat is a duplicate
  const next = mock.nextMockOrder(true);
  const again = await inbound.ingestPartnerOrder('mock', next);
  assertEqualOrThrow(again.state, 'received', 'remembered mappings need no fix-up');
  const dup = await inbound.ingestPartnerOrder('mock', next);
  assertEqualOrThrow(dup.duplicate, true, 'a resent order is a duplicate');

  // Accepting pushes the status back
  await channel.acceptChannelOrder(released.channel_order_id, { userId: owner.userId });
  dispatchPendingEvents(db);
  await new Promise((r) => setTimeout(r, 50));
  assertOrThrow(
    mock.mockPushedStatuses().some((p: any) => p.status === 'accepted'),
    'accepted status pushed to the partner',
  );
  const platform = db.prepare('SELECT online_platform FROM orders ORDER BY id DESC LIMIT 1').get();
  assertEqualOrThrow(platform.online_platform, 'mock', 'platform pricing key is the partner');

  // Partner facts are kept and copied onto the order
  const meta = inbound.partnerOrderMetaFor(
    db,
    Number(
      db.prepare('SELECT order_id FROM channel_orders WHERE id = ?').get(released.channel_order_id)
        .order_id,
    ),
  );
  assertEqualOrThrow(meta.fulfilled_by, 'platform', 'partner says who delivers');
  assertOrThrow(String(meta.pickup_code).length > 0, 'pickup code kept');
  assertEqualOrThrow(
    db.prepare('SELECT fulfilled_by FROM orders ORDER BY id DESC LIMIT 1').get().fulfilled_by,
    'platform',
    'fulfilled_by written on acceptance',
  );

  // Signed webhooks relayed by the gateway
  assertOrThrow(isKnownWebhookProvider('partner-mock'), 'gateway accepts the partner webhook path');
  assertOrThrow(
    !isKnownWebhookProvider('partner-zomato'),
    'unlisted partners are refused by the gateway',
  );
  const body = Buffer.from(JSON.stringify({ type: 'order', order: mock.nextMockOrder(true) }));
  await refuses(
    () =>
      processPartnerWebhook({
        providerId: 'partner-mock',
        rawBody: body,
        headers: { 'x-mock-signature': 'x' },
      }),
    401,
    'bad signature refused',
  );
  const signed = { 'x-mock-signature': mock.mockSign(body, 'SECRET-KEY-1234') };
  const hooked = await processPartnerWebhook({
    providerId: 'partner-mock',
    rawBody: body,
    headers: signed,
  });
  assertEqualOrThrow(hooked.orders, 1, 'signed webhook creates an order');
  const replay = await processPartnerWebhook({
    providerId: 'partner-mock',
    rawBody: body,
    headers: signed,
  });
  assertEqualOrThrow(replay.accepted, true, 'replay is harmless');
  assertEqualOrThrow(
    db.prepare("SELECT COUNT(*) c FROM channel_orders WHERE source = 'partner:mock'").get().c,
    3,
    'replay did not create a second order',
  );
  await refuses(
    () => processPartnerWebhook({ providerId: 'payment-x', rawBody: body, headers: signed }),
    404,
    'not a partner path',
  );

  // Availability push
  const mapped = db
    .prepare(
      "SELECT product_id FROM partner_menu_mappings WHERE provider = 'mock' AND kind = 'item' LIMIT 1",
    )
    .get();
  const sync = await availability.pushProductAvailability(db, mapped.product_id, false);
  assertEqualOrThrow(sync.length, 0, 'no push without the availability capability');
  hub.setPartnerCapabilities(db, 'mock', {
    inboundOrders: true,
    orderStatusPush: true,
    outboundDispatch: true,
    quote: true,
    availabilitySync: true,
  });
  const pushed = await availability.pushProductAvailability(db, mapped.product_id, false);
  assertEqualOrThrow(pushed[0].ok, true, 'availability pushed once enabled');
  assertEqualOrThrow(
    mock.mockStockPushes().at(-1).in_stock,
    false,
    'out of stock reached the partner',
  );

  // Dispatch
  const orderId = Number(
    db
      .prepare(
        `INSERT INTO orders (order_number, user_id, type, status, subtotal, tax_amount, total, delivery_address, created_at, updated_at)
         VALUES ('D-1', ?, 'delivery', 'preparing', 10, 0, 10, '12 Marina Road', ?, ?)`,
      )
      .run(owner.userId, ts, ts).lastInsertRowid,
  );
  const quotes = await dispatch.quoteDelivery(db, orderId);
  assertEqualOrThrow(quotes.length, 1, 'one quote from the connected logistics partner');
  const job = await dispatch.dispatchDelivery(db, orderId, 'mock', { customer_fee_minor: 200 });
  assertEqualOrThrow(job.status, 'assigned', 'rider assigned');
  assertEqualOrThrow(job.rider_name, 'Mock Rider', 'rider details stored');
  assertEqualOrThrow(job.customer_fee_minor, 200, 'customer fee is integer minor units');
  assertEqualOrThrow(job.partner_fee_minor, quotes[0].fee_minor, 'partner fee from the quote');
  await refuses(
    () => dispatch.dispatchDelivery(db, orderId, 'mock'),
    409,
    'no second active rider',
  );

  const event = { event_id: 'evt-1', external_id: job.external_id, status: 'picked_up' as const };
  assertEqualOrThrow(
    dispatch.applyJobUpdate(db, 'mock', job.id, event).applied,
    true,
    'picked up applied',
  );
  assertEqualOrThrow(
    dispatch.applyJobUpdate(db, 'mock', job.id, event).applied,
    false,
    'a replayed event is ignored',
  );
  assertEqualOrThrow(
    dispatch.applyJobUpdate(db, 'mock', job.id, { ...event, event_id: 'evt-0', status: 'assigned' })
      .applied,
    false,
    'a stale event cannot move the job back',
  );
  const done = dispatch.applyJobUpdate(db, 'mock', job.id, {
    ...event,
    event_id: 'evt-2',
    status: 'delivered',
  });
  assertEqualOrThrow(done.job.status, 'delivered', 'delivered');
  assertOrThrow(!!done.job.delivered_at, 'delivery time stamped');
  await refuses(
    () => dispatch.cancelDelivery(db, job.id),
    409,
    'a finished delivery cannot be cancelled',
  );
  const takeaway = Number(
    db
      .prepare(
        `INSERT INTO orders (order_number, user_id, type, status, subtotal, tax_amount, total, created_at, updated_at)
         VALUES ('T-1', ?, 'takeaway', 'preparing', 5, 0, 5, ?, ?)`,
      )
      .run(owner.userId, ts, ts).lastInsertRowid,
  );
  await refuses(
    () => dispatch.quoteDelivery(db, takeaway),
    409,
    'only delivery orders are dispatched',
  );

  // Automatic acceptance prints and notifies before the intake returns, so the facts must be kept first
  const tickets: Buffer[] = [];
  const printer = net.createServer((socket: any) =>
    socket.on('data', (d: Buffer) => tickets.push(d)),
  );
  await new Promise<void>((r) => printer.listen(0, '127.0.0.1', r));
  db.prepare(
    "INSERT INTO printers (id, name, connection_type, ip_address, port, is_default, paper_width) VALUES ('kot', 'Kitchen', 'network', '127.0.0.1', ?, 1, '80mm')",
  ).run(printer.address().port);
  upsertSettings({
    auto_print_kot: 'true',
    channel_acceptance_mode: 'auto',
    channel_auto_accept_types: '["delivery"]',
  });
  // The payment is fixed because it changes where the partner line wraps
  const sentAuto = { ...mock.nextMockOrder(true), payment: 'prepaid' };
  const auto = await inbound.ingestPartnerOrder('mock', sentAuto);
  dispatchPendingEvents(db);
  await new Promise((r) => setTimeout(r, 100));
  const autoOrder = db
    .prepare(
      'SELECT o.fulfilled_by FROM orders o JOIN channel_orders c ON c.order_id = o.id WHERE c.id = ?',
    )
    .get(auto.channel_order_id);
  assertEqualOrThrow(autoOrder.fulfilled_by, 'platform', 'auto accept keeps who delivers');
  // The words from the partner line only, since a narrow ticket wraps it
  assertOrThrow(
    Buffer.concat(tickets).toString('latin1').includes('partner rider'),
    'the auto printed kitchen ticket says who delivers',
  );
  printer.close();

  const factsOf = () =>
    db
      .prepare(
        'SELECT fulfilled_by, pickup_code, payment FROM partner_order_meta WHERE channel_order_id = ?',
      )
      .get(auto.channel_order_id);
  assertEqualOrThrow(factsOf()?.pickup_code, sentAuto.pickup_code, 'the pickup code is stored');
  // An order left without its facts gets them when the partner resends it
  db.prepare('DELETE FROM partner_order_meta WHERE channel_order_id = ?').run(
    auto.channel_order_id,
  );
  const resent = await inbound.ingestPartnerOrder('mock', sentAuto);
  assertEqualOrThrow(resent.duplicate, true, 'the resent order is a duplicate');
  assertEqualOrThrow(factsOf()?.pickup_code, sentAuto.pickup_code, 'missing facts are restored');

  hub.disconnectPartner(db, 'mock');
  assertEqualOrThrow(
    hub.getConnection(db, 'mock').enabled,
    false,
    'disconnect turns everything off',
  );
  assertEqualOrThrow(
    hub.listPartners(db, 'NG').find((p: any) => p.id === 'mock').credentials.api_key,
    undefined,
    'credentials cleared',
  );

  closeDatabase();
  console.log('partner hub checks passed');
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
