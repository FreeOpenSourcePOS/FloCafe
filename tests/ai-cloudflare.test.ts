/**
 * Cloudflare Workers AI setup and catalogue, and the deadlines every AI call runs under.
 * Run: node tests/run-electron-node-test.cjs tests/ai-cloudflare.test.ts
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-ai-cloudflare-'));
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
} = require('./helpers/test-setup');

const ACCOUNT = '0123456789abcdef0123456789abcdef';
const BASE = `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/ai/v1`;
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The shape of one row as the live catalogue returns it. */
const row = (name: string, task: string, properties: Record<string, unknown> = {}) => ({
  id: 'c329a1f9-323d-4e91-b2aa-582dd4188d34',
  source: 1,
  name,
  description: `${name} description`,
  task: { id: 't', name: task },
  properties: Object.entries(properties).map(([property_id, value]) => ({ property_id, value })),
});

async function failure(run: () => unknown): Promise<any> {
  try {
    await run();
  } catch (error) {
    return error;
  }
  throw new Error('expected a failure');
}

async function testCatalogue(): Promise<void> {
  const { getDatabase } = require('../main/db');
  const registry = require('../main/services/ai/registry');
  const discovery = require('../main/services/ai/discovery');
  const models = require('../main/services/ai/models');
  const { ProviderHttpError } = require('../main/services/ai-provider-errors');

  // The owner enters an Account ID and a token; the app builds the address.
  for (const accountId of [undefined, '', 'my-account', `${ACCOUNT}0`, `${ACCOUNT}/../x`]) {
    const error = await failure(() =>
      registry.createAiProviderConfig({
        name: 'CF',
        kind: 'cloudflare',
        accountId,
        apiKey: 'tok-1',
      }),
    );
    assertOrThrow(/Account ID/.test(error.message), `account ${accountId} is refused`);
  }
  const noToken = await failure(() =>
    registry.createAiProviderConfig({ name: 'CF', kind: 'cloudflare', accountId: ACCOUNT }),
  );
  assertOrThrow(/API token/.test(noToken.message), 'a token is required');
  assertEqualOrThrow(registry.listAiProviderConfigs().length, 0, 'nothing refused was saved');
  const provider = registry.createAiProviderConfig({
    name: 'CF',
    kind: 'cloudflare',
    accountId: ` ${ACCOUNT.toUpperCase()} `,
    apiKey: 'cf-token-123456',
  });
  assertEqualOrThrow(provider.baseUrl, BASE, 'the address is built from the account');
  const renamed = registry.updateAiProviderConfig(provider.id, { name: 'Workers AI' });
  assertEqualOrThrow(renamed.baseUrl, BASE, 'a rename keeps the address');
  assertOrThrow(renamed.hasKey, 'and the token');

  // Every page is read, ids come from `name`, and only chat models are kept.
  const pages = [
    [
      row('@cf/meta/big', 'Text Generation', {
        context_window: '24000',
        function_calling: 'true',
        price: [
          { unit: 'per M input tokens', price: 0.29, currency: 'USD' },
          { unit: 'per M output tokens', price: 2.25, currency: 'USD' },
        ],
      }),
      row('@cf/baai/embed', 'Text Embeddings', { max_input_tokens: '512' }),
    ],
    [row('@cf/meta/eye', 'Text Generation', { context_window: '128000', vision: 'true' })],
  ];
  const asked: URL[] = [];
  const serve = (info: (page: number) => unknown) => async (url: URL, headers: any) => {
    asked.push(url);
    assertEqualOrThrow(headers.Authorization, 'Bearer cf-token-123456', 'the token is sent');
    const page = Number(url.searchParams.get('page'));
    return { success: true, result: pages[page - 1] ?? [], result_info: info(page) };
  };
  const listed = await discovery.refreshAiModels(
    provider.id,
    serve(() => undefined),
  );
  assertEqualOrThrow(
    asked[0].href,
    `https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/ai/models/search?per_page=100&page=1`,
    'the model search address',
  );
  assertEqualOrThrow(asked.length, 3, 'pages are read until one adds nothing');
  assertEqualOrThrow(
    listed.map((m: any) => m.id).join(),
    '@cf/meta/big,@cf/meta/eye',
    'chat models from every page',
  );
  const [big, eye] = listed;
  assertEqualOrThrow(big.contextLength, 24000, 'context window');
  assertEqualOrThrow(big.tools, 'supported', 'tool support');
  assertEqualOrThrow(big.capabilities.vision, 'unsupported', 'no vision');
  assertEqualOrThrow(big.outputPrice, 2.25, 'price per million');
  assertEqualOrThrow(eye.tools, 'unsupported', 'no tools');
  assertEqualOrThrow(eye.capabilities.vision, 'supported', 'vision');
  assertEqualOrThrow(models.listStoredAiModels(provider.id).length, 2, 'the list is cached');
  assertEqualOrThrow(
    getDatabase()
      .prepare(
        "SELECT output_per_million p FROM ai_model_pricing WHERE provider_kind = 'cloudflare'",
      )
      .get()?.p,
    2.25,
    'listed prices reach the price book',
  );
  asked.length = 0;
  await discovery.refreshAiModels(
    provider.id,
    serve(() => ({ total_count: 3 })),
  );
  assertEqualOrThrow(asked.length, 2, 'a reported total saves the extra request');

  // A server that ignores `page` cannot loop forever.
  asked.length = 0;
  await discovery.refreshAiModels(provider.id, async (url: URL) => {
    asked.push(url);
    return { result: pages[0] };
  });
  assertEqualOrThrow(asked.length, 2, 'a repeated page ends the list');

  for (const status of [401, 403, 404]) {
    const refused = await failure(() =>
      discovery.refreshAiModels(provider.id, async () => {
        throw new ProviderHttpError(status, 'secret body');
      }),
    );
    assertOrThrow(/Account ID.*API token/.test(refused.message), `${status} says what to check`);
  }

  // A Cloudflare address saved as openai-compatible gets the same list and keeps its settings.
  const older = registry.createAiProviderConfig({
    name: 'Old',
    kind: 'openai-compatible',
    baseUrl: BASE,
    apiKey: 'cf-token-123456',
    consent: true,
  });
  const upgraded = await discovery.refreshAiModels(
    older.id,
    serve(() => undefined),
  );
  assertEqualOrThrow(upgraded.length, 2, 'the existing provider lists models');
  assertEqualOrThrow(
    require('../main/services/ai/usage').findModelPrice('openai-compatible', '@cf/meta/big')
      ?.outputPerMillion,
    2.25,
    'and its spend is counted at the listed price',
  );
  const kept = registry.getAiProviderConfig(older.id);
  assertOrThrow(
    kept.kind === 'openai-compatible' && kept.consented && kept.hasKey,
    'its type, consent and key are unchanged',
  );
}

