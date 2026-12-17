/**
 * The big-feature numbers on `daily_ping`, and the first-use events that ride on them: AI assistant,
 * AI proposals, the online ordering gateway, online payments, the partner hub, FloConnect, and menu
 * imports. Every number is a count about use; no key, URL, name, phone, or free text is sent.
 *
 * Usage: npm run test:telemetry
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-feature-counts-'));
process.env.FLO_E2E_DB_PATH = path.join(testDir, 'flo.db');

Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron') {
    return {
      app: { isPackaged: false, getPath: () => testDir, getVersion: () => 'test' },
      safeStorage: {
        isEncryptionAvailable: () => true,
        encryptString: (value: string) => Buffer.from(value, 'utf8').reverse(),
        decryptString: (value: Buffer) => Buffer.from(value).reverse().toString('utf8'),
      },
    };
  }
  return originalLoad.apply(this, arguments as any);
};

const { EventEmitter } = require('events');
const express = require('express');
const request = require('supertest');
const { aiRoutes } = require('../main/routes/ai');
const { assertEqualOrThrow, assertOrThrow, initTestDb } = require('./helpers/test-setup');
const { getSettingValue, upsertSettings, closeDatabase } = require('../main/db');
const { readDailyUsageSummary } = require('../main/services/posthog');
const { saveAiCredential } = require('../main/services/ai-credentials');
const {
  bumpUsageCounter,
  importCounterMiddleware,
  readUsageCounters,
} = require('../main/services/usage-counters');
const { featuresInUse } = require('../main/services/usage-feature-counts');
const { reportFeatureFirstUse } = require('../main/services/usage-first-use');
const { scrubPostHogEvent } = require('../shared/posthog-scrub');

const HOUR_MS = 60 * 60_000;

/** A timestamp in SQLite's own text form, hours behind now. */
function ago(hours = 0): string {
  return new Date(Date.now() - hours * HOUR_MS).toISOString().replace('T', ' ').slice(0, 19);
}

/** A response double: the middleware listens for `finish` and reads the status. */
function respond(reqPath: string, statusCode = 200, method = 'POST'): void {
  const res = new EventEmitter() as any;
  res.statusCode = statusCode;
  let nexted = false;
  importCounterMiddleware({ path: reqPath, method } as any, res, () => {
    nexted = true;
  });
  assertOrThrow(nexted, 'the import counter never blocks a request');
  res.emit('finish');
}

