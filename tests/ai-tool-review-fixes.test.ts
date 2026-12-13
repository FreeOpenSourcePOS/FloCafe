/** Run: node tests/run-electron-node-test.cjs tests/ai-tool-review-fixes.test.ts */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-ai-review-fixes-'));
Module._load = function (requestName: string, _parent: unknown, _isMain: boolean) {
  if (requestName === 'electron') {
    return {
      app: { isPackaged: true, getPath: () => testDir, getVersion: () => '1.0.0' },
      safeStorage: {
        isEncryptionAvailable: () => true,
        getSelectedStorageBackend: () => 'gnome_libsecret',
        encryptString: (value: string) => Buffer.from(value, 'utf8').reverse(),
        decryptString: (value: Buffer) => Buffer.from(value).reverse().toString('utf8'),
      },
    };
  }
  return originalLoad.apply(this, arguments as any);
};
process.env.NODE_ENV = 'test';

const {
  initTestDb,
  assertOrThrow,
  assertEqualOrThrow,
  closeDatabase,
  seedOwnerUser,
  seedCustomer,
} = require('./helpers/test-setup');

async function main(): Promise<void> {
  initTestDb();
  const { getDatabase } = require('../main/db');
  const db = getDatabase();
  const owner = seedOwnerUser(db);
  const grant = (userId: string, permission: string, effect: 'allow' | 'deny') =>
    db
      .prepare(
        "INSERT INTO user_permission_overrides (user_id, permission_id, effect, updated_by, updated_at) VALUES (?, ?, ?, ?, datetime('now'))",
      )
      .run(userId, permission, effect, owner.userId);
  db.prepare(
    "INSERT INTO users (id, name, email, password, role, is_active, created_at, updated_at) VALUES ('mkt', 'mkt', 'mkt@x.local', 'x', 'cashier', 1, datetime('now'), datetime('now'))",
  ).run();
  grant('mkt', 'ai.use', 'allow');
  grant('mkt', 'whatsapp.manage', 'allow');
  grant('mkt', 'customers.view', 'deny');

  for (let i = 0; i < 25; i += 1) seedCustomer(db, `c-${i}`, `Bulk Person ${i}`);
  seedCustomer(db, 'c-ann', 'Ann');
  seedCustomer(db, 'c-raj', 'Raj');
  seedCustomer(db, 'c-priya', 'Priya Sharma', '+919000000001');

  const executor = require('../main/services/ai/tools/executor');
  const aiTools = require('../main/services/ai-tools');
  const pageContext = require('../main/services/ai/page-context');
  const ctxFor = (userId: string) => ({ userId, modelId: 'm', runId: `r-${Math.random()}` });
  const toolCalls = () => db.prepare('SELECT COUNT(*) AS n FROM ai_tool_calls').get().n as number;

  // 1. A cut-short list says so in the text the model receives.
  const found = await aiTools.executeAiToolAsync(ctxFor(owner.userId), 'customers_search', {
    query: 'Bulk',
  });
  assertOrThrow(found.ok, 'customers_search runs');
  assertEqualOrThrow(found.truncated, true, 'the legacy result carries truncated');
  assertOrThrow(typeof found.asOf === 'string', 'the legacy result carries asOf');
  const framed = aiTools.formatUntrustedToolResult('customers_search', found, 'abcdef0123456789');
  const body = JSON.parse(framed.split('\n').slice(1, -1).join('\n'));
  assertEqualOrThrow(body.truncated, true, 'the model is told the list was cut short');
  assertOrThrow(typeof body.asOf === 'string', 'the model sees when the data was read');
  const small = await aiTools.executeAiToolAsync(ctxFor(owner.userId), 'customers_search', {
    query: 'Priya',
  });
  assertOrThrow(!('truncated' in small) && small.ok, 'a complete list carries no truncated flag');

  closeDatabase();
  console.log('ai-tool-review-fixes: all assertions passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
