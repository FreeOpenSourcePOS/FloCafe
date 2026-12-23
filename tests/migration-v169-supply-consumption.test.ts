/**
 * Migration 169 rebuilds supply_movements so it accepts daily use. Covers the upgrade from v168 with
 * existing history, a second run, and a fresh database.
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-migration-v169-'));
Module._load = function (request: string) {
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
const { supplyConsumption } = require('../main/db-extra-migrations');
const { assertOrThrow, assertEqualOrThrow } = require('./helpers/test-setup');

const schemaOf = (db: any) => ({
  columns: (db.pragma('table_info(supply_movements)') as any[]).map((c) => c.name).sort(),
  indexes: (db.pragma('index_list(supply_movements)') as any[]).map((i) => i.name).sort(),
});

function main() {
  const original = MIGRATIONS.slice();
  MIGRATIONS.length = 0;
  MIGRATIONS.push(...original.filter((m: any) => m.version <= 168));
  initDatabase();
  let db = getDatabase();
  assertEqualOrThrow(getCurrentSchemaVersion(), 168, 'store starts at v168');
  const before = schemaOf(db);
  db.exec(`
    INSERT INTO users (id, name, email, password, role) VALUES ('u1', 'Owner', 'o@test.local', 'x', 'owner');
    INSERT INTO supplies (id, name, base_unit, stock_quantity, unit_cost) VALUES ('s1', 'Milk', 'l', 8, 1.5);
    INSERT INTO supply_movements (id, supply_id, quantity_delta, movement_type, unit, stock_after, reason, actor_user_id, unit_cost, total_cost, unit_cost_after, created_at)
      VALUES (4, 's1', 10, 'receive', 'l', 10, NULL, 'u1', 1.5, 15, 1.5, '2026-01-01T00:00:00.000Z'),
             (9, 's1', -2, 'waste', 'l', 8, 'Spilled', 'u1', NULL, NULL, 1.5, '2026-01-02T00:00:00.000Z');
  `);
  const history = JSON.stringify(db.prepare('SELECT * FROM supply_movements ORDER BY id').all());
  const insertUse = () =>
    db
      .prepare(
        `INSERT INTO supply_movements (supply_id, quantity_delta, movement_type, unit, stock_after, actor_user_id)
         VALUES ('s1', -1, 'consumption', 'l', 7, 'u1')`,
      )
      .run();
  let refused = false;
  try {
    insertUse();
  } catch {
    refused = true;
  }
  assertOrThrow(refused, 'v168 refuses daily use');

  MIGRATIONS.length = 0;
  MIGRATIONS.push(...original);
  const migration = original.find((m: any) => m.version === 169);
  db.transaction(() => migration.up())();
  assertEqualOrThrow(
    JSON.stringify(db.prepare('SELECT * FROM supply_movements ORDER BY id').all()),
    history,
    'every existing movement is kept unchanged',
  );
  assertEqualOrThrow(JSON.stringify(schemaOf(db)), JSON.stringify(before), 'columns and indexes');
  assertEqualOrThrow(insertUse().lastInsertRowid, 10, 'daily use is accepted and ids continue');
  assertEqualOrThrow(db.pragma('foreign_key_check').length, 0, 'no broken references');
  supplyConsumption(db);
  assertEqualOrThrow(
    db.prepare('SELECT COUNT(*) AS n FROM supply_movements').get().n,
    3,
    'a second run changes nothing',
  );
  closeDatabase();

  fs.rmSync(testDir, { recursive: true, force: true });
  fs.mkdirSync(testDir, { recursive: true });
  initDatabase();
  db = getDatabase();
  assertEqualOrThrow(
    JSON.stringify(schemaOf(db)),
    JSON.stringify(before),
    'a fresh database has the same table',
  );
  closeDatabase();
  fs.rmSync(testDir, { recursive: true, force: true });
  console.log('Migration 169: all checks passed');
}

try {
  main();
} catch (error) {
  console.error(error);
  process.exit(1);
}
