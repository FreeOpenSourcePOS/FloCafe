/**
 * Migration 162 adds idx_ai_tool_calls_created_status (created_at, status) on ai_tool_calls:
 * upgrading from v161 keeps all existing rows intact, runs idempotently, and lets daily telemetry
 * window queries seek the time range rather than scanning the full table.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/migration-v162-ai-tool-calls-index.test.ts
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');

const activeTestDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-migration-v162-'));
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron') {
    return {
      app: {
        isPackaged: true,
        getPath: () => activeTestDir,
        getVersion: () => 'test',
      },
    };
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

const indexExists = (db: any, name: string) =>
  !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'index' AND name = ?").get(name);

function explainPlan(db: any, sql: string): string {
  return (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as { detail: string }[])
    .map((row) => row.detail)
    .join(' ');
}

function main() {
  const original = MIGRATIONS.slice();
  assertOrThrow(
    original.some((m: any) => m.version === 162),
    'migration 162 is registered',
  );
  const latest = original[original.length - 1].version;

  MIGRATIONS.length = 0;
  MIGRATIONS.push(...original.filter((m: any) => m.version <= 161));
  initDatabase();
  const db = getDatabase();
  assertEqualOrThrow(getCurrentSchemaVersion(), 161, 'store starts at v161');
  assertOrThrow(
    !indexExists(db, 'idx_ai_tool_calls_created_status'),
    'time-range index absent before v162',
  );

  const owner = seedOwnerUser(db);
  const insert = db.prepare(
    `INSERT INTO ai_tool_calls (id, user_id, tool_id, status, created_at)
     VALUES (?, ?, 'orders.search', ?, ?)`,
  );
  insert.run(
    'call-recent-ok',
    owner.userId,
    'ok',
    new Date().toISOString().replace('T', ' ').slice(0, 19),
  );
  insert.run(
    'call-recent-error',
    owner.userId,
    'error',
    new Date().toISOString().replace('T', ' ').slice(0, 19),
  );
  insert.run('call-old-ok', owner.userId, 'ok', '2026-01-01 00:00:00');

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
  assertOrThrow(
    indexExists(db, 'idx_ai_tool_calls_created_status'),
    'time-range index created by v162',
  );

  assertEqualOrThrow(
    db.prepare('SELECT COUNT(*) AS c FROM ai_tool_calls').get().c,
    3,
    'all pre-existing and older rows survive unchanged',
  );

  const totalPlan = explainPlan(
    db,
    "SELECT COUNT(*) AS n FROM ai_tool_calls WHERE created_at >= datetime('now', '-1 day')",
  );
  const failedPlan = explainPlan(
    db,
    "SELECT COUNT(*) AS n FROM ai_tool_calls WHERE created_at >= datetime('now', '-1 day') AND status IN ('error', 'timeout', 'invalid')",
  );
  assertOrThrow(
    totalPlan.includes('SEARCH ai_tool_calls') &&
      totalPlan.includes('idx_ai_tool_calls_created_status'),
    `daily total query uses created_at range index (got: ${totalPlan})`,
  );
  assertOrThrow(
    failedPlan.includes('SEARCH ai_tool_calls') &&
      failedPlan.includes('idx_ai_tool_calls_created_status'),
    `daily failed query uses created_at range index (got: ${failedPlan})`,
  );

  original.find((m: any) => m.version === 162).up();
  assertEqualOrThrow(
    db.prepare('SELECT COUNT(*) AS c FROM ai_tool_calls').get().c,
    3,
    're-running v162 is an idempotent no-op preserving rows',
  );

  closeDatabase();
  fs.rmSync(activeTestDir, { recursive: true, force: true });
  console.log('all migration v162 checks passed');
}

main();
