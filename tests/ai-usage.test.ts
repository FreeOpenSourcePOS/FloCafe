/** Run: node tests/run-electron-node-test.cjs tests/ai-usage.test.ts */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-ai-usage-'));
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
  now,
  seedOwnerUser,
} = require('./helpers/test-setup');

// Recorded usage blocks, as each provider documents and returns them.
const RECORDED = {
  openrouter: {
    id: 'gen-1',
    model: 'openai/gpt-4.1-mini',
    choices: [{ message: { content: 'Sales were steady.' }, finish_reason: 'stop' }],
    usage: {
      prompt_tokens: 1200,
      completion_tokens: 80,
      total_tokens: 1280,
      cost: 0.000432,
      prompt_tokens_details: { cached_tokens: 1000 },
    },
  },
  openai: {
    id: 'chatcmpl-2',
    model: 'gpt-4.1-mini',
    choices: [{ message: { content: 'Two orders are open.' }, finish_reason: 'stop' }],
    usage: {
      prompt_tokens: 300,
      completion_tokens: 20,
      total_tokens: 320,
      prompt_tokens_details: { cached_tokens: 0, audio_tokens: 0 },
    },
  },
  geminiNative: {
    usageMetadata: { promptTokenCount: 90, candidatesTokenCount: 15, cachedContentTokenCount: 30 },
  },
  geminiCompat: {
    id: 'g-3',
    model: 'gemini-2.5-flash',
    choices: [{ message: { content: 'Open tables: 4.' }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 50, completion_tokens: 9, total_tokens: 59 },
  },
  silent: {
    id: 'x-4',
    model: 'house-model',
    choices: [{ message: { content: 'No usage block here.' }, finish_reason: 'stop' }],
  },
};

async function main(): Promise<void> {
  initTestDb();
  const { getDatabase } = require('../main/db');
  const registry = require('../main/services/ai/registry');
  const assignments = require('../main/services/ai/assignments');
  const usage = require('../main/services/ai/usage');
  const { normalizeProviderUsage } = require('../main/services/ai/usage-payload');
  const chatSupport = require('../main/services/ai/chat-support');
  const express = require('express');
  const request = require('supertest');
  const expressRateLimit = require('express-rate-limit');
  const db = getDatabase();
  db.prepare('INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, ?)').run(
    'ai_consent',
    'true',
    now(),
  );

  // 1. Payload parsing: reported figures are kept, missing ones stay null.
  const or = normalizeProviderUsage(RECORDED.openrouter);
  assertEqualOrThrow(or.inputTokens, 1200, 'openrouter input');
  assertEqualOrThrow(or.outputTokens, 80, 'openrouter output');
  assertEqualOrThrow(or.cachedTokens, 1000, 'openrouter cached');
  assertEqualOrThrow(or.reportedCostMicros, 432, 'openrouter reported cost');
  const oa = normalizeProviderUsage(RECORDED.openai);
  assertEqualOrThrow(oa.inputTokens, 300, 'openai input');
  assertEqualOrThrow(oa.reportedCostMicros, null, 'openai sends no cost');
  const gn = normalizeProviderUsage(RECORDED.geminiNative);
  assertEqualOrThrow(gn.inputTokens, 90, 'gemini input');
  assertEqualOrThrow(gn.outputTokens, 15, 'gemini output');
  assertEqualOrThrow(gn.cachedTokens, 30, 'gemini cached');
  const none = normalizeProviderUsage(RECORDED.silent);
  assertOrThrow(
    none.inputTokens === null &&
      none.outputTokens === null &&
      none.cachedTokens === null &&
      none.reportedCostMicros === null,
    'a payload without usage yields nulls, not zeros',
  );

  // A scriptable upstream that returns the recorded payloads through the real chat route.
  const script: ((res: any) => void)[] = [];
  const upstream = http.createServer((req: any, res: any) => {
    req.resume();
    req.on('end', () => {
      const next = script.shift();
      if (!next) {
        res.statusCode = 500;
        res.end('unscripted');
        return;
      }
      next(res);
    });
  });
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const address = `http://127.0.0.1:${upstream.address().port}/v1`;
  const reply = (body: unknown) => (res: any) => {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  };

  const owner = seedOwnerUser(db);
  db.prepare(
    `INSERT INTO users (id, name, email, password, role, is_active, created_at, updated_at)
     VALUES ('srv-1', 'Server', 'srv@test.local', 'x', 'server', 1, ?, ?)`,
  ).run(now(), now());
  let actor = owner.userId;
  const { aiRoutes } = require('../main/routes/ai');
  const app = express();
  app.use(express.json());
  app.use(expressRateLimit({ windowMs: 60 * 1000, limit: 1000 }));
  app.use((req: any, _res: unknown, next: () => void) => {
    req.user = { userId: actor };
    next();
  });
  app.use('/api/ai', aiRoutes);
  const chat = (message: string) => request(app).post('/api/ai/chat').send({ message });

  const provider = registry.createAiProviderConfig({
    name: 'Desk',
    kind: 'local',
    baseUrl: address,
  });
  registry.updateAiProviderConfig(provider.id, { consent: true });
  assignments.setAiAssignment('chat', {
    providerId: provider.id,
    model: 'house-model',
    acknowledged: true,
  });
  const lastRow = () =>
    db.prepare('SELECT * FROM ai_usage ORDER BY created_at DESC, rowid DESC LIMIT 1').get();

  // 2. OpenRouter-shaped reply: tokens, cached tokens and the reported cost are stored.
  script.push(reply(RECORDED.openrouter));
  assertEqualOrThrow((await chat('How were sales?')).status, 200, 'openrouter-shaped turn');
  let row = lastRow();
  assertEqualOrThrow(row.input_tokens, 1200, 'stored input');
  assertEqualOrThrow(row.output_tokens, 80, 'stored output');
  assertEqualOrThrow(row.cached_tokens, 1000, 'stored cached');
  assertEqualOrThrow(row.reported_cost_micros, 432, 'stored reported cost');
  assertEqualOrThrow(row.estimated_cost_micros, null, 'no price book entry, no estimate');
  assertEqualOrThrow(row.cost_micros, 432, 'budget counts the reported cost');
  assertEqualOrThrow(row.tokens_reported, 1, 'tokens flagged as reported');
  assertEqualOrThrow(row.capability, 'chat', 'capability');
  assertEqualOrThrow(row.status, 'ok', 'status');
  assertEqualOrThrow(row.source, 'byok', 'source');
  assertEqualOrThrow(row.provider, 'local', 'provider kind');
  assertOrThrow(row.duration_ms >= 0, 'duration recorded');

  // 3. OpenAI-shaped reply without a cost: no reported cost and no estimate invented.
  script.push(reply(RECORDED.openai));
  await chat('Open orders?');
  row = lastRow();
  assertEqualOrThrow(row.input_tokens, 300, 'openai input stored');
  assertEqualOrThrow(row.reported_cost_micros, null, 'reported cost left empty');
  assertEqualOrThrow(row.estimated_cost_micros, null, 'estimate left empty without a price');
  assertEqualOrThrow(row.cost_micros, 0, 'nothing counted against the budget');

  // 4. A manual price turns the same payload into an estimate that stays apart from "reported".
  usage.saveManualPrice({
    providerKind: 'local',
    modelId: 'gemini-2.5-flash',
    inputPerMillion: 2,
    outputPerMillion: 8,
    cachedInputPerMillion: 0.5,
  });
  script.push(reply(RECORDED.geminiCompat));
  await chat('Open tables?');
  row = lastRow();
  // 50 * 2 + 9 * 8 = 172 millionths of a dollar.
  assertEqualOrThrow(row.estimated_cost_micros, 172, 'estimate from tokens and manual price');
  assertEqualOrThrow(row.reported_cost_micros, null, 'estimate is not stored as reported');
  assertEqualOrThrow(row.cost_micros, 172, 'budget counts the estimate when nothing is reported');

  // 5. A reply with no usage block stores no token figures, flagged as not reported.
  script.push(reply(RECORDED.silent));
  await chat('Anything?');
  row = lastRow();
  assertEqualOrThrow(row.tokens_reported, 0, 'tokens flagged as not reported');
  assertEqualOrThrow(row.estimated_cost_micros, null, 'no estimate without tokens');
  assertEqualOrThrow(row.reported_cost_micros, null, 'no reported cost');

  // 6. A provider failure is kept with its error code and no cost.
  script.push((res) => {
    res.statusCode = 429;
    res.end('{"error":{"message":"slow down"}}');
  });
  const failed = await chat('Will fail');
  assertOrThrow(failed.status >= 400, 'failure surfaces to the caller');
  row = lastRow();
  assertEqualOrThrow(row.status, 'error', 'failure row status');
  assertOrThrow(
    typeof row.error_code === 'string' && row.error_code.length > 0,
    'failure row has an error code',
  );
  assertEqualOrThrow(row.cost_micros, 0, 'failure costs nothing');

  // 7. Price book: catalogue entries never override manual ones, and nothing is preloaded.
  assertEqualOrThrow(
    usage.listModelPrices().filter((p: any) => p.providerKind !== 'local').length,
    0,
    'no hardcoded prices',
  );
  usage.saveCataloguePrices('openrouter', [
    { id: 'vendor/model-a', inputPrice: 1, outputPrice: 3, imagePrice: null },
    { id: 'vendor/free-text', inputPrice: null, outputPrice: null, imagePrice: null },
  ]);
  const catalogue = usage.findModelPrice('openrouter', 'vendor/model-a');
  assertEqualOrThrow(catalogue.source, 'catalogue', 'catalogue source');
  assertEqualOrThrow(
    usage.findModelPrice('openrouter', 'vendor/free-text'),
    null,
    'unpriced skipped',
  );
  usage.saveManualPrice({
    providerKind: 'openrouter',
    modelId: 'vendor/model-a',
    inputPerMillion: 5,
  });
  assertEqualOrThrow(
    usage.findModelPrice('openrouter', 'vendor/model-a').source,
    'manual',
    'manual wins',
  );
  usage.saveCataloguePrices('openrouter', [
    { id: 'vendor/model-a', inputPrice: 1.5, outputPrice: 3, imagePrice: null },
  ]);
  assertEqualOrThrow(
    usage.findModelPrice('openrouter', 'vendor/model-a').inputPerMillion,
    5,
    'a catalogue refresh leaves the manual price alone',
  );
  let rejected = false;
  try {
    usage.saveManualPrice({ providerKind: 'local', modelId: 'm', inputPerMillion: -1 });
  } catch {
    rejected = true;
  }
  assertOrThrow(rejected, 'negative price rejected');
  assertEqualOrThrow(
    usage.estimateCostMicros(usage.findModelPrice('local', 'gemini-2.5-flash'), {
      inputTokens: 100,
      outputTokens: 10,
      cachedTokens: 40,
    }),
    // 60 * 2 + 40 * 0.5 + 10 * 8 = 220
    220,
    'cached tokens priced at the cached rate',
  );
  assertEqualOrThrow(
    usage.estimateCostMicros(usage.findModelPrice('local', 'gemini-2.5-flash'), {
      inputTokens: null,
      outputTokens: null,
    }),
    null,
    'unknown tokens give an unknown estimate',
  );

  // 8. The monthly budget counts every capability, image rows included.
  const spentBefore = chatSupport.currentMonthSpendMicros();
  usage.recordUsage({
    userId: owner.userId,
    provider: 'openai',
    model: 'image-model',
    capability: 'image_generation',
    inputTokens: null,
    outputTokens: null,
    imageCount: 2,
    reportedCostMicros: 80_000,
  });
  assertEqualOrThrow(
    chatSupport.currentMonthSpendMicros(),
    spentBefore + 80_000,
    'image usage counts toward the month',
  );
  let blocked = false;
  try {
    chatSupport.reserveMonthlyBudget(spentBefore + 80_000, 0);
  } catch {
    blocked = true;
  }
  assertOrThrow(blocked, 'a budget used up by images blocks the next chat');
  usage.recordUsage({
    userId: owner.userId,
    provider: 'openai',
    model: 'image-model',
    capability: 'image_generation',
    inputTokens: null,
    outputTokens: null,
    reportedCostMicros: null,
    status: 'error',
    errorCode: 'content_blocked',
  });

  // 9. The report: totals, groups, failures, with unknown tokens kept out of the sums.
  actor = owner.userId;
  const report = (await request(app).get('/api/ai/usage?days=7')).body;
  assertEqualOrThrow(report.totals.requests, 7, 'all requests counted');
  assertEqualOrThrow(report.totals.failed, 2, 'failed requests counted');
  assertEqualOrThrow(report.totals.inputTokens, 1200 + 300 + 50, 'only reported tokens summed');
  assertEqualOrThrow(report.totals.requestsWithoutTokens, 2, 'requests with no token counts');
  assertEqualOrThrow(report.totals.reportedCostMicros, 432 + 80_000, 'reported kept separate');
  assertEqualOrThrow(report.totals.estimatedCostMicros, 172, 'estimated kept separate');
  assertEqualOrThrow(report.totals.images, 2, 'image count');
  const capabilities = report.byCapability
    .map((g: any) => g.key)
    .sort()
    .join(',');
  assertEqualOrThrow(capabilities, 'chat,image_generation', 'grouped by capability');
  assertOrThrow(
    report.byProvider.some((g: any) => g.key === 'local'),
    'grouped by provider',
  );
  assertOrThrow(
    report.byModel.some((g: any) => g.key === 'local / gemini-2.5-flash'),
    'by model',
  );
  assertEqualOrThrow(report.byUser[0].label, 'Test Owner', 'grouped by user name');
  assertEqualOrThrow(report.byDay.length, 1, 'grouped by day');
  assertOrThrow(
    report.failures.some((f: any) => f.errorCode === 'content_blocked'),
    'failures list their error codes',
  );
  assertEqualOrThrow(
    JSON.stringify(report).includes('apiKey'),
    false,
    'no key material in the report',
  );

  // 10. Routes need ai.manage; prices round-trip through them.
  actor = 'srv-1';
  assertEqualOrThrow(
    (await request(app).get('/api/ai/usage')).status,
    403,
    'usage needs ai.manage',
  );
  assertEqualOrThrow((await request(app).get('/api/ai/pricing')).status, 403, 'pricing needs it');
  assertEqualOrThrow(
    (
      await request(app)
        .put('/api/ai/pricing')
        .send({ providerKind: 'x', modelId: 'y', imagePrice: 1 })
    ).status,
    403,
    'price edit needs it',
  );
  actor = owner.userId;
  const saved = await request(app)
    .put('/api/ai/pricing')
    .send({ providerKind: 'openai', modelId: 'image-model', imagePrice: 0.04 });
  assertEqualOrThrow(saved.status, 200, 'owner saves a price');
  assertEqualOrThrow(saved.body.price.source, 'manual', 'saved as manual');
  const listed = await request(app).get('/api/ai/pricing');
  assertOrThrow(
    listed.body.prices.some((p: any) => p.modelId === 'image-model' && p.imagePrice === 0.04),
    'price listed',
  );
  assertEqualOrThrow(
    (await request(app).delete('/api/ai/pricing?providerKind=openai&modelId=image-model')).status,
    200,
    'price removed',
  );
  assertEqualOrThrow(
    (await request(app).delete('/api/ai/pricing?providerKind=openai&modelId=image-model')).status,
    404,
    'removing twice is a 404',
  );

  // 11. Upgrade path: a pre-158 usage row stays valid and counts as provider-reported spend.
  const Database = require('better-sqlite3');
  const extra = require('../main/db-extra-migrations');
  const old = new Database(':memory:');
  old.exec(`CREATE TABLE ai_usage (id TEXT PRIMARY KEY, user_id TEXT NOT NULL, provider TEXT NOT NULL,
    model_id TEXT NOT NULL, cost_micros INTEGER NOT NULL DEFAULT 0, input_tokens INTEGER NOT NULL DEFAULT 0,
    output_tokens INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL)`);
  old
    .prepare("INSERT INTO ai_usage VALUES ('legacy', 'u', 'openrouter', 'm', 250, 10, 5, ?)")
    .run(now());
  extra.aiUsageAndPricing(old);
  extra.aiUsageAndPricing(old);
  const legacy = old.prepare("SELECT * FROM ai_usage WHERE id = 'legacy'").get();
  assertEqualOrThrow(legacy.cost_micros, 250, 'legacy cost kept');
  assertEqualOrThrow(legacy.status, 'ok', 'legacy rows default to ok');
  assertEqualOrThrow(legacy.source, 'byok', 'legacy rows default to byok');
  assertEqualOrThrow(legacy.tokens_reported, null, 'legacy token flag stays unknown');
  assertEqualOrThrow(
    old.prepare('SELECT COUNT(*) c FROM ai_model_pricing').get().c,
    0,
    'pricing table starts empty',
  );
  old.close();
  const columns = new Set(
    db
      .prepare('PRAGMA table_info(ai_usage)')
      .all()
      .map((c: { name: string }) => c.name),
  );
  for (const name of [
    'cached_tokens',
    'estimated_cost_micros',
    'reported_cost_micros',
    'duration_ms',
    'status',
    'error_code',
    'tool_call_count',
    'source',
  ]) {
    assertOrThrow(columns.has(name), `fresh database has ai_usage.${name}`);
  }

  upstream.close();
  console.log('ai-usage tests passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
