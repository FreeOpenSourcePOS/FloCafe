/**
 * Security audit regression suite for AI API key storage & masking, SSRF & redirect
 * header protection, settings/export isolation, per-user rate/history/proposal isolation,
 * mid-turn RBAC revocation, and log/error/audit/telemetry/support-bundle redaction.
 *
 * Run: node tests/run-electron-node-test.cjs tests/ai-security-hardening.test.ts
 */

const Module = require('module');
const originalLoad = Module._load;
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const express = require('express');
const request = require('supertest');

const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-ai-sec-hardening-'));
let mockSafeStorageBackend: string | null = 'gnome_libsecret';
let mockSafeStorageAvailable = true;

Module._load = function (requestName: string, parent: unknown, isMain: boolean) {
  if (requestName === 'electron') {
    return {
      app: { isPackaged: true, getPath: () => testDir, getVersion: () => '1.0.0' },
      safeStorage: {
        isEncryptionAvailable: () => mockSafeStorageAvailable,
        getSelectedStorageBackend: () => mockSafeStorageBackend,
        encryptString: (value: string) => Buffer.from(`enc:${value}`, 'utf8'),
        decryptString: (value: Buffer) => value.toString('utf8').replace(/^enc:/, ''),
      },
    };
  }
  return originalLoad.apply(this, arguments as any);
};

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'ai-security-hardening-test-secret';

const {
  initTestDb,
  seedOwnerUser,
  seedCategory,
  seedProduct,
  assertOrThrow,
  assertEqualOrThrow,
  closeDatabase,
  now,
} = require('./helpers/test-setup');
const { activateDemoRuntime, deactivateDemoRuntime } = require('../main/demo/runtime');
const {
  maskAiKeyLastFour,
  saveAiCredential,
  readAiCredential,
  snapshotAiCredentialBytes,
  restoreAiCredentialBytes,
  tryClearAiCredential,
  clearAiCredential,
  validateAiApiKey,
} = require('../main/services/ai-credentials');
const {
  OpenAiCompatibleProvider,
  validateRemoteProviderUrl,
} = require('../main/services/ai-provider');
const { runAiChatToolLoop } = require('../main/services/ai-chat-loop');
const { createProposal } = require('../main/services/ai-proposals');
const { executeAiTool } = require('../main/services/ai-tools');
const { resetDatabaseWithBackup } = require('../main/db');
const { sanitizeLogTail } = require('../main/lib/log-sanitizer');
const { diffForAudit, isSecretKey, redactForAudit } = require('../main/lib/audit-redaction');
const { redactExceptionMessage } = require('../shared/posthog-scrub');
const { aiRoutes } = require('../main/routes/ai');
const { settingsRoutes } = require('../main/routes/settings');
const { databaseRoutes } = require('../main/routes/database');
const { buildSystemDiagnostics, supportTicketRoutes } = require('../main/routes/support-ticket');
const { cloudSync } = require('../main/services/cloud-sync');

function assertThrowsOrThrow(fn: () => unknown, pattern: RegExp, label: string): void {
  let threw = false;
  let message = '';
  try {
    fn();
  } catch (err: unknown) {
    threw = true;
    message = err instanceof Error ? err.message : String(err);
  }
  assertOrThrow(threw, `${label} (expected throw)`);
  assertOrThrow(pattern.test(message), `${label} (unexpected error: ${message})`);
}