async function testOutputLimit(): Promise<void> {
  const { cloudflareAccountId, cloudflareMaxTokens } = require('../main/services/ai/cloudflare');
  assertEqualOrThrow(cloudflareMaxTokens(1_000_000, 300), 8192, 'capped on a large model');
  assertEqualOrThrow(cloudflareMaxTokens(null, 300), 4096, 'a safe value without metadata');
  const tight = cloudflareMaxTokens(24_000, 57_000);
  assertOrThrow(tight >= 1024 && 19_000 + tight <= 24_000, `fits a small context (${tight})`);
  assertEqualOrThrow(cloudflareMaxTokens(24_000, 900_000), 1024, 'never zero or negative');
  assertEqualOrThrow(cloudflareAccountId(`${BASE}/`), ACCOUNT, 'the address is recognised');
  for (const other of [
    'https://api.openai.com/v1',
    `https://api.cloudflare.com.evil.example/client/v4/accounts/${ACCOUNT}/ai/v1`,
    `http://api.cloudflare.com/client/v4/accounts/${ACCOUNT}/ai/v1`,
    'nonsense',
  ]) {
    assertEqualOrThrow(cloudflareAccountId(other), null, `${other} is not Workers AI`);
  }
}

/** Catches the request a saved Cloudflare provider would send, without sending it. */
async function testRequestCarriesLimit(): Promise<void> {
  const https = require('node:https');
  const { EventEmitter } = require('node:events');
  const registry = require('../main/services/ai/registry');
  const { createAiChatProvider, transportFor } = require('../main/services/ai/chat-target');
  const config = registry.listAiProviderConfigs().find((item: any) => item.kind === 'cloudflare');
  const original = https.request;
  let sent: { href: string; body: any } | null = null;
  https.request = (url: URL) =>
    Object.assign(new EventEmitter(), {
      destroy() {},
      end(data: Buffer) {
        sent = { href: url.href, body: JSON.parse(String(data)) };
        setImmediate(() => this.emit('error', new Error('not sent')));
      },
    });
  try {
    const send = async (model: string) => {
      const provider = createAiChatProvider({
        config,
        transport: transportFor(config.kind),
        model,
      });
      await failure(() => provider.chat({ messages: [{ role: 'user', content: 'Hi' }], model }));
      return sent!;
    };
    // The catalogue test left this model with a 24,000-token window.
    const known = await send('@cf/meta/big');
    assertEqualOrThrow(known.href, `${BASE}/chat/completions`, 'the chat address');
    assertEqualOrThrow(known.body.max_tokens, 8192, 'the limit follows the stored window');
    assertEqualOrThrow((await send('typed-by-hand')).body.max_tokens, 4096, 'an unlisted model');
  } finally {
    https.request = original;
  }
}

