/**
 * Migrations 145 (partner hub), 146 (order meta) and 147 (push queue) are additive. An upgrade from
 * v144 keeps existing orders untouched, adds the tables and orders.fulfilled_by, and re-running is a no-op.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/migration-v145-v147-partner-hub.test.ts
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');

const activeTestDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-migration-v145-'));
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron')
    return {
      app: {
        isPackaged: true,
        getPath: () => activeTestDir,
        getVersion: () => 'test',
      },
    };
  return originalLoad.apply(this, arguments as any);
};

const {
  initDatabase,
  getDatabase,
  getCurrentSchemaVersion,
  MIGRATIONS,
  closeDatabase,
} = require('../main/db');
const { assertOrThrow, assertEqualOrThrow, seedOwnerUser } = require('./helpers/test-setup');

const TABLES = [
  'partner_connections',
  'partner_menu_mappings',
  'partner_pending_orders',
  'delivery_jobs',
  'delivery_job_events',
  'partner_order_meta',
  'partner_push_queue',
];
const tableExists = (db: any, name: string) =>
  !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
const columns = (db: any, table: string) =>
  (db.prepare(`PRAGMA table_info(${table})`).all() as any[]).map((c) => c.name);

function runPending() {
  const db = getDatabase();
  for (const migration of MIGRATIONS) {
    if (migration.version <= getCurrentSchemaVersion()) continue;
    db.transaction(() => {
      migration.up();
      db.pragma(`user_version = ${migration.version}`);
    })();
  }
}

function main() {
  const original = MIGRATIONS.slice();
  for (const v of [145, 146, 147, 148])
    assertOrThrow(
      original.some((m: any) => m.version === v),
      `migration ${v} is registered`,
    );
  const latest = original[original.length - 1].version;

  MIGRATIONS.length = 0;
  MIGRATIONS.push(...original.filter((m: any) => m.version <= 144));
  initDatabase();
  const db = getDatabase();
  assertEqualOrThrow(getCurrentSchemaVersion(), 144, 'store starts at v144');
  for (const table of TABLES) assertOrThrow(!tableExists(db, table), `${table} absent before`);
  assertOrThrow(!columns(db, 'orders').includes('fulfilled_by'), 'no fulfilled_by before');
  const owner = seedOwnerUser(db);
  db.prepare(
    `INSERT INTO orders (order_number, user_id, type, status, subtotal, tax_amount, total, created_at, updated_at)
     VALUES ('LEGACY-1', ?, 'takeaway', 'completed', 10, 0, 10, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
  ).run(owner.userId);

  MIGRATIONS.length = 0;
  MIGRATIONS.push(...original);
  runPending();
  assertEqualOrThrow(getCurrentSchemaVersion(), latest, 'upgrade reaches latest');
  for (const table of TABLES) assertOrThrow(tableExists(db, table), `${table} created`);
  assertOrThrow(columns(db, 'orders').includes('fulfilled_by'), 'fulfilled_by added');
  for (const col of [
    'dedupe_key',
    'provider',
    'kind',
    'payload_json',
    'attempts',
    'next_attempt_at',
    'last_error',
  ])
    assertOrThrow(columns(db, 'partner_push_queue').includes(col), `queue column ${col}`);
  const legacy = db
    .prepare("SELECT total, status, fulfilled_by FROM orders WHERE order_number = 'LEGACY-1'")
    .get() as any;
  assertEqualOrThrow(legacy.total, 10, 'existing order total preserved');
  assertEqualOrThrow(legacy.status, 'completed', 'existing order status preserved');
  assertEqualOrThrow(legacy.fulfilled_by, null, 'existing order has NULL fulfilled_by');

  for (const v of [145, 146, 147]) original.find((m: any) => m.version === v).up();
  assertEqualOrThrow(
    columns(db, 'orders').filter((c) => c === 'fulfilled_by').length,
    1,
    're-run keeps one column',
  );
  assertEqualOrThrow(
    db.prepare('SELECT COUNT(*) c FROM orders').get().c,
    1,
    're-run leaves orders alone',
  );

  // v149 widens the queue kinds, keeps queued rows, and re-running is a no-op
  const insertKind = (kind: string) =>
    db
      .prepare(
        "INSERT INTO partner_push_queue (dedupe_key, provider, kind, payload_json, next_attempt_at) VALUES (?, 'mock', ?, '{}', 0)",
      )
      .run(`k-${kind}`, kind);
  for (const kind of ['menu', 'store', 'webhook']) insertKind(kind);
  let refused = false;
  try {
    insertKind('bogus');
  } catch {
    refused = true;
  }
  assertOrThrow(refused, 'unknown queue kinds are still refused');
  const Database = require('better-sqlite3');
  const old = new Database(':memory:');
  old.exec(
    "CREATE TABLE partner_push_queue (id INTEGER PRIMARY KEY AUTOINCREMENT, dedupe_key TEXT NOT NULL UNIQUE, provider TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('status', 'availability')), payload_json TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 1, next_attempt_at INTEGER NOT NULL, last_error TEXT, created_at TEXT)",
  );
  old
    .prepare(
      "INSERT INTO partner_push_queue (dedupe_key, provider, kind, payload_json, attempts, next_attempt_at) VALUES ('s1', 'mock', 'status', '{\"a\":1}', 3, 5)",
    )
    .run();
  const { partnerPushQueueKinds } = require('../main/db-extra-migrations');
  partnerPushQueueKinds(old);
  partnerPushQueueKinds(old);
  const kept = old.prepare('SELECT * FROM partner_push_queue').all() as any[];
  assertEqualOrThrow(kept.length, 1, 'queued row survives v149');
  assertEqualOrThrow(kept[0].attempts, 3, 'queued attempts survive v149');
  old.close();

  closeDatabase();
  fs.rmSync(activeTestDir, { recursive: true, force: true });
  console.log('all migration v145-v147 checks passed');
}

main();