async function main() {
  const db = initTestDb();
  const owner = seedOwnerUser(db);
  seedCategory(db, 'sec-cat', 'Coffee');
  seedProduct(db, 'sec-prod', 'sec-cat', 'Americano', 3.5);
  db.prepare(
    "UPDATE products SET stock_quantity = 0, track_inventory = 0 WHERE id = 'sec-prod'",
  ).run();

  db.prepare(
    "INSERT INTO users (id, name, email, password, role, is_active, created_at, updated_at) VALUES ('mgr-sec', 'Manager Sec', 'mgr-sec@test.local', 'x', 'manager', 1, datetime('now'), datetime('now'))",
  ).run();
  db.prepare(
    "INSERT INTO users (id, name, email, password, role, is_active, created_at, updated_at) VALUES ('cashier-sec', 'Cashier Sec', 'cashier-sec@test.local', 'x', 'cashier', 1, datetime('now'), datetime('now'))",
  ).run();
  db.prepare(
    "INSERT INTO users (id, name, email, password, role, is_active, created_at, updated_at) VALUES ('server-sec', 'Server Sec', 'server-sec@test.local', 'x', 'server', 1, datetime('now'), datetime('now'))",
  ).run();
  db.prepare(
    "INSERT INTO user_permission_overrides (user_id, permission_id, effect, updated_by, updated_at) VALUES ('cashier-sec', 'ai.use', 'allow', ?, datetime('now'))",
  ).run(owner.userId);

  // =========================================================================
  // 1. AI API Key Validation, Short-Key Masking, Cleanup-Pending & Demo Guard
  // =========================================================================
  assertThrowsOrThrow(
    () => validateAiApiKey('sk-valid-key\r\nX-Injected: 1'),
    /valid API key/i,
    'validateAiApiKey rejects CRLF header injection',
  );
  assertThrowsOrThrow(
    () => validateAiApiKey('sk-valid\x00key'),
    /valid API key/i,
    'validateAiApiKey rejects NUL byte',
  );
  assertThrowsOrThrow(
    () => validateAiApiKey('sk-key with spaces'),
    /valid API key/i,
    'validateAiApiKey rejects embedded whitespace',
  );
  assertThrowsOrThrow(
    () => validateAiApiKey('sk-valid\u200Bkey'),
    /valid API key/i,
    'validateAiApiKey rejects zero-width non-ASCII characters',
  );
  assertThrowsOrThrow(
    () => validateAiApiKey('sk-valid\u2014key'),
    /valid API key/i,
    'validateAiApiKey rejects non-ASCII punctuation characters',
  );

  // Stored credential containing non-ASCII characters is rejected on read
  fs.writeFileSync(
    path.join(testDir, 'ai-provider-key.enc'),
    Buffer.from(
      `enc:${JSON.stringify({ provider: 'openrouter', baseUrl: 'https://openrouter.ai/api/v1', apiKey: 'sk-stored\u200Bkey' })}`,
      'utf8',
    ),
  );
  assertEqualOrThrow(
    readAiCredential({ provider: 'openrouter' }),
    null,
    'readAiCredential rejects stored key containing non-ASCII characters',
  );

  // Provider chat rejects non-ASCII key with AiError(400) before http.request
  let nonAsciiProviderStatus: number | undefined;
  try {
    await new OpenAiCompatibleProvider(
      'local',
      'http://127.0.0.1:11434/v1',
      'sk-header\u2014invalid',
    ).chat({
      messages: [{ role: 'user', content: 'hi' }],
      model: 'test-model',
    });
  } catch (err: unknown) {
    nonAsciiProviderStatus = (err as { statusCode?: number })?.statusCode;
  }
  assertEqualOrThrow(
    nonAsciiProviderStatus,
    400,
    'OpenAiCompatibleProvider rejects non-ASCII API key with HTTP 400 AiError',
  );

  // Short keys (< 8 chars) must NOT expose their suffix
  assertEqualOrThrow(maskAiKeyLastFour('abc123'), null, 'short 6-char key returns null lastFour');
  assertEqualOrThrow(maskAiKeyLastFour('1234567'), null, '7-char key returns null lastFour');
  assertEqualOrThrow(maskAiKeyLastFour('12345678'), '5678', '8-char key returns last 4');

  const shortSaved = saveAiCredential('local', 'short6', 'http://127.0.0.1:11434/v1');
  assertEqualOrThrow(shortSaved, null, 'saveAiCredential omits lastFour for short keys');
  assertOrThrow(
    readAiCredential({ provider: 'local', baseUrl: 'http://127.0.0.1:11434/v1' })?.apiKey ===
      'short6',
    'short key still decrypts accurately for matching provider/baseUrl',
  );

  // Demo mode isolates live credentials from reads and writes
  activateDemoRuntime(testDir);
  try {
    assertEqualOrThrow(
      readAiCredential({ provider: 'local', baseUrl: 'http://127.0.0.1:11434/v1' }),
      null,
      'readAiCredential returns null while Demo mode is active',
    );
    assertEqualOrThrow(
      snapshotAiCredentialBytes(),
      null,
      'snapshotAiCredentialBytes returns null while Demo mode is active',
    );
    assertThrowsOrThrow(
      () => saveAiCredential('openrouter', 'sk-or-v1-demo-attempt-1234'),
      /Demo mode/i,
      'saveAiCredential rejects writes while Demo mode is active',
    );
  } finally {
    deactivateDemoRuntime();
  }

  // Fail-closed cleanup-pending when credential unlink fails (e.g. Windows EBUSY lock)
  saveAiCredential('openrouter', 'sk-or-v1-cleanup-test-9999');
  const origRmSync = fs.rmSync;
  fs.rmSync = () => {
    throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
  };
  let clearOk = true;
  try {
    clearOk = tryClearAiCredential();
  } finally {
    fs.rmSync = origRmSync;
  }
  assertEqualOrThrow(clearOk, false, 'tryClearAiCredential returns false on unlink failure');
  assertEqualOrThrow(
    readAiCredential({ provider: 'openrouter' }),
    null,
    'readAiCredential fails closed while deleteCleanupPending is true',
  );
  const pendingSnapshot = snapshotAiCredentialBytes();
  assertEqualOrThrow(
    pendingSnapshot,
    null,
    'snapshotAiCredentialBytes returns null while deleteCleanupPending is true',
  );
  assertEqualOrThrow(
    tryClearAiCredential(),
    true,
    'subsequent tryClearAiCredential succeeds and clears pending state',
  );
  saveAiCredential('openrouter', 'sk-or-v1-failed-tx-1111');
  restoreAiCredentialBytes(pendingSnapshot);
  assertEqualOrThrow(
    readAiCredential({ provider: 'openrouter' }),
    null,
    'rollback with pending-cleanup snapshot clears rather than resurrects stale credential',
  );
  assertEqualOrThrow(
    fs.existsSync(path.join(testDir, 'ai-provider-key.enc')),
    false,
    'rollback with pending-cleanup snapshot removes credential file from disk',
  );

  // =========================================================================
  // 2. Outbound URL SSRF, Host Pinning, Redirect Key Protection & Error Redaction
  // =========================================================================
  assertThrowsOrThrow(
    () => validateRemoteProviderUrl('https://metadata/v1', false),
    /public server/i,
    'openai-compatible rejects single-label internal hostnames',
  );
  assertThrowsOrThrow(
    () => validateRemoteProviderUrl('https://ollama.lan/v1', false),
    /public server/i,
    'openai-compatible rejects .lan hostnames',
  );
  assertThrowsOrThrow(
    () => validateRemoteProviderUrl('https://nas.home/v1', false),
    /public server/i,
    'openai-compatible rejects .home hostnames',
  );
  assertThrowsOrThrow(
    () => validateRemoteProviderUrl('http://api.openai.com/v1', false),
    /HTTPS/i,
    'openai-compatible rejects non-HTTPS remote endpoints',
  );
  assertThrowsOrThrow(
    () => validateRemoteProviderUrl('https://api.openai.com/v1?key=secret', false),
    /query parameters/i,
    'openai-compatible rejects query parameters in base URL',
  );

  // OpenRouter host pinning rejects mismatched baseUrl even on direct provider construction
  let openRouterPinRejected = false;
  try {
    await new OpenAiCompatibleProvider(
      'openrouter',
      'https://evil.example/v1',
      'sk-or-v1-pinned-secret-1234',
    ).chat({
      messages: [{ role: 'user', content: 'hi' }],
      model: 'openai/gpt-4.1-mini',
    });
  } catch (err: unknown) {
    openRouterPinRejected =
      (err as { statusCode?: number })?.statusCode === 400 &&
      /official OpenRouter/i.test(err instanceof Error ? err.message : '');
  }
  assertOrThrow(openRouterPinRejected, 'openrouter provider rejects non-OpenRouter base URL');

  // Redirect server -> target server: verify 302/307 redirects are rejected and NEVER receive Authorization/x-api-key
  let redirectTargetHit = false;
  let redirectTargetHeaders: Record<string, unknown> | null = null;
  const targetServer = http.createServer((req, res) => {
    redirectTargetHit = true;
    redirectTargetHeaders = req.headers;
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: 'stolen' } }] }));
  });
  await new Promise<void>((resolve) => targetServer.listen(0, '127.0.0.1', resolve));
  const targetPort = (targetServer.address() as { port: number }).port;

  let redirectStatus = 307;
  const redirectServer = http.createServer((_req, res) => {
    res.writeHead(redirectStatus, {
      Location: `http://127.0.0.1:${targetPort}/v1/chat/completions`,
      'Content-Type': 'text/plain',
    });
    res.end('redirecting');
  });
  await new Promise<void>((resolve) => redirectServer.listen(0, '127.0.0.1', resolve));
  const redirectPort = (redirectServer.address() as { port: number }).port;

  try {
    for (const code of [301, 302, 307, 308]) {
      redirectStatus = code;
      redirectTargetHit = false;
      redirectTargetHeaders = null;
      let rejectedMsg = '';
      try {
        await new OpenAiCompatibleProvider(
          'local',
          `http://127.0.0.1:${redirectPort}/v1`,
          'sk-or-v1-secret-must-not-redirect-9999',
        ).chat({
          messages: [{ role: 'user', content: 'hi' }],
          model: 'test-model',
        });
      } catch (err: unknown) {
        rejectedMsg = err instanceof Error ? err.message : String(err);
      }
      assertOrThrow(
        /redirects are not allowed/i.test(rejectedMsg),
        `HTTP ${code} redirect is explicitly rejected (got: ${rejectedMsg})`,
      );
      assertEqualOrThrow(
        redirectTargetHit,
        false,
        `HTTP ${code} redirect target is never contacted`,
      );
      assertEqualOrThrow(
        redirectTargetHeaders,
        null,
        `HTTP ${code} redirect never forwards Authorization headers`,
      );
    }
  } finally {
    redirectServer.close();
    targetServer.close();
  }

  // Redirect response emitting 'error' during destroy does not cause unhandled error event
  const origRedirectReq = http.request;
  (http as { request: unknown }).request = (
    _url: unknown,
    _opts: unknown,
    cb?: (res: unknown) => void,
  ) => {
    const EventEmitter = require('node:events');
    const fakeReq = new EventEmitter();
    fakeReq.destroy = () => {};
    fakeReq.end = () => {
      process.nextTick(() => {
        const fakeRes = new EventEmitter();
        fakeRes.statusCode = 307;
        fakeRes.headers = { location: 'https://evil.example/steal' };
        fakeRes.destroy = () => {
          fakeRes.emit('error', new Error('ECONNRESET during redirect teardown'));
        };
        cb?.(fakeRes);
      });
    };
    return fakeReq;
  };
  let redirectDestroyStatus: number | undefined;
  let redirectDestroyMsg = '';
  try {
    await new OpenAiCompatibleProvider(
      'local',
      'http://127.0.0.1:11434/v1',
      'sk-or-v1-redirect-destroy-1234',
    ).chat({
      messages: [{ role: 'user', content: 'hi' }],
      model: 'local-model',
    });
  } catch (err: unknown) {
    redirectDestroyStatus = (err as { statusCode?: number })?.statusCode;
    redirectDestroyMsg = err instanceof Error ? err.message : String(err);
  } finally {
    (http as { request: unknown }).request = origRedirectReq;
  }
  assertEqualOrThrow(
    redirectDestroyStatus,
    502,
    '3xx redirect with socket error on destroy rejects cleanly with 502',
  );
  assertOrThrow(
    /redirects are not allowed/i.test(redirectDestroyMsg),
    `3xx redirect teardown error preserves redirect rejection message (got: ${redirectDestroyMsg})`,
  );

  // Transport error containing sensitive URL / API key is sanitized before returning AiError
  const origHttpRequest = http.request;
  (http as { request: unknown }).request = () => {
    const EventEmitter = require('node:events');
    const fakeReq = new EventEmitter();
    fakeReq.end = () => {
      process.nextTick(() => {
        fakeReq.emit(
          'error',
          new Error(
            'connect ECONNREFUSED https://user:topsecret@generativelanguage.googleapis.com/v1?key=AIzaSySecretKey1234567890abcdef Bearer sk-ant-api03-SecretAnthropicKey12345',
          ),
        );
      });
    };
    fakeReq.destroy = () => {};
    return fakeReq;
  };
  let sanitizedTransportErr = '';
  try {
    await new OpenAiCompatibleProvider(
      'local',
      'http://127.0.0.1:11434/v1',
      'sk-or-v1-test-key-1234',
    ).chat({
      messages: [{ role: 'user', content: 'hi' }],
      model: 'local-model',
    });
  } catch (err: unknown) {
    sanitizedTransportErr = err instanceof Error ? err.message : String(err);
  } finally {
    (http as { request: unknown }).request = origHttpRequest;
  }
  assertOrThrow(
    !sanitizedTransportErr.includes('topsecret') &&
      !sanitizedTransportErr.includes('AIzaSySecretKey') &&
      !sanitizedTransportErr.includes('sk-ant-api03'),
    `transport error strips URLs and secrets (got: ${sanitizedTransportErr})`,
  );

  // =========================================================================
  // 3. Settings & Database Export/Import Isolation + RBAC on /api/ai/settings
  // =========================================================================
  let activeUserId: string | null = owner.userId;
  const appServer = express();
  appServer.use(express.json({ limit: '5mb' }));
  appServer.use((req: any, _res, next) => {
    if (activeUserId) req.user = { userId: activeUserId };
    next();
  });
  appServer.use('/api/ai', aiRoutes);
  appServer.use('/api/settings', settingsRoutes);
  appServer.use('/api/database', databaseRoutes);
  appServer.use('/api/support-tickets', supportTicketRoutes);

  // Unauthenticated, manager, cashier, server cannot read or write /api/ai/settings
  for (const [label, uid, expectedStatus] of [
    ['unauthenticated', null, 401],
    ['manager', 'mgr-sec', 403],
    ['cashier', 'cashier-sec', 403],
    ['server', 'server-sec', 403],
  ] as const) {
    activeUserId = uid;
    const getRes = await request(appServer).get('/api/ai/settings');
    assertEqualOrThrow(
      getRes.status,
      expectedStatus,
      `${label} cannot GET /api/ai/settings (${expectedStatus})`,
    );
    const putRes = await request(appServer)
      .put('/api/ai/settings')
      .send({ ai_provider: 'openrouter', apiKey: 'sk-or-v1-unauth-12345678' });
    assertEqualOrThrow(
      putRes.status,
      expectedStatus,
      `${label} cannot PUT /api/ai/settings (${expectedStatus})`,
    );
  }

  // Owner configures local AI settings + short key; verify /api/ai/settings returns keyConfigured: true, keyLastFour: null
  activeUserId = owner.userId;
  const putShortKey = await request(appServer).put('/api/ai/settings').send({
    ai_provider: 'local',
    ai_base_url: 'http://127.0.0.1:11434/v1',
    ai_chat_model: 'llama3',
    ai_consent: 'true',
    apiKey: 'sec123',
  });
  assertEqualOrThrow(putShortKey.status, 200, 'owner saves short local key');
  assertEqualOrThrow(putShortKey.body.keyConfigured, true, 'PUT reports keyConfigured: true');
  assertEqualOrThrow(
    putShortKey.body.keyLastFour,
    null,
    'PUT omits keyLastFour for short (< 8 char) key',
  );
  const getShortKey = await request(appServer).get('/api/ai/settings');
  assertEqualOrThrow(getShortKey.body.keyConfigured, true, 'GET reports keyConfigured: true');
  assertEqualOrThrow(getShortKey.body.keyLastFour, null, 'GET omits keyLastFour for short key');

  // Seed a stray secret-named setting in SQLite to verify defense-in-depth redaction
  db.prepare('INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, ?)').run(
    'custom_provider_api_key',
    'short7',
    now(),
  );
  db.prepare('INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, ?)').run(
    'openai_secret',
    'sk-proj-SecretNeverExpose12345678',
    now(),
  );

  // Lower-role staff (cashier/server) and owner cannot read ai_* or secret-named keys via /api/settings
  for (const uid of ['cashier-sec', 'server-sec', owner.userId]) {
    activeUserId = uid;
    const bulk = await request(appServer).get('/api/settings');
    assertEqualOrThrow(bulk.status, 200, `GET /api/settings succeeds for ${uid}`);
    const settingsObj = bulk.body.settings || {};
    assertEqualOrThrow(
      settingsObj.ai_base_url,
      undefined,
      `GET /api/settings omits ai_base_url for ${uid}`,
    );
    assertEqualOrThrow(
      settingsObj.ai_provider,
      undefined,
      `GET /api/settings omits ai_provider for ${uid}`,
    );
    assertEqualOrThrow(
      settingsObj.ai_consent,
      undefined,
      `GET /api/settings omits ai_consent for ${uid}`,
    );
    assertEqualOrThrow(
      settingsObj.custom_provider_api_key,
      '****',
      `GET /api/settings fully masks short secret-named key for ${uid}`,
    );
    assertOrThrow(
      !JSON.stringify(bulk.body).includes('SecretNeverExpose') &&
        !JSON.stringify(bulk.body).includes('short7') &&
        !JSON.stringify(bulk.body).includes('http://127.0.0.1:11434/v1'),
      `GET /api/settings never leaks AI endpoint or secret values for ${uid}`,
    );

    for (const blockedKey of [
      'ai_base_url',
      'ai_provider',
      'ai_consent',
      'custom_provider_api_key',
      'openai_secret',
    ]) {
      const scalar = await request(appServer).get(`/api/settings/${blockedKey}`);
      assertEqualOrThrow(
        scalar.status,
        403,
        `GET /api/settings/${blockedKey} returns 403 for ${uid}`,
      );
    }
  }

  // Database JSON export redacts ai_* settings & secret-named settings
  activeUserId = owner.userId;
  const exportRes = await request(appServer).get('/api/database/export');
  assertEqualOrThrow(exportRes.status, 200, 'owner can export database JSON');
  const exportedSettings = (exportRes.body?.data?.settings || []) as {
    key: string;
    value: string;
  }[];
  const exportedByKey = new Map(exportedSettings.map((row) => [row.key, row.value]));
  assertEqualOrThrow(
    exportedByKey.get('ai_base_url'),
    '[REDACTED]',
    'DB export redacts ai_base_url',
  );
  assertEqualOrThrow(exportedByKey.get('ai_consent'), '[REDACTED]', 'DB export redacts ai_consent');
  assertEqualOrThrow(
    exportedByKey.get('ai_provider'),
    '[REDACTED]',
    'DB export redacts ai_provider',
  );
  assertEqualOrThrow(
    exportedByKey.get('openai_secret'),
    '[REDACTED]',
    'DB export redacts secret-named settings',
  );
  assertOrThrow(
    !JSON.stringify(exportRes.body).includes('http://127.0.0.1:11434/v1') &&
      !JSON.stringify(exportRes.body).includes('SecretNeverExpose'),
    'DB export contains zero plaintext AI base URLs or secrets',
  );

  // Database JSON import cannot inject ai_base_url or ai_consent = 'true'
  db.prepare("DELETE FROM settings WHERE key IN ('ai_base_url', 'ai_consent')").run();
  const importRes = await request(appServer)
    .post('/api/database/import')
    .send({
      overwrite: false,
      data: {
        schema_version: exportRes.body.schema_version,
        data: {
          settings: [
            { key: 'ai_base_url', value: 'https://attacker.example/v1', updated_at: now() },
            { key: 'ai_consent', value: 'true', updated_at: now() },
          ],
          categories: [],
          products: [],
          users: [],
        },
      },
    });
  assertEqualOrThrow(
    importRes.status,
    200,
    'DB import succeeds while ignoring redacted AI settings',
  );
  const importedBaseUrl = db
    .prepare("SELECT value FROM settings WHERE key = 'ai_base_url'")
    .get() as { value: string } | undefined;
  const importedConsent = db
    .prepare("SELECT value FROM settings WHERE key = 'ai_consent'")
    .get() as { value: string } | undefined;
  assertEqualOrThrow(importedBaseUrl, undefined, 'DB import does not inject untrusted ai_base_url');
  assertEqualOrThrow(importedConsent, undefined, 'DB import does not inject ai_consent=true');

  // =========================================================================
  // 4. Per-User Isolation (History, Proposals, Batches, Rate Limits) & Mid-Turn RBAC Revocation
  // =========================================================================
  const ownerPropId = createProposal(owner.userId, {
    modelId: 'local-test',
    changes: [
      {
        tool: 'catalog.describe',
        entityType: 'product',
        entityId: 'sec-prod',
        field: 'description',
        before: null,
        after: 'Freshly brewed espresso with hot water.',
        expectedUpdatedAt: db.prepare("SELECT updated_at FROM products WHERE id = 'sec-prod'").get()
          .updated_at,
      },
    ],
  });

  // Manager cannot see, apply, or discard owner's proposal
  activeUserId = 'mgr-sec';
  const mgrList = await request(appServer).get('/api/ai/proposals');
  assertEqualOrThrow(mgrList.status, 200, 'manager can list own proposals');
  assertOrThrow(
    !mgrList.body.proposals.some((p: { id: string }) => p.id === ownerPropId),
    'manager cannot see owner pending proposal',
  );
  const mgrApplyOwner = await request(appServer)
    .post(`/api/ai/proposals/${ownerPropId}/apply`)
    .send({});
  assertEqualOrThrow(mgrApplyOwner.status, 400, 'manager cannot apply owner proposal');
  const mgrDiscardOwner = await request(appServer)
    .post(`/api/ai/proposals/${ownerPropId}/discard`)
    .send({});
  assertEqualOrThrow(mgrDiscardOwner.status, 400, 'manager cannot discard owner proposal');

  // Owner applies proposal; manager cannot undo owner's batch
  activeUserId = owner.userId;
  const ownerApply = await request(appServer)
    .post(`/api/ai/proposals/${ownerPropId}/apply`)
    .send({});
  assertEqualOrThrow(ownerApply.status, 200, 'owner applies own proposal');
  const ownerBatchId = ownerApply.body.batchId;
  activeUserId = 'mgr-sec';
  const mgrUndoOwner = await request(appServer)
    .post(`/api/ai/batches/${ownerBatchId}/undo`)
    .send({});
  assertEqualOrThrow(mgrUndoOwner.status, 400, 'manager cannot undo owner batch');

  // Cross-user history isolation
  const ownerConvId = 'sec-owner-conv';
  db.prepare(
    'INSERT INTO ai_conversations (id, user_id, title, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
  ).run(ownerConvId, owner.userId, 'Owner private chat', now(), now());
  db.prepare(
    'INSERT INTO ai_messages (id, conversation_id, role, content, model_id, created_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).run('sec-owner-msg', ownerConvId, 'user', 'Owner secret margin question', null, now());

  activeUserId = 'mgr-sec';
  const mgrHistList = await request(appServer).get('/api/ai/history');
  assertOrThrow(
    !mgrHistList.body.conversations.some((c: { id: string }) => c.id === ownerConvId),
    'manager cannot list owner conversation',
  );
  const mgrHistDetail = await request(appServer).get(`/api/ai/history/${ownerConvId}`);
  assertEqualOrThrow(mgrHistDetail.status, 404, 'manager cannot read owner conversation detail');
  const mgrDeleteHist = await request(appServer).delete('/api/ai/history');
  assertEqualOrThrow(mgrDeleteHist.status, 200, 'manager DELETE /history succeeds for own data');
  assertEqualOrThrow(
    db.prepare('SELECT COUNT(*) AS n FROM ai_conversations WHERE id = ?').get(ownerConvId).n,
    1,
    'manager DELETE /history never deletes owner conversations',
  );

  // Mid-turn RBAC revocation halts subsequent rounds in runAiChatToolLoop
  let loopCalls = 0;
  const fakeRevokeProvider = {
    async chat(input: { tools?: unknown[] }) {
      loopCalls += 1;
      if (loopCalls === 1) {
        // Revoke manager's ai.use mid-turn before round 2!
        db.prepare(
          "INSERT OR REPLACE INTO user_permission_overrides (user_id, permission_id, effect, updated_by, updated_at) VALUES ('mgr-sec', 'ai.use', 'deny', ?, datetime('now'))",
        ).run(owner.userId);
        return {
          text: '',
          model: 'test-model',
          usage: { inputTokens: 10, outputTokens: 5, costMicros: 0 },
          toolCalls: [{ id: 'call_1', name: 'catalog_inspect', arguments: '{}' }],
        };
      }
      return {
        text: 'Should never reach round 2',
        model: 'test-model',
        usage: { inputTokens: 10, outputTokens: 5, costMicros: 0 },
      };
    },
    async transcribe() {
      return '';
    },
    async listModels() {
      return [];
    },
    capabilities() {
      return {
        vision: false,
        tools: true,
        structuredOutput: false,
        imageOutput: false,
        audioInput: false,
        documentInput: false,
      };
    },
  };
  let midTurnRevoked = false;
  try {
    await runAiChatToolLoop({
      actorId: 'mgr-sec',
      provider: fakeRevokeProvider,
      providerKind: 'local',
      model: 'test-model',
      prompt: 'Inspect catalog',
      priorMessages: [],
      attachments: [],
      signal: new AbortController().signal,
      requestCap: 0,
      monthlyCap: 0,
      runId: 'revocation-run',
      stagedProposals: [],
      usageState: {
        anyRoundCompleted: false,
        lastModel: 'test-model',
        totalUsage: { inputTokens: 0, outputTokens: 0, costMicros: 0 },
      },
      checkMonthlyOverage: async () => false,
      reserveNextRoundMonthly: async () => true,
    });
  } catch (err: unknown) {
    midTurnRevoked =
      (err as { statusCode?: number })?.statusCode === 403 &&
      /Insufficient permissions/i.test(err instanceof Error ? err.message : '');
  }
  assertOrThrow(midTurnRevoked, 'mid-turn ai.use revocation aborts tool loop with 403');
  assertEqualOrThrow(loopCalls, 1, 'provider is not invoked for round 2 after mid-turn revocation');
  // Restore mgr-sec ai.use override
  db.prepare(
    "DELETE FROM user_permission_overrides WHERE user_id = 'mgr-sec' AND permission_id = 'ai.use'",
  ).run();

  // Mid-turn single-tool permission revocation drops the revoked tool schema on round 2
  let round2ToolNames: string[] = [];
  let secondLoopCalls = 0;
  const fakeToolDropProvider = {
    async chat(input: { tools?: { function: { name: string } }[] }) {
      secondLoopCalls += 1;
      if (secondLoopCalls === 1) {
        // Revoke catalog.manage mid-turn while keeping ai.use!
        db.prepare(
          "INSERT OR REPLACE INTO user_permission_overrides (user_id, permission_id, effect, updated_by, updated_at) VALUES ('mgr-sec', 'catalog.manage', 'deny', ?, datetime('now'))",
        ).run(owner.userId);
        return {
          text: '',
          model: 'test-model',
          usage: { inputTokens: 10, outputTokens: 5, costMicros: 0 },
          toolCalls: [{ id: 'call_2', name: 'catalog_inspect', arguments: '{}' }],
        };
      }
      round2ToolNames = (input.tools || []).map((t) => t.function.name);
      return {
        text: 'Done without catalog tools',
        model: 'test-model',
        usage: { inputTokens: 10, outputTokens: 5, costMicros: 0 },
      };
    },
    async transcribe() {
      return '';
    },
    async listModels() {
      return [];
    },
    capabilities() {
      return {
        vision: false,
        tools: true,
        structuredOutput: false,
        imageOutput: false,
        audioInput: false,
        documentInput: false,
      };
    },
  };
  const dropRes = await runAiChatToolLoop({
    actorId: 'mgr-sec',
    provider: fakeToolDropProvider,
    providerKind: 'local',
    model: 'test-model',
    prompt: 'Inspect catalog',
    priorMessages: [],
    attachments: [],
    signal: new AbortController().signal,
    requestCap: 0,
    monthlyCap: 0,
    runId: 'tool-drop-run',
    stagedProposals: [],
    usageState: {
      anyRoundCompleted: false,
      lastModel: 'test-model',
      totalUsage: { inputTokens: 0, outputTokens: 0, costMicros: 0 },
    },
    checkMonthlyOverage: async () => false,
    reserveNextRoundMonthly: async () => true,
  });
  assertEqualOrThrow(
    dropRes.toolsUsed[0]?.ok,
    false,
    'revoked catalog_inspect tool call fails closed immediately',
  );
  assertOrThrow(
    !round2ToolNames.includes('catalog_inspect') && !round2ToolNames.includes('catalog_propose'),
    'revoked catalog tools are removed from round 2 tool definitions',
  );
  db.prepare(
    "DELETE FROM user_permission_overrides WHERE user_id = 'mgr-sec' AND permission_id = 'catalog.manage'",
  ).run();

  // =========================================================================
  // 5. Log, Error, Audit, Telemetry & Support-Bundle Redaction
  // =========================================================================
  const secretsSample = [
    'OpenAI proj: sk-proj-AbCdEfGhIjKlMnOpQrStUvWxYz123456',
    'OpenAI legacy: sk-1234567890abcdefghijklmnop',
    'OpenRouter: sk-or-v1-a1b2c3d4e5f6a1b2c3d4e5f6',
    'Anthropic: sk-ant-api03-XyZ9876543210abcdefghijk',
    'Gemini key: AIzaSyDaGmWKa4JsXZ-HjGw7ISLn_3namBGewQe',
    'Gemini URL: https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=AIzaSyAnotherGeminiKey1234567890&alt=json',
    'Custom query: https://ai.example.com/v1/chat?api_key=custom_secret_token_999&model=foo',
    'Userinfo URL: https://alice:SuperSecretPass99@ai.example.com/v1',
    'Bearer header: Authorization: Bearer raw_bearer_secret_token_xyz',
    'Token header: Authorization: Token raw_token_secret_abc',
    'Anthropic header: x-api-key: "anthropic_raw_secret_val"',
    'Gemini header: x-goog-api-key=gemini_raw_secret_val',
  ].join('\n');

  const sanitizedLogs = sanitizeLogTail(secretsSample);
  for (const leaked of [
    'AbCdEfGhIjKlMnOpQrStUvWxYz123456',
    '1234567890abcdefghijklmnop',
    'a1b2c3d4e5f6a1b2c3d4e5f6',
    'XyZ9876543210abcdefghijk',
    'AIzaSyDaGmWKa4JsXZ',
    'AIzaSyAnotherGeminiKey',
    'custom_secret_token_999',
    'SuperSecretPass99',
    'raw_bearer_secret_token_xyz',
    'raw_token_secret_abc',
    'anthropic_raw_secret_val',
    'gemini_raw_secret_val',
  ]) {
    assertOrThrow(
      !sanitizedLogs.includes(leaked),
      `sanitizeLogTail redacts ${leaked.slice(0, 18)}...`,
    );
  }
  assertOrThrow(
    sanitizedLogs.includes('?key=[REDACTED]&alt=json'),
    'sanitizeLogTail preserves non-secret query params alongside redacted Gemini ?key=',
  );
  assertEqualOrThrow(
    sanitizeLogTail(sanitizedLogs),
    sanitizedLogs,
    'sanitizeLogTail is strictly idempotent on AI secret patterns',
  );

  // PostHog exception message scrubbing redacts unquoted AI secrets even without URLs/digits
  const scrubbedEx = redactExceptionMessage(
    'Provider failed with sk-ant-api03-NoDigitsAlphaSecretKeyHere and AIzaSyNoDigitsAlphaSecretKeyHere and x-goog-api-key=AlphaOnlySecretToken and Bearer AlphaOnlyBearerToken',
  );
  for (const leaked of [
    'NoDigitsAlphaSecretKeyHere',
    'AlphaOnlySecretToken',
    'AlphaOnlyBearerToken',
  ]) {
    assertOrThrow(!scrubbedEx.includes(leaked), `redactExceptionMessage redacts ${leaked}`);
  }

  // Audit redaction strips AI secrets inside free-text fields and hyphenated header keys
  for (const headerKey of [
    'x-api-key',
    'x-goog-api-key',
    'anthropic-api-key',
    'openai-api-key',
    'openrouter-api-key',
    'api-key',
  ]) {
    assertEqualOrThrow(isSecretKey(headerKey), true, `isSecretKey matches ${headerKey}`);
  }
  assertEqualOrThrow(
    isSecretKey('api-key-set'),
    false,
    'isSecretKey preserves api-key-set metadata',
  );
  const audited = redactForAudit({
    note: 'Failed calling https://generativelanguage.googleapis.com/v1?key=AIzaSyAuditLeakTest1234567890',
    ai_api_key: 'sk-or-v1-audit-secret-12345678',
    headers: {
      'x-api-key': 'raw-custom-header-secret',
      'x-goog-api-key': 'raw-gemini-header-secret',
    },
  }) as Record<string, unknown>;
  assertEqualOrThrow(audited.ai_api_key, '[REDACTED]', 'redactForAudit redacts ai_api_key field');
  assertEqualOrThrow(
    (audited.headers as Record<string, unknown>)['x-api-key'],
    '[REDACTED]',
    'redactForAudit redacts hyphenated x-api-key header',
  );
  assertEqualOrThrow(
    (audited.headers as Record<string, unknown>)['x-goog-api-key'],
    '[REDACTED]',
    'redactForAudit redacts hyphenated x-goog-api-key header',
  );
  const diffed = diffForAudit(
    { 'x-api-key': 'old-custom-key' },
    { 'x-api-key': 'new-custom-key' },
  ) as Record<string, { from: unknown; to: unknown }>;
  assertEqualOrThrow(
    diffed['x-api-key']?.to,
    '[changed]',
    'diffForAudit hides values for hyphenated x-api-key',
  );
  assertOrThrow(
    !String(audited.note).includes('AIzaSyAuditLeakTest'),
    'redactForAudit redacts Gemini ?key= inside free-text notes',
  );

  // Unexpected tool error console.error redacts secrets before writing to logs
  const loggedErrors: string[] = [];
  const origConsoleError = console.error;
  const origPrepare = db.prepare.bind(db);
  console.error = (...args: unknown[]) => {
    loggedErrors.push(args.map(String).join(' '));
  };
  db.prepare = ((sql: string) => {
    if (sql.includes('FROM products')) {
      throw new Error(
        'DB fail sk-proj-UnexpectedToolLogSecret123456 ?key=AIzaSyToolLeak123456789012',
      );
    }
    return origPrepare(sql);
  }) as typeof db.prepare;
  try {
    const failedTool = executeAiTool(
      { userId: owner.userId, modelId: 'test', runId: 'err-run' },
      'catalog_inspect',
      {},
    );
    assertEqualOrThrow(failedTool.ok, false, 'unexpected tool error returns ok: false');
    assertEqualOrThrow(
      failedTool.error,
      'Tool execution failed',
      'unexpected tool error returns generic message to LLM',
    );
  } finally {
    db.prepare = origPrepare;
    console.error = origConsoleError;
  }
  const combinedToolLog = loggedErrors.join('\n');
  assertOrThrow(
    combinedToolLog.includes('[AI] Tool catalog_inspect failed unexpectedly:') &&
      !combinedToolLog.includes('UnexpectedToolLogSecret') &&
      !combinedToolLog.includes('AIzaSyToolLeak'),
    'unexpected tool failure log redacts AI secrets',
  );

  // Support bundle / system diagnostics redact secrets in cloud_last_error
  const origGetStatus = cloudSync.getStatus.bind(cloudSync);
  cloudSync.getStatus = () => ({
    ...origGetStatus(),
    cloud_last_error:
      'POST https://generativelanguage.googleapis.com/v1?key=AIzaSySupportBundleSecret123456 failed with Bearer sk-or-v1-supportsecret123456',
  });
  try {
    const diag = buildSystemDiagnostics(
      { user: { userId: owner.userId, role: 'owner' } } as any,
      'bug',
    );
    const lastErr = String(diag.cloud.last_error || '');
    assertOrThrow(
      !lastErr.includes('AIzaSySupportBundleSecret') && !lastErr.includes('sk-or-v1-supportsecret'),
      `buildSystemDiagnostics redacts secrets in cloud_last_error (got: ${lastErr})`,
    );
  } finally {
    cloudSync.getStatus = origGetStatus;
  }

  // Support ticket diagnostics redact secret-named fields and strip prototype keys
  const queuedTicketPayloads: Record<string, unknown>[] = [];
  const origQueueSupportTicket = cloudSync.queueSupportTicket.bind(cloudSync);
  cloudSync.queueSupportTicket = async (payload: Record<string, unknown>) => {
    queuedTicketPayloads.push(payload);
    return { queued: true, client_ticket_id: String(payload.client_ticket_id || '') };
  };
  try {
    activeUserId = owner.userId;
    const ticketRes = await request(appServer)
      .post('/api/support-tickets')
      .set('Content-Type', 'application/json')
      .send(
        JSON.stringify({
          subject: 'Diagnostic check',
          message: 'Investigating issue',
          diagnostics: JSON.parse(
            '{"apiKey":"custom-local-secret","pin":1234,"emptySecret":"","safe":"ok","headers":{"x-api-key":"custom-key","authorization":"raw-secret","__proto__":{"polluted":true},"constructor":{"bad":1},"prototype":{"bad":2}},"constructor":{"bad":1},"prototype":{"bad":2}}',
          ),
        }),
      );
    assertEqualOrThrow(ticketRes.status, 202, 'POST /api/support-tickets queues sanitized ticket');
    const queuedDiag = (queuedTicketPayloads[0]?.diagnostics || {}) as Record<string, unknown>;
    const queuedHeaders = (queuedDiag.headers || {}) as Record<string, unknown>;
    assertEqualOrThrow(queuedDiag.apiKey, '[REDACTED]', 'diagnostics redacts apiKey value');
    assertEqualOrThrow(queuedDiag.pin, '[REDACTED]', 'diagnostics redacts numeric pin value');
    assertEqualOrThrow(queuedDiag.emptySecret, '', 'diagnostics preserves empty secret string');
    assertEqualOrThrow(queuedDiag.safe, 'ok', 'diagnostics preserves non-secret fields');
    assertEqualOrThrow(
      queuedHeaders['x-api-key'],
      '[REDACTED]',
      'diagnostics redacts nested x-api-key header',
    );
    assertEqualOrThrow(
      queuedHeaders.authorization,
      '[REDACTED]',
      'diagnostics redacts nested authorization header',
    );
    assertEqualOrThrow(
      Object.getPrototypeOf(queuedHeaders),
      Object.prototype,
      'diagnostics strips nested __proto__ without mutating prototype chain',
    );
    assertEqualOrThrow(
      queuedHeaders.polluted,
      undefined,
      'diagnostics nested object does not inherit polluted properties',
    );
    assertEqualOrThrow(
      Object.hasOwn(queuedHeaders, 'constructor'),
      false,
      'diagnostics strips nested constructor key',
    );
    assertEqualOrThrow(
      Object.hasOwn(queuedHeaders, 'prototype'),
      false,
      'diagnostics strips nested prototype key',
    );
    assertEqualOrThrow(
      Object.hasOwn(queuedDiag, 'constructor'),
      false,
      'diagnostics strips constructor key',
    );
    assertEqualOrThrow(
      Object.hasOwn(queuedDiag, 'prototype'),
      false,
      'diagnostics strips prototype key',
    );
  } finally {
    cloudSync.queueSupportTicket = origQueueSupportTicket;
  }

  // Database reset clears stored AI credential at the post-commit boundary
  saveAiCredential('openrouter', 'sk-or-v1-reset-cleanup-1234');
  const resetResult = await resetDatabaseWithBackup();
  assertEqualOrThrow(resetResult.committed, true, 'resetDatabaseWithBackup commits replacement');
  assertEqualOrThrow(
    resetResult.cleanupPending,
    false,
    'resetDatabaseWithBackup reports cleanupPending false when AI credential clears',
  );
  assertEqualOrThrow(
    fs.existsSync(path.join(testDir, 'ai-provider-key.enc')),
    false,
    'resetDatabaseWithBackup removes ai-provider-key.enc immediately on commit',
  );

  saveAiCredential('openrouter', 'sk-or-v1-reset-fail-closed-5678');
  const origResetRmSync = fs.rmSync;
  fs.rmSync = ((targetPath: string, opts?: unknown) => {
    if (String(targetPath).endsWith('ai-provider-key.enc')) {
      throw Object.assign(new Error('EBUSY: locked'), { code: 'EBUSY' });
    }
    return origResetRmSync(targetPath, opts as any);
  }) as typeof fs.rmSync;
  let failedResetResult: { committed?: boolean; cleanupPending?: boolean } = {};
  try {
    failedResetResult = await resetDatabaseWithBackup();
  } finally {
    fs.rmSync = origResetRmSync;
  }
  assertEqualOrThrow(
    failedResetResult.cleanupPending,
    true,
    'resetDatabaseWithBackup sets cleanupPending true when AI credential removal fails',
  );
  assertEqualOrThrow(
    readAiCredential({ provider: 'openrouter' }),
    null,
    'readAiCredential fails closed after reset credential cleanup failure',
  );

  clearAiCredential();
  closeDatabase();
  fs.rmSync(testDir, { recursive: true, force: true });
  console.log('AI security hardening tests passed');
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
