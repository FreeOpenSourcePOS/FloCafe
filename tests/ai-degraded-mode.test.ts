/**
 * The POS keeps working when AI is unreachable, disabled or corrupted, and the assistant explains
 * itself instead of failing. Run: node tests/run-electron-node-test.cjs tests/ai-degraded-mode.test.ts
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-ai-degraded-'));
Module._load = function (requestName: string, _parent: unknown, _isMain: boolean) {
  if (requestName === 'electron') {
    return {
      app: { isPackaged: true, getPath: () => testDir, getVersion: () => 'test' },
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
  createApp,
  startServer,
  seedOwnerUser,
  seedCategory,
  seedProduct,
  api,
  assertOrThrow,
  assertEqualOrThrow,
  closeDatabase,
  now,
} = require('./helpers/test-setup');

type FlowResult = {
  created: number;
  total: number;
  bill: number;
  paid: string;
  kds: number;
  print: number;
};

async function main(): Promise<void> {
  const db = initTestDb();
  const { initDatabase } = require('../main/db');
  const { orderRoutes } = require('../main/routes/orders');
  const { billRoutes } = require('../main/routes/bills');
  const { kdsRoutes } = require('../main/routes/kds');
  const { aiRoutes } = require('../main/routes/ai');
  const registry = require('../main/services/ai/registry');
  const assignments = require('../main/services/ai/assignments');
  const { authHeader } = seedOwnerUser(db);
  seedCategory(db, 'cat-d', 'Menu');
  seedProduct(db, 'prod-d', 'cat-d', 'Latte', 400);

  const app = createApp({
    '/api/orders': orderRoutes,
    '/api/bills': billRoutes,
    '/api/kds': kdsRoutes,
    '/api/ai': aiRoutes,
  });
  const { baseUrl, server } = await startServer(app);
  const setSetting = (key: string, value: string) =>
    db
      .prepare('INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, ?)')
      .run(key, value, now());

  // The same order, bill, payment, kitchen and receipt flow, run under each AI condition.
  async function posFlow(): Promise<FlowResult> {
    const created = await api(baseUrl, '/api/orders', {
      method: 'POST',
      body: { type: 'takeaway', items: [{ product_id: 'prod-d', quantity: 2 }] },
      headers: authHeader,
    });
    const orderId = created.data.order?.id;
    const bill = await api(baseUrl, '/api/bills/generate', {
      method: 'POST',
      body: { order_id: orderId },
      headers: authHeader,
    });
    const billId = bill.data.bill?.id;
    const pay = await api(baseUrl, `/api/bills/${billId}/payment`, {
      method: 'POST',
      body: { method: 'cash', amount: bill.data.bill?.total },
      headers: authHeader,
    });
    const kds = await api(baseUrl, '/api/kds/orders', { headers: authHeader });
    const print = await api(baseUrl, `/api/bills/${billId}/print`, {
      method: 'POST',
      body: { print_type: 'receipt' },
      headers: authHeader,
    });
    return {
      created: created.status,
      total: created.data.order?.total,
      bill: bill.status,
      paid: pay.data.bill?.payment_status,
      kds: kds.status,
      print: print.status,
    };
  }
  const baseline = await posFlow();
  assertEqualOrThrow(baseline.created, 201, 'the baseline order is created');
  assertEqualOrThrow(baseline.paid, 'paid', 'the baseline bill is paid');
  assertEqualOrThrow(baseline.kds, 200, 'the baseline kitchen screen loads');

  const sameAsBaseline = async (label: string) => {
    const flow = await posFlow();
    assertEqualOrThrow(JSON.stringify(flow), JSON.stringify(baseline), `${label}: POS unchanged`);
  };
  const assistant = (message: string) =>
    api(baseUrl, '/api/ai/chat', { method: 'POST', body: { message }, headers: authHeader });
  const explained = (res: { status: number; data: any }, label: string) => {
    assertOrThrow(
      res.status >= 400 && res.status !== 500,
      `${label}: a clear refusal, not a crash`,
    );
    assertEqualOrThrow(typeof res.data.code, 'string', `${label}: a typed code`);
    assertOrThrow(res.data.code !== 'internal', `${label}: not an internal error`);
    assertOrThrow(String(res.data.error).length > 10, `${label}: a plain message`);
  };

  // 1. The provider is saved, allowed and assigned, but nothing answers.
  setSetting('ai_consent', 'true');
  const unreachable = registry.createAiProviderConfig({
    name: 'Unreachable',
    kind: 'local',
    baseUrl: 'http://127.0.0.1:9/v1',
    consent: true,
  });
  assignments.setAiAssignment('chat', {
    providerId: unreachable.id,
    model: 'm',
    acknowledged: true,
  });
  const down = await assistant('Hello');
  assertEqualOrThrow(down.data.code, 'provider_unreachable', 'an unreachable provider is told');
  await sameAsBaseline('provider unreachable');

  // 2. AI is disabled: assignment off, consent withdrawn, Offline mode on.
  setSetting('ai_consent', 'false');
  db.prepare('UPDATE ai_capability_assignments SET enabled = 0').run();
  explained(await assistant('Hello'), 'a disabled assignment');
  db.prepare('UPDATE ai_capability_assignments SET enabled = 1').run();
  registry.updateAiProviderConfig(unreachable.id, { consent: false });
  assertEqualOrThrow((await assistant('Hello')).data.code, 'consent_required', 'consent withdrawn');
  setSetting('offline_mode', 'true');
  registry.updateAiProviderConfig(unreachable.id, { consent: true });
  assertEqualOrThrow((await assistant('Hello')).data.code, 'offline', 'Offline mode is told');
  await sameAsBaseline('AI disabled and offline');
  setSetting('offline_mode', 'false');
  setSetting('ai_consent', 'true');

  // 3. Corrupted AI settings, rows and vault; the database is reopened to prove startup.
  fs.writeFileSync(path.join(testDir, 'ai-provider-vault.enc'), Buffer.from('not a real vault'));
  fs.writeFileSync(path.join(testDir, 'ai-provider-key.enc'), Buffer.from([0, 255, 7, 3]));
  setSetting('ai_provider', '\u0000\u0001garbage');
  setSetting('ai_base_url', 'not a url at all');
  setSetting('ai_monthly_budget_micros', 'abc');
  setSetting('ai_request_budget_micros', '-9');
  setSetting('ai_history_limit', 'lots');
  setSetting('ai_chat_model', '');
  setSetting('ai_consent', 'maybe');
  db.pragma('foreign_keys = OFF');
  db.prepare(
    `INSERT INTO ai_providers (id, name, kind, base_url, status, is_default, created_at, updated_at)
     VALUES ('bad-kind', 'Bad', 'no-such-kind', '%%%', 'ok', 0, ?, ?)`,
  ).run(now(), now());
  db.prepare(
    `INSERT INTO ai_provider_models (provider_id, model_id, metadata_json, capabilities_json, updated_at)
     VALUES (?, 'm', '{not json', '[1,2', ?)`,
  ).run(unreachable.id, now());
  db.prepare('UPDATE ai_capability_assignments SET fallbacks_json = ?').run('{{ broken');
  db.prepare(
    `INSERT OR REPLACE INTO ai_capability_assignments (capability, provider_id, model, fallbacks_json, enabled, updated_at)
     VALUES ('vision', ?, 'x', '[{"providerId":7}]', 1, ?)`,
  ).run(unreachable.id, now());
  db.pragma('foreign_keys = ON');
  db.pragma('wal_checkpoint(TRUNCATE)');
  closeDatabase();
  initDatabase();
  const reopened = require('../main/db').getDatabase();
  assertOrThrow(Boolean(reopened), 'the app starts with corrupted AI data');
  await sameAsBaseline('corrupted AI data');

  explained(await assistant('Hello'), 'a broken assignment row');
  const providers = await api(baseUrl, '/api/ai/providers', { headers: authHeader });
  assertEqualOrThrow(providers.status, 200, 'the AI settings page still loads');
  const status = await api(baseUrl, '/api/ai/status', { headers: authHeader });
  assertEqualOrThrow(status.status, 200, 'the assistant status still loads');
  const settings = await api(baseUrl, '/api/ai/settings', { headers: authHeader });
  assertEqualOrThrow(settings.status, 200, 'the AI settings still load');
  const vision = await api(baseUrl, '/api/ai/chat', {
    method: 'POST',
    body: {
      message: 'What is this?',
      attachments: [{ name: 'a.png', dataBase64: 'iVBORw0KGgo=' }],
    },
    headers: authHeader,
  });
  explained(vision, 'a vision assignment with malformed fallbacks');

  // 4. The vault alone is broken: the key reads as missing and the assistant says so.
  reopened.prepare('DELETE FROM ai_capability_assignments').run();
  reopened.prepare('DELETE FROM ai_provider_models').run();
  reopened.prepare("DELETE FROM ai_providers WHERE id = 'bad-kind'").run();
  const keyed = registry.createAiProviderConfig({
    name: 'Cloud',
    kind: 'openai',
    baseUrl: 'https://api.openai.com/v1',
    apiKey: 'sk-test-0123456789abcdef0123456789',
    consent: true,
  });
  assignments.setAiAssignment('chat', { providerId: keyed.id, model: 'gpt', acknowledged: true });
  fs.writeFileSync(path.join(testDir, 'ai-provider-vault.enc'), Buffer.from('garbage'));
  const noKey = await assistant('Hello');
  explained(noKey, 'a broken vault');
  assertEqualOrThrow(noKey.data.code, 'capability_unavailable', 'a broken vault reads as no key');
  assertEqualOrThrow(noKey.data.details?.reason, 'no_key', 'with the reason');
  assertOrThrow(!JSON.stringify(noKey.data).includes('sk-test'), 'and never shows a key');
  await sameAsBaseline('broken vault');

  server.close();
  closeDatabase();
  fs.rmSync(testDir, { recursive: true, force: true });
  console.log('✓ AI degraded modes');
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
