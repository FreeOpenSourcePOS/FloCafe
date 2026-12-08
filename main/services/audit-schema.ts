import type Database from 'better-sqlite3';

/**
 * Append-only audit trail. Rows leave only through the prune window that the
 * retention routine opens and closes inside one transaction.
 */
export function createAuditLogSchema(target: Database.Database): void {
  target.exec(`
    CREATE TABLE IF NOT EXISTS audit_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      occurred_at TEXT NOT NULL,
      actor_type TEXT NOT NULL CHECK (actor_type IN ('staff', 'api_key', 'channel', 'system')),
      actor_id TEXT,
      actor_name TEXT,
      actor_role TEXT,
      category TEXT NOT NULL,
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT,
      entity_name TEXT,
      severity TEXT NOT NULL CHECK (severity IN ('info', 'notable', 'critical')),
      outcome TEXT NOT NULL CHECK (outcome IN ('success', 'failure', 'denied', 'rate_limited')),
      source TEXT NOT NULL,
      terminal TEXT,
      amount REAL,
      order_ref TEXT,
      correlation_id TEXT,
      changes_json TEXT,
      details_json TEXT,
      search_text TEXT NOT NULL DEFAULT ''
    );
    CREATE INDEX IF NOT EXISTS idx_audit_log_time ON audit_log(occurred_at, id);
    CREATE INDEX IF NOT EXISTS idx_audit_log_actor ON audit_log(actor_id, occurred_at, id);
    CREATE INDEX IF NOT EXISTS idx_audit_log_entity
      ON audit_log(entity_type, entity_id, occurred_at, id);
    CREATE INDEX IF NOT EXISTS idx_audit_log_category ON audit_log(category, occurred_at, id);
    CREATE INDEX IF NOT EXISTS idx_audit_log_action ON audit_log(action, occurred_at, id);
    CREATE INDEX IF NOT EXISTS idx_audit_log_severity ON audit_log(severity, occurred_at, id);
    CREATE INDEX IF NOT EXISTS idx_audit_log_order
      ON audit_log(order_ref, occurred_at, id) WHERE order_ref IS NOT NULL;

    CREATE TABLE IF NOT EXISTS audit_prune_window (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      prune_before TEXT NOT NULL
    );

    CREATE TRIGGER IF NOT EXISTS trg_audit_log_no_update BEFORE UPDATE ON audit_log
    BEGIN
      SELECT RAISE(ABORT, 'audit_log is append-only');
    END;
    CREATE TRIGGER IF NOT EXISTS trg_audit_log_no_replace BEFORE INSERT ON audit_log
    WHEN NEW.id IS NOT NULL AND EXISTS (SELECT 1 FROM audit_log WHERE id = NEW.id)
    BEGIN
      SELECT RAISE(ABORT, 'audit_log is append-only');
    END;
    CREATE TRIGGER IF NOT EXISTS trg_audit_log_no_delete BEFORE DELETE ON audit_log
    WHEN NOT EXISTS (SELECT 1 FROM audit_prune_window WHERE OLD.occurred_at < prune_before)
    BEGIN
      SELECT RAISE(ABORT, 'audit_log is append-only');
    END;

    CREATE INDEX IF NOT EXISTS idx_order_audit_log_time ON order_audit_log(created_at, id);
    CREATE INDEX IF NOT EXISTS idx_auth_audit_log_time ON auth_audit_log(created_at, id);
    CREATE INDEX IF NOT EXISTS idx_tax_config_audit_time ON tax_config_audit(created_at, id);
  `);
  try {
    target.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS audit_log_fts USING fts5(
        search_text,
        content='audit_log',
        content_rowid='id',
        tokenize='trigram'
      );
      CREATE TRIGGER IF NOT EXISTS trg_audit_log_search_ai AFTER INSERT ON audit_log BEGIN
        INSERT INTO audit_log_fts(rowid, search_text) VALUES (new.id, new.search_text);
      END;
      CREATE TRIGGER IF NOT EXISTS trg_audit_log_search_ad AFTER DELETE ON audit_log BEGIN
        INSERT INTO audit_log_fts(audit_log_fts, rowid, search_text)
        VALUES ('delete', old.id, old.search_text);
      END;
      INSERT INTO audit_log_fts(audit_log_fts) VALUES ('rebuild');
    `);
  } catch (error) {
    // Search falls back to LIKE when this SQLite build has no FTS5 trigram support.
    console.warn('[DB] Audit full-text index unavailable:', error);
  }
}

/** Composite index for category + severity audit filters ordered by (occurred_at, id). */
export function createAuditLogCategorySeverityIndex(target: Database.Database): void {
  target.exec(`
    CREATE INDEX IF NOT EXISTS idx_audit_log_category_severity
      ON audit_log(category, severity, occurred_at, id);
  `);
}
