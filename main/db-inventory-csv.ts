import type Database from 'better-sqlite3';

/** Undo ledger for supplies and recipes CSV imports (migration 143). */
export function createInventoryCsvBatchesTable(db: Database.Database): void {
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
