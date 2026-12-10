import type Database from 'better-sqlite3';

/** Undo ledger for supplies and recipes CSV imports (migration 143). */
export function csvBatches(db: Database.Database): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS inventory_csv_batches (
      id TEXT PRIMARY KEY,
      kind TEXT NOT NULL CHECK (kind IN ('supplies', 'recipes')),
      created_by TEXT NOT NULL,
      created_at TEXT NOT NULL,
      undone_at TEXT,
      payload TEXT NOT NULL
    );
  `);
}

const CUSTOMER_PROFILE_COLUMNS: [string, string][] = [
  ['birthday', 'TEXT'],
  ['anniversary', 'TEXT'],
  ['nickname', 'TEXT'],
  ['marketing_consent', 'INTEGER'],
  ['marketing_consent_at', 'TEXT'],
  ['marketing_consent_channel', 'TEXT'],
  ['dietary_note', 'TEXT'],
];

/** Migration 144: richer customer data, regular-customer vehicles and per-order drive-through details. */
export function profileDt(db: Database.Database): void {
  const existing = new Set(
    (db.prepare('PRAGMA table_info(customers)').all() as { name: string }[]).map((c) => c.name),
  );
  for (const [name, type] of CUSTOMER_PROFILE_COLUMNS) {
    if (!existing.has(name)) db.exec(`ALTER TABLE customers ADD COLUMN ${name} ${type}`);
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS customer_vehicles (
      id TEXT PRIMARY KEY,
      customer_id TEXT NOT NULL REFERENCES customers(id) ON DELETE CASCADE,
      plate TEXT,
      make TEXT,
      model TEXT,
      colour TEXT,
      nickname TEXT,
      is_default INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_customer_vehicles_customer ON customer_vehicles(customer_id);
    CREATE INDEX IF NOT EXISTS idx_customer_vehicles_plate ON customer_vehicles(plate COLLATE NOCASE);

    CREATE TABLE IF NOT EXISTS order_drive_through (
      order_id INTEGER PRIMARY KEY REFERENCES orders(id) ON DELETE CASCADE,
      lane TEXT,
      call_out_name TEXT,
      vehicle_colour TEXT,
      vehicle_make TEXT,
      vehicle_model TEXT,
      vehicle_plate TEXT,
      customer_vehicle_id TEXT,
      arrived_at TEXT,
      handed_off_at TEXT,
      created_at TEXT NOT NULL
    );
  `);
}
