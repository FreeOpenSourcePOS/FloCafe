/** Run: node tests/run-electron-node-test.cjs tests/ai-tool-rate-limits.test.ts */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-ai-limits-'));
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
  seedOwnerUser,
} = require('./helpers/test-setup');

async function main(): Promise<void> {
  initTestDb();
  const { getDatabase } = require('../main/db');
  const db = getDatabase();
  const owner = seedOwnerUser(db);
  db.prepare(
    "INSERT INTO users (id, name, email, password, role, is_active, created_at, updated_at) VALUES ('mgr-l', 'mgr-l', 'ml@x.local', 'x', 'manager', 1, datetime('now'), datetime('now'))",
  ).run();
  const executor = require('../main/services/ai/tools/executor');
  const registry = require('../main/services/ai/tools/registry');
  const { toolLimitPerMinute } = require('../main/services/ai/tools/rate-limit');
  const { AI_TOOL_RATE_LIMITS_PER_MINUTE } = require('../shared/ai');
  const run = (userId: string, tool: string, args: Record<string, unknown> = {}, audit = true) =>
    executor.executeTool({ userId, modelId: 'm', runId: `r-${Math.random()}`, audit }, tool, args);

  // Limits come from the tier, with a lower cap on the heavy invoice export.
  assertEqualOrThrow(toolLimitPerMinute(registry.findAiTool('business.info')), 40, 'read tools');
  assertEqualOrThrow(
    toolLimitPerMinute(registry.findAiTool('orders.create')),
    8,
    'confirmed tools',
  );
  assertEqualOrThrow(toolLimitPerMinute(registry.findAiTool('actions.prepare')), 6, 'prepare-only');
  assertEqualOrThrow(
    toolLimitPerMinute(registry.findAiTool('invoices.export')),
    3,
    'invoice export',
  );
  assertEqualOrThrow(AI_TOOL_RATE_LIMITS_PER_MINUTE[1], 15, 'proposal tools');

  // A read tool answers 40 times, then says why it stopped.
  for (let i = 0; i < 40; i += 1) {
    const ok = await run(owner.userId, 'business.info');
    assertOrThrow(ok.ok, `call ${i + 1} is allowed`);
  }
  const limited = await run(owner.userId, 'business.info');
  assertOrThrow(!limited.ok && limited.error.code === 'rate_limited', 'the 41st call is limited');
  assertOrThrow(
    /40 a minute/.test(limited.error.message) && /seconds/.test(limited.error.message),
    `the error says the limit and when to retry (${limited.error.message})`,
  );

  // Per user and per tool: others are unaffected.
  assertOrThrow((await run('mgr-l', 'business.info')).ok, 'another user is not limited');
  assertOrThrow((await run(owner.userId, 'settings.get')).ok, 'another tool is not limited');

  // Refused calls are recorded without extending the lock; they never count towards it.
  const row = db
    .prepare(
      "SELECT status, error_code FROM ai_tool_calls WHERE user_id = ? AND tool_id = 'business.info' ORDER BY rowid DESC LIMIT 1",
    )
    .get(owner.userId);
  assertOrThrow(
    row.status === 'denied' && row.error_code === 'rate_limited',
    'the refusal is audited',
  );
  const countOk = () =>
    Number(
      db
        .prepare(
          "SELECT COUNT(*) AS n FROM ai_tool_calls WHERE user_id = ? AND tool_id = 'business.info' AND status = 'ok'",
        )
        .get(owner.userId).n,
    );
  assertEqualOrThrow(countOk(), 40, 'rate-limited calls are not counted as calls');

  // The window slides: calls older than a minute stop counting.
  db.prepare(
    "UPDATE ai_tool_calls SET created_at = datetime('now', '-2 minutes') WHERE user_id = ? AND tool_id = 'business.info'",
  ).run(owner.userId);
  assertOrThrow((await run(owner.userId, 'business.info')).ok, 'allowed again after the window');

  // Server-side context lookups are not audited and not limited.
  for (let i = 0; i < 45; i += 1) {
    assertOrThrow((await run(owner.userId, 'settings.get', {}, false)).ok, 'unaudited lookups run');
  }

  // A prepare-only tool allows 6 a minute.
  for (let i = 0; i < 6; i += 1) {
    const res = await run(owner.userId, 'actions.prepare', {
      action: 'delete_product',
      product_id: 'nope',
    });
    assertOrThrow(
      !res.ok && res.error.code === 'execution_error',
      'a refused target still counts as a call',
    );
  }
  const prepLimited = await run(owner.userId, 'actions.prepare', {
    action: 'delete_product',
    product_id: 'nope',
  });
  assertOrThrow(
    !prepLimited.ok && prepLimited.error.code === 'rate_limited',
    'prepare-only is limited',
  );
  console.log('ai tool rate limits tests passed');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
