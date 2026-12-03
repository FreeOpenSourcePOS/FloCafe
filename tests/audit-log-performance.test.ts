/**
 * A filtered audit page stays under 300 ms with one million entries.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/audit-log-performance.test.ts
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

const ROWS = 1_000_000;
const BUDGET_MS = 300;

function main() {
  console.log('Audit log performance test');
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
      CASE WHEN i % 10 = 0 THEN 'auth.login' WHEN i % 5000 = 1 THEN 'product.deleted'
           WHEN i % 2 = 0 THEN 'product.updated' ELSE 'order.created' END,
      CASE WHEN i % 2 = 0 THEN 'product' ELSE 'order' END,
      CAST(i % 4000 AS TEXT), 'Item ' || (i % 4000),
      CASE WHEN i % 5000 = 1 THEN 'critical' ELSE 'info' END,
      'success', 'pos', '192.168.1.' || (i % 20), i % 900,
      'order.created item ' || (i % 4000) || ' person ' || (i % 25) ||
        CASE WHEN i = 500000 THEN ' uniqueneedle' ELSE '' END
    FROM n
  `);
  console.log(`  seeded ${ROWS} rows in ${Math.round((Date.now() - seedStarted) / 1000)}s`);
  db.exec('ANALYZE');

  const owner = { canViewSecurity: true };
  const manager = { canViewSecurity: false };
  const cases: [string, Record<string, string>, typeof owner, number?][] = [
    ['unfiltered', {}, owner],
    ['security hidden', {}, manager],
    ['rare action', { action: 'product.deleted' }, owner],
    ['category and severity', { category: 'orders', severity: 'critical' }, manager],
    ['one actor', { actor: 'user-7' }, owner],
    ['one entity', { entity_type: 'product', entity_id: '1234' }, owner],
    ['date range', { preset: 'custom', from: '2025-06-01', to: '2025-06-07' }, owner],
    ['amount range', { amount_min: '100', amount_max: '110' }, owner],
    ['terminal', { terminal: '192.168.1.5' }, owner],
    ['rare search term', { q: 'uniqueneedle' }, owner, 1],
    ['common search term', { q: 'person' }, owner],
    ['search with filters', { q: 'item 1234', category: 'catalog' }, owner],
    ['oldest first', { order: 'oldest' }, owner],
    ['after hours', { time_from: '23:00', time_to: '06:00' }, owner],
  ];

  let slowest = 0;
  for (const [label, query, viewer, expected] of cases) {
    const filters = parseAuditFilters(query);
    const started = performance.now();
    const page = queryAudit(filters, viewer, { limit: 50 });
    const first = performance.now() - started;
    assertEqualOrThrow(page.entries.length, expected ?? 50, `${label} returns a full page`);
    let second = 0;
    if (page.next_cursor) {
      const again = performance.now();
      queryAudit(filters, viewer, { limit: 50, cursor: page.next_cursor });
      second = performance.now() - again;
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
