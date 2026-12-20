/**
 * Migration 163 adds cash variance flags to cash_closures, the cash_closure_reviews table, the
 * shift-notice claim index and the tolerance setting. Covers a fresh database and the upgrade
 * path from v162 with existing closures kept as they were.
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-migration-v163-'));
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron') {
    return { app: { isPackaged: true, getPath: () => testDir, getVersion: () => 'test' } };
  }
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

const columns = (db: any) =>
  new Set(
    (db.prepare('PRAGMA table_info(cash_closures)').all() as { name: string }[]).map((c) => c.name),
  );
const tableExists = (db: any, name: string) =>
  !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
const indexExists = (db: any, name: string) =>
  !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = ?").get(name);

function main() {
  const original = MIGRATIONS.slice();
  assertOrThrow(
    original.some((m: any) => m.version === 163),
    'migration 163 is registered',
  );
  const latest = original[original.length - 1].version;

  // Upgrade path: a v162 store with a closure already written.
  MIGRATIONS.length = 0;
  MIGRATIONS.push(...original.filter((m: any) => m.version <= 162));
  initDatabase();
  const db = getDatabase();
  assertEqualOrThrow(getCurrentSchemaVersion(), 162, 'store starts at v162');
  assertOrThrow(!columns(db).has('variance_flag'), 'variance_flag absent before v163');
  assertOrThrow(!tableExists(db, 'cash_closure_reviews'), 'reviews table absent before v163');
  seedOwnerUser(db);
  db.prepare(
    `INSERT INTO cash_closures (scope, business_date, period_start, period_end, expected_cash_cents,
       counted_cash_cents, variance_cents, gross_collected_cents, refunded_cents, net_collected_cents,
       bill_count, refund_count, z_number, closed_by, notes)
     VALUES ('session', '2026-01-01', '2026-01-01 00:00:00', '2026-01-01 08:00:00', 5000, 0, -5000,
       0, 0, 0, 0, 0, 1, 'owner-test-001', 'System auto-close: stale session, flagged for manager review')`,
  ).run();

  MIGRATIONS.length = 0;
  MIGRATIONS.push(...original);
  for (const migration of MIGRATIONS) {
    if (migration.version <= getCurrentSchemaVersion()) continue;
    db.transaction(() => {
      migration.up();
      db.pragma(`user_version = ${migration.version}`);
    })();
  }
  assertEqualOrThrow(getCurrentSchemaVersion(), latest, 'upgrade reaches latest');
  for (const col of ['variance_flag', 'variance_tolerance_cents', 'system_closed']) {
    assertOrThrow(columns(db).has(col), `${col} added`);
  }
  assertOrThrow(tableExists(db, 'cash_closure_reviews'), 'reviews table created');
  assertOrThrow(indexExists(db, 'idx_whatsapp_shift_close_notice_closure'), 'notice claim index');
  assertEqualOrThrow(
    db.prepare("SELECT value FROM settings WHERE key = 'cash_variance_tolerance_cents'").get()
      .value,
    '',
    'tolerance is unset by default',
  );
  const old = db.prepare('SELECT * FROM cash_closures').get();
  assertEqualOrThrow(old.variance_cents, -5000, 'existing closure keeps its figures');
  assertEqualOrThrow(old.variance_flag, null, 'no backfilled flag');
  assertEqualOrThrow(old.system_closed, 1, 'legacy stale auto-close is marked once, at upgrade');

  original.find((m: any) => m.version === 163).up();
  assertEqualOrThrow(
    db.prepare('SELECT COUNT(*) AS c FROM cash_closures').get().c,
    1,
    're-running v163 is an idempotent no-op',
  );
  closeDatabase();

  // Fresh database: a brand-new install reaches the same shape.
  fs.rmSync(path.join(testDir), { recursive: true, force: true });
  fs.mkdirSync(testDir, { recursive: true });
  initDatabase();
  const fresh = getDatabase();
  assertEqualOrThrow(getCurrentSchemaVersion(), latest, 'fresh database is at latest');
  assertOrThrow(columns(fresh).has('system_closed'), 'fresh database has the variance columns');
  assertOrThrow(tableExists(fresh, 'cash_closure_reviews'), 'fresh database has the reviews table');
  assertEqualOrThrow(
    fresh.prepare("SELECT value FROM settings WHERE key = 'cash_variance_tolerance_cents'").get()
      ?.value,
    '',
    'fresh database seeds an unset tolerance',
  );
  closeDatabase();
  fs.rmSync(testDir, { recursive: true, force: true });
  console.log('all migration v163 checks passed');
}

main();
