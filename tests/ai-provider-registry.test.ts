/** Run: node tests/run-electron-node-test.cjs tests/ai-provider-registry.test.ts */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-ai-registry-'));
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

function throws(fn: () => unknown, pattern: RegExp, label: string): void {
  try {
    fn();
  } catch (error) {
    assertOrThrow(pattern.test((error as Error).message), `${label}: ${(error as Error).message}`);
    return;
  }
  throw new Error(`${label}: expected a failure`);
}

async function chatRouting(ctx: any): Promise<void> {
  const { db, express, request, expressRateLimit, registry, assignments, setSetting } = ctx;
  const http = require('node:http');
  const seen: { url: string; headers: any; body: any }[] = [];
  const upstream = http.createServer((req: any, res: any) => {
    let raw = '';
    req.on('data', (chunk: Buffer) => (raw += chunk));
    req.on('end', () => {
      seen.push({ url: req.url, headers: req.headers, body: JSON.parse(raw) });
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ choices: [{ message: { content: 'hello' } }] }));
    });
  });
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const address = `http://127.0.0.1:${upstream.address().port}/v1`;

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
  const chat = () => request(app).post('/api/ai/chat').send({ message: 'Hi' });

  // A store-wide consent from the old settings does not cover a newly added provider.
  setSetting('ai_consent', 'true');
  const local = registry.createAiProviderConfig({
    name: 'Desk',
    kind: 'local',
    baseUrl: address,
    headers: { 'X-Team': 'front' },
  });
  const unassigned = await chat();
  assertEqualOrThrow(unassigned.status, 409, 'chat needs an assignment');
  assignments.setAiAssignment('chat', {
    providerId: local.id,
    model: 'house-model',
    acknowledged: true,
  });
  const refused = await chat();
  assertOrThrow(/consent/i.test(refused.body.error), `consent needed: ${refused.body.error}`);
  assertEqualOrThrow(seen.length, 0, 'nothing leaves the device without consent');

  registry.updateAiProviderConfig(local.id, { consent: true });
  const answered = await chat();
  assertEqualOrThrow(answered.status, 200, `chat answers: ${answered.body.error ?? ''}`);
  assertEqualOrThrow(answered.body.message, 'hello', 'reply from the assigned provider');
  assertEqualOrThrow(answered.body.sentPreview.provider, 'Desk', 'preview names the provider');
  assertEqualOrThrow(seen[0].body.model, 'house-model', 'assigned model is used');
  assertEqualOrThrow(seen[0].headers['x-team'], 'front', 'custom header is sent');

  const moved = registry.updateAiProviderConfig(local.id, { baseUrl: `${address}/other` });
  assertEqualOrThrow(moved.consented, false, 'a new address needs consent again');
  assertEqualOrThrow((await chat()).status, 400, 'and chat stops until it is given');

  const legacy = await request(app).put('/api/ai/settings').send({ ai_chat_model: 'x' });
  assertEqualOrThrow(legacy.status, 409, 'old provider settings cannot silently diverge');
  const budget = await request(app).put('/api/ai/settings').send({ ai_history_limit: 10 });
  assertEqualOrThrow(budget.status, 200, 'other AI settings still save');

  await new Promise((resolve) => upstream.close(resolve));
}

