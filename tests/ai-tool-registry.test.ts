/** Run: node tests/run-electron-node-test.cjs tests/ai-tool-registry.test.ts */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-ai-tools-'));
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
} = require('./helpers/test-setup');

async function main(): Promise<void> {
  initTestDb();
  const { getDatabase, clearAiPrivateDataForBackup } = require('../main/db');
  const db = getDatabase();
  const owner = seedOwnerUser(db);
  db.prepare(
    "INSERT INTO users (id, name, email, password, role, is_active, created_at, updated_at) VALUES ('cashier-t', 'Cass', 'cass@x.local', 'x', 'cashier', 1, datetime('now'), datetime('now'))",
  ).run();

  const registry = require('../main/services/ai/tools/registry');
  const executor = require('../main/services/ai/tools/executor');
  const settings = require('../main/services/ai/tools/settings');
  const { validateAgainstSchema } = require('../main/services/ai/tools/schema');
  const { acquireTurnSlot } = require('../main/services/ai/tools/turn-limit');
  const aiTools = require('../main/services/ai-tools');
  const extra = require('../main/db-extra-migrations');
  const { AI_SEMANTIC_TOOL_NAMES, AI_TOOL_MAX_ROUNDS } = require('../shared/ai');

  const rows = () =>
    db.prepare('SELECT * FROM ai_tool_calls ORDER BY created_at, rowid').all() as any[];
  const ctx = (extraCtx: Record<string, unknown> = {}) => ({
    userId: owner.userId,
    modelId: 'test-model',
    runId: 'run-1',
    ...extraCtx,
  });

  // Registry: dotted ids map to the provider-safe names local MCP clients already see.
  const names = registry.listAiTools().map((t: any) => registry.toolNameForId(t.id));
  assertEqualOrThrow(
    [...names].sort().join(','),
    [...AI_SEMANTIC_TOOL_NAMES].sort().join(','),
    'tool names unchanged',
  );
  assertOrThrow(
    registry.listAiTools().every((t: any) => /^[a-z]+(\.[a-z_]+)+$/.test(t.id)),
    'ids are dotted',
  );
  assertEqualOrThrow(
    registry.findAiTool('reports.sales_summary'),
    registry.findAiTool('reports_sales_summary'),
    'id and name resolve to one tool',
  );
  assertEqualOrThrow(AI_TOOL_MAX_ROUNDS, 8, 'step limit is 8');

  // Strict validation: unknown fields rejected at every level, types and bounds checked.
  const schema = registry.findAiTool('catalog.propose').inputSchema;
  assertOrThrow(
    /Unknown/.test(
      validateAgainstSchema(
        { changes: [{ product_id: 'p', field: 'name', value: 'x', extra: 1 }] },
        schema,
      ),
    ),
    'nested unknown field rejected',
  );
  assertOrThrow(validateAgainstSchema({ changes: [] }, schema) !== null, 'minItems enforced');
  assertOrThrow(
    validateAgainstSchema({ limit: '5' }, registry.findAiTool('inventory.status').inputSchema) !==
      null,
    'wrong type rejected',
  );

  // Result shape and audit row.
  const ok = executor.executeToolSync(ctx(), 'reports_sales_summary', { group_by: 'none' });
  assertEqualOrThrow(ok.ok, true, 'read tool runs');
  assertEqualOrThrow(ok.source.tool, 'reports.sales_summary', 'source names the dotted id');
  assertOrThrow(!Number.isNaN(Date.parse(ok.source.asOf)), 'asOf is an ISO instant');
  assertOrThrow(/^\d{4}-\d{2}-\d{2}$/.test(ok.source.businessDate), 'business date present');
  let log = rows();
  assertEqualOrThrow(log.length, 1, 'one audit row per call');
  assertEqualOrThrow(log[0].status, 'ok', 'status ok');
  assertEqualOrThrow(log[0].user_id, owner.userId, 'actor recorded');
  assertEqualOrThrow(log[0].tool_id, 'reports.sales_summary', 'tool recorded');
  assertEqualOrThrow(log[0].model_id, 'test-model', 'model recorded');
  assertEqualOrThrow(log[0].confirmation_id, null, 'no confirmation yet');
  assertOrThrow(log[0].duration_ms >= 0, 'duration recorded');

  // Redacted arguments and rejected calls are audited too; secrets never reach the table.
  const bad = executor.executeToolSync(ctx(), 'inventory_status', { api_key: 'sk-SECRET-VALUE' });
  assertEqualOrThrow(bad.error.code, 'invalid_arguments', 'unknown field rejected');
  log = rows();
  assertEqualOrThrow(log[log.length - 1].status, 'invalid', 'invalid status');
  assertOrThrow(
    !JSON.stringify(log).includes('sk-SECRET-VALUE') &&
      log[log.length - 1].arguments_json.includes('REDACTED'),
    'secret argument redacted in the audit row',
  );
  const unknown = executor.executeToolSync(ctx(), 'delete_everything', {});
  assertEqualOrThrow(unknown.error.code, 'unknown_tool', 'unknown tool');

  // Live permissions: a cashier may not use the catalogue or report tools.
  const denied = executor.executeToolSync(ctx({ userId: 'cashier-t' }), 'settings_text_propose', {
    field: 'receipt_footer',
    value: 'Hi',
  });
  assertEqualOrThrow(denied.error.code, 'permission_denied', 'cashier denied');
  assertEqualOrThrow(rows().pop().status, 'denied', 'denial audited');

  // No-audit calls (server-side page context lookups) leave no row.
  const before = rows().length;
  executor.executeToolSync(ctx({ audit: false }), 'inventory_status', {});
  assertEqualOrThrow(rows().length, before, 'audit:false writes nothing');

  // Conversation kind narrows, never widens.
  const offered = (kind?: string) =>
    aiTools.getPermittedAiToolDefinitions(owner.userId, kind).map((t: any) => t.function.name);
  assertOrThrow(offered().includes('inventory_status'), 'all tools without a kind');
  assertOrThrow(
    offered('inventory').includes('inventory_status') &&
      !offered('inventory').includes('catalog_inspect'),
    'inventory kind offers inventory tools only',
  );
  assertOrThrow(!offered('customers').includes('inventory_status'), 'customers kind narrows');
  assertOrThrow(
    aiTools.getPermittedAiToolDefinitions('cashier-t', 'general').length === 0,
    'kind never grants a cashier tools',
  );
  const hidden = executor.executeToolSync(
    ctx({ contextKind: 'customers' }),
    'inventory_status',
    {},
  );
  assertEqualOrThrow(hidden.error.code, 'not_in_context', 'hidden tool refused when called anyway');

  // Owner switches: one read tool, then everything.
  assertEqualOrThrow(settings.getAiToolSettings().enabled, true, 'tools on by default');
  settings.saveAiToolSettings({ disabledReadTools: ['inventory.status'] });
  assertOrThrow(!offered().includes('inventory_status'), 'disabled read tool not offered');
  assertOrThrow(offered().includes('reports_sales_summary'), 'other tools stay');
  assertEqualOrThrow(
    executor.executeToolSync(ctx(), 'inventory_status', {}).error.code,
    'disabled',
    'disabled tool refused',
  );
  assertEqualOrThrow(
    aiTools
      .getPermittedReadOnlyAiTools(owner.userId)
      .some((t: any) => t.name === 'inventory_status'),
    false,
    'local MCP listing honours the switch',
  );
  for (const bodyValue of [
    { disabledReadTools: ['catalog.propose'] },
    { x: 1 },
    { enabled: 'no' },
  ]) {
    let threw = false;
    try {
      settings.saveAiToolSettings(bodyValue);
    } catch {
      threw = true;
    }
    assertOrThrow(threw, `invalid settings rejected: ${JSON.stringify(bodyValue)}`);
  }
  settings.saveAiToolSettings({ enabled: false });
  assertEqualOrThrow(offered().length, 0, 'kill switch hides every tool');
  assertEqualOrThrow(
    executor.executeToolSync(ctx(), 'catalog_propose', {
      changes: [{ product_id: 'p', field: 'name', value: 'x' }],
    }).error.code,
    'disabled',
    'kill switch also stops proposal tools',
  );
  settings.saveAiToolSettings({ enabled: true, disabledReadTools: [] });
  assertOrThrow(offered().length > 0, 'tools back on');

  // Caps: size sets truncated, time discards the result.
  const tool = registry.findAiTool('reports.sales_summary');
  tool.maxResultBytes = 10;
  const big = executor.executeToolSync(ctx(), 'reports_sales_summary', {});
  tool.maxResultBytes = undefined;
  assertEqualOrThrow(big.truncated, true, 'oversize result flagged truncated');
  const originalRun = tool.run;
  tool.timeoutMs = 30;
  tool.run = () =>
    new Promise((resolve) => setTimeout(() => resolve({ data: { late: true } }), 400));
  const slow = await executor.executeTool(ctx(), 'reports_sales_summary', {});
  assertEqualOrThrow(slow.error.code, 'timeout', 'slow async tool times out');
  tool.run = () => {
    const end = Date.now() + 60;
    while (Date.now() < end) {
      /* spin */
    }
    return { data: {} };
  };
  const spun = executor.executeToolSync(ctx(), 'reports_sales_summary', {});
  assertEqualOrThrow(spun.error.code, 'timeout', 'slow sync tool result discarded');
  tool.run = originalRun;
  tool.timeoutMs = undefined;
  const again = await executor.executeTool(ctx(), 'reports_sales_summary', {});
  assertEqualOrThrow(again.ok, true, 'async path runs a read tool');

  // Concurrent turns per user.
  const releases = [acquireTurnSlot('u1'), acquireTurnSlot('u1'), acquireTurnSlot('u1')];
  let limited = 0;
  try {
    acquireTurnSlot('u1');
  } catch (error) {
    limited = (error as { statusCode: number }).statusCode;
  }
  assertEqualOrThrow(limited, 429, 'fourth concurrent turn refused');
  acquireTurnSlot('u2')();
  releases[0]();
  releases[0]();
  acquireTurnSlot('u1')();
  releases.slice(1).forEach((release) => release());

  // Migration 153 and erasure.
  const cols = (db.prepare('PRAGMA table_info(ai_tool_calls)').all() as { name: string }[]).map(
    (c) => c.name,
  );
  for (const name of [
    'user_id',
    'tool_id',
    'arguments_json',
    'status',
    'duration_ms',
    'confirmation_id',
    'model_id',
  ]) {
    assertOrThrow(cols.includes(name), `ai_tool_calls.${name} exists`);
  }
  assertOrThrow(!cols.includes('prompt') && !cols.includes('content'), 'no prompt column');
  extra.aiToolCalls(db);
  assertOrThrow(
    require('../main/db').MIGRATIONS.some((m: any) => m.version === 153),
    'migration 153 registered',
  );
  assertOrThrow(
    extra.AI_ERASE_TABLES.includes('ai_tool_calls'),
    'erase-listed (and so not exported)',
  );
  assertOrThrow(rows().length > 0, 'rows exist before erasure');
  clearAiPrivateDataForBackup(db);
  assertEqualOrThrow(rows().length, 0, 'tool calls erased with the other AI data');

  // Owner routes.
  const express = require('express');
  const request = require('supertest');
  const expressRateLimit = require('express-rate-limit');
  const { aiProviderRoutes } = require('../main/routes/ai-providers');
  const app = express();
  app.use(express.json());
  app.use(expressRateLimit({ windowMs: 60 * 1000, limit: 1000 }));
  let actor = 'cashier-t';
  app.use((req: any, _res: unknown, next: () => void) => {
    req.user = { userId: actor };
    next();
  });
  app.use('/api/ai', aiProviderRoutes);
  assertEqualOrThrow((await request(app).get('/api/ai/tool-settings')).status, 403, 'owner only');
  actor = owner.userId;
  const read = await request(app).get('/api/ai/tool-settings');
  assertEqualOrThrow(read.status, 200, 'owner reads switches');
  assertOrThrow(
    read.body.tools.every(
      (t: any) =>
        t.tier === 0 ||
        /^(catalog\.(product|category)\.|customers\.)(create|update)$/.test(t.id) ||
        t.id === 'setup.propose' ||
        t.tier === 2 ||
        t.tier === 3,
    ) &&
      read.body.tools.length >= 6 &&
      read.body.tools.some((t: any) => t.id === 'customers.create'),
    'only read tools and the new chat-only write tools are switchable',
  );
  const put = await request(app)
    .put('/api/ai/tool-settings')
    .send({ enabled: true, disabledReadTools: ['audit.filter'] });
  assertEqualOrThrow(put.status, 200, 'owner saves');
  assertEqualOrThrow(put.body.disabledReadTools.join(), 'audit.filter', 'saved list echoed');
  assertEqualOrThrow(
    (await request(app).put('/api/ai/tool-settings').send({ enabled: 'x' })).status,
    400,
    'bad payload rejected',
  );
  settings.saveAiToolSettings({ disabledReadTools: [] });

  console.log('✓ AI tool registry');
  closeDatabase();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
