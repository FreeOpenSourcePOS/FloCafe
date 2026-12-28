/**
 * Partner push retry queue and automatic stock sync: failed pushes are persisted, retried with
 * backoff up to a cap, deduplicated, and never throw; stock flips reach partners from events.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/partner-push-queue.test.ts
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-partner-queue-'));
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron')
    return {
      app: {
        isPackaged: true,
        getPath: () => testDir,
        getVersion: () => 'test',
      },
    };
  return originalLoad.apply(this, arguments as any);
};
process.env.JWT_SECRET = 'test-secret-partner-queue';

const { initDatabase, getDatabase, closeDatabase, withTxn, now } = require('../main/db');
const {
  seedOwnerUser,
  seedCategory,
  seedProduct,
  assertOrThrow,
  assertEqualOrThrow,
} = require('./helpers/test-setup');
const { adapterFor } = require('../main/services/partners/adapters');
const queue = require('../main/services/partners/push-queue');
const { pushProductAvailability } = require('../main/services/partners/availability');
const { startPartnerStockSync } = require('../main/services/partners/stock-sync');
const { dispatchPendingEvents } = require('../main/services/domain-events');
const { adjustProductStock } = require('../main/services/inventory');

async function main() {
  initDatabase();
  const db = getDatabase();
  const owner = seedOwnerUser(db);
  seedCategory(db, 'cat-q', 'Queue');
  seedProduct(db, 'prod-q', 'cat-q', 'Tracked item', 5, {
    track_inventory: true,
    stock_quantity: 2,
  });
  const ts = now();
  db.prepare(
    `INSERT INTO partner_connections (provider, enabled, capabilities_json, status, created_at, updated_at)
     VALUES ('mock', 1, '{"availabilitySync":true,"orderStatusPush":true}', 'connected', ?, ?)`,
  ).run(ts, ts);
  db.prepare(
    `INSERT INTO partner_menu_mappings (id, provider, kind, external_id, product_id, created_at)
     VALUES ('m1', 'mock', 'item', 'ext-1', 'prod-q', ?)`,
  ).run(ts);

  const adapter = adapterFor('mock');
  const original = adapter.pushAvailability;
  const received: { external_id: string; in_stock: boolean }[] = [];
  let offline = true;
  adapter.pushAvailability = async (_c: unknown, items: any[]) => {
    if (offline) throw new Error('network down');
    received.push(...items);
  };
  const queued = () => db.prepare('SELECT * FROM partner_push_queue').all() as any[];
  const lastError = () =>
    db.prepare("SELECT last_error FROM partner_connections WHERE provider = 'mock'").get()
      .last_error;

  // A failed push is persisted, visible on the connection, and does not throw
  const result = await pushProductAvailability(db, 'prod-q', false);
  assertEqualOrThrow(result[0].ok, false, 'failure is reported, not thrown');
  assertEqualOrThrow(queued().length, 1, 'failure is queued');
  assertEqualOrThrow(lastError(), 'network down', 'last_error visible on the connection');
  await pushProductAvailability(db, 'prod-q', true);
  assertEqualOrThrow(queued().length, 1, 'same product replaces its queued push');
  assertEqualOrThrow(
    JSON.parse(queued()[0].payload_json).items[0].in_stock,
    true,
    'newest state wins',
  );

  // Not due yet
  assertEqualOrThrow(await queue.processPartnerPushQueue(db), 0, 'backoff holds the retry');

  // Still offline: attempts grow with backoff, nothing throws, cap stops retries
  for (let i = 0; i < queue.MAX_PUSH_ATTEMPTS + 2; i++) {
    db.prepare('UPDATE partner_push_queue SET next_attempt_at = 0').run();
    await queue.processPartnerPushQueue(db);
  }
  assertEqualOrThrow(queued()[0].attempts, queue.MAX_PUSH_ATTEMPTS, 'attempts are capped');
  assertOrThrow(String(lastError()).startsWith('Gave up'), 'cap is reported on the connection');
  assertOrThrow(queue.backoffMs(3) > queue.backoffMs(2), 'delay grows');
  assertOrThrow(queue.backoffMs(50) <= 60 * 60_000, 'delay is bounded');

  // Back online: a fresh failure retries and clears
  offline = true;
  await pushProductAvailability(db, 'prod-q', false);
  offline = false;
  db.prepare('UPDATE partner_push_queue SET next_attempt_at = 0').run();
  assertEqualOrThrow(await queue.processPartnerPushQueue(db), 1, 'retry delivers');
  assertEqualOrThrow(queued().length, 0, 'delivered entry is removed');
  assertEqualOrThrow(lastError(), null, 'last_error clears');
  assertEqualOrThrow(received.at(-1)?.in_stock, false, 'partner got the latest state');
  assertEqualOrThrow(await queue.processPartnerPushQueue(db), 0, 'retrying again is a no-op');

  // Automatic stock sync from domain events
  const stop = startPartnerStockSync();
  received.length = 0;
  withTxn(() =>
    adjustProductStock(db, {
      productId: 'prod-q',
      quantityDelta: -2,
      movementType: 'adjustment',
      actorUserId: owner.userId,
    }),
  );
  dispatchPendingEvents(db);
  await new Promise((r) => setTimeout(r, 50));
  assertEqualOrThrow(received.at(-1)?.in_stock, false, 'selling out pushes out of stock');
  const count = received.length;
  withTxn(() =>
    adjustProductStock(db, {
      productId: 'prod-q',
      quantityDelta: 5,
      movementType: 'adjustment',
      actorUserId: owner.userId,
    }),
  );
  dispatchPendingEvents(db);
  await new Promise((r) => setTimeout(r, 50));
  assertEqualOrThrow(received.at(-1)?.in_stock, true, 'restock pushes back in stock');
  withTxn(() =>
    adjustProductStock(db, {
      productId: 'prod-q',
      quantityDelta: -1,
      movementType: 'adjustment',
      actorUserId: owner.userId,
    }),
  );
  dispatchPendingEvents(db);
  await new Promise((r) => setTimeout(r, 50));
  assertEqualOrThrow(received.length, count + 1, 'no push while the state is unchanged');

  // A failing partner never fails the stock write
  offline = true;
  withTxn(() =>
    adjustProductStock(db, {
      productId: 'prod-q',
      quantityDelta: -4,
      movementType: 'adjustment',
      actorUserId: owner.userId,
    }),
  );
  dispatchPendingEvents(db);
  await new Promise((r) => setTimeout(r, 50));
  assertEqualOrThrow(queued().length, 1, 'failed auto push is queued');

  stop();
  adapter.pushAvailability = original;
  closeDatabase();
  // The retry timer can tick after the store has closed
  assertEqualOrThrow(await queue.processPartnerPushQueue(), 0, 'a closed database skips the retry');
  fs.rmSync(testDir, { recursive: true, force: true });
  console.log('partner push queue checks passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
