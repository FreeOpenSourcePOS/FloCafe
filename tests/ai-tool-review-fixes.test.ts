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

  // 2. Ordinary promo text is not mistaken for contact details or a customer name.
  const draft = (userId: string, text: string) =>
    executor.executeTool(ctxFor(userId), 'marketing.draft', { kind: 'promotion', text });
  for (const text of [
    'Offer valid till 2026-12-31 at {store_name}',
    'Buy 10 20 30 and save',
    'Annual sale this week at {store_name}',
    'Rajma special every Friday',
  ]) {
    const r = await draft(owner.userId, text);
    assertOrThrow(r.ok, `${text} runs`);
    assertEqualOrThrow(r.data.status, 'ready', `${text} is accepted`);
    assertEqualOrThrow(r.data.draft, text, `${text} keeps its text`);
  }
  for (const [text, code] of [
    ['Call us on +91 90000 00001 for a deal', 'contact_details'],
    ['Call 555-123-4567 today', 'contact_details'],
    ['Write to a.b@example.test', 'contact_details'],
    ['Dear Priya Sharma, we miss you', 'customer_name'],
    ['Thanks, Priya Sharma, see you soon', 'customer_name'],
  ]) {
    const r = await draft(owner.userId, text);
    assertOrThrow(
      r.data.status === 'needs_changes' && r.data.issues.some((i: any) => i.code === code),
      `${text} is flagged ${code}`,
    );
    assertEqualOrThrow(r.data.draft, null, `${text} is not echoed`);
  }

  // 3. Without customers.view the tool never reveals whether a name is a customer.
  const hidden = await draft('mkt', 'Dear Priya Sharma, we miss you');
  assertOrThrow(hidden.ok, 'the tool still runs without customers.view');
  assertOrThrow(
    !hidden.data.issues.some((i: any) => i.code === 'customer_name'),
    'no customer-name check without customers.view',
  );
  const phone = await draft('mkt', 'Call 555-123-4567 today');
  assertOrThrow(
    phone.data.issues.some((i: any) => i.code === 'contact_details'),
    'contact details are still flagged without customers.view',
  );

  // 4. Page-context lookups are neither audited nor rate limited.
  const before = toolCalls();
  pageContext.buildPageContextText(
    { userId: owner.userId, modelId: 'page-context', runId: 'page-run' },
    {
      kind: 'sales',
      entity: null,
      route: '/reports/sales',
      filters: {},
      dateRange: { start: '2026-01-01', end: '2026-01-07' },
    },
  );
  assertEqualOrThrow(toolCalls(), before, 'page-context lookups write no audit rows');

  closeDatabase();
  console.log('ai-tool-review-fixes: all assertions passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
