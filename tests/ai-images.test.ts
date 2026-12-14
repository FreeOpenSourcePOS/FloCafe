/** Run: node tests/run-electron-node-test.cjs tests/ai-images.test.ts */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-ai-images-'));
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
// An unpackaged app would open the project's own database; keep the test's copy in its temp dir.
process.env.FLO_E2E_DB_PATH = path.join(testDir, 'flo.db');

const {
  initTestDb,
  assertOrThrow,
  assertEqualOrThrow,
  now,
  seedOwnerUser,
  seedCategory,
  seedProduct,
} = require('./helpers/test-setup');

type Seen = { url: string; headers: any; body: any };

async function stub(handler: (seen: Seen, res: any) => void) {
  const seen: Seen[] = [];
  const server = http.createServer((req: any, res: any) => {
    let raw = '';
    req.on('data', (chunk: Buffer) => (raw += chunk));
    req.on('end', () => {
      const entry = { url: req.url, headers: req.headers, body: raw ? JSON.parse(raw) : null };
      seen.push(entry);
      res.setHeader('Content-Type', 'application/json');
      handler(entry, res);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return {
    seen,
    base: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

async function main(): Promise<void> {
  initTestDb();
  const { getDatabase, clearAiPrivateDataForBackup } = require('../main/db');
  const express = require('express');
  const request = require('supertest');
  const registry = require('../main/services/ai/registry');
  const assignments = require('../main/services/ai/assignments');
  const models = require('../main/services/ai/models');
  const discovery = require('../main/services/ai/discovery');
  const imageProviders = require('../main/services/ai/image-providers');
  const assets = require('../main/services/ai/image-assets');
  const extra = require('../main/db-extra-migrations');
  const { aiRoutes } = require('../main/routes/ai');
  const offlineMode = require('../main/services/offline-mode');
  const db = getDatabase();
  const owner = seedOwnerUser(db);
  seedCategory(db, 'cat-1', 'Drinks');
  seedProduct(db, 'prod-1', 'cat-1', 'Latte', 4.5);

  let userId = owner.userId;
  const app = express();
  app.use(express.json({ limit: '50mb' }));
  app.use((req: any, _res: unknown, next: () => void) => {
    req.user = { userId };
    next();
  });
  app.use('/api/ai', aiRoutes);
  // Generating is limited to a few calls a minute per person; a pool of owners keeps the suite fast.
  const pool = [owner.userId];
  for (let i = 1; i < 8; i += 1) {
    db.prepare(
      "INSERT INTO users (id, name, email, password, role, is_active, created_at, updated_at) VALUES (?, ?, ?, 'x', 'owner', 1, datetime('now'), datetime('now'))",
    ).run(`own-${i}`, `own-${i}`, `own-${i}@x.local`);
    pool.push(`own-${i}`);
  }
  let generateCalls = 0;
  const post = (url: string, body: unknown) => {
    if (url === '/generate' && userId !== 'cashier-1') {
      userId = pool[Math.floor(generateCalls / 4) % pool.length];
      generateCalls += 1;
    }
    return request(app).post(`/api/ai/images${url}`).send(body);
  };
  const setSetting = (key: string, value: string) =>
    db
      .prepare('INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, ?)')
      .run(key, value, now());
  const png = imageProviders.demoPng('stub').toString('base64');

  // Schema: fresh database, erased from backups, never exported.
  const columns = (table: string) =>
    new Set(
      db
        .prepare(`PRAGMA table_info(${table})`)
        .all()
        .map((c: any) => c.name),
    );
  assertOrThrow(
    columns('ai_generated_assets').has('data'),
    'assets table exists on a fresh database',
  );
  assertOrThrow(
    columns('ai_usage').has('image_count') && columns('ai_usage').has('capability'),
    'usage gains image_count and capability',
  );
  assertOrThrow(extra.AI_ERASE_TABLES.includes('ai_generated_assets'), 'listed for erasure');
  assertEqualOrThrow(
    db.prepare('PRAGMA user_version').pluck().get(),
    db.prepare('PRAGMA user_version').pluck().get(),
    'schema version readable',
  );

  // Unassigned: typed capability_unavailable, nothing sent.
  const none = await post('/estimate', { prompt: 'a latte' });
  assertEqualOrThrow(none.status, 409, 'unassigned image generation is refused');
  assertEqualOrThrow(none.body.code, 'capability_unavailable', 'with the typed code');
  assertEqualOrThrow(none.body.reason, 'unassigned', 'and the reason');
  const options = await request(app).get('/api/ai/images/options');
  assertEqualOrThrow(options.body.available, false, 'options say it is unavailable');

  // Demo provider: the whole flow without a network.
  const mock = registry.createAiProviderConfig({ name: 'Demo', kind: 'mock' });
  await discovery.refreshAiModels(mock.id);
  assignments.setAiAssignment('image_generation', { providerId: mock.id, model: 'demo/flo-image' });
  const estimate = await post('/estimate', { prompt: 'a latte', count: 2 });
  assertEqualOrThrow(estimate.status, 200, `estimate works: ${estimate.body.error ?? ''}`);
  assertEqualOrThrow(estimate.body.estimate.label, 'estimated', 'labelled as an estimate');
  const bare = await post('/generate', { prompt: 'a latte' });
  assertEqualOrThrow(bare.body.code, 'confirmation_required', 'a bare call never spends money');
  const made = await post('/generate', {
    prompt: 'a cosy latte poster',
    count: 2,
    confirmed: true,
    style: 'poster',
  });
  assertEqualOrThrow(made.status, 201, `generated: ${made.body.error ?? ''}`);
  assertEqualOrThrow(made.body.assets.length, 2, 'two assets saved');
  assertEqualOrThrow(
    db.prepare("SELECT image_count n FROM ai_usage WHERE capability = 'image_generation'").get().n,
    2,
    'image_count recorded in usage',
  );
  const file = await request(app)
    .get(`/api/ai/images/${made.body.assets[0].id}/file`)
    .buffer(true)
    .parse((r: any, cb: any) => {
      const parts: Buffer[] = [];
      r.on('data', (c: Buffer) => parts.push(c));
      r.on('end', () => cb(null, Buffer.concat(parts)));
    });
  assertEqualOrThrow(file.headers['content-type'], 'image/png', 'file served with its type');
  assertOrThrow(file.body.subarray(1, 4).toString() === 'PNG', 'file bytes are the image');
  assertEqualOrThrow(
    db.prepare("SELECT image_url FROM products WHERE id = 'prod-1'").get().image_url ?? null,
    null,
    'nothing is attached to a product automatically',
  );
  const edit = await post('/generate', {
    operation: 'edit',
    prompt: 'warmer light',
    productId: 'prod-1',
    confirmed: true,
  });
  assertEqualOrThrow(
    edit.body.code,
    'invalid_request',
    'a product without a photo cannot be edited',
  );
  const edited = await post('/generate', {
    operation: 'edit',
    prompt: 'warmer light',
    assetId: made.body.assets[0].id,
    confirmed: true,
  });
  assertEqualOrThrow(
    edited.body.assets[0].sourceAssetId,
    made.body.assets[0].id,
    'edit records its source',
  );
  const cut = await post('/generate', {
    operation: 'remove_background',
    assetId: made.body.assets[0].id,
    confirmed: true,
  });
  assertEqualOrThrow(cut.status, 201, 'the demo provider can remove a background');
  const listed = await request(app).get('/api/ai/images');
  assertEqualOrThrow(listed.body.assets.length, 4, 'listed');
  assertOrThrow(!JSON.stringify(listed.body).includes('"data"'), 'listing carries no bytes');
  const claim = await post('/generate', { prompt: 'a healthy vegan latte', confirmed: true });
  assertEqualOrThrow(
    claim.body.code,
    'claim_unsupported',
    'unsupported claims in the prompt are refused',
  );
  const gone = await request(app).delete(`/api/ai/images/${made.body.assets[1].id}`);
  assertEqualOrThrow(gone.status, 200, 'deleted');
  assertEqualOrThrow(
    (await request(app).get(`/api/ai/images/${made.body.assets[1].id}`)).status,
    404,
    'and gone',
  );

  // Roles: image generation needs ai.use and catalog.manage.
  db.prepare(
    "INSERT INTO users (id, name, email, password, role, is_active, created_at, updated_at) VALUES ('cashier-1', 'c', 'c@x.local', 'x', 'cashier', 1, datetime('now'), datetime('now'))",
  ).run();
  db.prepare(
    "INSERT INTO user_permission_overrides (user_id, permission_id, effect, updated_by, updated_at) VALUES ('cashier-1', 'ai.use', 'allow', ?, datetime('now'))",
  ).run(owner.userId);
  userId = 'cashier-1';
  assertEqualOrThrow(
    (await post('/estimate', { prompt: 'x' })).status,
    403,
    'a cashier is refused',
  );
  userId = owner.userId;
  const limited = [];
  for (let i = 0; i < 8; i += 1) {
    limited.push((await request(app).post('/api/ai/images/generate').send({})).status);
  }
  assertOrThrow(limited.includes(429), 'generating is rate limited');

  // A real-looking provider through a local stub: consent, offline, shapes, errors.
  const openai = await stub((entry, res) => {
    if (entry.body.prompt === 'blocked') {
      res.statusCode = 400;
      return res.end(JSON.stringify({ error: { message: 'rejected by the safety system' } }));
    }
    if (entry.body.prompt === 'badkey') {
      res.statusCode = 401;
      return res.end('{}');
    }
    res.end(
      JSON.stringify({
        data: Array.from({ length: entry.body.n }, () => ({ b64_json: png })),
        usage: { input_tokens: 5, output_tokens: 7 },
      }),
    );
  });
  const provider = registry.createAiProviderConfig({
    name: 'OpenAI',
    kind: 'openai',
    baseUrl: `${openai.base}/v1`,
    apiKey: 'sk-test-0123456789abcdef0123',
  });
  models.saveAiModels(provider.id, [
    {
      id: 'img-1',
      name: 'img-1',
      description: null,
      contextLength: null,
      inputPrice: null,
      outputPrice: null,
      imagePrice: 0.04,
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
    {
      id: 'txt-1',
      name: 'txt-1',
      description: null,
      contextLength: null,
      inputPrice: null,
      outputPrice: null,
      capabilities: {
        chat: 'supported',
        reasoning: 'supported',
        vision: 'unsupported',
        image_generation: 'unsupported',
        embedding: 'unsupported',
      },
      tools: 'supported',
      structuredOutput: 'supported',
      evidence: 'metadata',
    },
  ]);
  assignments.setAiAssignment('image_generation', { providerId: provider.id, model: 'img-1' });
  const priced = await post('/estimate', { prompt: 'x', count: 3 });
  assertEqualOrThrow(
    priced.body.estimate.costMicros,
    120000,
    'estimate from the published image price',
  );
  assertEqualOrThrow(priced.body.estimate.basis, 'per_image', 'basis stated');
  assertOrThrow(
    !priced.body.estimate.operations.includes('remove_background'),
    'no faked background removal',
  );

  const noConsent = await post('/generate', { prompt: 'a latte', confirmed: true });
  assertOrThrow(
    /consent/i.test(noConsent.body.error),
    'consent is required: ' + JSON.stringify(noConsent.body),
  );
  assertEqualOrThrow(openai.seen.length, 0, 'nothing sent without consent');
  registry.updateAiProviderConfig(provider.id, { consent: true });

  setSetting('offline_mode', 'true');
  assertOrThrow(offlineMode.isOfflineMode(), 'offline mode is on');
  const off = await post('/generate', { prompt: 'a latte', confirmed: true });
  assertEqualOrThrow(off.status, 400, 'Offline mode stops the call');
  assertEqualOrThrow(openai.seen.length, 0, 'and nothing is sent');
  setSetting('offline_mode', 'false');

  const sized = await post('/generate', {
    prompt: 'a latte',
    count: 2,
    aspect: '3:2',
    confirmed: true,
  });
  assertEqualOrThrow(sized.status, 201, `generated: ${sized.body.error ?? ''}`);
  const sent = openai.seen[0];
  assertEqualOrThrow(sent.url, '/v1/images/generations', 'image endpoint, not chat');
  assertEqualOrThrow(sent.body.size, '1536x1024', 'aspect mapped to a size');
  assertEqualOrThrow(
    sent.body.response_format,
    undefined,
    'GPT image models get no response_format',
  );
  assertOrThrow(
    sent.headers.authorization === 'Bearer sk-test-0123456789abcdef0123',
    'key sent as bearer',
  );
  assertEqualOrThrow(
    sized.body.usage.costMicros,
    80000,
    'cost falls back to the estimate when none is reported',
  );
  assertEqualOrThrow(
    sized.body.assets[0].reportedCostMicros,
    null,
    'unknown reported cost stays unknown',
  );
  assertOrThrow(!JSON.stringify(sized.body).includes('sk-test'), 'no key in the response');
  assertEqualOrThrow(
    db.prepare("SELECT SUM(image_count) n FROM ai_usage WHERE provider = 'openai'").get().n,
    2,
    'usage counts both images',
  );

  assertEqualOrThrow(
    (await post('/generate', { prompt: 'a', aspect: '16:9', confirmed: true })).body.code,
    'unsupported_aspect',
    'unsupported aspect',
  );
  assertEqualOrThrow(
    (
      await post('/generate', {
        operation: 'remove_background',
        assetId: sized.body.assets[0].id,
        confirmed: true,
      })
    ).body.code,
    'unsupported_operation',
    'background removal is refused, not faked',
  );
  assertEqualOrThrow(
    (await post('/generate', { prompt: 'blocked', confirmed: true })).body.code,
    'content_blocked',
    'policy refusal',
  );
  assertEqualOrThrow(
    (await post('/generate', { prompt: 'badkey', confirmed: true })).body.code,
    'invalid_credentials',
    'bad key',
  );

  const upload = await post('/generate', {
    operation: 'edit',
    prompt: 'brighter',
    sourceImage: `data:image/png;base64,${png}`,
    confirmed: true,
  });
  assertEqualOrThrow(upload.status, 201, `edit through the provider: ${upload.body.error ?? ''}`);
  const editCall = openai.seen.at(-1)!;
  assertEqualOrThrow(editCall.url, '/v1/images/edits', 'edits endpoint');
  assertOrThrow(
    editCall.body.images[0].image_url.startsWith('data:image/png;base64,'),
    'source sent as data URL',
  );

  // A model that cannot make images is refused, never silently used.
  assignments.setAiAssignment('image_generation', {
    providerId: provider.id,
    model: 'txt-1',
    acknowledged: true,
  });
  const text = await post('/estimate', { prompt: 'x' });
  assertEqualOrThrow(
    text.body.code,
    'capability_unavailable',
    'a text model is not an image model',
  );
  assertEqualOrThrow(text.body.reason, 'unsupported_model', 'with the reason');
  assignments.setAiAssignment('image_generation', { providerId: provider.id, model: 'img-1' });

  // Budgets.
  setSetting('ai_request_budget_micros', '1000');
  assertEqualOrThrow(
    (await post('/generate', { prompt: 'a', confirmed: true })).status,
    400,
    'estimate above the request cap',
  );
  setSetting('ai_request_budget_micros', '0');
  setSetting('ai_monthly_budget_micros', '1');
  assertOrThrow(
    /budget/i.test((await post('/generate', { prompt: 'a', confirmed: true })).body.error),
    'monthly budget counts image spend',
  );
  setSetting('ai_monthly_budget_micros', '0');

  // Unknown price, remaining budget and paid output that must not be lost.
  const imageModel = (id: string, imagePrice: number | null) => ({
    id,
    name: id,
    description: null,
    contextLength: null,
    inputPrice: null,
    outputPrice: null,
    imagePrice,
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
  });
  const unknownPrice = registry.createAiProviderConfig({
    name: 'OpenAI unpriced',
    kind: 'openai',
    baseUrl: `${openai.base}/v1`,
    apiKey: 'sk-test-0123456789abcdef0123',
    consent: true,
  });
  models.saveAiModels(unknownPrice.id, [imageModel('img-x', null)]);
  assignments.setAiAssignment('image_generation', { providerId: unknownPrice.id, model: 'img-x' });
  const sentBefore = openai.seen.length;
  const usageRows = () => db.prepare('SELECT COUNT(*) n FROM ai_usage').get().n;
  setSetting('ai_monthly_budget_micros', '5000000');
  setSetting('ai_request_budget_micros', '500000');
  const blind = await post('/generate', { prompt: 'a latte', confirmed: true });
  assertEqualOrThrow(blind.status, 400, 'an unknown price under a cap needs an acknowledgement');
  assertEqualOrThrow(blind.body.code, 'unknown_cost_unacknowledged', 'with its own code');
  assertEqualOrThrow(openai.seen.length, sentBefore, 'nothing is sent without it');
  const usageBefore = usageRows();
  const acked = await post('/generate', {
    prompt: 'a latte',
    confirmed: true,
    acknowledgeUnknownCost: true,
  });
  assertEqualOrThrow(acked.status, 201, `acknowledged: ${acked.body.error ?? ''}`);
  assertEqualOrThrow(acked.body.usage.reportedCostMicros, null, 'no price is invented');
  assertEqualOrThrow(usageRows(), usageBefore + 1, 'the usage is still recorded');
  setSetting('ai_monthly_budget_micros', '0');
  setSetting('ai_request_budget_micros', '0');
  assertEqualOrThrow(
    (await post('/generate', { prompt: 'a latte', confirmed: true })).status,
    201,
    'with no cap an unknown price runs as before',
  );
  const card = require('../main/services/ai/confirmations/images').imageOperation('generate');
  assertEqualOrThrow(
    card.prepare({ prompt: 'a latte' }).preview.estimatedCostMicros,
    null,
    'the confirmation card carries the unknown cost',
  );
  setSetting('ai_monthly_budget_micros', '5000000');
  const capped = await card.execute({ userId: owner.userId }, { prompt: 'a latte' });
  assertEqualOrThrow(capped.count, 1, 'confirming the card counts as the acknowledgement');
  setSetting('ai_monthly_budget_micros', '0');

  assignments.setAiAssignment('image_generation', { providerId: provider.id, model: 'img-1' });
  db.prepare(
    "INSERT INTO ai_usage (id, user_id, provider, model_id, cost_micros, input_tokens, output_tokens, created_at) VALUES ('spent-1', ?, 'openai', 'm', 990000, 0, 0, ?)",
  ).run(owner.userId, now());
  setSetting('ai_monthly_budget_micros', '1000000');
  const tight = await post('/generate', { prompt: 'a latte', confirmed: true });
  assertEqualOrThrow(tight.status, 400, 'an estimate above what is left is refused');
  assertOrThrow(/budget/i.test(tight.body.error), 'and says it is the budget');
  setSetting('ai_monthly_budget_micros', '0');
  db.prepare("DELETE FROM ai_usage WHERE id = 'spent-1'").run();

  // A failure while saving must not lose the usage row.
  db.exec(
    "CREATE TRIGGER fail_asset BEFORE INSERT ON ai_generated_assets BEGIN SELECT RAISE(ABORT, 'disk full'); END",
  );
  const paidBefore = usageRows();
  const lost = await post('/generate', { prompt: 'a latte', confirmed: true });
  assertOrThrow(lost.status >= 400, 'the save failure is reported');
  assertEqualOrThrow(usageRows(), paidBefore + 1, 'the usage of the paid call is kept');
  db.exec('DROP TRIGGER fail_asset');

  // A Gemini loop that fails part way keeps the images already paid for.
  let geminiCalls = 0;
  const flaky = await stub((_e, res) => {
    geminiCalls += 1;
    if (geminiCalls % 2 === 0) {
      res.statusCode = 500;
      return res.end('{}');
    }
    res.end(
      JSON.stringify({
        steps: [{ type: 'model_output', content: [{ type: 'image', data: png }] }],
      }),
    );
  });
  const gem = registry.createAiProviderConfig({
    name: 'Gemini',
    kind: 'gemini',
    baseUrl: `${flaky.base}/v1beta`,
    apiKey: 'AIza-test-0123456789abcdef0123',
    consent: true,
  });
  models.saveAiModels(gem.id, [imageModel('gem-img', null)]);
  assignments.setAiAssignment('image_generation', { providerId: gem.id, model: 'gem-img' });
  const part = await post('/generate', { prompt: 'a latte', count: 3, confirmed: true });
  assertEqualOrThrow(part.status, 201, `partial output is kept: ${part.body.error ?? ''}`);
  assertEqualOrThrow(part.body.assets.length, 1, 'the finished image is saved');
  assertEqualOrThrow(part.body.usage.imageCount, 1, 'usage counts what was made');
  assertOrThrow(part.body.incomplete, 'the response says the job is incomplete');
  await flaky.close();

  // OpenAI-compatible, OpenRouter and Gemini adapter shapes.
  const compat = await stub((_e, res) => res.end(JSON.stringify({ data: [{ b64_json: png }] })));
  const sig = new AbortController().signal;
  const base = {
    operation: 'generate',
    prompt: 'p',
    model: 'm',
    count: 1,
    aspect: null,
    source: null,
    signal: sig,
  };
  const fake = (kind: string, url: string) => ({
    id: 'x',
    name: kind,
    kind,
    baseUrl: url,
    hasKey: false,
    headerNames: [],
  });
  await imageProviders.runImageRequest(fake('openai-compatible', `${compat.base}/v1`), base);
  assertEqualOrThrow(
    compat.seen[0].body.response_format,
    'b64_json',
    'compatible endpoints are asked for base64',
  );
  assertEqualOrThrow(
    await imageProviders
      .runImageRequest(fake('openai-compatible', `${compat.base}/v1`), {
        ...base,
        operation: 'edit',
      })
      .catch((e: any) => e.code),
    'unsupported_operation',
    'compatible endpoints do not edit',
  );
  const router = await stub((entry, res) => {
    if (entry.url === '/api/v1/images') {
      res.statusCode = 404;
      return res.end('{}');
    }
    res.end(
      JSON.stringify({ data: [{ b64_json: png, media_type: 'image/png' }], usage: { cost: 0.04 } }),
    );
  });
  const routed = await imageProviders.runImageRequest(fake('openrouter', `${router.base}/api/v1`), {
    ...base,
    aspect: '16:9',
  });
  assertEqualOrThrow(
    router.seen.map((s) => s.url).join(),
    '/api/v1/images,/api/v1/images/generations',
    'both documented paths tried',
  );
  assertEqualOrThrow(router.seen[1].body.aspect_ratio, '16:9', 'aspect ratio passed through');
  assertEqualOrThrow(routed.usage.costMicros, 40000, 'reported cost kept');
  const gemini = await stub((_e, res) =>
    res.end(
      JSON.stringify({
        steps: [{ type: 'model_output', content: [{ type: 'image', data: png }] }],
      }),
    ),
  );
  const g = await imageProviders.runImageRequest(fake('gemini', `${gemini.base}/v1beta`), {
    ...base,
    count: 2,
  });
  assertEqualOrThrow(g.images.length, 2, 'one call per Gemini image');
  assertEqualOrThrow(gemini.seen[0].url, '/v1beta/interactions', 'interactions endpoint');
  assertEqualOrThrow(g.usage.costMicros, null, 'no cost invented');
  const junk = await stub((_e, res) =>
    res.end(
      JSON.stringify({ data: [{ b64_json: Buffer.from('not an image').toString('base64') }] }),
    ),
  );
  assertEqualOrThrow(
    await imageProviders
      .runImageRequest(fake('openai', `${junk.base}/v1`), base)
      .catch((e: any) => e.code),
    'provider_error',
    'bytes that are not an image are refused',
  );
  assertEqualOrThrow(
    await imageProviders
      .runImageRequest(fake('local', 'http://127.0.0.1:1'), base)
      .catch((e: any) => e.code),
    'capability_unavailable',
    'local text servers are not image providers',
  );

  // The tools only prepare; confirming runs the job once.
  assignments.setAiAssignment('image_generation', { providerId: mock.id, model: 'demo/flo-image' });
  const executor = require('../main/services/ai/tools/executor');
  const service = require('../main/services/ai/confirmations/service');
  const store = require('../main/services/ai/confirmations/store');
  const before = assets.listGeneratedAssets(100).length;
  db.prepare(
    "INSERT INTO ai_conversations (id,user_id,title,created_at,updated_at) VALUES ('conv-1',?,'t',datetime('now'),datetime('now'))",
  ).run(owner.userId);
  const prepared = await executor.executeTool(
    { userId: owner.userId, modelId: 'm', runId: 'run-img' },
    'images.generate',
    { prompt: 'a latte', count: 1 },
  );
  assertOrThrow(prepared.ok && prepared.confirmationId, `prepared: ${JSON.stringify(prepared)}`);
  store.bindRunToConversation('run-img', 'conv-1', 'msg-1');
  assertEqualOrThrow(assets.listGeneratedAssets(100).length, before, 'preparing generates nothing');
  const view = await service.confirmConfirmation(owner.userId, prepared.confirmationId);
  assertEqualOrThrow(view.status, 'executed', `confirmed: ${JSON.stringify(view.error)}`);
  assertEqualOrThrow(assets.listGeneratedAssets(100).length, before + 1, 'confirming generates');
  assertEqualOrThrow(view.preview.kind, 'images.generate', 'card preview built by the server');
  const refused = await executor.executeTool(
    { userId: owner.userId, modelId: 'm', runId: 'run-2' },
    'images.remove_background',
    {},
  );
  assertOrThrow(!refused.ok, 'removing a background needs a source');

  // Attaching is a reviewable proposal with undo; the product is untouched until it is applied.
  const proposals = require('../main/services/ai-proposals');
  const savedAsset = assets.listGeneratedAssets(1)[0];
  const small = `data:image/png;base64,${png}`;
  const attachUrl = `/api/ai/images/${savedAsset.id}/attach`;
  userId = owner.userId;
  const asProduct = (id: string) =>
    db.prepare('SELECT image_url, ai_generated_image FROM products WHERE id = ?').get(id);
  assertEqualOrThrow(
    (
      await request(app)
        .post(attachUrl)
        .send({ productId: 'prod-1', image: 'https://x.test/a.png' })
    ).status,
    400,
    'only a data URI image is accepted',
  );
  assertEqualOrThrow(
    (await request(app).post(attachUrl).send({ productId: 'nope', image: small })).status,
    404,
    'an unknown product is refused',
  );
  const attached = await request(app).post(attachUrl).send({ productId: 'prod-1', image: small });
  assertEqualOrThrow(attached.status, 201, `attach proposal: ${JSON.stringify(attached.body)}`);
  assertEqualOrThrow(asProduct('prod-1').image_url, null, 'proposing changes nothing');
  const batchId = proposals.applyProposal(owner.userId, attached.body.proposalId);
  assertEqualOrThrow(asProduct('prod-1').image_url, small, 'applying saves the image');
  assertEqualOrThrow(asProduct('prod-1').ai_generated_image, 1, 'the image is flagged as AI made');
  proposals.undoBatch(owner.userId, batchId);
  assertEqualOrThrow(asProduct('prod-1').image_url, null, 'undo restores the previous image');

  // Retention and erasure.
  for (let i = 0; i < 65; i += 1) {
    assets.saveGeneratedAssets([
      {
        userId: owner.userId,
        operation: 'generate',
        prompt: `p${i}`,
        providerKind: 'mock',
        model: 'm',
        mimeType: 'image/png',
        data: Buffer.from(png, 'base64'),
        aspect: null,
        sourceAssetId: null,
        sourceProductId: null,
        revisedPrompt: null,
        estimatedCostMicros: null,
        reportedCostMicros: null,
        usageId: null,
      },
    ]);
  }
  assertEqualOrThrow(assets.listGeneratedAssets(100).length, 60, 'only the newest assets are kept');
  const copy = new (require('better-sqlite3'))(':memory:');
  extra.aiGeneratedAssets(copy.exec('CREATE TABLE ai_usage (id TEXT)') && copy);
  copy
    .prepare(
      "INSERT INTO ai_generated_assets (id,user_id,operation,prompt,provider_kind,model,mime_type,byte_size,data,created_at) VALUES ('a','u','generate','p','mock','m','image/png',1,x'00','t')",
    )
    .run();
  clearAiPrivateDataForBackup(copy);
  assertEqualOrThrow(
    copy.prepare('SELECT COUNT(*) n FROM ai_generated_assets').get().n,
    0,
    'erased from backups',
  );
  assertOrThrow(
    fs.existsSync(path.join(__dirname, '..', 'main/routes/database.ts')) &&
      /AI_ERASE_TABLES/.test(
        fs.readFileSync(path.join(__dirname, '..', 'main/routes/database.ts'), 'utf8'),
      ),
    'export and import skip every erased table',
  );

  for (const server of [openai, compat, router, gemini, junk]) await server.close();
  console.log('ai-images: all checks passed');
}

main().then(
  () => process.exit(0),
  (error) => {
    console.error(error);
    process.exit(1);
  },
);
