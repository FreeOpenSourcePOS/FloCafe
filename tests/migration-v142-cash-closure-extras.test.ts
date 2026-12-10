/**
 * Migration 142 adds cash_closures.extras_json (additive, nullable).
 * Fresh install gets the column; an upgrade from v141 keeps existing closures untouched with NULL
 * extras and accepts new values; re-running the migration is a no-op.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/migration-v142-cash-closure-extras.test.ts
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');

let activeTestDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-migration-v142-a-'));
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron')
    return { app: { isPackaged: true, getPath: () => activeTestDir, getVersion: () => 'test' } };
  return originalLoad.apply(this, arguments as any);
};

const {
  initDatabase,
  getDatabase,
  getCurrentSchemaVersion,
  MIGRATIONS,
  closeDatabase,
} = require('../main/db');
const { assertOrThrow, assertEqualOrThrow } = require('./helpers/test-setup');

const LATEST = () => MIGRATIONS[MIGRATIONS.length - 1].version;

function extrasColumn(db: any): { name: string; type: string; notnull: number } | undefined {
  return (db.prepare('PRAGMA table_info(cash_closures)').all() as any[]).find(
    (col) => col.name === 'extras_json',
  );
}

function insertClosure(db: any, zNumber: number, date: string, extras?: string) {
  const columns =
    'scope,business_date,period_start,period_end,opening_float_cents,expected_cash_cents,counted_cash_cents,variance_cents,gross_collected_cents,refunded_cents,net_collected_cents,bill_count,refund_count,z_number,closed_by';
  const values = `'day','${date}','${date} 00:00:00','${date} 23:59:59',0,0,0,0,0,0,0,0,0,${zNumber},'owner-1'`;
  if (extras === undefined) {
    db.prepare(`INSERT INTO cash_closures (${columns}) VALUES (${values})`).run();
  } else {
    db.prepare(`INSERT INTO cash_closures (${columns},extras_json) VALUES (${values},?)`).run(
      extras,
    );
  }
}

function seedOwner(db: any) {
  db.prepare(
    `INSERT INTO users (id, name, email, password, role, is_active, created_at, updated_at) VALUES ('owner-1','Owner','o@t.local','x','owner',1,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)`,
  ).run();
}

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
  assertOrThrow(
    original.some((m: any) => m.version === 142),
    'migration 142 is registered',
  );

  console.log('Fresh install');
  initDatabase();
  let db = getDatabase();
  assertEqualOrThrow(getCurrentSchemaVersion(), LATEST(), 'schema reaches latest');
  const fresh = extrasColumn(db);
  assertOrThrow(!!fresh, 'extras_json exists');
  assertEqualOrThrow(fresh?.type, 'TEXT', 'extras_json is TEXT');
  assertEqualOrThrow(fresh?.notnull, 0, 'extras_json is nullable');
  closeDatabase();
  fs.rmSync(activeTestDir, { recursive: true, force: true });

  console.log('Upgrade from v141');
  activeTestDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-migration-v142-b-'));
  MIGRATIONS.length = 0;
  MIGRATIONS.push(...original.filter((m: any) => m.version <= 141));
  initDatabase();
  db = getDatabase();
  assertEqualOrThrow(getCurrentSchemaVersion(), 141, 'store starts at v141');
  assertOrThrow(!extrasColumn(db), 'no extras_json before the upgrade');
  seedOwner(db);
  insertClosure(db, 1, '2026-09-05');

  MIGRATIONS.length = 0;
  MIGRATIONS.push(...original);
  runPending();
  assertEqualOrThrow(getCurrentSchemaVersion(), LATEST(), 'upgrade reaches latest');
  assertOrThrow(!!extrasColumn(db), 'extras_json added by the upgrade');
  const legacy = db.prepare('SELECT z_number, extras_json FROM cash_closures').get() as any;
  assertEqualOrThrow(legacy.z_number, 1, 'existing closure is preserved');
  assertEqualOrThrow(legacy.extras_json, null, 'existing closure has NULL extras');
  insertClosure(db, 2, '2026-09-06', '{"discountCents":1}');
  const stored = db
    .prepare('SELECT extras_json FROM cash_closures WHERE z_number = 2')
    .get() as any;
  assertEqualOrThrow(stored.extras_json, '{"discountCents":1}', 'new closure stores extras');

  console.log('Re-running the migration');
  const migration142 = original.find((m: any) => m.version === 142);
  migration142.up();
  assertEqualOrThrow(
    (db.prepare('PRAGMA table_info(cash_closures)').all() as any[]).filter(
      (col) => col.name === 'extras_json',
    ).length,
    1,
    'running it again leaves one column',
  );
  closeDatabase();
  fs.rmSync(activeTestDir, { recursive: true, force: true });

  console.log('\nall migration v142 checks passed');
}

main();
