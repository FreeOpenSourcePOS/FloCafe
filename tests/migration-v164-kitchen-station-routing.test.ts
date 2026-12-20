/**
 * Migration 164 adds kitchen_stations.routing_mode and product_ids. Covers the upgrade path from
 * v163 (existing stations untouched, mode derived from categories) and a fresh database.
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-migration-v164-'));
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
const { effectiveStationRoutingMode } = require('../main/services/station-routing-mode');
const { assertOrThrow, assertEqualOrThrow } = require('./helpers/test-setup');

const columns = (db: any) =>
  new Set(
    (db.prepare('PRAGMA table_info(kitchen_stations)').all() as { name: string }[]).map(
      (c) => c.name,
    ),
  );

function main() {
  const original = MIGRATIONS.slice();
  assertOrThrow(
    original.some((m: any) => m.version === 164),
    'migration 164 is registered',
  );
  const latest = original[original.length - 1].version;

  MIGRATIONS.length = 0;
  MIGRATIONS.push(...original.filter((m: any) => m.version <= 163));
  initDatabase();
  const db = getDatabase();
  assertEqualOrThrow(getCurrentSchemaVersion(), 163, 'store starts at v163');
  assertOrThrow(!columns(db).has('routing_mode'), 'routing_mode absent before v164');
  assertOrThrow(!columns(db).has('product_ids'), 'product_ids absent before v164');
  db.prepare(
    `INSERT INTO kitchen_stations (id, name, category_ids) VALUES ('k-picked', 'Grill', '["c1"]'), ('k-rest', 'Pass', NULL), ('k-empty', 'Bar', '[]')`,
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
  assertOrThrow(columns(db).has('routing_mode') && columns(db).has('product_ids'), 'columns added');
  const rows = db.prepare('SELECT * FROM kitchen_stations ORDER BY id').all() as any[];
  assertEqualOrThrow(rows.length, 3, 'existing stations are kept');
  for (const row of rows) {
    assertEqualOrThrow(row.routing_mode, null, `${row.id} is not backfilled`);
    assertEqualOrThrow(row.product_ids, null, `${row.id} has no item picks`);
  }
  const mode = (id: string) => effectiveStationRoutingMode(rows.find((r) => r.id === id));
  assertEqualOrThrow(mode('k-picked'), 'selected', 'categories derive the picked mode');
  assertEqualOrThrow(mode('k-rest'), 'rest', 'no categories derive the everything-else mode');
  assertEqualOrThrow(mode('k-empty'), 'rest', 'an empty list derives the everything-else mode');
  assertEqualOrThrow(
    effectiveStationRoutingMode({ routing_mode: 'all', category_ids: '["c1"]' }),
    'all',
    'a stored mode wins over categories',
  );
  assertEqualOrThrow(
    effectiveStationRoutingMode({ routing_mode: 'bogus', category_ids: '["c1"]' }),
    'selected',
    'an unknown stored mode is ignored',
  );

  original.find((m: any) => m.version === 164).up();
  assertEqualOrThrow(
    db.prepare('SELECT COUNT(*) AS c FROM kitchen_stations').get().c,
    3,
    're-running v164 is an idempotent no-op',
  );
  closeDatabase();

  fs.rmSync(testDir, { recursive: true, force: true });
  fs.mkdirSync(testDir, { recursive: true });
  initDatabase();
  const fresh = getDatabase();
  assertEqualOrThrow(getCurrentSchemaVersion(), latest, 'fresh database is at latest');
  assertOrThrow(
    columns(fresh).has('routing_mode') && columns(fresh).has('product_ids'),
    'fresh database has the routing columns',
  );
  closeDatabase();
  fs.rmSync(testDir, { recursive: true, force: true });
  console.log('all migration v164 checks passed');
}

main();
