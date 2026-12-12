/**
 * Partner menu and availability sync: the neutral snapshot built from the public menu, external
 * ids stored as mappings so inbound orders skip the fix-up screen, debounced automatic pushes,
 * paused/open propagation, and queued retries for failures.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/partner-menu-sync.test.ts
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-partner-menu-'));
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
process.env.JWT_SECRET = 'test-secret-partner-menu';

const {
  initDatabase,
  getDatabase,
  closeDatabase,
  withTxn,
  now,
  upsertSettings,
} = require('../main/db');
const {
  seedOwnerUser,
  seedCategory,
  seedProduct,
  assertOrThrow,
  assertEqualOrThrow,
} = require('./helpers/test-setup');
const hub = require('../main/services/partners/connections');
const inbound = require('../main/services/partners/inbound');
const mock = require('../main/services/partners/mock-adapter');
const { adapterFor } = require('../main/services/partners/adapters');
const queue = require('../main/services/partners/push-queue');
const { buildPartnerMenuSnapshot } = require('../main/services/partners/menu-snapshot');
const sync = require('../main/services/partners/menu-sync');
const { emitDomainEvent, dispatchPendingEvents } = require('../main/services/domain-events');
const channel = require('../main/services/channel-orders');
const request = require('supertest');
const express = require('express');
const expressRateLimit = require('express-rate-limit');
const { requireAuth } = require('../main/server');
const { registerRoutes } = require('../main/routes');
const { changeContextMiddleware } = require('../main/services/change-context');

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  initDatabase();
  const db = getDatabase();
  const owner = seedOwnerUser(db);
  upsertSettings({ country: 'US', currency: 'USD', timezone: 'America/New_York' });
  const ts = now();
  seedCategory(db, 'cat-m', 'Drinks');
  seedProduct(db, 'prod-latte', 'cat-m', 'Latte', 4.5);
  seedProduct(db, 'prod-tea', 'cat-m', 'Tea', 3);
  db.prepare(
    `INSERT INTO product_variants (id, product_id, name, price, is_active, sort_order, created_at, updated_at)
     VALUES ('var-tea-l', 'prod-tea', 'Large', 4, 1, 1, ?, ?)`,
  ).run(ts, ts);
  db.prepare(
    `INSERT INTO addon_groups (id, name, is_active, sort_order, created_at, updated_at)
     VALUES ('grp-milk', 'Milk', 1, 1, ?, ?)`,
  ).run(ts, ts);
  db.prepare(
    `INSERT INTO addons (id, addon_group_id, name, price, is_active, sort_order, created_at, updated_at)
     VALUES ('add-oat', 'grp-milk', 'Oat milk', 0.5, 1, 1, ?, ?)`,
  ).run(ts, ts);
  db.prepare('INSERT INTO addon_group_product (addon_group_id, product_id) VALUES (?, ?)').run(
    'grp-milk',
    'prod-latte',
  );

  // The snapshot reuses the public menu: variants become lines, prices are minor units
  const snapshot = buildPartnerMenuSnapshot();
  const latte = snapshot.items.find((i: any) => i.product_id === 'prod-latte');
  assertEqualOrThrow(latte.price_minor, 450, 'price in minor units');
  assertEqualOrThrow(latte.modifier_group_ids[0], 'grp-milk', 'modifier group linked');
  const tea = snapshot.items.filter((i: any) => i.product_id === 'prod-tea');
  assertEqualOrThrow(tea.length, 1, 'a product with variants is one line per variant');
  assertEqualOrThrow(tea[0].variant_id, 'var-tea-l', 'variant line');
  assertEqualOrThrow(tea[0].price_minor, 400, 'variant price');
  assertEqualOrThrow(snapshot.modifier_groups[0].modifiers[0].price_minor, 50, 'modifier price');

  // Not set up: nothing is pushed
  assertEqualOrThrow((await sync.pushMenuToPartners(db)).length, 0, 'no connection, no push');

  db.prepare(
    `INSERT INTO partner_connections (provider, enabled, capabilities_json, status, created_at, updated_at)
     VALUES ('mock', 1, '{"menuSync":true,"availabilitySync":true,"inboundOrders":true}', 'connected', ?, ?)`,
  ).run(ts, ts);

  // Full push stores external ids as mappings
  const before = mock.mockMenuPushes().length;
  const results = await sync.pushMenuToPartners(db);
  assertEqualOrThrow(results[0].ok, true, 'push succeeds');
  assertEqualOrThrow(mock.mockMenuPushes().length, before + 1, 'partner received the menu');
  const mapped = db
    .prepare("SELECT * FROM partner_menu_mappings WHERE provider = 'mock' AND external_id = ?")
    .get('mock-item-prod-tea-var-tea-l') as any;
  assertEqualOrThrow(mapped.variant_id, 'var-tea-l', 'variant mapping stored');
  assertOrThrow(
    db.prepare("SELECT 1 FROM partner_menu_mappings WHERE addon_id = 'add-oat'").get(),
    'modifier mapping stored',
  );
  assertOrThrow(
    db.prepare("SELECT last_sync_at FROM partner_connections WHERE provider = 'mock'").get()
      .last_sync_at,
    'last_sync_at recorded',
  );
  const again = await sync.pushMenuToPartners(db);
  assertEqualOrThrow(again[0].ok, true, 'repeat push is harmless');
  assertEqualOrThrow(
    db.prepare("SELECT COUNT(*) AS n FROM partner_menu_mappings WHERE kind = 'item'").get().n,
    2,
    'no duplicate mappings',
  );

  // An inbound order for pushed ids maps without the fix-up screen
  const result = await inbound.ingestPartnerOrder(
    'mock',
    {
      external_order_id: 'MENU-1',
      order_type: 'delivery',
      payment: 'prepaid',
      fulfilled_by: 'platform',
      items: [
        {
          external_id: 'mock-item-prod-latte',
          name: 'Latte',
          quantity: 1,
          modifiers: [{ external_id: 'mock-mod-add-oat', name: 'Oat milk' }],
        },
      ],
    },
    db,
  );
  assertEqualOrThrow(result.state, 'received', 'pushed ids need no manual mapping');

  // Capability gate and a failing partner queue a retry instead of throwing
  const adapter = adapterFor('mock');
  const original = adapter.pushMenu;
  adapter.pushMenu = async () => {
    throw new Error('partner down');
  };
  const failed = await sync.pushMenuToPartners(db);
  assertEqualOrThrow(failed[0].ok, false, 'failure reported, not thrown');
  const queued = db.prepare("SELECT * FROM partner_push_queue WHERE kind = 'menu'").all() as any[];
  assertEqualOrThrow(queued.length, 1, 'failed menu push is queued');
  await sync.pushMenuToPartners(db);
  assertEqualOrThrow(
    db.prepare("SELECT COUNT(*) AS n FROM partner_push_queue WHERE kind = 'menu'").get().n,
    1,
    'one queued menu push per partner',
  );
  adapter.pushMenu = original;
  db.prepare('UPDATE partner_push_queue SET next_attempt_at = 0').run();
  const sent = mock.mockMenuPushes().length;
  assertEqualOrThrow(await queue.processPartnerPushQueue(db), 1, 'retry delivers the menu');
  assertEqualOrThrow(mock.mockMenuPushes().length, sent + 1, 'retry pushed the current menu');

  // Debounced automatic push: a burst of catalog events yields one push
  const stop = sync.startPartnerMenuSync(40);
  const base = mock.mockMenuPushes().length;
  for (let i = 0; i < 3; i++) {
    withTxn(() => emitDomainEvent('menu.product.updated', { entity_id: 'prod-latte' }));
  }
  withTxn(() => emitDomainEvent('menu.product.availability_changed', { entity_id: 'prod-tea' }));
  dispatchPendingEvents(db);
  assertEqualOrThrow(mock.mockMenuPushes().length, base, 'push waits for the debounce');
  await wait(150);
  assertEqualOrThrow(mock.mockMenuPushes().length, base + 1, 'one push for the burst');

  // The paused switch reaches partners with availability sync, and only on a change
  const states = mock.mockStoreStates().length;
  channel.updateChannelSettings({ paused: true });
  await wait(30);
  assertEqualOrThrow(mock.mockStoreStates().at(-1), false, 'pausing closes the partner store');
  channel.updateChannelSettings({ paused: true });
  await wait(30);
  assertEqualOrThrow(mock.mockStoreStates().length, states + 1, 'unchanged switch is not pushed');
  const storeOriginal = adapter.pushStoreOpen;
  adapter.pushStoreOpen = async () => {
    throw new Error('store offline');
  };
  channel.updateChannelSettings({ paused: false });
  await wait(30);
  const storeQueued = db
    .prepare("SELECT payload_json FROM partner_push_queue WHERE kind = 'store'")
    .all() as any[];
  assertEqualOrThrow(storeQueued.length, 1, 'failed store push is queued');
  assertEqualOrThrow(JSON.parse(storeQueued[0].payload_json).open, true, 'queued state is open');
  adapter.pushStoreOpen = storeOriginal;
  db.prepare('UPDATE partner_push_queue SET next_attempt_at = 0').run();
  await queue.processPartnerPushQueue(db);
  assertEqualOrThrow(mock.mockStoreStates().at(-1), true, 'retry reopens the partner store');
  stop();

  // POST /api/partners/:provider/menu/sync triggers a full push for settings.manage
  const app = express();
  app.use(express.json());
  app.use(expressRateLimit({ windowMs: 60 * 1000, limit: 1000 }));
  app.use(requireAuth);
  app.use(changeContextMiddleware('pos'));
  registerRoutes(app);
  const post = (url: string, auth = true) => {
    const req = request(app).post(url);
    return auth ? req.set(owner.authHeader) : req;
  };
  assertEqualOrThrow((await post('/api/partners/mock/menu/sync', false)).status, 401, 'needs auth');
  const viaRoute = mock.mockMenuPushes().length;
  const ok = await post('/api/partners/mock/menu/sync');
  assertEqualOrThrow(ok.status, 200, 'route pushes the menu');
  assertEqualOrThrow(ok.body.result.items, 2, 'route reports mapped items');
  assertEqualOrThrow(mock.mockMenuPushes().length, viaRoute + 1, 'route reached the partner');
  adapter.pushMenu = async () => {
    throw new Error('partner down');
  };
  const bad = await post('/api/partners/mock/menu/sync');
  assertEqualOrThrow(bad.status, 502, 'route reports a failed push');
  assertEqualOrThrow(bad.body.code, 'push_failed', 'failed push code');
  assertOrThrow(
    db.prepare("SELECT 1 FROM partner_push_queue WHERE kind = 'menu'").get(),
    'failed route push is queued',
  );
  adapter.pushMenu = original;

  // Without the capability nothing is pushed
  hub.setPartnerCapabilities(db, 'mock', { inboundOrders: true });
  assertEqualOrThrow(
    (await post('/api/partners/mock/menu/sync')).status,
    409,
    'route needs menuSync',
  );
  const quiet = mock.mockMenuPushes().length;
  assertEqualOrThrow((await sync.pushMenuToPartners(db)).length, 0, 'menuSync off, no push');
  assertEqualOrThrow(mock.mockMenuPushes().length, quiet, 'nothing reached the partner');

  closeDatabase();
  console.log('partner menu sync checks passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