function seedRows(): void {
  const db = initTestDb();
  db.prepare(
    `INSERT INTO users (id, name, email, password, role, is_active, created_at, updated_at)
     VALUES ('u1', 'Owner', 'owner@test.local', 'x', 'owner', 1, ?, ?)`,
  ).run(ago(), ago());

  // The AI assistant: two conversations, three messages inside the window and one outside it.
  const conversation = db.prepare(
    `INSERT INTO ai_conversations (id, user_id, title, created_at, updated_at) VALUES (?, 'u1', '', ?, ?)`,
  );
  conversation.run('c1', ago(3), ago());
  conversation.run('c2', ago(30), ago(2));
  const message = db.prepare(
    `INSERT INTO ai_messages (id, conversation_id, role, content, created_at) VALUES (?, ?, ?, 'x', ?)`,
  );
  message.run('m1', 'c1', 'user', ago());
  message.run('m2', 'c1', 'assistant', ago(1));
  message.run('m3', 'c2', 'user', ago(2));
  message.run('m4', 'c2', 'assistant', ago(48));

  // Proposals: applied and discarded inside the window, one applied outside it.
  const proposal = db.prepare(
    `INSERT INTO ai_proposals (id, user_id, run_id, model_id, status, changes_json, created_at, applied_at)
     VALUES (?, 'u1', 'r1', 'm', ?, '[]', ?, ?)`,
  );
  proposal.run('p1', 'applied', ago(2), ago(2));
  proposal.run('p2', 'applied', ago(48), ago(48));
  proposal.run('p3', 'discarded', ago(3), null);
  proposal.run('p4', 'pending', ago(1), null);

  // The online ordering gateway: two printed codes, one turned off, and two orders in the window.
  const qr = db.prepare(
    `INSERT INTO table_qr_codes (id, kind, table_id, token, enabled, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
  );
  qr.run('q1', 'counter', null, 'tok-c', 1, ago(50));
  qr.run('q2', 'table', null, 'tok-t', 1, ago(60));
  qr.run('q3', 'table', null, 'tok-off', 0, ago(60));
  const channelOrder = db.prepare(
    `INSERT INTO channel_orders (id, gateway_order_id, source, order_type, display_number, payload_json, received_at, expires_at)
     VALUES (?, ?, 'web', 'takeaway', '1', '{}', ?, ?)`,
  );
  channelOrder.run('co1', 'g1', ago(), ago(-1));
  channelOrder.run('co2', 'g2', ago(2), ago(-1));
  channelOrder.run('co3', 'g3', ago(48), ago(-1));

  // Online payments: one settled, one failed, one still pending, one settled two days ago.
  const attempt = db.prepare(
    `INSERT INTO online_payment_attempts (id, channel_order_id, provider_id, provider_reference, amount_minor, currency, status, expires_at, created_at, updated_at)
     VALUES (?, 'co1', 'stripe', ?, '100', 'ARS', ?, ?, ?, ?)`,
  );
  attempt.run('a1', 'ref1', 'succeeded', ago(-1), ago(1), ago(1));
  attempt.run('a2', 'ref2', 'failed', ago(-1), ago(2), ago(2));
  attempt.run('a3', 'ref3', 'pending', ago(-1), ago(1), ago(1));
  attempt.run('a4', 'ref4', 'succeeded', ago(-2), ago(48), ago(48));

  // The partner hub: one connected partner, one disabled, two orders, one failed push.
  const partner = db.prepare(
    `INSERT INTO partner_connections (provider, enabled, created_at, updated_at) VALUES (?, ?, ?, ?)`,
  );
  partner.run('ubereats', 1, ago(70), ago());
  partner.run('rappi', 0, ago(70), ago());
  const partnerOrder = db.prepare(
    `INSERT INTO partner_order_meta (channel_order_id, provider, external_order_id, fulfilled_by, payment, created_at)
     VALUES (?, 'ubereats', ?, 'partner', 'prepaid', ?)`,
  );
  partnerOrder.run('co1', 'ext1', ago());
  partnerOrder.run('co2', 'ext2', ago(2));
  const push = db.prepare(
    `INSERT INTO partner_push_queue (dedupe_key, provider, kind, payload_json, next_attempt_at, created_at)
     VALUES (?, 'ubereats', 'status', '{}', 0, ?)`,
  );
  // The queue writes ISO stamps, not SQLite ones, so the window has to compare datetimes.
  push.run('push1', new Date().toISOString());
  push.run('push2', new Date(Date.now() - 25 * HOUR_MS).toISOString());
  push.run('push3', ago(48));

  const job = db.prepare(
    `INSERT INTO delivery_jobs (id, order_id, provider, status, created_at) VALUES (?, 1, 'ubereats', 'requested', ?)`,
  );
  job.run('j1', ago());
  job.run('j2', ago(48));

  const endpoint = db.prepare(
    `INSERT INTO webhook_endpoints (id, label, url, event_types, enabled, created_at, updated_at)
     VALUES (?, 'hook', 'https://example.test/h', 'order.created', ?, ?, ?)`,
  );
  endpoint.run('w1', 1, ago(70), ago(70));
  endpoint.run('w2', 0, ago(70), ago(70));
}

async function run() {
  console.log('Testing the big-feature counts and first use on the daily ping...');

  // An empty database has no order in the window, and every type count is a measured 0.
  initTestDb();
  const empty = readDailyUsageSummary();
  for (const key of [
    'orders_24h',
    'orders_dine_in_24h',
    'orders_takeaway_24h',
    'orders_delivery_24h',
    'orders_online_24h',
    'orders_cancelled_24h',
    'staff_with_orders_24h',
  ]) {
    assertEqualOrThrow(empty[key], 0, `${key} is 0 on an empty window, not missing`);
  }

  seedRows();
  const db = initTestDb();
  readDailyUsageSummary(); // Drain anything a previous step counted.

  // Before the provider registry holds a row, chat runs on the single-provider settings.
  const legacyNone = readDailyUsageSummary();
  assertEqualOrThrow(legacyNone.ai_configured, false, 'OpenRouter, the default, needs a key');
  assertOrThrow(!('ai_provider_kind' in legacyNone), 'no usable provider, no kind');
  upsertSettings({ ai_provider: 'local' });
  const legacyLocal = readDailyUsageSummary();
  assertEqualOrThrow(legacyLocal.ai_configured, true, 'a local model runs without a key');
  assertEqualOrThrow(legacyLocal.ai_provider_kind, 'local', 'the settings provider id travels');
  // Chat falls back to OpenRouter for a value it does not know; the raw value never travels.
  upsertSettings({ ai_credential_id: 'cred-1', ai_provider: 'https://shop.example.test/key?x=1' });
  assertEqualOrThrow(readDailyUsageSummary().ai_configured, false, 'a key id with no readable key');
  saveAiCredential('openrouter', 'sk-test-123456', '', 'cred-1');
  const legacyOdd = readDailyUsageSummary();
  assertEqualOrThrow(legacyOdd.ai_configured, true, 'a saved key reaches OpenRouter');
  assertEqualOrThrow(legacyOdd.ai_provider_kind, 'openrouter', 'an unknown provider is dropped');

  const aiProvider = db.prepare(
    `INSERT INTO ai_providers (id, name, kind, created_at, updated_at) VALUES (?, 'p', ?, ?, ?)`,
  );
  // The built-in Flo Credits row alone does not activate the registry until a provider or assignment exists.
  aiProvider.run('flo-credits', 'flo-credits', ago(70), ago(70));
  assertEqualOrThrow(
    readDailyUsageSummary().ai_provider_kind,
    'openrouter',
    'a lone Flo Credits row keeps single-provider settings active',
  );

  aiProvider.run('p-local', 'local', ago(70), ago(70));
  aiProvider.run('p-router', 'openrouter', ago(70), ago(70));
  aiProvider.run('p-mock', 'mock', ago(70), ago(70));
  aiProvider.run('p-odd', 'https://shop.example.test/v1', ago(70), ago(70));
  const assignCapability = (capability: string, providerId: string, enabled = 1) =>
    db
      .prepare(
        `INSERT INTO ai_capability_assignments (capability, provider_id, model, enabled, updated_at)
         VALUES (?, ?, 'm', ?, ?)
         ON CONFLICT(capability) DO UPDATE SET provider_id = excluded.provider_id, enabled = excluded.enabled`,
      )
      .run(capability, providerId, enabled, ago());
  const assignChat = (providerId: string, enabled = 1) =>
    assignCapability('chat', providerId, enabled);

  // Once the registry holds a provider, only a provider assigned to chat counts.
  assertEqualOrThrow(
    readDailyUsageSummary().ai_configured,
    false,
    'no provider is assigned to chat',
  );

  assignChat('p-local');
  upsertSettings({ gateway_url: 'https://shop.example.test', connect_enabled: '1' });
  const counts = readDailyUsageSummary();
  assertEqualOrThrow(counts.ai_configured, true, 'a saved provider assigned to chat is configured');
  assertEqualOrThrow(
    counts.ai_provider_kind,
    'local',
    'the chat provider kind travels, not the key',
  );
  assertEqualOrThrow(counts.ai_messages_24h, 3, 'three AI messages in 24h, one older excluded');
  assertEqualOrThrow(counts.ai_conversations_count, 2, 'two AI conversations in total');
  assertEqualOrThrow(counts.ai_proposals_applied_24h, 1, 'one proposal applied in 24h');
  assertEqualOrThrow(counts.ai_proposals_rejected_24h, 1, 'one proposal discarded in 24h');
  assertEqualOrThrow(counts.gateway_enabled, true, 'a gateway address means the gateway is on');
  assertEqualOrThrow(
    counts.qr_codes_count,
    2,
    'two enabled codes; a turned-off one is not counted',
  );
  assertEqualOrThrow(counts.channel_orders_24h, 2, 'two orders arrived through the gateway');
  assertEqualOrThrow(counts.online_payments_ok_24h, 1, 'one online payment settled in 24h');
  assertEqualOrThrow(counts.online_payments_failed_24h, 1, 'one online payment failed in 24h');
  assertEqualOrThrow(counts.partner_connections_count, 1, 'one partner is connected');
  assertEqualOrThrow(counts.partner_orders_24h, 2, 'two partner orders in 24h');
  assertEqualOrThrow(counts.partner_push_failed_24h, 1, 'one failed partner push in 24h');
  assertEqualOrThrow(counts.connect_enabled, true, 'FloConnect is on when its switch is on');
  assertEqualOrThrow(counts.delivery_jobs_24h, 1, 'one delivery job in 24h');
  assertEqualOrThrow(
    counts.webhook_endpoints_count,
    1,
    'one enabled webhook endpoint; a disabled one is not counted',
  );

  // A provider that needs a key and has none cannot chat.
  assignChat('p-router');
  const noKey = readDailyUsageSummary();
  assertEqualOrThrow(noKey.ai_configured, false, 'a provider without its key is not configured');
  assertOrThrow(!('ai_provider_kind' in noKey), 'an unusable provider sends no kind');
  // The demo provider is not a real one.
  assignChat('p-mock');
  assertEqualOrThrow(readDailyUsageSummary().ai_configured, false, 'the demo provider is not AI');
  // A kind this build does not know never travels as free text.
  assignChat('p-odd');
  const odd = readDailyUsageSummary();
  assertOrThrow(!('ai_provider_kind' in odd), 'an unknown provider kind is dropped');
  // Flo Credits needs no local key when assigned to chat.
  assignChat('flo-credits');
  const credits = readDailyUsageSummary();
  assertEqualOrThrow(credits.ai_configured, true, 'Flo Credits assigned to chat is configured');
  assertEqualOrThrow(
    credits.ai_provider_kind,
    'flo-credits',
    'Flo Credits travels as its allowlisted kind',
  );
  // A disabled chat assignment is not configured.
  assignChat('flo-credits', 0);
  const disabledChat = readDailyUsageSummary();
  assertEqualOrThrow(disabledChat.ai_configured, false, 'a disabled assignment is not configured');
  assertOrThrow(!('ai_provider_kind' in disabledChat), 'a disabled assignment sends no kind');

  // Until the tool registry's migration ships, the table is missing and both keys stay out.
  if (!db.prepare(`SELECT 1 FROM sqlite_master WHERE name = 'ai_tool_calls'`).get()) {
    const noTable = readDailyUsageSummary();
    assertOrThrow(!('ai_tool_calls_24h' in noTable), 'no tool-call table, no count');
    assertOrThrow(!('ai_tool_calls_failed_24h' in noTable), 'no tool-call table, no failed count');
  }
  // Tool calls count once the tool registry's table exists: all of them, and the failed ones.
  db.exec(`CREATE TABLE IF NOT EXISTS ai_tool_calls (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL, tool_id TEXT NOT NULL,
    status TEXT NOT NULL, created_at TEXT NOT NULL)`);
  const toolCall = db.prepare(
    `INSERT INTO ai_tool_calls (id, user_id, tool_id, status, created_at) VALUES (?, 'u', 't', ?, ?)`,
  );
  toolCall.run('t1', 'ok', ago());
  toolCall.run('t2', 'timeout', ago(1));
  toolCall.run('t4', 'denied', ago(2));
  toolCall.run('t5', 'error', ago(3));
  toolCall.run('t6', 'invalid', ago(4));
  toolCall.run('t7', 'disabled', ago(5));
  toolCall.run('t3', 'ok', ago(48));
  const tools = readDailyUsageSummary();
  assertEqualOrThrow(tools.ai_tool_calls_24h, 6, 'six tool calls in 24h, one older excluded');
  assertEqualOrThrow(
    tools.ai_tool_calls_failed_24h,
    3,
    'timeout, error and invalid failed; denied and disabled are refusals',
  );
  const toolPlan = (sql: string) =>
    (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as { detail: string }[])
      .map((row) => row.detail)
      .join(' ');
  const totalPlan = toolPlan(
    "SELECT COUNT(*) AS n FROM ai_tool_calls WHERE created_at >= datetime('now', '-1 day')",
  );
  const failedPlan = toolPlan(
    "SELECT COUNT(*) AS n FROM ai_tool_calls WHERE created_at >= datetime('now', '-1 day') AND status IN ('error', 'timeout', 'invalid')",
  );
  assertOrThrow(
    totalPlan.includes('idx_ai_tool_calls_created_status') && totalPlan.includes('SEARCH'),
    `ai_tool_calls_24h uses time-range index (got: ${totalPlan})`,
  );
  assertOrThrow(
    failedPlan.includes('idx_ai_tool_calls_created_status') && failedPlan.includes('SEARCH'),
    `ai_tool_calls_failed_24h uses time-range index (got: ${failedPlan})`,
  );

  // A menu import counts when it answered 2xx, and only on the import path.
  readUsageCounters();
  respond('/api/menu-csv/import/products');
  respond('/api/menu-csv/import/categories');
  respond('/api/menu-csv/import/products', 500);
  respond('/api/menu-csv/export/products');
  respond('/api/menu-csv/import/products', 200, 'GET');
  assertEqualOrThrow(readDailyUsageSummary().menu_imports_24h, 2, 'two menu imports in 24h');

  // First use: every feature in use reports once, then never again.
  bumpUsageCounter('menu_imports');
  const summary = readDailyUsageSummary();
  const inUse = featuresInUse(summary);
  for (const feature of [
    'ai_assistant',
    'ai_proposal_applied',
    'gateway',
    'online_payment',
    'partner_hub',
    'flo_connect',
    'menu_import',
  ]) {
    assertOrThrow(inUse.includes(feature), `${feature} is seen in use`);
  }

  const fresh = { installOlderThanDay: false };

  const sent: Array<Record<string, unknown>> = [];
  const send = (_event: string, properties: any) => sent.push(properties);
  reportFeatureFirstUse(summary, send, fresh);
  assertEqualOrThrow(sent.length, inUse.length, 'the first ping reports every feature in use once');
  assertOrThrow(
    sent.every((item) => item.action === 'first_used'),
    'each first use says what it is',
  );
  assertOrThrow(
    sent.every((item) => !('backfilled' in item)),
    'a fresh install reports no backfilled first use',
  );
  assertEqualOrThrow(
    getSettingValue('telemetry_features_first_seen'),
    JSON.stringify(inUse),
    'the settings row remembers what was reported',
  );

  const second: any[] = [];
  reportFeatureFirstUse(
    readDailyUsageSummary(),
    (_event, properties) => second.push(properties),
    fresh,
  );
  assertEqualOrThrow(second.length, 0, 'the second ping sends nothing');

  // A feature seen for the first time later sends on its own, and nothing else repeats.
  db.prepare(
    `INSERT INTO online_payment_attempts (id, channel_order_id, provider_id, provider_reference, amount_minor, currency, status, expires_at, created_at, updated_at)
     VALUES ('a9', 'co1', 'stripe', 'ref9', '100', 'ARS', 'succeeded', ?, ?, ?)`,
  ).run(ago(-1), ago(), ago());
  upsertSettings({ telemetry_features_first_seen: JSON.stringify(['flo_connect']) });
  const third: any[] = [];
  reportFeatureFirstUse(
    readDailyUsageSummary(),
    (_event, properties) => third.push(properties),
    fresh,
  );
  assertOrThrow(
    !third.some((item) => item.feature === 'flo_connect'),
    'FloConnect does not repeat',
  );
  assertOrThrow(
    third.some((item) => item.feature === 'online_payment'),
    'a feature seen later still reports',
  );

  // A store that ran before its first ping reports those features as backfilled, and only once.
  db.prepare(`DELETE FROM settings WHERE key = 'telemetry_features_first_seen'`).run();
  const older = { installOlderThanDay: true };
  const upgraded: Array<Record<string, unknown>> = [];
  reportFeatureFirstUse(
    readDailyUsageSummary(),
    (_event, properties) => upgraded.push(properties),
    older,
  );
  assertOrThrow(upgraded.length > 0, 'an upgraded install reports its first use');
  assertOrThrow(
    upgraded.every((item) => item.backfilled === true),
    'every first use on an upgraded install is backfilled',
  );
  const afterUpgrade: any[] = [];
  reportFeatureFirstUse(
    readDailyUsageSummary(),
    (_event, properties) => afterUpgrade.push(properties),
    older,
  );
  assertEqualOrThrow(afterUpgrade.length, 0, 'the ping after a backfilled report sends nothing');

  // The chat route counts a photo as an image and any other file as a file, at the moment it
  // accepts the message; an attachment it refuses is not a message at all.
  const aiApp = express();
  aiApp.use(express.json({ limit: '5mb' }));
  aiApp.use((req: any, _res: any, next: any) => {
    req.user = { userId: 'u1', role: 'owner', email: 'owner@test.local' };
    next();
  });
  aiApp.use('/api/ai', aiRoutes);
  const chat = (attachments: unknown[], previewOnly = true) =>
    request(aiApp)
      .post('/api/ai/chat')
      .send({ message: 'hi', previewOnly, provider: 'local', attachments });
  const png =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const pdf = Buffer.from('%PDF-1.4\n1 0 obj\n<<>>\nendobj\n').toString('base64');

  // A message the route refuses, or a preview, leaves the counters alone.
  readUsageCounters();
  const refused = await chat([
    { name: 'a.bin', mimeType: 'application/octet-stream', dataBase64: 'AAAA' },
  ]);
  assertEqualOrThrow(refused.status, 400, 'an unsupported attachment is refused');
  assertEqualOrThrow(
    readDailyUsageSummary().ai_image_messages_24h + readDailyUsageSummary().ai_file_messages_24h,
    0,
    'a refused attachment counts nothing',
  );

  // A preview never reaches the provider, so it is not a message that was sent.
  assignCapability('vision', 'p-local');
  const preview = await chat([{ name: 'a.png', mimeType: 'image/png', dataBase64: png }]);
  assertEqualOrThrow(preview.status, 200, 'a preview is answered');
  assertEqualOrThrow(
    readDailyUsageSummary().ai_image_messages_24h,
    0,
    'a preview does not count a message that was never sent',
  );

  // A request that admission rejects counts nothing either, because nothing was sent.
  await chat([{ name: 'a.png', mimeType: 'image/png', dataBase64: png }], false);
  assertEqualOrThrow(
    readDailyUsageSummary().ai_image_messages_24h,
    0,
    'a request refused by admission counts nothing',
  );

  // A paired device is an audit row: two of them, one two days old.
  const auditDb = initTestDb();
  const pairing = auditDb.prepare(
    `INSERT INTO audit_log (occurred_at, actor_type, category, action, entity_type, severity, outcome, source)
     VALUES (?, 'staff', 'security', 'connect.device_paired', 'device', 'critical', 'success', 'app')`,
  );
  pairing.run(ago());
  pairing.run(ago(48));
  assertEqualOrThrow(readDailyUsageSummary().connect_pairings_count, 2, 'two pairings in total');
  assertEqualOrThrow(readDailyUsageSummary().connect_pairings_24h, 1, 'one pairing in 24h');

  // Nothing new on the allowlist lets a key, a URL, or a name through.
  const scrubbed = scrubPostHogEvent(
    {
      event: 'daily_ping',
      properties: {
        ai_configured: true,
        ai_provider_kind: 'bot@example.test',
        ai_messages_24h: 3,
        ai_conversations_count: 2,
        ai_image_messages_24h: 1,
        ai_file_messages_24h: 1,
        ai_tool_calls_24h: 2,
        ai_tool_calls_failed_24h: 1,
        connect_pairings_count: 2,
        connect_pairings_24h: 1,
        ai_proposals_applied_24h: 1,
        ai_proposals_rejected_24h: 1,
        gateway_enabled: true,
        qr_codes_count: 2,
        channel_orders_24h: 2,
        online_payments_ok_24h: 1,
        online_payments_failed_24h: 1,
        partner_connections_count: 1,
        partner_orders_24h: 2,
        partner_push_failed_24h: 1,
        connect_enabled: true,
        menu_imports_24h: 2,
        delivery_jobs_24h: 1,
        webhook_endpoints_count: 2,
        api_key: 'sk-live-1234567890',
        store_url: 'https://shop.example.test',
        customer_name: 'Ada',
      },
    },
    { telemetryEnabled: true, accountLinked: false, allowExceptions: false },
  );
  for (const key of [
    'ai_configured',
    'ai_messages_24h',
    'ai_conversations_count',
    'ai_image_messages_24h',
    'ai_file_messages_24h',
    'ai_tool_calls_24h',
    'ai_tool_calls_failed_24h',
    'connect_pairings_count',
    'connect_pairings_24h',
    'ai_proposals_applied_24h',
    'ai_proposals_rejected_24h',
    'gateway_enabled',
    'qr_codes_count',
    'channel_orders_24h',
    'online_payments_ok_24h',
    'online_payments_failed_24h',
    'partner_connections_count',
    'partner_orders_24h',
    'partner_push_failed_24h',
    'connect_enabled',
    'menu_imports_24h',
    'delivery_jobs_24h',
    'webhook_endpoints_count',
  ]) {
    assertOrThrow(key in scrubbed.properties, `${key} survives the allowlist`);
  }
  for (const key of ['api_key', 'store_url', 'customer_name']) {
    assertOrThrow(!(key in scrubbed.properties), `${key} never leaves the machine`);
  }
  assertOrThrow(
    !('ai_provider_kind' in scrubbed.properties),
    'a provider value with an email in it is dropped',
  );

  console.log('✅ Big-feature count and first-use checks passed');
}

run()
  .catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => {
    Module._load = originalLoad;
    closeDatabase();
    fs.rmSync(testDir, { recursive: true, force: true });
  });
