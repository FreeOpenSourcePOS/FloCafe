/** Run: node tests/run-electron-node-test.cjs tests/ai-usage-merge.test.ts */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-ai-usage-merge-'));
Module._load = function (requestName: string, _parent: unknown, _isMain: boolean) {
  if (requestName === 'electron') {
    return {
      app: { isPackaged: false, getPath: () => testDir, getVersion: () => '1.0.0' },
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
process.env.FLO_E2E_DB_PATH = path.join(testDir, 'flo.db');

const {
  initTestDb,
  assertOrThrow,
  assertEqualOrThrow,
  closeDatabase,
  now,
  seedOwnerUser,
} = require('./helpers/test-setup');

type Handler = (req: any, res: any, body: any) => void;

async function upstream() {
  const seen: any[] = [];
  const script: Handler[] = [];
  const server = http.createServer((req: any, res: any) => {
    let raw = '';
    req.on('data', (chunk: Buffer) => (raw += chunk));
    req.on('end', () => {
      seen.push(raw ? JSON.parse(raw) : null);
      const next = script.shift();
      if (!next) {
        res.statusCode = 500;
        return res.end('unscripted');
      }
      next(req, res, raw);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    seen,
    script,
    base: `http://127.0.0.1:${server.address().port}/v1`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

const ok = (text: string) => (_req: any, res: any, raw: string) => {
  res.setHeader('Content-Type', 'application/json');
  res.end(
    JSON.stringify({
      model: JSON.parse(raw).model,
      choices: [{ message: { content: text } }],
      usage: { prompt_tokens: 30, completion_tokens: 20 },
    }),
  );
};
const fail = (status: number) => (_req: any, res: any) => {
  res.writeHead(status);
  res.end('{"error":"sk-secret-body-value"}');
};

async function main(): Promise<void> {
  initTestDb();
  const { getDatabase } = require('../main/db');
  const registry = require('../main/services/ai/registry');
  const assignments = require('../main/services/ai/assignments');
  const { aiRetryPolicy } = require('../main/services/ai/resilient-chat');
  const express = require('express');
  const request = require('supertest');
  const { aiRoutes } = require('../main/routes/ai');
  const db = getDatabase();
  const owner = seedOwnerUser(db);
  aiRetryPolicy.retryDelayMs = 0;
  aiRetryPolicy.jitterMs = 0;
  db.prepare('INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, ?)').run(
    'ai_consent',
    'true',
    now(),
  );
  const A = await upstream();
  const B = await upstream();
  const desk = registry.createAiProviderConfig({
    name: 'Desk',
    kind: 'local',
    baseUrl: A.base,
    consent: true,
  });
  const backup = registry.createAiProviderConfig({
    name: 'Backup',
    kind: 'openai-compatible',
    baseUrl: B.base,
    consent: true,
  });
  assignments.setAiAssignment('chat', {
    providerId: desk.id,
    model: 'primary',
    fallbacks: [{ providerId: backup.id, model: 'spare' }],
    acknowledged: true,
  });
  const app = express();
  app.use(express.json());
  app.use((req: any, _res: unknown, next: () => void) => {
    req.user = { userId: owner.userId };
    next();
  });
  app.use('/api/ai', aiRoutes);
  const post = (url: string, body: unknown) => request(app).post(`/api/ai${url}`).send(body);
  const usageRows = () =>
    db.prepare('SELECT * FROM ai_usage ORDER BY created_at, rowid').all() as any[];
  const reset = () => {
    for (const server of [A, B]) {
      server.seen.length = 0;
      server.script.length = 0;
    }
    db.prepare('DELETE FROM ai_usage').run();
  };

  // A retried transient failure still leaves exactly one row, counted once.
  reset();
  A.script.push(fail(503), ok('after retry'));
  assertEqualOrThrow((await post('/chat', { message: 'Hi' })).status, 200, 'retry answers');
  let rows = usageRows();
  assertEqualOrThrow(rows.length, 1, 'one usage row for a retried request');
  assertEqualOrThrow(rows[0].input_tokens, 30, 'tokens counted once');
  assertEqualOrThrow(rows[0].status, 'ok', 'the request succeeded');
  assertEqualOrThrow(rows[0].fallback_from, null, 'not a fallback');

  // A fallback answer is one row naming the answering provider and model, flagged.
  reset();
  A.script.push(fail(500), fail(500));
  B.script.push(ok('from the spare'));
  const answered = await post('/chat', { message: 'Hello' });
  assertEqualOrThrow(answered.body.message, 'from the spare', 'the fallback answered');
  rows = usageRows();
  assertEqualOrThrow(rows.length, 1, 'one row for primary failures plus the fallback');
  assertEqualOrThrow(rows[0].provider, 'openai-compatible', 'the answering provider kind');
  assertEqualOrThrow(rows[0].fallback_from, 'primary', 'flagged with the assigned model');
  assertEqualOrThrow(rows[0].status, 'ok', 'the request itself succeeded');
  assertEqualOrThrow(rows[0].input_tokens, 30, 'only the answering call is counted');

  // The notice is stored with the reply and comes back with the conversation.
  const history = await request(app).get(`/api/ai/history/${answered.body.conversationId}`);
  const reply = history.body.messages.find((m: any) => m.role === 'assistant');
  assertEqualOrThrow(reply.fallback.to, 'Backup', 'a reopened conversation names the fallback');
  assertEqualOrThrow(reply.fallback.model, 'spare', 'and its model');

  // The dashboard lists it.
  const report = (await request(app).get('/api/ai/usage?days=7')).body;
  assertEqualOrThrow(report.fallbacks.length, 1, 'the report lists the fallback answer');
  assertEqualOrThrow(report.fallbacks[0].model, 'spare', 'the model that answered');
  assertEqualOrThrow(report.fallbacks[0].assignedModel, 'primary', 'the model it replaced');
  assertEqualOrThrow(report.fallbacks[0].failed, false, 'and whether it failed');

  // A request that fails everywhere is one failed row with the structured code and no body text.
  reset();
  A.script.push(fail(500), fail(500));
  B.script.push(fail(500), fail(500));
  const failed = await post('/chat', { message: 'Hello' });
  assertEqualOrThrow(failed.body.code, 'provider_unreachable', 'typed failure');
  rows = usageRows();
  assertEqualOrThrow(rows.length, 1, 'one row for a failed request');
  assertEqualOrThrow(rows[0].status, 'error', 'marked failed');
  assertEqualOrThrow(rows[0].error_code, 'provider_unreachable', 'the structured code');
  assertEqualOrThrow(rows[0].cost_micros, 0, 'no cost');
  assertOrThrow(!JSON.stringify(rows[0]).includes('sk-secret'), 'no provider body in the row');

  // Rate limits and credential failures keep their own codes in usage.
  reset();
  A.script.push(fail(401));
  await post('/chat', { message: 'Hello' });
  assertEqualOrThrow(usageRows()[0].error_code, 'invalid_credentials', '401 code in usage');
  reset();
  A.script.push(fail(400));
  await post('/chat', { message: 'Hello' });
  assertEqualOrThrow(usageRows().length, 1, 'a rejected request leaves one row');

  // A bounded history never opens with a reply whose question was cut away.
  const { boundHistory } = require('../main/services/ai/history-budget');
  const trimmed = boundHistory(
    [
      { role: 'user', content: 'q'.repeat(30) },
      { role: 'assistant', content: 'a'.repeat(30) },
      { role: 'user', content: 'q2' },
    ],
    6000,
    40,
  );
  assertEqualOrThrow(trimmed[0].role, 'user', 'history starts with a user message');

  // Upgrade path: columns exist on a database upgraded from the previous schema.
  const columns = (table: string) =>
    new Set(
      (db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name),
    );
  assertOrThrow(columns('ai_usage').has('fallback_from'), 'ai_usage.fallback_from');
  assertOrThrow(columns('ai_messages').has('fallback'), 'ai_messages.fallback');
  const legacy = new (require('better-sqlite3'))(':memory:');
  legacy.exec('CREATE TABLE ai_usage (id TEXT PRIMARY KEY); CREATE TABLE ai_messages (id TEXT)');
  const extra = require('../main/db-extra-migrations');
  extra.aiFallbackFlag(legacy);
  extra.aiFallbackFlag(legacy);
  assertOrThrow(
    (legacy.prepare('PRAGMA table_info(ai_usage)').all() as { name: string }[]).some(
      (c) => c.name === 'fallback_from',
    ),
    'the migration adds the column and is idempotent',
  );
  legacy.close();

  await A.close();
  await B.close();
  closeDatabase();
  fs.rmSync(testDir, { recursive: true, force: true });
  console.log('✓ AI usage across retries and fallbacks');
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
