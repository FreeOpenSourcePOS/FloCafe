/** Run: node tests/run-electron-node-test.cjs tests/ai-resilience.test.ts */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-ai-resilience-'));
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
      const body = raw ? JSON.parse(raw) : null;
      seen.push(body);
      const next = script.shift();
      if (!next) {
        res.statusCode = 500;
        return res.end('unscripted');
      }
      next(req, res, body);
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

const ok = (text: string) => (_req: any, res: any) => {
  res.setHeader('Content-Type', 'application/json');
  res.end(
    JSON.stringify({
      model: 'm',
      choices: [{ message: { content: text } }],
      usage: { prompt_tokens: 3, completion_tokens: 2 },
    }),
  );
};
const fail =
  (status: number, body = '{}', headers: Record<string, string> = {}) =>
  (_req: any, res: any) => {
    res.writeHead(status, headers);
    res.end(body);
  };

function parseSse(text: string): { event: string; data: any }[] {
  return text
    .split('\n\n')
    .filter((block) => block.trim())
    .map((block) => ({
      event: /^event: (.*)$/m.exec(block)?.[1] ?? '',
      data: JSON.parse(/^data: (.*)$/m.exec(block)?.[1] ?? 'null'),
    }));
}

async function main(): Promise<void> {
  initTestDb();
  const { getDatabase } = require('../main/db');
  const registry = require('../main/services/ai/registry');
  const assignments = require('../main/services/ai/assignments');
  const models = require('../main/services/ai/models');
  const errors = require('../main/services/ai/errors');
  const { AiError, AiCodedError } = require('../main/services/ai-error');
  const { ProviderHttpError } = require('../main/services/ai-provider-errors');
  const { aiRetryPolicy } = require('../main/services/ai/resilient-chat');
  const imageProviders = require('../main/services/ai/image-providers');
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

  // Every code of the error table, from the failure that produces it.
  const classify = (error: unknown) => errors.classifyAiError(error, 'Desk');
  const cases: [string, unknown, boolean][] = [
    ['invalid_credentials', new ProviderHttpError(401, '{"key":"sk-leak-1234567890"}'), false],
    ['insufficient_credits', new ProviderHttpError(402, ''), false],
    ['model_unavailable', new ProviderHttpError(404, ''), false],
    ['tool_calling_unsupported', new ProviderHttpError(400, 'tools are not supported'), false],
    ['rate_limited', new ProviderHttpError(429, '', 3000), true],
    ['timeout', new AiCodedError(504, 'timeout', 'The AI provider timed out'), true],
    ['provider_unreachable', new ProviderHttpError(503, 'down'), true],
    ['context_limit', new ProviderHttpError(400, 'maximum context length is 8192'), false],
    ['content_blocked', new ProviderHttpError(400, '{"error":"content_policy"}'), false],
    ['budget_exceeded', new AiError(400, 'The monthly AI budget has been reached'), false],
    ['consent_required', new AiError(400, 'Owner consent is required before sending data'), false],
    ['offline', new AiError(400, 'AI network calls are unavailable in Offline mode'), true],
    [
      'capability_unavailable',
      new assignments.CapabilityUnavailableError('chat', 'unassigned'),
      false,
    ],
  ];
  for (const [code, error, retryable] of cases) {
    const mapped = classify(error);
    assertEqualOrThrow(mapped.code, code, `${code} is classified`);
    assertEqualOrThrow(mapped.retryable, retryable, `${code} retryable flag`);
    assertOrThrow(mapped.message.length > 0 && !/sk-leak|\{/.test(mapped.message), `${code} text`);
    assertEqualOrThrow(mapped.provider, 'Desk', `${code} names the provider`);
  }
  const limited = classify(new ProviderHttpError(429, '', 3000));
  assertOrThrow(/3 seconds/.test(limited.message), 'the retry time is told when known');
  assertEqualOrThrow(limited.details?.retryAfterMs, 3000, 'and carried as a detail');
  assertEqualOrThrow(
    classify(new assignments.CapabilityUnavailableError('vision', 'no_key')).details?.reason,
    'no_key',
    'capability_unavailable says why',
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
    kind: 'local',
    baseUrl: B.base,
    consent: true,
  });
  const setChat = (fallbacks: unknown[] = []) =>
    assignments.setAiAssignment('chat', {
      providerId: desk.id,
      model: 'primary',
      fallbacks,
      acknowledged: true,
    });
  setChat();

  const app = express();
  app.use(express.json());
  app.use((req: any, _res: unknown, next: () => void) => {
    req.user = { userId: owner.userId };
    next();
  });
  app.use('/api/ai', aiRoutes);
  const post = (url: string, body: unknown) => request(app).post(`/api/ai${url}`).send(body);
  const stream = (body: unknown) =>
    post('/chat/stream', body)
      .buffer(true)
      .parse((res: any, done: (err: Error | null, body: string) => void) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => (text += chunk));
        res.on('end', () => done(null, text));
      });
  const reset = () => {
    for (const server of [A, B]) {
      server.seen.length = 0;
      server.script.length = 0;
    }
  };

  // Injected provider failures reach the client as structured errors; bodies are never echoed.
  const injected: [number, string, string][] = [
    [401, 'invalid_credentials', 'sk-secret-key-value'],
    [402, 'insufficient_credits', 'billing'],
    [404, 'model_unavailable', 'nope'],
    [400, 'content_blocked', '{"error":"content_policy sk-secret-key-value"}'],
    [400, 'context_limit', 'maximum context length is 8192'],
    [413, 'context_limit', 'too big'],
  ];
  for (const [status, code, body] of injected) {
    reset();
    A.script.push(fail(status, body));
    const res = await post('/chat', { message: 'Hi' });
    assertEqualOrThrow(res.body.code, code, `upstream ${status} maps to ${code}`);
    assertEqualOrThrow(typeof res.body.retryable, 'boolean', `${code} has a retry flag`);
    assertEqualOrThrow(res.body.provider, 'Desk', `${code} names the provider`);
    assertOrThrow(!JSON.stringify(res.body).includes('sk-secret'), `${code} leaks nothing`);
    assertEqualOrThrow(A.seen.length, 1, `${status} is not retried`);
  }

  // Tool-calling refusal: the plain retry without tools also fails, so the code is told.
  reset();
  A.script.push(fail(400, 'tools not supported'), fail(400, 'tools not supported'));
  const noTools = await post('/chat', { message: 'Hi' });
  assertEqualOrThrow(noTools.body.code, 'tool_calling_unsupported', 'tool refusal is typed');

  // Rate limits: a long Retry-After is not waited for, and tells the person when to retry.
  reset();
  A.script.push(fail(429, '{}', { 'Retry-After': '60' }));
  const slow = await post('/chat', { message: 'Hi' });
  assertEqualOrThrow(slow.body.code, 'rate_limited', 'rate limit is typed');
  assertEqualOrThrow(slow.body.retryable, true, 'rate limit is retryable');
  assertEqualOrThrow(slow.body.details.retryAfterMs, 60000, 'the retry time is reported');
  assertEqualOrThrow(A.seen.length, 1, 'a long Retry-After is not waited for');

  // One transient failure is retried once and the person never sees it.
  reset();
  A.script.push(fail(503), ok('second try'));
  const retried = await post('/chat', { message: 'Hi' });
  assertEqualOrThrow(retried.status, 200, 'a transient failure is retried');
  assertEqualOrThrow(retried.body.message, 'second try', 'the retry answer is returned');
  assertEqualOrThrow(A.seen.length, 2, 'exactly one retry');
  reset();
  A.script.push(fail(429, '{}', { 'Retry-After': '0' }), ok('after the limit'));
  assertEqualOrThrow((await post('/chat', { message: 'Hi' })).status, 200, 'short limit retried');

  // Persistent failure: two attempts, then a typed error that is safe to retry by hand.
  reset();
  A.script.push(fail(500), fail(500));
  const down = await post('/chat', { message: 'Hi' });
  assertEqualOrThrow(down.body.code, 'provider_unreachable', 'a 5xx is typed');
  assertEqualOrThrow(down.body.retryable, true, 'and retryable');
  assertEqualOrThrow(A.seen.length, 2, 'retried once, not more');

  // A provider that is not running at all.
  const dead = registry.createAiProviderConfig({
    name: 'Dead',
    kind: 'local',
    baseUrl: 'http://127.0.0.1:9/v1',
    consent: true,
  });
  assignments.setAiAssignment('chat', { providerId: dead.id, model: 'x', acknowledged: true });
  const unreachable = await post('/chat', { message: 'Hi' });
  assertEqualOrThrow(unreachable.body.code, 'provider_unreachable', 'a refused connection');
  assertEqualOrThrow(unreachable.body.provider, 'Dead', 'names the provider');
  setChat();

  // Fallbacks: used after a provider failure, with a visible notice, never for credentials.
  setChat([{ providerId: backup.id, model: 'spare' }]);
  reset();
  A.script.push(fail(500), fail(500));
  B.script.push(ok('from the spare'));
  const events = parseSse((await stream({ message: 'Hello' })).body);
  const notice = events.find((e) => e.event === 'fallback');
  assertEqualOrThrow(notice?.data.from, 'Desk', 'the notice names the failed provider');
  assertEqualOrThrow(notice?.data.to, 'Backup', 'and the one that answered');
  assertEqualOrThrow(notice?.data.model, 'spare', 'and its model');
  const done = events.at(-1) as { event: string; data: any };
  assertEqualOrThrow(done.data.message, 'from the spare', 'the fallback answered');
  assertEqualOrThrow(done.data.fallback.to, 'Backup', 'the final event is flagged');
  assertEqualOrThrow(B.seen[0].model, 'spare', 'the fallback model was called');

  reset();
  A.script.push(fail(401));
  const credentials = await post('/chat', { message: 'Hi' });
  assertEqualOrThrow(credentials.body.code, 'invalid_credentials', 'credentials do not fall back');
  assertEqualOrThrow(B.seen.length, 0, 'the fallback was not contacted');

  reset();
  A.script.push(fail(404));
  B.script.push(ok('model swapped'));
  const swapped = await post('/chat', { message: 'Hi' });
  assertEqualOrThrow(swapped.body.message, 'model swapped', 'a missing model uses the fallback');

  registry.updateAiProviderConfig(backup.id, { consent: false });
  reset();
  A.script.push(fail(500), fail(500));
  const unconsented = await post('/chat', { message: 'Hi' });
  assertEqualOrThrow(unconsented.body.code, 'provider_unreachable', 'no consent, no fallback');
  assertEqualOrThrow(B.seen.length, 0, 'data never reached the unconsented provider');
  registry.updateAiProviderConfig(backup.id, { consent: true });

  const caps = (chat: string) => ({
    chat,
    reasoning: 'unverified',
    vision: 'unverified',
    image_generation: 'unsupported',
    embedding: 'unsupported',
  });
  models.saveAiModels(backup.id, [
    {
      id: 'spare',
      name: 'spare',
      description: null,
      contextLength: null,
      inputPrice: null,
      outputPrice: null,
      capabilities: caps('unsupported'),
      tools: 'unverified',
      structuredOutput: 'unverified',
      evidence: 'metadata',
    },
  ]);
  reset();
  A.script.push(fail(500), fail(500));
  assertEqualOrThrow(
    (await post('/chat', { message: 'Hi' })).body.code,
    'provider_unreachable',
    'a model that fails the capability check is never a fallback',
  );
  assertEqualOrThrow(B.seen.length, 0, 'it was not called');
  setChat();

  // Nothing is retried once reply text has reached the person.
  reset();
  A.script.push((_req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'partial' } }] })}\n\n`);
    res.write(`data: ${JSON.stringify({ error: { message: 'boom' } })}\n\n`);
    res.end();
  });
  const partial = parseSse((await stream({ message: 'Hello' })).body);
  assertEqualOrThrow(partial.at(-1)?.event, 'error', 'a mid-stream failure is an error event');
  assertEqualOrThrow(A.seen.length, 1, 'no retry after text started');

  // Context limit: older turns are summarised once, then the turn is retried once.
  reset();
  A.script.push(ok('First answer'));
  const first = await post('/chat', { message: 'Tell me about espresso' });
  const conversationId = first.body.conversationId;
  reset();
  A.script.push(
    fail(400, 'maximum context length exceeded'),
    ok('Summary: espresso talk'),
    ok('Done'),
  );
  const condensed = await post('/chat', { message: 'And lungo?', conversationId });
  assertEqualOrThrow(condensed.status, 200, 'the turn succeeds after summarising');
  assertEqualOrThrow(condensed.body.message, 'Done', 'with the retried answer');
  assertEqualOrThrow(A.seen.length, 3, 'one failure, one summary, one retry');
  assertOrThrow(
    JSON.stringify(A.seen[2].messages).includes('Summary of the earlier conversation'),
    'the retry carries the summary',
  );
  reset();
  A.script.push(
    fail(400, 'maximum context length exceeded'),
    ok('Summary'),
    fail(400, 'maximum context length exceeded'),
  );
  const tooLong = await post('/chat', { message: 'And ristretto?', conversationId });
  assertEqualOrThrow(tooLong.body.code, 'context_limit', 'a second overflow ends in context_limit');
  assertEqualOrThrow(A.seen.length, 3, 'summarised once only');
  reset();
  A.script.push(fail(400, 'maximum context length exceeded'));
  const single = await post('/chat', { message: 'x'.repeat(50) });
  assertEqualOrThrow(single.body.code, 'context_limit', 'nothing to summarise on a new chat');
  assertEqualOrThrow(A.seen.length, 1, 'so it fails at once');

  // Images: the request is retried once before the provider worked, and failures are typed.
  const png = imageProviders.demoPng('stub').toString('base64');
  const images = await upstream();
  const gemini = registry.createAiProviderConfig({
    name: 'Gemini',
    kind: 'gemini',
    baseUrl: images.base.replace('/v1', '/v1beta'),
    apiKey: 'AIza-test-0123456789abcdef0123',
    consent: true,
  });
  models.saveAiModels(gemini.id, [
    {
      id: 'gem-img',
      name: 'gem-img',
      description: null,
      contextLength: null,
      inputPrice: null,
      outputPrice: null,
      imagePrice: 0.01,
      capabilities: {
        chat: 'unsupported',
        reasoning: 'unsupported',
        vision: 'unsupported',
        image_generation: 'supported',
        embedding: 'unsupported',
      },
      tools: 'unsupported',
      structuredOutput: 'unsupported',
      evidence: 'metadata',
    },
  ]);
  assignments.setAiAssignment('image_generation', { providerId: gemini.id, model: 'gem-img' });
  const imageOk = (_req: any, res: any) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(
      JSON.stringify({
        steps: [{ type: 'model_output', content: [{ type: 'image', data: png }] }],
      }),
    );
  };
  const generate = () => post('/images/generate', { prompt: 'a latte', confirmed: true });
  images.script.push(fail(503), imageOk);
  const made = await generate();
  assertEqualOrThrow(
    made.status,
    201,
    `an image request is retried once: ${made.body.error ?? ''}`,
  );
  assertEqualOrThrow(images.seen.length, 2, 'two calls reached the image provider');
  images.seen.length = 0;
  images.script.push(fail(500), fail(500));
  const imageDown = await generate();
  assertEqualOrThrow(imageDown.body.code, 'provider_unreachable', 'an image outage is typed');
  assertEqualOrThrow(imageDown.body.retryable, true, 'and can be retried with the same prompt');
  assertEqualOrThrow(imageDown.body.provider, 'Gemini', 'and names the provider');
  images.seen.length = 0;
  images.script.push(fail(401));
  assertEqualOrThrow((await generate()).body.code, 'invalid_credentials', 'image credentials');
  assertEqualOrThrow(images.seen.length, 1, 'rejected credentials are not retried');
  images.seen.length = 0;
  images.script.push(fail(400, '{"error":"SAFETY blocked"}'));
  assertEqualOrThrow((await generate()).body.code, 'content_blocked', 'image content policy');

  // The vision path uses the same mapping.
  const png1 = { attachments: [{ name: 'l.png', dataBase64: png }] };
  assignments.setAiAssignment('vision', { providerId: desk.id, model: 'eyes', acknowledged: true });
  reset();
  A.script.push(fail(401));
  const vision = await post('/chat', { message: 'What is this?', ...png1 });
  assertEqualOrThrow(vision.body.code, 'invalid_credentials', 'vision failures are typed');
  assignments.clearAiAssignment('vision');
  assertEqualOrThrow(
    (await post('/chat', { message: 'What is this?', ...png1 })).body.code,
    'capability_unavailable',
    'an unassigned vision capability is typed',
  );

  // Performance: history and tool output sent to the provider stay bounded.
  const insertMessage = db.prepare(
    'INSERT INTO ai_messages (id,conversation_id,role,content,created_at) VALUES (?,?,?,?,?)',
  );
  for (let i = 0; i < 20; i += 1) {
    insertMessage.run(
      `big-${i}`,
      conversationId,
      i % 2 ? 'assistant' : 'user',
      'z'.repeat(200_000),
      now(),
    );
  }
  reset();
  A.script.push(ok('bounded'));
  const bounded = await post('/chat', { message: 'And now?', conversationId });
  assertEqualOrThrow(bounded.status, 200, 'a huge stored history still answers');
  const sentHistory = JSON.stringify(A.seen[0].messages);
  assertOrThrow(
    sentHistory.length < 60_000,
    `the history sent is bounded (${sentHistory.length} chars)`,
  );
  assertOrThrow(sentHistory.includes('And now?'), 'the new question is always sent');
  const budget = require('../main/services/ai/history-budget');
  const long = Array.from({ length: 10 }, (_, i) => ({
    role: 'user',
    content: `${i}`.repeat(30_000),
  }));
  const kept = budget.boundHistory(long);
  assertOrThrow(
    kept.reduce((n: number, m: any) => n + m.content.length, 0) <=
      budget.AI_HISTORY_TOTAL_CHARS + 100,
    'boundHistory respects the total',
  );
  assertEqualOrThrow(kept.at(-1).content.slice(0, 1), '9', 'the newest turn is kept');
  const toolMessages = Array.from({ length: 8 }, (_, i) => ({
    role: 'tool',
    content: `${i}`.repeat(30_000),
  }));
  budget.compactToolResults(toolMessages);
  assertOrThrow(
    toolMessages.reduce((n: number, m: any) => n + m.content.length, 0) <=
      budget.AI_TOOL_CONTEXT_CHARS,
    'old tool results are replaced once they pile up',
  );
  assertEqualOrThrow(
    toolMessages.at(-1)?.content.length,
    30_000,
    'the newest tool result is intact',
  );

  closeDatabase();
  await Promise.all([A.close(), B.close(), images.close()]);
  fs.rmSync(testDir, { recursive: true, force: true });
  console.log('✓ AI resilience');
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
