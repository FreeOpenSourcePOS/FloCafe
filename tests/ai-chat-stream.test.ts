/** Run: node tests/run-electron-node-test.cjs tests/ai-chat-stream.test.ts */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-ai-stream-'));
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
  now,
  seedOwnerUser,
} = require('./helpers/test-setup');

type SseEvent = { event: string; data: any };

function parseSse(text: string): SseEvent[] {
  return text
    .split('\n\n')
    .filter((block) => block.trim())
    .map((block) => {
      const event = /^event: (.*)$/m.exec(block)?.[1] ?? '';
      const data = JSON.parse(/^data: (.*)$/m.exec(block)?.[1] ?? 'null');
      return { event, data };
    });
}

const sseChunk = (payload: unknown) => `data: ${JSON.stringify(payload)}\n\n`;
const textChunk = (content: string) => ({ choices: [{ delta: { content } }] });

async function waitFor(check: () => boolean, label: string): Promise<void> {
  for (let i = 0; i < 100; i += 1) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`timed out waiting for ${label}`);
}

async function main(): Promise<void> {
  initTestDb();
  const { getDatabase } = require('../main/db');
  const registry = require('../main/services/ai/registry');
  const assignments = require('../main/services/ai/assignments');
  const express = require('express');
  const request = require('supertest');
  const expressRateLimit = require('express-rate-limit');
  const db = getDatabase();
  db.prepare('INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, ?)').run(
    'ai_consent',
    'true',
    now(),
  );

  // A scriptable fake upstream: each request pops the next handler.
  const seen: { url: string; body: any; closed: boolean }[] = [];
  const script: ((req: any, res: any, entry: (typeof seen)[number]) => void)[] = [];
  const upstream = http.createServer((req: any, res: any) => {
    let raw = '';
    req.on('data', (chunk: Buffer) => (raw += chunk));
    req.on('end', () => {
      const entry = { url: req.url, body: JSON.parse(raw), closed: false };
      seen.push(entry);
      res.on('close', () => (entry.closed = !res.writableEnded));
      const handler = script.shift();
      if (!handler) {
        res.statusCode = 500;
        res.end('unscripted');
        return;
      }
      handler(req, res, entry);
    });
  });
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const address = `http://127.0.0.1:${upstream.address().port}/v1`;
  const sse = (res: any) =>
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });

  const owner = seedOwnerUser(db);
  const { aiRoutes } = require('../main/routes/ai');
  const app = express();
  app.use(express.json());
  app.use(expressRateLimit({ windowMs: 60 * 1000, limit: 1000 }));
  app.use((req: any, _res: unknown, next: () => void) => {
    req.user = { userId: owner.userId };
    next();
  });
  app.use('/api/ai', aiRoutes);
  const stream = (body: unknown) =>
    request(app)
      .post('/api/ai/chat/stream')
      .send(body)
      .buffer(true)
      .parse((res: any, done: (err: Error | null, body: string) => void) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (chunk: string) => (text += chunk));
        res.on('end', () => done(null, text));
      });

  const provider = registry.createAiProviderConfig({
    name: 'Desk',
    kind: 'local',
    baseUrl: address,
  });
  assignments.setAiAssignment('chat', {
    providerId: provider.id,
    model: 'house-model',
    acknowledged: true,
  });

  // Consent gate: nothing leaves the device and the error is structured.
  const refused = await request(app).post('/api/ai/chat/stream').send({ message: 'Hi' });
  assertEqualOrThrow(refused.status, 400, 'no consent, no stream');
  assertEqualOrThrow(refused.body.code, 'consent_required', 'structured consent error');
  assertEqualOrThrow(seen.length, 0, 'the provider was not contacted');
  registry.updateAiProviderConfig(provider.id, { consent: true });

  // Plain text streaming: deltas, usage, then done; the turn is persisted once.
  script.push((_req, res) => {
    sse(res);
    res.write(sseChunk({ model: 'house-model', ...textChunk('Hel') }));
    res.write(sseChunk(textChunk('lo ')));
    res.write(sseChunk(textChunk('there')));
    res.write(sseChunk({ choices: [], usage: { prompt_tokens: 7, completion_tokens: 3 } }));
    res.end('data: [DONE]\n\n');
  });
  const first = await stream({ message: 'Say hello' });
  assertEqualOrThrow(first.status, 200, 'stream opens');
  assertOrThrow(/text\/event-stream/.test(first.headers['content-type']), 'event-stream type');
  const events = parseSse(first.body);
  assertEqualOrThrow(
    events.map((item) => item.event).join(','),
    'delta,delta,delta,usage,done',
    'event order',
  );
  assertEqualOrThrow(
    events
      .slice(0, 3)
      .map((item) => item.data.text)
      .join(''),
    'Hello there',
    'deltas',
  );
  assertEqualOrThrow(events[3].data.inputTokens, 7, 'usage input');
  assertEqualOrThrow(events[3].data.outputTokens, 3, 'usage output');
  const done = events[4].data;
  assertEqualOrThrow(done.message, 'Hello there', 'done carries the full text');
  assertEqualOrThrow(done.sentPreview.provider, 'Desk', 'done names the provider');
  assertEqualOrThrow(seen[0].body.stream, true, 'upstream asked to stream');
  assertEqualOrThrow(seen[0].body.model, 'house-model', 'assigned model used');
  assertEqualOrThrow(
    db
      .prepare('SELECT COUNT(*) c FROM ai_messages WHERE conversation_id = ?')
      .get(done.conversationId).c,
    2,
    'turn persisted',
  );
  assertEqualOrThrow(db.prepare('SELECT COUNT(*) c FROM ai_usage').get().c, 1, 'usage recorded');

  // Retry replaces the latest pair and re-sends the same user prompt.
  script.push((_req, res) => {
    sse(res);
    res.write(sseChunk(textChunk('Hi again')));
    res.end('data: [DONE]\n\n');
  });
  const retried = await stream({ retryOf: done.assistantMessageId });
  const retryDone = parseSse(retried.body).at(-1) as SseEvent;
  assertEqualOrThrow(retryDone.event, 'done', 'retry completes');
  assertEqualOrThrow(retryDone.data.retryOf, done.assistantMessageId, 'retry is linked');
  assertEqualOrThrow(retryDone.data.conversationId, done.conversationId, 'same conversation');
  assertEqualOrThrow(seen[1].body.messages.at(-1).content, 'Say hello', 'last user turn re-run');
  assertEqualOrThrow(
    seen[1].body.messages.filter((m: any) => m.role === 'user').length,
    1,
    'old pair is not history',
  );
  assertEqualOrThrow(
    db
      .prepare('SELECT COUNT(*) c FROM ai_messages WHERE conversation_id = ?')
      .get(done.conversationId).c,
    2,
    'pair replaced, not duplicated',
  );
  const stale = await stream({ retryOf: done.assistantMessageId });
  assertEqualOrThrow(stale.status, 404, 'the replaced reply cannot be retried again');
  const other = await request(app).post('/api/ai/chat/stream').send({ retryOf: 'missing-id' });
  assertEqualOrThrow(other.status, 404, 'unknown reply');

  // Tool calls are assembled from fragments, run, and reported as events.
  script.push((_req, res) => {
    sse(res);
    res.write(
      sseChunk({
        choices: [
          {
            delta: {
              tool_calls: [
                {
                  index: 0,
                  id: 'call_1',
                  function: { name: 'catalog_inspect', arguments: '{"que' },
                },
              ],
            },
          },
        ],
      }),
    );
    res.write(
      sseChunk({
        choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'ry":"x"}' } }] } }],
      }),
    );
    res.write(sseChunk({ choices: [{ finish_reason: 'tool_calls', delta: {} }] }));
    res.end('data: [DONE]\n\n');
  });
  script.push((_req, res) => {
    sse(res);
    res.write(sseChunk(textChunk('Checked.')));
    res.end('data: [DONE]\n\n');
  });
  const tooled = parseSse((await stream({ message: 'Look at the menu' })).body);
  const names = tooled.map((item) => item.event);
  assertOrThrow(
    names.indexOf('tool.start') >= 0 && names.indexOf('tool.start') < names.indexOf('tool.result'),
    `tool events in order: ${names.join(',')}`,
  );
  assertEqualOrThrow(
    tooled.find((i) => i.event === 'tool.start')?.data.name,
    'catalog_inspect',
    'tool name',
  );
  assertEqualOrThrow(tooled.find((i) => i.event === 'tool.result')?.data.id, 'call_1', 'tool id');
  const second = seen.at(-1)!.body.messages;
  assertEqualOrThrow(
    second.some((m: any) => m.role === 'tool'),
    true,
    'tool result fed back',
  );
  assertEqualOrThrow(
    second.find((m: any) => m.tool_calls)?.tool_calls[0].function.arguments,
    '{"query":"x"}',
    'arguments joined',
  );
  assertEqualOrThrow((tooled.at(-1) as SseEvent).data.message, 'Checked.', 'final reply');

  // A server that ignores stream:true still works.
  script.push((_req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ choices: [{ message: { content: 'plain reply' } }] }));
  });
  const plain = parseSse((await stream({ message: 'plain please' })).body);
  assertEqualOrThrow(plain[0].event, 'delta', 'plain JSON still emits a delta');
  assertEqualOrThrow((plain.at(-1) as SseEvent).data.message, 'plain reply', 'plain JSON reply');

  // Provider failures before any text become an HTTP error with a code.
  script.push((_req, res) => {
    res.statusCode = 401;
    res.end('{"error":"nope sk-secret-key-value"}');
  });
  const rejected = await request(app).post('/api/ai/chat/stream').send({ message: 'fail' });
  assertEqualOrThrow(rejected.body.code, 'invalid_credentials', 'upstream 401 mapped');
  assertOrThrow(!JSON.stringify(rejected.body).includes('sk-secret'), 'no upstream body leaks');
  script.push((_req, res) => {
    res.writeHead(302, { Location: 'http://127.0.0.1:1/' });
    res.end();
  });
  const redirected = await request(app).post('/api/ai/chat/stream').send({ message: 'redirect' });
  assertEqualOrThrow(redirected.status, 502, 'redirects are refused');

  // A failure after text has started arrives as an error event.
  script.push((_req, res) => {
    sse(res);
    res.write(sseChunk(textChunk('partial')));
    res.write(sseChunk({ error: { message: 'boom' } }));
    res.end();
  });
  const broken = parseSse((await stream({ message: 'break midway' })).body);
  assertEqualOrThrow(broken.at(-1)?.event, 'error', 'mid-stream failure is an event');
  assertEqualOrThrow(broken.at(-1)?.data.retryable, true, 'retryable flag');
  assertEqualOrThrow(
    broken.some((i) => i.event === 'done'),
    false,
    'no done after an error',
  );

  // Client disconnect aborts the upstream request and records partial usage.
  const usageBefore = db.prepare('SELECT COUNT(*) c FROM ai_usage').get().c;
  const messagesBefore = db.prepare('SELECT COUNT(*) c FROM ai_messages').get().c;
  script.push((_req, res) => {
    sse(res);
    res.write(sseChunk(textChunk('x'.repeat(80))));
  });
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const seenBefore = seen.length;
  await new Promise<void>((resolve, reject) => {
    const req = http.request(
      {
        host: '127.0.0.1',
        port: server.address().port,
        path: '/api/ai/chat/stream',
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      },
      (res: any) => {
        res.once('data', () => {
          req.destroy();
          resolve();
        });
      },
    );
    req.on('error', () => undefined);
    setTimeout(() => reject(new Error('no first event')), 5000).unref();
    req.end(JSON.stringify({ message: 'cancel me' }));
  });
  await waitFor(() => seen[seenBefore]?.closed === true, 'upstream abort');
  await waitFor(
    () => db.prepare('SELECT COUNT(*) c FROM ai_usage').get().c === usageBefore + 1,
    'partial usage',
  );
  const partial = db
    .prepare('SELECT output_tokens FROM ai_usage ORDER BY rowid DESC LIMIT 1')
    .get();
  assertEqualOrThrow(partial.output_tokens, 20, 'partial output estimated from received text');
  assertEqualOrThrow(
    db.prepare('SELECT COUNT(*) c FROM ai_messages').get().c,
    messagesBefore,
    'a cancelled turn is not saved',
  );
  await new Promise((resolve) => server.close(resolve));

  // The mock provider streams too.
  const { MockAiProvider } = require('../main/services/ai-provider');
  const pieces: string[] = [];
  const mocked = await new MockAiProvider().chat({
    messages: [{ role: 'user', content: 'hello' }],
    model: 'x',
    onDelta: (text: string) => pieces.push(text),
  });
  assertEqualOrThrow(pieces.join(''), mocked.text, 'mock deltas add up to the reply');
  assertOrThrow(pieces.length > 1, 'mock streams in pieces');

  await new Promise((resolve) => upstream.close(resolve));
  console.log('✓ AI chat streaming');
}

main()
  .then(() => {
    closeDatabase();
    fs.rmSync(testDir, { recursive: true, force: true });
    process.exit(0);
  })
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