async function testMessage(ctx: any): Promise<void> {
  const { registry, setSetting } = ctx;
  const http = require('node:http');
  const { sendAiTestMessage } = require('../main/services/ai/test-message');
  const { sampleAiCatalogue } = require('../main/services/ai/sample-catalogue');
  const { aiModelsUpdatedAt } = require('../main/services/ai/models');
  const bodies: any[] = [];
  const upstream = http.createServer((req: any, res: any) => {
    let raw = '';
    req.on('data', (chunk: Buffer) => (raw += chunk));
    req.on('end', () => {
      bodies.push(JSON.parse(raw));
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ choices: [{ message: { content: 'OK' } }] }));
    });
  });
  await new Promise<void>((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  const address = `http://127.0.0.1:${upstream.address().port}/v1`;
  const local = registry.createAiProviderConfig({ name: 'Probe', kind: 'local', baseUrl: address });

  const db = require('../main/db').getDatabase();
  const owner = seedOwnerUser(db).userId;
  const usageRows = () => db.prepare('SELECT COUNT(*) c FROM ai_usage').get().c;
  const before = usageRows();
  const refused = await sendAiTestMessage(owner, local.id, 'm').then(
    () => null,
    (error: Error) => error,
  );
  assertOrThrow(/consent/i.test(refused?.message ?? ''), 'a test needs consent too');
  assertEqualOrThrow(bodies.length, 0, 'nothing sent without consent');

  registry.updateAiProviderConfig(local.id, { consent: true });
  const result = await sendAiTestMessage(owner, local.id, 'house-model');
  assertEqualOrThrow(result.reply, 'OK', 'reply is returned');
  assertEqualOrThrow(bodies.length, 1, 'exactly one message is sent');
  assertEqualOrThrow(bodies[0].model, 'house-model', 'the chosen model is used');
  assertEqualOrThrow(bodies[0].messages.length, 1, 'no store context is attached');
  assertOrThrow(!('tools' in bodies[0]), 'no tools are offered');
  assertEqualOrThrow(usageRows(), before + 1, 'the test is recorded as usage');

  setSetting('offline_mode', 'true');
  const offline = await sendAiTestMessage(owner, local.id, 'house-model').then(
    () => null,
    (error: Error) => error,
  );
  assertOrThrow(/offline/i.test(offline?.message ?? ''), 'offline mode blocks the test');
  assertEqualOrThrow(bodies.length, 1, 'nothing sent offline');
  setSetting('offline_mode', 'false');

  assertEqualOrThrow(aiModelsUpdatedAt(local.id), null, 'no cache yet');
  const sample = sampleAiCatalogue();
  assertOrThrow(
    sample.some((m: any) => m.evidence === 'metadata' && m.capabilities.vision === 'supported') &&
      sample.some((m: any) => m.tools === 'unsupported'),
    'sample catalogue carries capability metadata',
  );
  registry.removeAiProviderConfig(local.id, { confirmed: true });
  await new Promise((resolve) => upstream.close(resolve));
}

async function main(): Promise<void> {
  initTestDb();
  const { getDatabase, clearAiPrivateDataForBackup } = require('../main/db');
  const registry = require('../main/services/ai/registry');
  const assignments = require('../main/services/ai/assignments');
  const vault = require('../main/services/ai/vault');
  const credentials = require('../main/services/ai-credentials');
  const db = getDatabase();
  const setSetting = (key: string, value: string) =>
    db
      .prepare('INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, ?)')
      .run(key, value, now());

  throws(
    () => assignments.resolveAiCapability('chat'),
    /No usable model for chat \(unassigned\)/,
    'nothing assigned',
  );

  // Legacy single-provider settings become configuration one, once.
  assertEqualOrThrow(registry.adoptLegacyAiProvider(), null, 'untouched install adopts nothing');
  setSetting('ai_provider', 'openrouter');
  setSetting('ai_chat_model', 'vendor/model-a');
  setSetting('ai_credential_id', 'cred-1');
  credentials.saveAiCredential('openrouter', 'sk-legacy-123456', '', 'cred-1');
  const first = registry.adoptLegacyAiProvider();
  assertOrThrow(first?.hasKey, 'legacy key carried into the vault');
  assertEqualOrThrow(first.keyLastFour, '3456', 'only the last four characters are exposed');
  assertEqualOrThrow(first.consented, false, 'consent is carried over, never assumed');
  assertEqualOrThrow(credentials.snapshotAiCredentialBytes(), null, 'the vault holds the only key');
  assertEqualOrThrow(
    assignments
      .listAiAssignments()
      .map((a: any) => a.capability)
      .sort()
      .join(),
    'chat,reasoning,vision',
    'vision follows the chat model so image attachments keep working',
  );
  assertEqualOrThrow(
    assignments.resolveAiCapability('vision').model,
    'vendor/model-a',
    'the chat model serves images when no vision model was chosen',
  );
  assertEqualOrThrow(registry.adoptLegacyAiProvider(), null, 'adoption runs once');
  assertEqualOrThrow(
    assignments.resolveAiCapability('chat').model,
    'vendor/model-a',
    'chat keeps its model',
  );

  // Secrets stay out of the database and the vault file is not plain text.
  const dump = JSON.stringify([
    db.prepare('SELECT * FROM ai_providers').all(),
    db.prepare('SELECT * FROM settings').all(),
  ]);
  assertOrThrow(!dump.includes('sk-legacy'), 'no key in the database');
  const vaultFile = path.join(testDir, 'ai-provider-vault.enc');
  assertOrThrow(!fs.readFileSync(vaultFile, 'utf8').includes('sk-legacy'), 'vault is encrypted');

  // Clearing the legacy credential leaves the vault alone.
  credentials.clearAiCredential();
  assertOrThrow(registry.getAiProviderConfig(first.id).hasKey, 'vault survives legacy cleanup');

  throws(
    () =>
      registry.createAiProviderConfig({
        name: 'x',
        kind: 'openai',
        headers: { Authorization: 'a' },
      }),
    /cannot be overridden/,
    'reserved header refused',
  );
  throws(
    () => registry.createAiProviderConfig({ name: 'x', kind: 'openai-compatible' }),
    /web address/,
    'compatible needs an address',
  );
  throws(
    () => registry.createAiProviderConfig({ name: 'x', kind: 'openai', apiKey: 'bad key' }),
    /valid API key/,
    'bad key refused',
  );
  assertEqualOrThrow(registry.listAiProviderConfigs().length, 1, 'refused providers are not saved');

  // A key never follows a provider to a new address.
  const custom = registry.createAiProviderConfig({
    name: 'Mine',
    kind: 'openai-compatible',
    baseUrl: 'https://one.example.com/v1',
    apiKey: 'sk-custom-999999',
  });
  throws(
    () =>
      registry.updateAiProviderConfig(custom.id, {
        baseUrl: 'https://two.example.com/v1',
        apiKey: 'bad key',
      }),
    /API key/,
    'a bad replacement key is refused',
  );
  assertOrThrow(registry.getAiProviderConfig(custom.id).hasKey, 'the stored key survives it');
  const moved = registry.updateAiProviderConfig(custom.id, {
    baseUrl: 'https://two.example.com/v1',
  });
  assertOrThrow(!moved.hasKey, 'key dropped on address change');
  assertEqualOrThrow(
    vault.readAiSecret(custom.id, { kind: 'openai-compatible', baseUrl: custom.baseUrl }),
    null,
    'old address cannot read it either',
  );

  const openai = registry.createAiProviderConfig({ name: 'OpenAI', kind: 'openai' });
  throws(
    () => assignments.setAiAssignment('vision', { providerId: openai.id, model: 'v1' }),
    /unverified for vision/,
    'unknown model needs an acknowledgement',
  );
  const ack = { acknowledged: true };
  assignments.setAiAssignment('vision', { providerId: openai.id, model: 'v1', ...ack });
  throws(() => assignments.resolveAiCapability('vision'), /\(no_key\)/, 'keyless cloud provider');
  assignments.setAiAssignment('vision', {
    providerId: openai.id,
    model: 'v1',
    enabled: false,
    ...ack,
  });
  throws(() => assignments.resolveAiCapability('vision'), /disabled/, 'disabled capability');
  assignments.setAiAssignment('chat', {
    ...ack,
    providerId: first.id,
    model: 'vendor/model-a',
    fallbacks: [
      { providerId: openai.id, model: 'keyless' },
      { providerId: custom.id, model: 'ok' },
    ],
  });
  assertEqualOrThrow(
    assignments
      .resolveAiCapability('chat')
      .fallbacks.map((f: any) => f.model)
      .join(),
    'ok',
    'unusable fallbacks are skipped',
  );

  // Discovery reads capabilities from metadata only, and never sends the key elsewhere.
  const discovery = require('../main/services/ai/discovery');
  const router = registry.createAiProviderConfig({
    name: 'Router',
    kind: 'openrouter',
    apiKey: 'sk-router-222222',
  });
  const seen: string[] = [];
  const models = await discovery.refreshAiModels(router.id, async (url: URL, headers: any) => {
    seen.push(url.href);
    assertEqualOrThrow(headers.Authorization, 'Bearer sk-router-222222', 'key sent as bearer');
    return {
      data: [
        {
          id: 'vendor/vision-sounding-name',
          pricing: { prompt: '0.000002', completion: '0.00001' },
          architecture: { input_modalities: ['text'], output_modalities: ['text'] },
          supported_parameters: ['tools'],
        },
      ],
    };
  });
  assertEqualOrThrow(
    seen.join(),
    'https://openrouter.ai/api/v1/key,https://openrouter.ai/api/v1/models?output_modalities=all',
    'key is checked before the list',
  );
  assertEqualOrThrow(models[0].capabilities.vision, 'unsupported', 'name is not evidence');
  assertEqualOrThrow(models[0].capabilities.reasoning, 'supported', 'tools from metadata');
  assertEqualOrThrow(models[0].inputPrice, 2, 'price per million tokens');
  assignments.setAiAssignment('reasoning', { providerId: router.id, model: models[0].id });
  throws(
    () => assignments.setAiAssignment('vision', { providerId: router.id, model: models[0].id }),
    /unsupported for vision/,
    'unsupported model needs an acknowledgement',
  );
  await discovery
    .refreshAiModels(router.id, async () => {
      throw new Error('boom');
    })
    .catch(() => undefined);
  assertEqualOrThrow(registry.getAiProviderConfig(router.id).status, 'failed', 'failure recorded');

  // Routes are owner-only and never return a key.
  const express = require('express');
  const request = require('supertest');
  const expressRateLimit = require('express-rate-limit');
  const { aiProviderRoutes } = require('../main/routes/ai-providers');
  const app = express();
  app.use(express.json());
  app.use(expressRateLimit({ windowMs: 60 * 1000, limit: 1000 }));
  app.use('/api/ai', aiProviderRoutes);
  const anonymous = await request(app).get('/api/ai/providers');
  assertOrThrow([401, 403].includes(anonymous.status), 'no access without a signed-in owner');

  throws(() => registry.removeAiProviderConfig(first.id), /Confirm/, 'assigned provider warns');
  registry.removeAiProviderConfig(first.id, { confirmed: true });
  throws(() => assignments.resolveAiCapability('chat'), /unassigned/, 'assignment cleared');
  assertEqualOrThrow(registry.adoptLegacyAiProvider(), null, 'a removed provider stays removed');

  await chatRouting({ db, express, request, expressRateLimit, registry, assignments, setSetting });
  await testMessage({ registry, setSetting });

  // Backups and database replacement drop providers and secrets.
  clearAiPrivateDataForBackup(db);
  assertEqualOrThrow(db.prepare('SELECT COUNT(*) c FROM ai_providers').get().c, 0, 'rows erased');
  assertEqualOrThrow(
    db.prepare('SELECT COUNT(*) c FROM ai_capability_assignments').get().c,
    0,
    'assignments erased',
  );
  vault.saveAiSecret('p', { kind: 'openai', baseUrl: '' }, { apiKey: 'sk-zzzzzzzzzz' });
  credentials.tryClearAiCredential();
  assertOrThrow(!fs.existsSync(vaultFile), 'vault removed with the database');

  console.log('✓ AI provider registry');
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