async function testDeadlines(): Promise<void> {
  const { OpenAiCompatibleProvider } = require('../main/services/ai-provider');
  const { classifyAiError } = require('../main/services/ai/errors');
  const { aiDeadlines } = require('../main/services/ai/deadline');
  const { chatWithResilience, aiRetryPolicy } = require('../main/services/ai/resilient-chat');
  aiRetryPolicy.retryDelayMs = 0;
  aiRetryPolicy.jitterMs = 0;
  Object.assign(aiDeadlines, { firstByteMs: 400, idleMs: 400, streamMaxMs: 5_000 });

  type Send = (payload: unknown) => void;
  let script: (send: Send, res: any) => Promise<void> = async () => {};
  const bodies: any[] = [];
  const server = http.createServer((req: any, res: any) => {
    let raw = '';
    req.on('data', (chunk: Buffer) => (raw += chunk));
    req.on('end', () => {
      bodies.push(JSON.parse(raw));
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.flushHeaders();
      void script((payload) => res.write(`data: ${JSON.stringify(payload)}\n\n`), res);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const provider = new OpenAiCompatibleProvider(
    'local',
    `http://127.0.0.1:${server.address().port}/v1`,
    '',
  );
  const text = (content: string) => ({ choices: [{ delta: { content } }] });
  const thought = { choices: [{ delta: { reasoning_content: 'hmm' } }] };
  const end = (send: Send, res: any, finish_reason: string) => {
    send({ choices: [{ delta: {}, finish_reason }] });
    res.end('data: [DONE]\n\n');
  };
  const chat = (extra: object = {}) =>
    provider.chat({
      messages: [{ role: 'user', content: 'Hi' }],
      model: 'm',
      onDelta: () => {},
      ...extra,
    });
  const code = async (extra: object = {}) => classifyAiError(await failure(() => chat(extra))).code;

  try {
    // Headers alone are not a reply.
    script = async () => {};
    assertEqualOrThrow(await code(), 'no_first_response', 'a silent provider');

    // A slow first byte inside the limit is fine.
    script = async (send, res) => {
      await wait(200);
      send(text('late'));
      end(send, res, 'stop');
    };
    assertEqualOrThrow((await chat()).text, 'late', 'a slow start still answers');

    // A steady stream may run well past both the first-byte and the silence limits.
    script = async (send, res) => {
      for (let i = 0; i < 20; i += 1) {
        send(text('x'));
        await wait(50);
      }
      end(send, res, 'stop');
    };
    const started = Date.now();
    assertEqualOrThrow((await chat()).text, 'x'.repeat(20), 'a long steady reply is complete');
    assertOrThrow(Date.now() - started > 800, 'and it outlasted the limits');

    // Reasoning counts as activity, so a model that thinks for a while is not cut off.
    script = async (send, res) => {
      for (let i = 0; i < 16; i += 1) {
        send(thought);
        await wait(50);
      }
      send(text('42'));
      end(send, res, 'stop');
    };
    assertEqualOrThrow((await chat()).text, '42', 'the answer after the reasoning');

    script = async (send) => send(text('Hel'));
    assertEqualOrThrow(await code(), 'stalled', 'a stream that goes quiet');

    // The hard cap still ends a stream that never stops.
    script = async (send, res) => {
      while (!res.destroyed) {
        send(text('x'));
        await wait(50);
      }
    };
    assertEqualOrThrow(await code({ timeoutMs: 500 }), 'timeout', 'the hard cap');

    script = async (send, res) => {
      send(thought);
      end(send, res, 'length');
    };
    const limit = classifyAiError(await failure(() => chat()));
    assertEqualOrThrow(limit.code, 'output_limit', 'only reasoning, then the output limit');
    assertOrThrow(/output limit/.test(limit.message), 'and the message says so');
    script = async (send, res) => {
      send(thought);
      end(send, res, 'stop');
    };
    assertEqualOrThrow(await code(), 'empty_reply', 'only reasoning, then a normal stop');

    const dead = new OpenAiCompatibleProvider('local', 'http://127.0.0.1:9/v1', '');
    const refused = await failure(() =>
      dead.chat({ messages: [{ role: 'user', content: 'Hi' }], model: 'm', onDelta: () => {} }),
    );
    assertEqualOrThrow(classifyAiError(refused).code, 'provider_unreachable', 'nothing listening');

    // A missed deadline moves on to the fallback instead of waiting twice for the same model.
    script = async () => {};
    let primaryCalls = 0;
    const answer = { text: 'spare', model: 's', usage: {} };
    const rescued = await chatWithResilience({
      primary: { label: 'A', model: 'a', provider: () => 'primary' },
      fallbacks: [{ label: 'B', model: 'b', provider: () => 'spare' }],
      signal: new AbortController().signal,
      streamedText: () => false,
      call: async (_endpoint: unknown, which: string) => {
        if (which === 'spare') return answer;
        primaryCalls += 1;
        return chat();
      },
    });
    assertEqualOrThrow(rescued.result.text, 'spare', 'the fallback answered');
    assertEqualOrThrow(primaryCalls, 1, 'the slow model was asked once');
    assertOrThrow(!('max_tokens' in bodies[0]), 'other providers get no output limit');
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

function testPlanRefusal(): void {
  const { classifyAiError } = require('../main/services/ai/errors');
  const { ProviderHttpError } = require('../main/services/ai-provider-errors');
  const code = (body: string) => classifyAiError(new ProviderHttpError(403, body)).code;
  assertEqualOrThrow(
    code('AiError: Model @cf/acme/chat-5.3 is not available on the Workers Free plan'),
    'model_unavailable',
    'a paid-only model is not a rejected key',
  );
  assertEqualOrThrow(code('Authentication error'), 'invalid_credentials', 'a refused key');
}

async function main(): Promise<void> {
  initTestDb();
  testPlanRefusal();
  await testCatalogue();
  await testOutputLimit();
  await testRequestCarriesLimit();
  await testDeadlines();
}

main()
  .then(() => {
    closeDatabase();
    fs.rmSync(testDir, { recursive: true, force: true });
    console.log('ai-cloudflare tests passed');
    process.exit(0);
  })
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
