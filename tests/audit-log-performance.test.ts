/**
 * Filtered audit queries use composite/FTS indexes (EXPLAIN QUERY PLAN) and stay under
 * 300 ms at both the 50k CI scale and FLO_PERF_FULL=1 (1,000,000 rows).
 *
 * Usage:
 *   node tests/run-electron-node-test.cjs tests/audit-log-performance.test.ts
 *   FLO_PERF_FULL=1 node tests/run-electron-node-test.cjs tests/audit-log-performance.test.ts
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-audit-perf-'));
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron')
    return { app: { isPackaged: true, getPath: () => testDir, getVersion: () => 'test' } };
  return originalLoad.apply(this, arguments as any);
};
process.env.NODE_ENV = 'test';

const { initTestDb, assertOrThrow, assertEqualOrThrow } = require('./helpers/test-setup');
const { queryAudit, parseAuditFilters } = require('../main/services/audit-query');
const { closeDatabase } = require('../main/db');

const FULL_STRESS = process.env.FLO_PERF_FULL === '1';
const ROWS = FULL_STRESS ? 1_000_000 : 50_000;
const BUDGET_MS = 300;
// Keep rare-event and entity populations at ~200-250 rows in both CI and full-scale modes
// so every filter case exercises full 50-row pages and cursor pagination identically.
const RARE_MOD = FULL_STRESS ? 5_000 : 250;
const ENTITY_MOD = FULL_STRESS ? 4_000 : 200;
const ENTITY_ID = FULL_STRESS ? '1234' : '134';
const NEEDLE_ROW = Math.floor(ROWS / 2);

type AuditCase = {
  label: string;
  query: Record<string, string>;
  viewer: { canViewSecurity: boolean };
  expected?: number;
  expectedPlan: RegExp;
  forbidTempBTree?: boolean;
};

function hasFullAuditTableScan(details: string[]): boolean {
  return details.some((detail) =>
    /\bSCAN\s+(?:a|audit_log)(?:\s|$)(?!USING\s+(?:COVERING\s+)?INDEX)/i.test(detail),
  );
}

function main() {
  console.log(
    `Audit log performance test (${ROWS.toLocaleString()} rows${FULL_STRESS ? ', FLO_PERF_FULL=1' : ''})`,
  );
  console.log('='.repeat(50));
  const db = initTestDb();

  const seedStarted = Date.now();
  // One entry every 30 seconds spread across actors, actions and entities.
  db.exec(`
    WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${ROWS})
    INSERT INTO audit_log (
      occurred_at, actor_type, actor_id, actor_name, actor_role, category, action,
      entity_type, entity_id, entity_name, severity, outcome, source, terminal, amount, search_text
    )
    SELECT
      datetime('2025-01-01', '+' || (i * 30) || ' seconds'),
      'staff', 'user-' || (i % 25), 'Person ' || (i % 25),
      CASE i % 3 WHEN 0 THEN 'owner' WHEN 1 THEN 'manager' ELSE 'cashier' END,
      CASE WHEN i % 10 = 0 THEN 'security' WHEN i % 2 = 0 THEN 'catalog' ELSE 'orders' END,
      CASE WHEN i % 10 = 0 THEN 'auth.login' WHEN i % ${RARE_MOD} = 1 THEN 'product.deleted'
           WHEN i % 2 = 0 THEN 'product.updated' ELSE 'order.created' END,
      CASE WHEN i % 2 = 0 THEN 'product' ELSE 'order' END,
      CAST(i % ${ENTITY_MOD} AS TEXT), 'Item ' || (i % ${ENTITY_MOD}),
      CASE WHEN i % ${RARE_MOD} = 1 THEN 'critical' ELSE 'info' END,
      'success', 'pos', '192.168.1.' || (i % 20), i % 900,
      'order.created item ' || (i % ${ENTITY_MOD}) || ' person ' || (i % 25) ||
        CASE WHEN i = ${NEEDLE_ROW} THEN ' uniqueneedle' ELSE '' END
    FROM n
  `);
  console.log(`  seeded ${ROWS} rows in ${((Date.now() - seedStarted) / 1000).toFixed(1)}s`);
  db.exec('ANALYZE');
  // Warm SQLite's sqlite_stat1 reload and read snapshot before timing queries.
  queryAudit(parseAuditFilters({}), { canViewSecurity: true }, { limit: 1 }, db);

  // Capture EXPLAIN QUERY PLAN for every audit_log query outside the timed queryAudit call.
  const origPrepare = db.prepare.bind(db);
  const capturedQueries: Array<{ sql: string; params: unknown[] }> = [];
  const instrumentedDb = new Proxy(db, {
    get(target, prop, receiver) {
      if (prop === 'prepare') {
        return (sql: string) => {
          const stmt = origPrepare(sql);
          if (!sql.includes('FROM audit_log a')) return stmt;
          return new Proxy(stmt, {
            get(stmtTarget, stmtProp, stmtReceiver) {
              if (stmtProp === 'all') {
                return (...params: unknown[]) => {
                  capturedQueries.push({ sql, params });
                  return stmtTarget.all(...params);
                };
              }
              const value = Reflect.get(stmtTarget, stmtProp, stmtReceiver);
              return typeof value === 'function' ? value.bind(stmtTarget) : value;
            },
          });
        };
      }
      const value = Reflect.get(target, prop, receiver);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });

  const owner = { canViewSecurity: true };
  const manager = { canViewSecurity: false };
  const cases: AuditCase[] = [
    {
      label: 'unfiltered',
      query: {},
      viewer: owner,
      expectedPlan: /USING INDEX idx_audit_log_time\b/,
      forbidTempBTree: true,
    },
    {
      label: 'security hidden',
      query: {},
      viewer: manager,
      expectedPlan: /USING INDEX idx_audit_log_time\b/,
      forbidTempBTree: true,
    },
    {
      label: 'rare action',
      query: { action: 'product.deleted' },
      viewer: owner,
      expectedPlan: /SEARCH a USING INDEX idx_audit_log_action\b/,
      forbidTempBTree: true,
    },
    {
      label: 'category and severity',
      query: { category: 'orders', severity: 'critical' },
      viewer: manager,
      expectedPlan: /SEARCH a USING INDEX idx_audit_log_category_severity\b/,
      forbidTempBTree: true,
    },
    {
      label: 'one actor',
      query: { actor: 'user-7' },
      viewer: owner,
      expectedPlan: /SEARCH a USING INDEX idx_audit_log_actor\b/,
      forbidTempBTree: true,
    },
    {
      label: 'one entity',
      query: { entity_type: 'product', entity_id: ENTITY_ID },
      viewer: owner,
      expectedPlan: /SEARCH a USING INDEX idx_audit_log_entity\b/,
    },
    {
      label: 'date range',
      query: { preset: 'custom', from: '2025-01-05', to: '2025-01-10' },
      viewer: owner,
      expectedPlan: /SEARCH a USING INDEX idx_audit_log_time\b/,
      forbidTempBTree: true,
    },
    {
      label: 'amount range',
      query: { amount_min: '100', amount_max: '110' },
      viewer: owner,
      expectedPlan: /USING INDEX idx_audit_log_time\b/,
      forbidTempBTree: true,
    },
    {
      label: 'terminal',
      query: { terminal: '192.168.1.5' },
      viewer: owner,
      expectedPlan: /USING INDEX idx_audit_log_time\b/,
      forbidTempBTree: true,
    },
    {
      label: 'rare search term',
      query: { q: 'uniqueneedle' },
      viewer: owner,
      expected: 1,
      expectedPlan: /audit_log_fts/,
    },
    {
      label: 'common search term',
      query: { q: 'person' },
      viewer: owner,
      expectedPlan: /USING INDEX idx_audit_log_time\b/,
      forbidTempBTree: true,
    },
    {
      label: 'search with filters',
      query: { q: `item ${ENTITY_ID}`, category: 'catalog' },
      viewer: owner,
      expectedPlan: /audit_log_fts/,
    },
    {
      label: 'oldest first',
      query: { order: 'oldest' },
      viewer: owner,
      expectedPlan: /USING INDEX idx_audit_log_time\b/,
      forbidTempBTree: true,
    },
    {
      label: 'after hours',
      query: { time_from: '23:00', time_to: '06:00' },
      viewer: owner,
      expectedPlan: /USING INDEX idx_audit_log_time\b/,
      forbidTempBTree: true,
    },
  ];

  let slowest = 0;
  for (const { label, query, viewer, expected, expectedPlan, forbidTempBTree } of cases) {
    const filters = parseAuditFilters(query);
    capturedQueries.length = 0;

    const started = performance.now();
    const page = queryAudit(filters, viewer, { limit: 50 }, instrumentedDb);
    const first = performance.now() - started;
    assertEqualOrThrow(page.entries.length, expected ?? 50, `${label} returns a full page`);

    const expectSecondPage = expected === undefined;
    assertEqualOrThrow(
      Boolean(page.next_cursor),
      expectSecondPage,
      `${label} next_cursor presence matches expected pagination`,
    );

    let second = 0;
    if (page.next_cursor) {
      const again = performance.now();
      const secondPage = queryAudit(
        filters,
        viewer,
        { limit: 50, cursor: page.next_cursor },
        instrumentedDb,
      );
      second = performance.now() - again;
      assertOrThrow(secondPage.entries.length > 0, `${label} cursor page returns entries`);
    }

    assertEqualOrThrow(
      capturedQueries.length,
      expectSecondPage ? 2 : 1,
      `${label} queried audit_log the expected number of pages`,
    );
    for (const [pageIdx, captured] of capturedQueries.entries()) {
      const planRows = origPrepare(`EXPLAIN QUERY PLAN ${captured.sql}`).all(
        ...captured.params,
      ) as Array<{ detail: string }>;
      const details = planRows.map((row) => row.detail);
      const planText = details.join(' | ');
      assertOrThrow(
        !hasFullAuditTableScan(details),
        `${label} (page ${pageIdx + 1}) must not full-scan audit_log (plan: ${planText})`,
      );
      assertOrThrow(
        expectedPlan.test(planText),
        `${label} (page ${pageIdx + 1}) uses expected index plan ${expectedPlan} (plan: ${planText})`,
      );
      if (forbidTempBTree) {
        assertOrThrow(
          !/USE TEMP B-TREE FOR ORDER BY/i.test(planText),
          `${label} (page ${pageIdx + 1}) avoids TEMP B-TREE sort (plan: ${planText})`,
        );
      }
    }

    const worst = Math.max(first, second);
    slowest = Math.max(slowest, worst);
    assertOrThrow(worst < BUDGET_MS, `${label}: ${worst.toFixed(1)} ms is under ${BUDGET_MS} ms`);
  }
  console.log(`\nSlowest filtered page: ${slowest.toFixed(1)} ms`);
  closeDatabase();
  fs.rmSync(testDir, { recursive: true, force: true });
}

try {
  main();
  process.exit(0);
} catch (error) {
  console.error(error);
  process.exit(1);
}
