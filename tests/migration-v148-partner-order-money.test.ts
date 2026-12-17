/**
 * Migration 148 is additive: an upgrade from v147 keeps existing rows, adds partner_order_money
 * with integer minor-unit columns, and re-running is a no-op. Migration 161 adds the empty rider
 * cash ledger the same way.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/migration-v148-partner-order-money.test.ts
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');

const activeTestDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-migration-v148-'));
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

const tableExists = (db: any, name: string) =>
  !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);

function main() {
  const original = MIGRATIONS.slice();
  assertOrThrow(
    original.some((m: any) => m.version === 148),
    'migration 148 is registered',
  );
  const latest = original[original.length - 1].version;

  MIGRATIONS.length = 0;
  MIGRATIONS.push(...original.filter((m: any) => m.version <= 147));
  initDatabase();
  const db = getDatabase();
  assertEqualOrThrow(getCurrentSchemaVersion(), 147, 'store starts at v147');
  assertOrThrow(!tableExists(db, 'partner_order_money'), 'table absent before');
  assertOrThrow(!tableExists(db, 'partner_rider_cash'), 'rider cash ledger absent before');
  const owner = seedOwnerUser(db);
  db.prepare(
    `INSERT INTO orders (order_number, user_id, type, status, subtotal, tax_amount, total, created_at, updated_at)
     VALUES ('LEGACY-1', ?, 'takeaway', 'completed', 10, 0, 10, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
  ).run(owner.userId);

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
  assertOrThrow(tableExists(db, 'partner_order_money'), 'table created');
  const cols = (db.prepare('PRAGMA table_info(partner_order_money)').all() as any[]).map(
    (c) => c.name,
  );
  for (const col of [
    'commission_minor',
    'delivery_cost_minor',
    'rider_cash_returned_minor',
    'payout_expected_minor',
  ])
    assertOrThrow(cols.includes(col), `column ${col}`);
  assertEqualOrThrow(
    db.prepare("SELECT total FROM orders WHERE order_number = 'LEGACY-1'").get().total,
    10,
    'existing order preserved',
  );

  for (const table of ['partner_rider_cash', 'partner_rider_cash_movements']) {
    assertOrThrow(tableExists(db, table), `${table} created`);
    assertEqualOrThrow(db.prepare(`SELECT COUNT(*) c FROM ${table}`).get().c, 0, 'no backfill');
  }

  original.find((m: any) => m.version === 148).up();
  original.find((m: any) => m.version === 161).up();
  assertEqualOrThrow(db.prepare('SELECT COUNT(*) c FROM orders').get().c, 1, 're-run is a no-op');

  closeDatabase();
  fs.rmSync(activeTestDir, { recursive: true, force: true });
  console.log('all migration v148 checks passed');
}

main();
