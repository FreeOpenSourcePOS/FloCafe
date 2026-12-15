/** Run: node tests/run-electron-node-test.cjs tests/ai-credits-adapter.test.ts */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-ai-credits-'));
const electronApp = { isPackaged: true, getPath: () => testDir, getVersion: () => '1.0.0' };
Module._load = function (requestName: string, _parent: unknown, _isMain: boolean) {
  if (requestName === 'electron') {
    return {
      app: electronApp,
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
  seedManagerUser,
} = require('./helpers/test-setup');
const { MockCreditsGateway } = require('./helpers/mock-credits-gateway');
const { PERMISSION_BY_ID } = require('../shared/permissions');
const { CREDITS_PATHS } = require('../shared/credits-protocol');

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check: () => boolean, label: string): Promise<void> {
  for (let i = 0; i < 100; i += 1) {
    if (check()) return;
    await wait(20);
  }
  throw new Error(`timed out waiting for ${label}`);
}

async function main(): Promise<void> {
  initTestDb();
  const { getDatabase } = require('../main/db');
  const db = getDatabase();
  const setSetting = (key: string, value: string) =>
    db
      .prepare('INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, ?)')
      .run(key, value, now());
  const registry = require('../main/services/ai/registry');
  const assignments = require('../main/services/ai/assignments');
  const discovery = require('../main/services/ai/discovery');
  const state = require('../main/services/ai/credits/state');
  const availability = require('../main/services/ai/credits/availability');
  const { aiRetryPolicy } = require('../main/services/ai/resilient-chat');
  const { createAiProvider, MockAiProvider } = require('../main/services/ai-provider');
  const { activateDemoRuntime, deactivateDemoRuntime } = require('../main/demo/runtime');
  aiRetryPolicy.retryDelayMs = 0;
  aiRetryPolicy.jitterMs = 0;

  const gw = new MockCreditsGateway({ chunkDelayMs: 0 });
  await gw.start();
  process.env.FLO_CREDITS_BASE_URL = gw.url;
  const cloudOn = () => {
    setSetting('cloud_registration_status', 'registered');
    setSetting('cloud_api_key', gw.apiKey);
    setSetting('cloud_pos_hash', gw.posHash);
    setSetting('cloud_services_disabled_by_user', 'false');
  };
  const listed = () =>
    registry.listAiProviderConfigs().some((p: { id: string }) => p.id === 'flo-credits');

  // ── The provider appears only when cloud is on, online and not in demo mode ──
  assertOrThrow(!listed(), 'hidden while cloud services are off');
  cloudOn();
  assertOrThrow(listed(), 'listed once cloud services are on');
  const system = registry.getAiProviderConfig('flo-credits');
  assertOrThrow(system.system === true && !system.hasKey, 'a system provider without a key');
  assertEqualOrThrow(system.consented, false, 'no consent yet');
  setSetting('offline_mode', 'true');
  assertOrThrow(!listed(), 'hidden in Offline mode');
  assertEqualOrThrow(availability.creditsBlocker(), 'offline', 'offline is the reason');
  setSetting('offline_mode', 'false');
  activateDemoRuntime(testDir);
  assertOrThrow(!listed(), 'hidden in demo mode');
  assertOrThrow(
    createAiProvider({ provider: 'flo-credits' }) instanceof MockAiProvider,
    'demo keeps the mock',
  );
  deactivateDemoRuntime();
  assertEqualOrThrow(gw.requests.length, 0, 'none of that contacted the gateway');
  assertOrThrow(listed(), 'back after demo mode ends');

  // The built-in provider cannot be edited, added or removed through the registry.
  const refuse = (fn: () => unknown, label: string) => {
    try {
      fn();
    } catch {
      return;
    }
    throw new Error(`${label}: expected a refusal`);
  };
  refuse(() => registry.createAiProviderConfig({ kind: 'flo-credits', name: 'x' }), 'create');
  refuse(() => registry.updateAiProviderConfig('flo-credits', { name: 'Mine' }), 'rename');
  refuse(() => registry.removeAiProviderConfig('flo-credits', { confirmed: true }), 'remove');

  // ── Routes and permissions ──
  const express = require('express');
  const request = require('supertest');
  const expressRateLimit = require('express-rate-limit');
  const owner = seedOwnerUser(db);
  const manager = seedManagerUser(db);
  const { aiRoutes } = require('../main/routes/ai');
  const app = express();
  app.use(express.json());
  app.use(expressRateLimit({ windowMs: 60 * 1000, limit: 1000 }));
  let actor = owner.userId;
  app.use((req: any, _res: unknown, next: () => void) => {
    req.user = { userId: actor };
    next();
  });
  app.use('/api/ai', aiRoutes);

  const def = PERMISSION_BY_ID.get('ai.credits.manage');
  assertOrThrow(def && def.configurable === false, 'ai.credits.manage is not configurable');
  assertEqualOrThrow(JSON.stringify(def.defaultRoles), JSON.stringify(['owner']), 'owner only');

  actor = manager.userId;
  assertEqualOrThrow(
    (await request(app).get('/api/ai/credits')).status,
    403,
    'manager cannot view',
  );
  assertEqualOrThrow(
    (await request(app).post('/api/ai/credits/redeem').send({ code: 'X' })).status,
    403,
    'manager cannot redeem',
  );
  assertEqualOrThrow(
    (await request(app).post('/api/ai/credits/checkout').send({ packageId: 'p', currency: 'usd' }))
      .status,
    403,
    'manager cannot buy',
  );
  assertEqualOrThrow(gw.requests.length, 0, 'refused calls never reach the gateway');
  actor = owner.userId;

  const overview = await request(app).get('/api/ai/credits');
  assertEqualOrThrow(overview.status, 200, `overview: ${JSON.stringify(overview.body)}`);
  assertEqualOrThrow(overview.body.available, true, 'available');
  assertEqualOrThrow(overview.body.balance.balanceMicro, gw.balance, 'server balance shown');
  assertOrThrow(typeof overview.body.balance.asOf === 'string', 'with its as-of time');
  assertOrThrow(overview.body.balance.packages.length > 0, 'packages offered');
  assertEqualOrThrow(
    overview.body.purchasesAllowed,
    true,
    'purchases allowed outside store builds',
  );
  assertEqualOrThrow(overview.body.consent.granted, false, 'consent not given');
  assertOrThrow(overview.body.catalog.models.length > 0, 'catalogue returned');
  assertEqualOrThrow(state.readCachedBalance().balance.balance, gw.balance, 'balance cached');
  assertOrThrow(
    gw.requests.every((r: any) => r.path !== CREDITS_PATHS.chat),
    'no chat call yet',
  );

  const redeemed = await request(app).post('/api/ai/credits/redeem').send({ code: 'NOPE' });
  assertOrThrow(redeemed.status >= 400, 'an unknown code is refused');
  const checkout = await request(app)
    .post('/api/ai/credits/checkout')
    .send({ packageId: overview.body.balance.packages[0].id, currency: 'usd' });
  assertEqualOrThrow(checkout.status, 200, `checkout: ${JSON.stringify(checkout.body)}`);
  assertOrThrow(/^https:\/\//.test(checkout.body.checkoutUrl), 'a hosted https url');
  const charges = await request(app).get('/api/ai/credits/charges?limit=5');
  assertEqualOrThrow(charges.status, 200, 'recent charges');

  // Store builds hide purchases and prices; balance and grants still show.
  (process as any).mas = true;
  const store = await request(app).get('/api/ai/credits?refresh=0');
  assertEqualOrThrow(store.body.purchasesAllowed, false, 'store build flag');
  assertEqualOrThrow(
    store.body.balance.packages.length,
    0,
    'no packages or prices in a store build',
  );
  assertEqualOrThrow(store.body.balance.balanceMicro, gw.balance, 'the balance still shows');
  const storeBuy = await request(app)
    .post('/api/ai/credits/checkout')
    .send({ packageId: 'pkg_small', currency: 'usd' });
  assertEqualOrThrow(storeBuy.status, 403, 'checkout refused in a store build');
  (process as any).mas = false;

  // ── Chat through the gateway ──
  await discovery.refreshAiModels('flo-credits');
  assignments.setAiAssignment('chat', { providerId: 'flo-credits', model: 'flo-chat-small' });
  setSetting('ai_consent', 'true');
  const before = gw.requests.length;
  const refused = await request(app).post('/api/ai/chat').send({ message: 'Hi' });
  assertOrThrow(/consent/i.test(refused.body.error), `consent first: ${refused.body.error}`);
  assertEqualOrThrow(gw.requests.length, before, 'no chat reaches credits before consent');

  registry.updateAiProviderConfig('flo-credits', { consent: true });
  const balanceBefore = gw.balance;
  const ok = await request(app).post('/api/ai/chat').send({ message: 'Hi' });
  assertEqualOrThrow(ok.status, 200, `chat: ${JSON.stringify(ok.body)}`);
  assertEqualOrThrow(ok.body.message, 'Hello there, how can I help?', 'streamed reply');
  const settle = gw.ledger.filter((l: any) => l.type === 'settle').at(-1);
  const row = db
    .prepare(
      "SELECT * FROM ai_usage WHERE provider = 'flo-credits' ORDER BY created_at DESC LIMIT 1",
    )
    .get();
  assertEqualOrThrow(row.source, 'credits', 'usage source');
  assertEqualOrThrow(
    row.credits_charged_micro,
    -settle.amount,
    'charge equals what the server settled',
  );
  assertEqualOrThrow(row.cost_micros, 0, 'no dollar cost is invented');
  assertEqualOrThrow(
    balanceBefore - gw.balance,
    row.credits_charged_micro,
    'ledger matches balance',
  );
  assertEqualOrThrow(
    state.readCachedBalance().balance.balance,
    gw.balance,
    'cache follows the final event',
  );
  assertOrThrow(
    gw.requests
      .filter((r: any) => r.path === CREDITS_PATHS.chat)
      .every((r: any) => r.idempotencyKey),
    'every chat call carries an idempotency key',
  );

  // A bad signature never gets through: the gateway rejects it and nothing is charged.
  setSetting('cloud_api_key', 'flo_wrong_key');
  const bad = await request(app).post('/api/ai/chat').send({ message: 'Hi' });
  assertOrThrow(bad.status >= 400, 'wrong key is refused');
  assertEqualOrThrow(gw.balance, balanceBefore - row.credits_charged_micro, 'nothing charged');
  setSetting('cloud_api_key', gw.apiKey);

  // ── 402: a clear structured error, and no silent fallback ──
  const http = require('node:http');
  const byokCalls: string[] = [];
  const byok = http.createServer((req: any, res: any) => {
    byokCalls.push(req.url);
    req.resume();
    req.on('end', () => {
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ choices: [{ message: { content: 'from my own key' } }] }));
    });
  });
  await new Promise<void>((resolve) => byok.listen(0, '127.0.0.1', resolve));
  const mine = registry.createAiProviderConfig({
    name: 'Mine',
    kind: 'local',
    baseUrl: `http://127.0.0.1:${byok.address().port}/v1`,
    consent: true,
  });
  assignments.setAiAssignment('chat', {
    providerId: 'flo-credits',
    model: 'flo-chat-small',
    fallbacks: [{ providerId: mine.id, model: 'house' }],
    acknowledged: true,
  });
  gw.fail(CREDITS_PATHS.chat, 'insufficient_credits', { balance: 3, required: 900 });
  const poor = await request(app).post('/api/ai/chat').send({ message: 'Hi' });
  assertEqualOrThrow(poor.status, 402, 'status 402');
  assertEqualOrThrow(poor.body.code, 'insufficient_credits', 'structured code');
  assertEqualOrThrow(poor.body.retryable, false, 'not retried');
  assertOrThrow(
    /credits/i.test(poor.body.message) && /another provider/i.test(poor.body.message),
    'prompt to top up or switch',
  );
  assertEqualOrThrow(byokCalls.length, 0, 'an empty balance does not switch provider by itself');

  // upstream_error is retried once with the same idempotency key, then a fallback answers.
  gw.requests.length = 0;
  gw.fail(CREDITS_PATHS.chat, 'upstream_error', undefined, 2);
  const flaky = await request(app).post('/api/ai/chat').send({ message: 'Hi' });
  assertEqualOrThrow(flaky.status, 200, `fallback answered: ${JSON.stringify(flaky.body)}`);
  assertEqualOrThrow(flaky.body.message, 'from my own key', 'the fallback reply');
  const keys = gw.requests
    .filter((r: any) => r.path === CREDITS_PATHS.chat)
    .map((r: any) => r.idempotencyKey);
  assertEqualOrThrow(keys.length, 2, 'one retry');
  assertEqualOrThrow(keys[0], keys[1], 'the retry reuses the idempotency key');
  gw.clearFailures();

  // A retry that succeeds is charged once even though the first attempt failed.
  assignments.setAiAssignment('chat', {
    providerId: 'flo-credits',
    model: 'flo-chat-small',
    acknowledged: true,
  });
  const settledBefore = gw.ledger.filter((l: any) => l.type === 'settle').length;
  gw.requests.length = 0;
  gw.fail(CREDITS_PATHS.chat, 'rate_limited', { retry_after_seconds: 0 });
  const again = await request(app).post('/api/ai/chat').send({ message: 'Hi again' });
  assertEqualOrThrow(again.status, 200, `rate limit retried: ${JSON.stringify(again.body)}`);
  assertEqualOrThrow(
    gw.ledger.filter((l: any) => l.type === 'settle').length,
    settledBefore + 1,
    'charged once',
  );
  const sameKeys = new Set(gw.requests.map((r: any) => r.idempotencyKey));
  assertEqualOrThrow(sameKeys.size, 1, 'both attempts share one key');

  // The other server failures map to their own codes.
  for (const [code, status, expected] of [
    ['account_suspended', 403, 'account_suspended'],
    ['model_unavailable', 404, 'model_unavailable'],
  ] as const) {
    gw.fail(CREDITS_PATHS.chat, code);
    const failed = await request(app).post('/api/ai/chat').send({ message: 'Hi' });
    assertEqualOrThrow(failed.body.code, expected, `${code} maps to ${expected}`);
    assertEqualOrThrow(failed.status, status, `${code} status`);
  }
  gw.clearFailures();

  // ── Offline mode ──
  setSetting('offline_mode', 'true');
  const offlineBefore = gw.requests.length;
  const off = await request(app).post('/api/ai/chat').send({ message: 'Hi' });
  assertEqualOrThrow(off.body.code, 'offline', 'Offline mode reports offline');
  assertEqualOrThrow(gw.requests.length, offlineBefore, 'no call in Offline mode');
  setSetting('offline_mode', 'false');

  // ── Abort: only what the server reports is settled ──
  const { FloCreditsProvider } = require('../main/services/ai/credits/provider');
  await gw.stop();
  const slow = new MockCreditsGateway({ chunkDelayMs: 40, apiKey: gw.apiKey });
  slow.balance = 5_000_000;
  await slow.start();
  setSetting('cloud_api_key', slow.apiKey);
  process.env.FLO_CREDITS_BASE_URL = slow.url;
  const controller = new AbortController();
  const seen: string[] = [];
  const settledUsage = { value: null as unknown };
  try {
    await new FloCreditsProvider().chat({
      messages: [{ role: 'user', content: 'Hi' }],
      model: 'flo-chat-small',
      signal: controller.signal,
      onDelta: (text: string) => {
        seen.push(text);
        controller.abort();
      },
    });
    throw new Error('expected the stream to be cancelled');
  } catch (error: any) {
    settledUsage.value = error.usage;
    assertEqualOrThrow(error.statusCode, 499, 'cancelled');
  }
  assertEqualOrThrow(settledUsage.value, undefined, 'the client records no usage of its own');
  await until(
    () => state.readCachedBalance()?.balance.balance === slow.balance && slow.holds.size === 0,
    'the cached balance to follow the server after an abort',
  );
  await slow.stop();
  const gw2 = slow;

  // ── Credits budget: its own unit, enforced before the call ──
  const gw3 = new MockCreditsGateway({ apiKey: gw2.apiKey });
  await gw3.start();
  process.env.FLO_CREDITS_BASE_URL = gw3.url;
  const spentRow = db
    .prepare('SELECT COALESCE(SUM(credits_charged_micro), 0) AS total FROM ai_usage')
    .get();
  setSetting('ai_monthly_credits_budget_micro', String(spentRow.total));
  const capped = await request(app).post('/api/ai/chat').send({ message: 'Hi' });
  assertEqualOrThrow(
    capped.body.code,
    'budget_exceeded',
    `credits budget reached: ${JSON.stringify(capped.body)}`,
  );
  assertEqualOrThrow(
    gw3.requests.filter((r: any) => r.path === CREDITS_PATHS.chat).length,
    0,
    'refused before calling',
  );
  const report = await request(app).get('/api/ai/usage?days=7');
  assertEqualOrThrow(
    report.body.monthlyCreditsBudgetMicro,
    spentRow.total,
    'budget reported in credits',
  );
  assertEqualOrThrow(
    report.body.monthCreditsSpentMicro,
    spentRow.total,
    'spend reported in credits',
  );
  assertOrThrow(report.body.totals.creditsChargedMicro > 0, 'credits shown in totals');
  assertEqualOrThrow(report.body.monthSpentMicros, 0, 'the dollar budget is untouched');
  const saved = await request(app)
    .put('/api/ai/settings')
    .send({ ai_monthly_credits_budget_micro: 0 });
  assertEqualOrThrow(saved.status, 200, 'the credits budget saves through settings');
  assertEqualOrThrow(
    saved.body.settings?.ai_monthly_credits_budget_micro ?? '0',
    '0',
    'and clears',
  );

  // ── Images: an estimate in credits from the catalogue before anything runs ──
  await discovery.refreshAiModels('flo-credits');
  assignments.setAiAssignment('image_generation', {
    providerId: 'flo-credits',
    model: 'flo-image',
  });
  const estimate = await request(app)
    .post('/api/ai/images/estimate')
    .send({ prompt: 'A latte', count: 2 });
  assertEqualOrThrow(estimate.status, 200, `estimate: ${JSON.stringify(estimate.body)}`);
  assertEqualOrThrow(estimate.body.estimate.basis, 'credits', 'priced in credits');
  assertEqualOrThrow(estimate.body.estimate.creditsMicro, 80_000, 'catalogue price times count');
  const generated = await request(app)
    .post('/api/ai/images/generate')
    .send({ prompt: 'A latte', count: 1, confirmed: true });
  assertEqualOrThrow(generated.status, 201, `image: ${JSON.stringify(generated.body)}`);
  const imageRow = db
    .prepare(
      "SELECT * FROM ai_usage WHERE capability = 'image_generation' ORDER BY created_at DESC LIMIT 1",
    )
    .get();
  assertEqualOrThrow(imageRow.source, 'credits', 'image usage is credits');
  assertEqualOrThrow(imageRow.credits_charged_micro, 40_000, 'charged what the server reported');

  // ── Embeddings and transcription go through the same signed path ──
  const service = require('../main/services/ai/credits/service');
  const embedded = await service.creditsEmbed('flo-embed', ['one', 'two']);
  assertEqualOrThrow(embedded.vectors.length, 2, 'one vector per input');
  assertOrThrow(embedded.creditsChargedMicro > 0, 'embeddings are charged by the server');
  const heard = await service.creditsTranscribe({
    audio: Buffer.from('audio'),
    model: 'flo-listen',
    durationSeconds: 3,
  });
  assertEqualOrThrow(heard, 'two coffees please', 'transcript returned');

  // ── No credits call can sit on an order, billing, KDS or print path ──
  const walk = (dir: string): string[] =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry: any) => {
      const full = path.join(dir, entry.name);
      return entry.isDirectory() ? walk(full) : full.endsWith('.ts') ? [full] : [];
    });
  const mainDir = path.resolve(__dirname, '..', 'main');
  const importers = walk(mainDir).filter((file) =>
    /from '[^']*\/credits\/(service|client|provider)'/.test(fs.readFileSync(file, 'utf8')),
  );
  for (const file of importers) {
    const rel = path.relative(mainDir, file);
    assertOrThrow(
      /^(services\/ai[/.-]|routes\/ai)/.test(rel) || rel.startsWith(path.join('services', 'ai')),
      `only AI code reaches the credits gateway: ${rel}`,
    );
  }

  // ── Server turns credits off, or needs a newer protocol ──
  gw3.enabled = false;
  const disabled = await request(app).get('/api/ai/credits');
  assertEqualOrThrow(disabled.body.available, false, 'unavailable');
  assertEqualOrThrow(disabled.body.reason, 'disabled', 'because the server disabled it');
  assertOrThrow(!listed(), 'hidden when the server disables credits');
  gw3.enabled = true;
  assertEqualOrThrow((await request(app).get('/api/ai/credits')).body.available, true, 'and back');
  assertOrThrow(listed(), 'listed again');
  const old = new MockCreditsGateway({ apiKey: gw2.apiKey, minProtocol: 9 });
  await old.start();
  process.env.FLO_CREDITS_BASE_URL = old.url;
  const stale = await request(app).get('/api/ai/credits');
  assertEqualOrThrow(stale.body.reason, 'update_required', 'update required is reported');
  assertOrThrow(!listed(), 'and the provider is not offered');
  await old.stop();
  await gw3.stop();
  byok.close();

  // ── The schema carries the column on a fresh database ──
  const cols = db
    .prepare('PRAGMA table_info(ai_usage)')
    .all()
    .map((c: any) => c.name);
  assertOrThrow(cols.includes('credits_charged_micro'), 'credits_charged_micro column exists');
  console.log('ai-credits-adapter tests passed');
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
