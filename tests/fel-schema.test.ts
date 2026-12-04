/**
 * FEL schema: documents, access-number ranges and contingency events.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/fel-schema.test.ts
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-fel-schema-'));
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron')
    return { app: { isPackaged: true, getPath: () => userData, getVersion: () => 'test' } };
  return originalLoad.apply(this, [request, parent, isMain]);
};
process.env.NODE_ENV = 'test';
process.env.FLO_E2E_DB_PATH = path.join(userData, 'flo.db');

const { assertOrThrow, assertEqualOrThrow } = require('./helpers/test-setup');
const dbModule = require('../main/db');

const FEL_TABLES = ['fel_documents', 'fel_access_number_ranges', 'fel_contingency_events'];

function tableExists(name: string): boolean {
  return !!dbModule
    .getDatabase()
    .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(name);
}

function insertBill(): number {
  const ts = new Date().toISOString();
  const db = dbModule.getDatabase();
  const order = db
    .prepare(
      `INSERT INTO orders (order_number, status, created_at, updated_at) VALUES (?, 'completed', ?, ?)`,
    )
    .run(`ORD-${Math.random()}`, ts, ts);
  const bill = db
    .prepare(
      `INSERT INTO bills (bill_number, order_id, total, created_at, updated_at) VALUES (?, ?, 10, ?, ?)`,
    )
    .run(`B-${Math.random()}`, order.lastInsertRowid, ts, ts);
  return Number(bill.lastInsertRowid);
}

function insertFelDocument(billId: number, overrides: Record<string, unknown> = {}): void {
  const ts = new Date().toISOString();
  const row: Record<string, unknown> = {
    bill_id: billId,
    sequence: 0,
    referencia: `FC-test0001-${billId}-0`,
    nit_emisor: '1234567',
    tipo_doc: 1,
    establecimiento: 1,
    maquina: '1',
    receptor_nit: 'CF',
    total: '10.00',
    status: 'pending',
    created_at: ts,
    updated_at: ts,
    ...overrides,
  };
  const cols = Object.keys(row);
  dbModule
    .getDatabase()
    .prepare(
      `INSERT INTO fel_documents (${cols.join(', ')}) VALUES (${cols.map((c) => '@' + c).join(', ')})`,
    )
    .run(row);
}

function throws(fn: () => void): boolean {
  try {
    fn();
    return false;
  } catch {
    return true;
  }
}

function run(): void {
  const { MIGRATIONS } = dbModule;
  const latest = MIGRATIONS[MIGRATIONS.length - 1].version;

  // Upgrade path: stop at v138, add a bill, then apply v139.
  const felIndex = MIGRATIONS.findIndex((m: { version: number }) => m.version === 139);
  assertOrThrow(felIndex >= 0, 'migration v139 is registered');
  assertEqualOrThrow(MIGRATIONS[felIndex].name, 'add_fel_schema', 'v139 is add_fel_schema');
  const felMigrations = MIGRATIONS.splice(felIndex);
  try {
    dbModule.initDatabase();
    assertEqualOrThrow(dbModule.getCurrentSchemaVersion(), 138, 'store stops at v138');
    for (const t of FEL_TABLES) assertOrThrow(!tableExists(t), `${t} absent at v138`);
    insertBill();
  } finally {
    MIGRATIONS.push(...felMigrations);
  }
  dbModule.closeDatabase();
  dbModule.initDatabase();
  const db = dbModule.getDatabase();
  assertEqualOrThrow(
    (db.prepare('SELECT COUNT(*) AS n FROM bills').get() as { n: number }).n,
    1,
    'upgrade from 138 keeps bills',
  );
  assertEqualOrThrow(db.pragma('user_version', { simple: true }), latest, 'user_version is latest');
  for (const t of FEL_TABLES) assertOrThrow(tableExists(t), `${t} exists after upgrade`);
  console.log('ok - upgrade from 138 keeps bills and adds fel tables');

  // Fresh database.
  dbModule.closeDatabase();
  fs.rmSync(process.env.FLO_E2E_DB_PATH as string, { force: true });
  fs.rmSync(`${process.env.FLO_E2E_DB_PATH}-wal`, { force: true });
  fs.rmSync(`${process.env.FLO_E2E_DB_PATH}-shm`, { force: true });
  dbModule.initDatabase();
  assertEqualOrThrow(
    dbModule.getDatabase().pragma('user_version', { simple: true }),
    latest,
    'fresh database at the latest user_version',
  );
  for (const t of FEL_TABLES) assertOrThrow(tableExists(t), `${t} exists on fresh database`);
  console.log('ok - fresh database has fel tables at the latest user_version');

  const billId = insertBill();
  insertFelDocument(billId);
  assertOrThrow(
    throws(() => insertFelDocument(billId, { sequence: 1, referencia: 'FC-x-1', status: 'foo' })),
    'unknown status is rejected',
  );
  console.log('ok - status check rejects unknown status');

  assertOrThrow(
    throws(() => insertFelDocument(billId, { sequence: 1 })),
    'duplicate referencia per emisor is rejected',
  );
  insertFelDocument(billId, { sequence: 1, referencia: 'FC-other', nit_emisor: '7654321' });
  assertOrThrow(
    throws(() => insertFelDocument(billId, { referencia: 'FC-dup-seq' })),
    'duplicate (bill_id, sequence) is rejected',
  );
  console.log('ok - duplicate referencia per emisor is rejected');

  insertFelDocument(billId, { sequence: 2, referencia: 'FC-a1', numero_acceso: 100000000 });
  assertOrThrow(
    throws(() =>
      insertFelDocument(billId, { sequence: 3, referencia: 'FC-a2', numero_acceso: 100000000 }),
    ),
    'duplicate numero_acceso per emisor is rejected',
  );
  insertFelDocument(billId, { sequence: 3, referencia: 'FC-n1' });
  insertFelDocument(billId, { sequence: 4, referencia: 'FC-n2' });
  console.log('ok - numero_acceso uniqueness is partial');

  const rdb = dbModule.getDatabase();
  const insertRange = (from: number, to: number, est: number) =>
    rdb
      .prepare(
        `INSERT INTO fel_access_number_ranges (establecimiento, range_from, range_to, next_value, updated_at) VALUES (?, ?, ?, ?, ?)`,
      )
      .run(est, from, to, from, new Date().toISOString());
  insertRange(100000000, 100000999, 1);
  assertOrThrow(
    throws(() => insertRange(99999999, 100000999, 2)),
    'range below 9 digits rejected',
  );
  assertOrThrow(
    throws(() => insertRange(200000000, 100000000, 3)),
    'inverted range rejected',
  );
  assertOrThrow(
    throws(() => insertRange(100000000, 1000000000, 4)),
    'range above 9 digits rejected',
  );
  console.log('ok - access number range check');

  rdb
    .prepare(
      `INSERT INTO fel_contingency_events (establecimiento, started_at, motivo) VALUES (1, ?, 'sin internet')`,
    )
    .run(new Date().toISOString());
  const ev = rdb.prepare('SELECT document_count FROM fel_contingency_events').get() as {
    document_count: number;
  };
  assertEqualOrThrow(ev.document_count, 0, 'document_count defaults to 0');
  console.log('ok - contingency event defaults');
}

try {
  run();
  dbModule.closeDatabase();
  process.exit(0);
} catch (error) {
  console.error(error);
  process.exit(1);
}
