/**
 * Partner add-on matching (held until matched, remembered, priced by the catalogue) and delivery
 * dispatch settings: customer fee, fallback partner and automatic rider requests.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/partner-addons-dispatch.test.ts
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-partner-addons-'));
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron')
    return {
      app: { isPackaged: true, getPath: () => testDir, getVersion: () => 'test' },
      safeStorage: {
        isEncryptionAvailable: () => true,
        encryptString: (s: string) => Buffer.from(Buffer.from(s).toString('base64')),
        decryptString: (b: Buffer) => Buffer.from(b.toString(), 'base64').toString(),
      },
    };
  return originalLoad.apply(this, arguments as any);
};
process.env.JWT_SECRET = 'test-secret-partner-addons';

const { initDatabase, getDatabase, closeDatabase, now } = require('../main/db');
const { seedOwnerUser, assertOrThrow, assertEqualOrThrow } = require('./helpers/test-setup');
const hub = require('../main/services/partners/connections');
const inbound = require('../main/services/partners/inbound');
const dispatch = require('../main/services/partners/dispatch');
const settings = require('../main/services/partners/dispatch-settings');
const auto = require('../main/services/partners/auto-dispatch');
const mock = require('../main/services/partners/mock-adapter');
const queue = require('../main/services/partners/push-queue');
const { PartnerError } = require('../main/services/partners/credentials');
const channel = require('../main/services/channel-orders');
const { dispatchPendingEvents, emitDomainEvent } = require('../main/services/domain-events');

async function refuses(fn: () => unknown, status: number, label: string) {
  try {
    await fn();
  } catch (e: any) {
    assertEqualOrThrow(e.statusCode, status, label);
    return;
  }
  throw new Error(`${label}: expected an error`);
}

const partnerOrder = (id: string, itemId: string, name: string) => ({
  external_order_id: id,
  order_type: 'delivery' as const,
  payment: 'prepaid' as const,
  fulfilled_by: 'own' as const,
  items: [
    {
      external_id: itemId,
      name,
      quantity: 1,
      modifiers: [{ external_id: 'ext-shot', name: 'Extra shot' }],
    },
  ],
});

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
  for (const id of ['latte', 'tea']) {
    db.prepare(
      `INSERT INTO products (id, category_id, name, price, is_active, sort_order) VALUES (?, 'c1', ?, 4, 1, 1)`,
    ).run(id, id);
  }
  for (const [group, addon, name, price, product] of [
    ['g-coffee', 'shot', 'Shot', 1.5, 'latte'],
    ['g-tea', 'lemon', 'Lemon', 0.5, 'tea'],
  ]) {
    db.prepare('INSERT INTO addon_groups (id, name, is_active) VALUES (?, ?, 1)').run(group, group);
    db.prepare(
      'INSERT INTO addons (id, addon_group_id, name, price, is_active) VALUES (?, ?, ?, ?, 1)',
    ).run(addon, group, name, price);
    db.prepare('INSERT INTO addon_group_product (product_id, addon_group_id) VALUES (?, ?)').run(
      product,
      group,
    );
  }
  await hub.connectPartner(db, 'mock', { credentials: { store_id: 's', api_key: 'key-12345' } });
  hub.setPartnerCapabilities(db, 'mock', {
    inboundOrders: true,
    outboundDispatch: true,
    quote: true,
  });

  // Add-on matching
  const held = await inbound.ingestPartnerOrder(
    'mock',
    partnerOrder('A-1', 'ext-latte', 'Latte'),
    db,
  );
  assertEqualOrThrow(held.state, 'needs_mapping', 'held');
  const item = { kind: 'item', external_id: 'ext-latte', product_id: 'latte' };
  const modifier = (addon_id: string) => ({ kind: 'modifier', external_id: 'ext-shot', addon_id });
  await refuses(
    () => inbound.resolvePendingOrder(held.pending_id, [item, modifier('lemon')]),
    409,
    'an add-on the product does not offer is refused',
  );
  assertEqualOrThrow(
    db.prepare('SELECT COUNT(*) c FROM partner_menu_mappings').get().c,
    0,
    'a refused match is not remembered',
  );
  await inbound.resolvePendingOrder(held.pending_id, [item]);
  const waiting = inbound.listPendingMappings(db)[0].unmapped;
  assertEqualOrThrow(waiting.length, 1, 'only the add-on is still asked for');
  assertEqualOrThrow(waiting[0].kind, 'modifier', 'the add-on');
  assertEqualOrThrow(waiting[0].items[0].product_id, 'latte', 'with the product carrying it');
  const released = await inbound.resolvePendingOrder(held.pending_id, [modifier('shot')]);
  assertEqualOrThrow(released.state, 'received', 'released once the add-on is matched');
  await channel.acceptChannelOrder(released.channel_order_id, { userId: owner.userId });
  const addon = db.prepare('SELECT addon_id, price FROM order_item_addons').get();
  assertEqualOrThrow(addon?.addon_id, 'shot', 'add-on on the order');
  assertEqualOrThrow(Number(addon.price), 1.5, 'priced from the catalogue');

  const again = await inbound.ingestPartnerOrder(
    'mock',
    partnerOrder('A-2', 'ext-latte', 'Latte'),
    db,
  );
  assertEqualOrThrow(again.state, 'received', 'the add-on match is remembered');
  inbound.listPendingMappings(db);
  db.prepare(
    `INSERT INTO partner_menu_mappings (id, provider, kind, external_id, product_id) VALUES ('m-tea', 'mock', 'item', 'ext-tea', 'tea')`,
  ).run();
  const other = await inbound.ingestPartnerOrder('mock', partnerOrder('A-3', 'ext-tea', 'Tea'), db);
  assertEqualOrThrow(
    other.state,
    'needs_mapping',
    'a remembered add-on the product lacks holds the order',
  );

  // Dispatch settings
  assertEqualOrThrow(settings.readDispatchSettings().policy, 'manual', 'off by default');
  assertEqualOrThrow(settings.readDispatchSettings().default_provider, '', 'no default');
  await refuses(
    () => settings.saveDispatchSettings(db, { policy: 'when_ready' }),
    400,
    'automatic dispatch needs a default',
  );
  await refuses(
    () => settings.saveDispatchSettings(db, { default_provider: 'custom_api' }),
    400,
    'an unconnected partner is refused',
  );
  await hub.connectPartner(db, 'custom_api', {
    credentials: {
      webhook_url: 'https://erp.example.com/hook',
      webhook_secret: 'a-long-enough-secret',
    },
  });
  hub.setPartnerCapabilities(db, 'custom_api', { outboundDispatch: true });
  await refuses(
    () =>
      settings.saveDispatchSettings(db, {
        default_provider: 'mock',
        fallback_provider: 'mock',
      }),
    400,
    'the fallback differs from the default',
  );

  let counter = 0;
  const delivery = (fields: { fulfilled_by?: string; charge?: number } = {}) =>
    Number(
      db
        .prepare(
          `INSERT INTO orders (order_number, user_id, type, status, subtotal, tax_amount, total,
             delivery_address, delivery_charge, fulfilled_by, created_at, updated_at)
           VALUES (?, ?, 'delivery', 'preparing', 10, 0, 10, '1 Road', ?, ?, ?, ?)`,
        )
        .run(
          `D-${++counter}`,
          owner.userId,
          fields.charge ?? 0,
          fields.fulfilled_by ?? null,
          ts,
          ts,
        ).lastInsertRowid,
    );

  // Customer fee
  const charged = await dispatch.dispatchDelivery(db, delivery({ charge: 2.5 }), 'mock');
  assertEqualOrThrow(charged.customer_fee_minor, 250, 'defaults to the order delivery charge');
  await refuses(
    () => dispatch.dispatchDelivery(db, delivery(), 'mock', { customer_fee_minor: -1 }),
    400,
    'a negative fee is refused',
  );
  await refuses(
    () => dispatch.dispatchDelivery(db, delivery(), 'mock', { customer_fee_minor: 1.5 }),
    400,
    'a fractional fee is refused',
  );

  // Fallback
  settings.saveDispatchSettings(db, {
    default_provider: 'mock',
    fallback_provider: 'custom_api',
  });
  const workingDispatch = mock.mockAdapter.dispatch;
  mock.mockAdapter.dispatch = async () => {
    throw new PartnerError(409, 'no riders', 'refused');
  };
  const fallbackOrder = delivery();
  const fallen = await dispatch.dispatchWithFallback(db, fallbackOrder, 'mock', {
    customer_fee_minor: 100,
  });
  assertEqualOrThrow(fallen.provider, 'custom_api', 'the fallback takes the job');
  assertEqualOrThrow(fallen.customer_fee_minor, 100, 'with the same customer fee');
  assertEqualOrThrow(
    db
      .prepare("SELECT status FROM delivery_jobs WHERE order_id = ? AND provider = 'mock'")
      .get(fallbackOrder).status,
    'failed',
    'the default failure stays on record',
  );
  await refuses(
    () => dispatch.dispatchWithFallback(db, fallbackOrder, 'mock'),
    409,
    'an order with a rider is not sent to the fallback as well',
  );
  // An unanswered request may have been accepted, so no second rider is sent.
  mock.mockAdapter.dispatch = async () => {
    throw new Error('The receiver did not answer in time');
  };
  const unsureOrder = delivery();
  const unsure = await dispatch.dispatchWithFallback(db, unsureOrder, 'mock');
  assertEqualOrThrow(unsure.provider, 'mock', 'the default partner keeps the job');
  assertEqualOrThrow(unsure.status, 'failed', 'the unconfirmed job is recorded');
  assertOrThrow(
    String(unsure.failure_reason).startsWith('Unconfirmed, check with the partner before retrying'),
    'staff are told to check with the partner',
  );
  assertEqualOrThrow(
    db.prepare('SELECT COUNT(*) AS n FROM delivery_jobs WHERE order_id = ?').get(unsureOrder).n,
    1,
    'no fallback rider was requested',
  );
  settings.saveDispatchSettings(db, { fallback_provider: '' });
  const alone = await dispatch.dispatchWithFallback(db, delivery(), 'mock');
  assertEqualOrThrow(alone.status, 'failed', 'no fallback configured');
  mock.mockAdapter.dispatch = workingDispatch;

  // A request cut off before the partner answered is closed, never resent
  const cutOff = delivery();
  db.prepare(
    "INSERT INTO delivery_jobs (id, order_id, provider, status) VALUES ('cut', ?, 'mock', 'requested')",
  ).run(cutOff);
  const [closed] = dispatch.deliveryJobsForOrder(db, cutOff);
  assertEqualOrThrow(closed.status, 'failed', 'an interrupted request does not stay active');
  assertOrThrow(String(closed.failure_reason).startsWith('Unconfirmed'), 'with the warning');
  dispatch.applyJobUpdate(db, 'mock', 'cut', {
    event_id: 'late-1',
    external_id: 'x',
    status: 'assigned',
  });
  const [reopened] = dispatch.deliveryJobsForOrder(db, cutOff);
  assertEqualOrThrow(reopened.status, 'assigned', 'a late partner report wins');
  assertEqualOrThrow(reopened.failure_reason, null, 'and clears the warning');

  // Queued Custom API requests
  const queueFor = async () => {
    const id = delivery();
    const job = await dispatch.dispatchDelivery(db, id, 'custom_api');
    assertEqualOrThrow(job.status, 'requested', 'queued while the receiver is down');
    return job.id;
  };
  const state = (jobId: string) =>
    db.prepare('SELECT status FROM delivery_jobs WHERE id = ?').get(jobId).status;
  const queued = (jobId: string) =>
    db
      .prepare('SELECT COUNT(*) AS n FROM partner_push_queue WHERE dedupe_key LIKE ?')
      .get(`%${jobId}`).n;
  const drain = () => {
    db.prepare('UPDATE partner_push_queue SET next_attempt_at = 0').run();
    return queue.processPartnerPushQueue(db);
  };
  const connect = (url: string) =>
    hub.connectPartner(db, 'custom_api', {
      credentials: { webhook_url: url, webhook_secret: 'a-long-enough-secret' },
    });
  await connect('https://unreachable.invalid/hook');
  db.prepare('DELETE FROM partner_push_queue').run();

  const exhausted = await queueFor();
  db.prepare('UPDATE partner_push_queue SET attempts = ?').run(queue.MAX_PUSH_ATTEMPTS - 1);
  await drain();
  assertEqualOrThrow(state(exhausted), 'failed', 'exhausted retries do not stay active');
  db.prepare('DELETE FROM partner_push_queue').run();

  const moved = await queueFor();
  await connect('https://other.invalid/hook');
  await drain();
  assertEqualOrThrow(queued(moved), 0, 'a request is not sent to a replacement receiver');
  assertEqualOrThrow(state(moved), 'failed', 'and its job is closed');

  const revoked = await queueFor();
  hub.setPartnerCapabilities(db, 'custom_api', { inboundOrders: true });
  await drain();
  assertEqualOrThrow(queued(revoked), 0, 'a revoked grant stops the retry');
  assertEqualOrThrow(state(revoked), 'failed', 'and its job is closed');
  hub.setPartnerCapabilities(db, 'custom_api', { outboundDispatch: true });

  // Every item carrying an add-on limits the choices offered
  db.prepare(
    "DELETE FROM partner_menu_mappings WHERE kind = 'modifier' AND external_id = 'ext-shot'",
  ).run();
  db.prepare(
    "INSERT INTO partner_menu_mappings (id, provider, kind, external_id, addon_id) VALUES ('m-shot', 'mock', 'modifier', 'ext-shot', 'shot')",
  ).run();
  const both = partnerOrder('A-4', 'ext-latte', 'Latte');
  both.items.push(...partnerOrder('A-4', 'ext-tea', 'Tea').items);
  const mixed = await inbound.ingestPartnerOrder('mock', both, db);
  assertEqualOrThrow(mixed.unmapped[0].items.length, 2, 'latte and tea both carry the add-on');

  // Automatic dispatch
  const jobs = (orderId: number) =>
    db.prepare('SELECT COUNT(*) c FROM delivery_jobs WHERE order_id = ?').get(orderId).c;
  const ready = (orderId: number) =>
    auto.autoDispatch(db, {
      type: 'order.status_changed',
      data: { entity_id: String(orderId), to: 'ready' },
    });
  const manual = delivery();
  await ready(manual);
  assertEqualOrThrow(jobs(manual), 0, 'manual policy sends nothing');
  settings.saveDispatchSettings(db, { policy: 'when_ready' });
  const unpaid = delivery();
  await ready(unpaid);
  assertEqualOrThrow(jobs(unpaid), 0, 'unpaid orders are skipped by default');
  settings.saveDispatchSettings(db, { auto_dispatch_unpaid: true });
  await ready(unpaid);
  await ready(unpaid);
  assertEqualOrThrow(jobs(unpaid), 1, 'one rider when the order is ready');
  dispatch.applyJobUpdate(
    db,
    'mock',
    db.prepare('SELECT id FROM delivery_jobs WHERE order_id = ?').get(unpaid).id,
    { event_id: 'cancel-1', external_id: 'x', status: 'cancelled' },
  );
  await ready(unpaid);
  assertEqualOrThrow(jobs(unpaid), 1, 'a cancelled rider is not re-requested automatically');
  const platform = delivery({ fulfilled_by: 'platform' });
  await ready(platform);
  assertEqualOrThrow(jobs(platform), 0, 'the platform delivers its own orders');

  // Through a committed domain event
  auto.startPartnerAutoDispatch();
  const evented = delivery();
  emitDomainEvent('order.status_changed', { entity_id: String(evented), to: 'ready' }, { db });
  dispatchPendingEvents(db);
  await new Promise((r) => setTimeout(r, 50));
  assertEqualOrThrow(jobs(evented), 1, 'sent from the order event');

  settings.saveDispatchSettings(db, { policy: 'when_accepted' });
  const inboxOrder = delivery();
  db.prepare(
    `UPDATE orders SET external_order_id = (SELECT display_number FROM channel_orders LIMIT 1) WHERE id = ?`,
  ).run(inboxOrder);
  await auto.autoDispatch(db, {
    type: 'order.created',
    data: { entity_id: String(inboxOrder) },
  });
  assertEqualOrThrow(jobs(inboxOrder), 0, 'an inbox order waits for its accepted event');
  await auto.autoDispatch(db, {
    type: 'channel_order.accepted',
    data: { order_id: String(inboxOrder) },
  });
  assertEqualOrThrow(jobs(inboxOrder), 1, 'sent once accepted');
  const counterOrder = delivery();
  await auto.autoDispatch(db, {
    type: 'order.created',
    data: { entity_id: String(counterOrder) },
  });
  assertEqualOrThrow(jobs(counterOrder), 1, 'a staff order is accepted when created');

  closeDatabase();
  console.log('partner add-on and dispatch checks passed');
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
