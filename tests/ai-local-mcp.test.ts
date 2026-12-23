import * as fs from 'node:fs';
import * as http from 'node:http';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import express from 'express';
import expressRateLimit from 'express-rate-limit';
import request from 'supertest';

const Module = require('module');
const originalLoad = Module._load;
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-ai-local-mcp-'));

Module._load = function (requestName: string, parent: unknown, isMain: boolean) {
  if (requestName === 'electron') {
    return {
      app: { isPackaged: true, getPath: () => testDir, getVersion: () => '3.17.0-test' },
      safeStorage: {
        isEncryptionAvailable: () => true,
        getSelectedStorageBackend: () => 'gnome_libsecret',
        encryptString: (value: string) => Buffer.from(value),
        decryptString: (value: Buffer) => value.toString(),
      },
    };
  }
  return originalLoad.apply(this, arguments as any);
};

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'ai-local-mcp-test-secret';

const jwt = require('jsonwebtoken');
const {
  initTestDb,
  seedOwnerUser,
  seedCategory,
  seedProduct,
  assertOrThrow,
  assertEqualOrThrow,
  closeDatabase,
} = require('./helpers/test-setup');
const { AI_TOOL_RESULT_MAX_BYTES } = require('../shared/ai');
const {
  acquireDatabaseRequestReservation,
  clearAiPrivateDataForBackup,
  getActiveDatabaseRequestsCount,
  invalidateIntegrationCredentials,
  withDatabaseMaintenanceLock,
} = require('../main/db');
const { requireAuth } = require('../main/server');
const { aiMcpRoutes } = require('../main/routes/ai-mcp');
const { settingsRoutes } = require('../main/routes/settings');
const {
  applyAiMcpConfig,
  getAiMcpServerAddress,
  isAiMcpServerRunning,
  resetAiMcpRateLimitersForTests,
  stopAiMcpServer,
  syncAiMcpServerState,
} = require('../main/ai-mcp-http-server');
const {
  AI_MCP_SERVER_NAME,
  AI_MCP_TENANT_HEADER,
  JSON_RPC_ERRORS,
  isStrictLoopbackAddress,
  isValidLoopbackHostHeader,
  isValidLoopbackOriginHeader,
} = require('../main/services/ai-mcp-server');

function buildManagementApp(): express.Express {
  const app = express();
  app.use(express.json());
  app.use(expressRateLimit({ windowMs: 60 * 1000, limit: 1000 }));
  app.use(requireAuth);
  app.use('/api/ai/mcp', aiMcpRoutes);
  app.use('/api/settings', settingsRoutes);
  app.use('/api', (_req: express.Request, res: express.Response) => {
    res.status(404).json({ error: 'Not found' });
  });
  return app;
}

function makeStaffAuthHeader(userId: string, role: string): { Authorization: string } {
  const token = jwt.sign({ userId, role, tenantId: 1 }, process.env.JWT_SECRET, {
    expiresIn: '1h',
  });
  return { Authorization: `Bearer ${token}` };
}

/** Revokes every token, then makes one lookups token with the given permissions. */
async function replaceToken(
  app: express.Express,
  auth: { Authorization: string },
  permissions?: string[],
): Promise<request.Response> {
  const status = await request(app).get('/api/ai/mcp/status').set(auth);
  for (const token of status.body.tokens) {
    const revoked = await request(app).delete(`/api/ai/mcp/tokens/${token.id}`).set(auth);
    assertEqualOrThrow(revoked.status, 200, 'token is revoked');
  }
  return request(app)
    .post('/api/ai/mcp/tokens')
    .set(auth)
    .send({
      label: 'Test agent',
      access: 'lookups',
      permissions: permissions ?? status.body.lookupPermissions,
    });
}

function expectTcpRefused(port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: '127.0.0.1', port });
    socket.once('connect', () => {
      socket.destroy();
      reject(new Error(`Expected 127.0.0.1:${port} to refuse connections while disabled`));
    });
    socket.once('error', () => {
      socket.destroy();
      resolve();
    });
  });
}

async function main() {
  const db = initTestDb();
  const owner = seedOwnerUser(db);
  const app = buildManagementApp();

  // Seed store metadata, catalog, sales, and staff accounts for RBAC & zero-PII tests.
  const upsert = db.prepare(
    "INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at",
  );
  upsert.run('country', 'US');
  upsert.run('currency', 'USD');
  upsert.run('timezone', 'UTC');
  upsert.run('business_day_start_time', '00:00');

  db.prepare(
    "INSERT INTO users (id, name, email, password, role, pin, is_active, created_at, updated_at) VALUES ('cashier-1', 'Bob Cashier', 'bob@secret.local', '$2a$10$hash', 'cashier', '1111', 1, datetime('now'), datetime('now'))",
  ).run();
  db.prepare(
    "INSERT INTO users (id, name, email, password, role, pin, is_active, created_at, updated_at) VALUES ('manager-active', 'Alex Manager', 'alex@secret.local', '$2a$10$hash', 'manager', '3333', 1, datetime('now'), datetime('now'))",
  ).run();
  db.prepare(
    "INSERT INTO users (id, name, email, password, role, pin, is_active, created_at, updated_at) VALUES ('owner-2', 'Pat CoOwner', 'pat@secret.local', '$2a$10$hash', 'owner', '4444', 1, datetime('now'), datetime('now'))",
  ).run();

  const cashierAuth = makeStaffAuthHeader('cashier-1', 'cashier');
  const managerActiveAuth = makeStaffAuthHeader('manager-active', 'manager');
  const owner2Auth = makeStaffAuthHeader('owner-2', 'owner');

  seedCategory(db, 'cat-coffee', 'Coffee');
  seedProduct(db, 'prod-espresso', 'cat-coffee', 'Espresso', 4.5);
  db.prepare(
    "UPDATE products SET track_inventory = 1, stock_quantity = 2, low_stock_threshold = 5 WHERE id = 'prod-espresso'",
  ).run();
  db.prepare(
    `INSERT INTO customers (id, name, email, phone, address, notes, is_active, created_at, updated_at)
     VALUES ('cust-1', 'Jane SecretCustomer', 'jane.secret@example.com', '+15550009999', '123 Secret St', 'PRIVATE_NOTE', 1, datetime('now'), datetime('now'))`,
  ).run();
  const orderId = db
    .prepare(
      `INSERT INTO orders (order_number, customer_id, user_id, type, status, subtotal, tax_amount, discount_amount, total, created_at, updated_at)
       VALUES ('ORD-MCP-1', 'cust-1', ?, 'dine_in', 'completed', 9.0, 0.9, 0, 9.9, '2026-06-15 12:00:00', '2026-06-15 12:05:00')`,
    )
    .run(owner.userId).lastInsertRowid;
  db.prepare(
    `INSERT INTO order_items (order_id, product_id, product_name, unit_price, quantity, subtotal, total, status, created_at, updated_at)
     VALUES (?, 'prod-espresso', 'Espresso', 4.5, 2, 9.0, 9.0, 'served', '2026-06-15 12:00:00', '2026-06-15 12:00:00')`,
  ).run(orderId);
  db.prepare(
    `INSERT INTO bills (bill_number, order_id, customer_id, subtotal, tax_amount, discount_amount, total, paid_amount, balance, payment_status, payment_details, paid_at, created_at, updated_at)
     VALUES ('BILL-MCP-1', ?, 'cust-1', 9.0, 0.9, 0, 9.9, 9.9, 0, 'paid', ?, '2026-06-15 12:05:00', '2026-06-15 12:05:00', '2026-06-15 12:05:00')`,
  ).run(
    orderId,
    JSON.stringify([{ method: 'cash', amount: 9.9, timestamp: '2026-06-15 12:05:00' }]),
  );

  // 1. Unit checks: strict 127.0.0.1 socket, Host DNS-rebinding, Origin validation.
  assertOrThrow(isStrictLoopbackAddress('127.0.0.1'), '127.0.0.1 is strict loopback');
  assertOrThrow(
    !isStrictLoopbackAddress('::1'),
    'IPv6 ::1 is rejected for strict 127.0.0.1 binding',
  );
  assertOrThrow(
    !isStrictLoopbackAddress('::ffff:127.0.0.1'),
    'IPv4-mapped IPv6 is rejected for strict 127.0.0.1 binding',
  );
  assertOrThrow(!isStrictLoopbackAddress('192.168.1.50'), 'LAN IPv4 is not loopback');
  assertOrThrow(!isStrictLoopbackAddress('10.0.0.5'), '10/8 private IPv4 is not loopback');
  assertOrThrow(!isStrictLoopbackAddress('100.64.0.2'), 'Tailscale CGNAT is not loopback');
  assertOrThrow(!isStrictLoopbackAddress('127.0.0.2'), 'non-127.0.0.1 loopback variant rejected');
  assertOrThrow(!isStrictLoopbackAddress(undefined), 'missing socket address rejected');

  assertOrThrow(isValidLoopbackHostHeader('127.0.0.1:3004'), '127.0.0.1:3004 host accepted');
  assertOrThrow(isValidLoopbackHostHeader('127.0.0.1'), '127.0.0.1 host accepted');
  assertOrThrow(!isValidLoopbackHostHeader('localhost:3004'), 'localhost host rejected');
  assertOrThrow(!isValidLoopbackHostHeader('[::1]:3004'), '[::1] host rejected');
  assertOrThrow(!isValidLoopbackHostHeader('evil.com:3004'), 'DNS rebinding domain rejected');
  assertOrThrow(
    !isValidLoopbackHostHeader('127.0.0.1.evil.com:3004'),
    'prefix spoofed domain rejected',
  );
  assertOrThrow(!isValidLoopbackHostHeader('192.168.1.10:3004'), 'LAN IP host rejected');
  assertOrThrow(!isValidLoopbackHostHeader('127.0.0.1:99999'), 'invalid port rejected');
  assertOrThrow(!isValidLoopbackHostHeader(undefined), 'missing host rejected');

  assertOrThrow(
    isValidLoopbackOriginHeader(undefined),
    'omitted Origin allowed for native clients',
  );
  assertOrThrow(isValidLoopbackOriginHeader('http://127.0.0.1:3004'), '127.0.0.1 Origin allowed');
  assertOrThrow(!isValidLoopbackOriginHeader('http://localhost:3000'), 'localhost Origin rejected');
  assertOrThrow(!isValidLoopbackOriginHeader('http://[::1]:3004'), 'IPv6 ::1 Origin rejected');
  assertOrThrow(!isValidLoopbackOriginHeader('https://evil.com'), 'external Origin rejected');
  assertOrThrow(!isValidLoopbackOriginHeader('http://192.168.1.50:3004'), 'LAN Origin rejected');
  assertOrThrow(
    !isValidLoopbackOriginHeader('http://flocafe.local:3004'),
    '.local Origin rejected',
  );
  assertOrThrow(!isValidLoopbackOriginHeader('null'), 'null Origin rejected');

  // 2. Disabled by default: no MCP listener runs and /api/ai/mcp is never mounted on main API.
  assertEqualOrThrow(isAiMcpServerRunning(), false, 'dedicated MCP listener is stopped by default');
  assertEqualOrThrow(getAiMcpServerAddress(), null, 'no MCP address bound while disabled');

  const mainApiUnauth = await request(app)
    .post('/api/ai/mcp')
    .send({ jsonrpc: '2.0', id: 1, method: 'initialize' });
  assertEqualOrThrow(
    mainApiUnauth.status,
    401,
    'main API /api/ai/mcp has no unauthenticated bypass',
  );

  const mainApiAuth = await request(app)
    .post('/api/ai/mcp')
    .set(owner.authHeader)
    .send({ jsonrpc: '2.0', id: 1, method: 'initialize' });
  assertEqualOrThrow(
    mainApiAuth.status,
    404,
    'main API /api/ai/mcp does not mount the MCP protocol endpoint',
  );

  // 3. Management RBAC: requires staff JWT + owner-only ai.manage (including case-variant paths).
  const unauthStatus = await request(app).get('/api/ai/mcp/status');
  assertEqualOrThrow(unauthStatus.status, 401, 'GET /api/ai/mcp/status requires staff JWT');

  const caseVariantStatus = await request(app).get('/API/AI/MCP/status');
  assertEqualOrThrow(
    caseVariantStatus.status,
    401,
    'case-variant /API/AI/MCP/status still requires staff JWT',
  );

  const cashierStatus = await request(app).get('/api/ai/mcp/status').set(cashierAuth);
  assertEqualOrThrow(cashierStatus.status, 403, 'cashier without ai.manage is denied status');

  const managerStatus = await request(app).get('/api/ai/mcp/status').set(managerActiveAuth);
  assertEqualOrThrow(
    managerStatus.status,
    403,
    'manager with settings.manage but without ai.manage is denied status',
  );

  const managerEnable = await request(app)
    .put('/api/ai/mcp/config')
    .set(managerActiveAuth)
    .send({ enabled: true });
  assertEqualOrThrow(managerEnable.status, 403, 'manager without ai.manage cannot enable MCP');

  const managerRotate = await request(app)
    .post('/api/ai/mcp/tokens')
    .set(managerActiveAuth)
    .send({ label: 'x', access: 'lookups', permissions: ['ai.use'] });
  assertEqualOrThrow(
    managerRotate.status,
    403,
    'manager without ai.manage cannot create an MCP token',
  );

  // Owner sees disabled status by default.
  const initialStatus = await request(app).get('/api/ai/mcp/status').set(owner.authHeader);
  assertEqualOrThrow(initialStatus.status, 200, 'owner reads initial MCP status');
  assertEqualOrThrow(initialStatus.body.enabled, false, 'MCP is disabled by default');
  assertEqualOrThrow(initialStatus.body.tokens.length, 0, 'no MCP token exists initially');
  assertEqualOrThrow(initialStatus.body.endpointPath, '/mcp', 'endpointPath is /mcp');
  assertEqualOrThrow(initialStatus.body.endpointUrl, null, 'endpointUrl is null while disabled');
  assertEqualOrThrow(initialStatus.body.token, undefined, 'status never returns raw token');

  // 4. Bind failure on initial enable leaves SQLite & audit untouched so retry still mints/returns token.
  const bindTestServer = http.createServer(app);
  await new Promise<void>((resolve, reject) => {
    bindTestServer.once('error', reject);
    bindTestServer.listen(0, '127.0.0.1', () => resolve());
  });
  const originalListen = http.Server.prototype.listen;
  http.Server.prototype.listen = function (this: http.Server, ...args: any[]) {
    if (args[1] === '127.0.0.1') {
      const bindErr = Object.assign(new Error('Simulated 127.0.0.1 bind failure'), {
        code: 'EADDRNOTAVAIL',
      });
      process.nextTick(() => this.emit('error', bindErr));
      return this;
    }
    return (originalListen as any).apply(this, args);
  } as typeof http.Server.prototype.listen;
  try {
    const failedBindRes = await request(bindTestServer)
      .put('/api/ai/mcp/config')
      .set(owner.authHeader)
      .send({ enabled: true });
    assertEqualOrThrow(failedBindRes.status, 503, 'bind failure returns 503');
    assertOrThrow(
      typeof failedBindRes.body?.error === 'string' &&
        failedBindRes.body.error.includes('EADDRNOTAVAIL'),
      'bind failure returns actionable error message',
    );
  } finally {
    http.Server.prototype.listen = originalListen;
    await new Promise<void>((resolve) => bindTestServer.close(() => resolve()));
  }
  assertEqualOrThrow(isAiMcpServerRunning(), false, 'listener remains stopped after bind failure');
  const settingsAfterFailedBind = db
    .prepare("SELECT key FROM settings WHERE key LIKE 'ai\\_mcp\\_%' ESCAPE '\\'")
    .all() as { key: string }[];
  assertEqualOrThrow(
    settingsAfterFailedBind.length,
    0,
    'bind failure commits zero ai_mcp_* settings (no orphaned token hash)',
  );
  const auditAfterFailedBind = db
    .prepare("SELECT action FROM audit_log WHERE action = 'ai_mcp.enabled'")
    .all() as { action: string }[];
  assertEqualOrThrow(
    auditAfterFailedBind.length,
    0,
    'bind failure writes zero ai_mcp.enabled audit rows',
  );

  // Enable MCP as owner -> binds dedicated 127.0.0.1 server & mints 256-bit bearer token ONCE.
  const enableRes = await request(app)
    .put('/api/ai/mcp/config')
    .set(owner.authHeader)
    .send({ enabled: true });
  assertEqualOrThrow(enableRes.status, 200, 'owner enables MCP');
  assertEqualOrThrow(enableRes.body.enabled, true, 'MCP enabled flag is true');
  assertEqualOrThrow(enableRes.body.tokens.length, 1, 'the first switch-on makes one token');
  assertEqualOrThrow(enableRes.body.endpointPath, '/mcp', 'enabled endpointPath is /mcp');
  const firstToken: string = enableRes.body.token;
  const tenantId: string = enableRes.body.tenantId;
  const boundAddr = getAiMcpServerAddress();
  assertOrThrow(isAiMcpServerRunning(), 'dedicated MCP listener starts on enable');
  assertOrThrow(
    Boolean(boundAddr && boundAddr.address === '127.0.0.1' && boundAddr.port > 0),
    'dedicated MCP listener binds strictly to 127.0.0.1',
  );
  const mcpBaseUrl = `http://127.0.0.1:${boundAddr.port}`;
  assertEqualOrThrow(
    enableRes.body.endpointUrl,
    `${mcpBaseUrl}/mcp`,
    'status returns exact http://127.0.0.1:<port>/mcp URL',
  );
  assertOrThrow(
    typeof firstToken === 'string' && /^flo_mcp_[0-9a-f]{12}_[0-9a-f]{64}$/.test(firstToken),
    'minted bearer token has 256-bit entropy format',
  );
  assertOrThrow(
    typeof tenantId === 'string' && tenantId.startsWith('store_'),
    'tenant ID is bound',
  );

  // Main API /api/ai/mcp still refuses even after MCP is enabled on its dedicated 127.0.0.1 port.
  const mainApiStillUnmounted = await request(app)
    .post('/api/ai/mcp')
    .send({ jsonrpc: '2.0', id: 1, method: 'ping' });
  assertEqualOrThrow(
    mainApiStillUnmounted.status,
    401,
    'main API /api/ai/mcp remains unmounted while dedicated MCP server is enabled',
  );

  // Verify raw token is NEVER stored in SQLite or leaked via settings/status routes.
  const settingsRows = db
    .prepare("SELECT key, value FROM settings WHERE key LIKE 'ai\\_mcp\\_%' ESCAPE '\\'")
    .all() as {
    key: string;
    value: string;
  }[];
  for (const row of settingsRows) {
    assertOrThrow(
      !row.value.includes(firstToken),
      `SQLite settings.${row.key} never stores raw token`,
    );
  }
  const storedToken = db.prepare('SELECT * FROM ai_mcp_tokens').get() as Record<string, string>;
  assertEqualOrThrow(storedToken.access, 'lookups', 'the first token can only use lookups');
  assertOrThrow(
    !JSON.stringify(storedToken).includes(firstToken) &&
      /^[0-9a-f]{32}:[0-9a-f]{64}$/.test(storedToken.token_hash),
    'stored token hash uses random salt + SHA-256 hex digest',
  );

  const statusAfterEnable = await request(app).get('/api/ai/mcp/status').set(owner.authHeader);
  assertEqualOrThrow(statusAfterEnable.status, 200, 'status succeeds after enable');
  assertEqualOrThrow(
    statusAfterEnable.body.endpointUrl,
    `${mcpBaseUrl}/mcp`,
    'status preserves exact dedicated endpointUrl',
  );
  assertEqualOrThrow(
    statusAfterEnable.body.token,
    undefined,
    'status never returns token after initial mint',
  );
  assertOrThrow(
    !JSON.stringify(statusAfterEnable.body).includes(firstToken),
    'status payload never contains raw token',
  );

  const publicSettingsRes = await request(app).get('/api/settings').set(owner.authHeader);
  assertEqualOrThrow(publicSettingsRes.status, 200, 'GET /api/settings succeeds');
  assertEqualOrThrow(
    publicSettingsRes.body.settings.ai_mcp_token_hash,
    undefined,
    'GET /api/settings hides ai_mcp_token_hash',
  );
  assertEqualOrThrow(
    publicSettingsRes.body.settings.ai_mcp_enabled,
    undefined,
    'GET /api/settings hides ai_mcp_* keys',
  );

  const directSecretRead = await request(app)
    .get('/api/settings/ai_mcp_token_hash')
    .set(owner.authHeader);
  assertEqualOrThrow(
    directSecretRead.status,
    403,
    'GET /api/settings/ai_mcp_token_hash is forbidden',
  );

  // 5. Strict 127.0.0.1 DNS-rebinding, Origin, and CORS checks on dedicated server.
  const localhostHostRes = await request(mcpBaseUrl)
    .post('/mcp')
    .set('Host', `localhost:${boundAddr.port}`)
    .set('Authorization', `Bearer ${firstToken}`)
    .send({ jsonrpc: '2.0', id: 1, method: 'ping' });
  assertEqualOrThrow(localhostHostRes.status, 403, 'localhost Host header rejected with 403');

  const badHostRes = await request(mcpBaseUrl)
    .post('/mcp')
    .set('Host', `attacker.example:${boundAddr.port}`)
    .set('Authorization', `Bearer ${firstToken}`)
    .send({ jsonrpc: '2.0', id: 1, method: 'ping' });
  assertEqualOrThrow(badHostRes.status, 403, 'DNS-rebinding Host header rejected with 403');

  const localhostOriginRes = await request(mcpBaseUrl)
    .post('/mcp')
    .set('Origin', 'http://localhost:3000')
    .set('Authorization', `Bearer ${firstToken}`)
    .send({ jsonrpc: '2.0', id: 1, method: 'ping' });
  assertEqualOrThrow(localhostOriginRes.status, 403, 'localhost Origin rejected with 403');

  const badOriginRes = await request(mcpBaseUrl)
    .post('/mcp')
    .set('Origin', 'https://evil.example')
    .set('Authorization', `Bearer ${firstToken}`)
    .send({ jsonrpc: '2.0', id: 1, method: 'ping' });
  assertEqualOrThrow(badOriginRes.status, 403, 'non-127.0.0.1 Origin rejected with 403');

  const optionsRes = await request(mcpBaseUrl)
    .options('/mcp')
    .set('Origin', `http://127.0.0.1:${boundAddr.port}`);
  assertEqualOrThrow(
    optionsRes.headers['access-control-allow-origin'],
    undefined,
    'dedicated MCP server emits zero CORS headers',
  );
  assertEqualOrThrow(optionsRes.status, 405, 'OPTIONS /mcp returns 405 Method Not Allowed');

  // 6. Auth failure cases: missing bearer, bad token, tenant mismatch.
  const noAuthRes = await request(mcpBaseUrl)
    .post('/mcp')
    .send({ jsonrpc: '2.0', id: 1, method: 'ping' });
  assertEqualOrThrow(noAuthRes.status, 401, 'missing bearer token returns 401');

  const badTokenRes = await request(mcpBaseUrl)
    .post('/mcp')
    .set('Authorization', `Bearer flo_mcp_${'a'.repeat(12)}_${'b'.repeat(64)}`)
    .send({ jsonrpc: '2.0', id: 1, method: 'ping' });
  assertEqualOrThrow(badTokenRes.status, 401, 'invalid bearer token returns 401');

  const wrongTenantRes = await request(mcpBaseUrl)
    .post('/mcp')
    .set('Authorization', `Bearer ${firstToken}`)
    .set(AI_MCP_TENANT_HEADER, 'store_wrong-tenant-id')
    .send({ jsonrpc: '2.0', id: 1, method: 'ping' });
  assertEqualOrThrow(wrongTenantRes.status, 403, 'mismatched tenant header fails closed with 403');

  const nonPostRes = await request(mcpBaseUrl)
    .get('/mcp')
    .set('Authorization', `Bearer ${firstToken}`);
  assertEqualOrThrow(nonPostRes.status, 405, 'GET /mcp returns 405 Method Not Allowed');

  // 7. Standard MCP JSON-RPC 2.0 protocol flows, case-insensitive Bearer, notifications, and batching.
  const lowerBearerRes = await request(mcpBaseUrl)
    .post('/mcp')
    .set('Authorization', `bearer ${firstToken}`)
    .send({ jsonrpc: '2.0', id: 'case-1', method: 'ping' });
  assertEqualOrThrow(lowerBearerRes.status, 200, 'RFC 6750 lowercase bearer scheme accepted');

  const upperBearerRes = await request(mcpBaseUrl)
    .post('/mcp')
    .set('Authorization', `BEARER ${firstToken}`)
    .send({ jsonrpc: '2.0', id: 'case-2', method: 'ping' });
  assertEqualOrThrow(upperBearerRes.status, 200, 'RFC 6750 uppercase BEARER scheme accepted');

  const wrongTokenCaseRes = await request(mcpBaseUrl)
    .post('/mcp')
    .set('Authorization', `Bearer ${firstToken.toUpperCase()}`)
    .send({ jsonrpc: '2.0', id: 'case-3', method: 'ping' });
  assertEqualOrThrow(wrongTokenCaseRes.status, 401, 'token casing remains strictly enforced');

  const tabBearerRes = await request(mcpBaseUrl)
    .post('/mcp')
    .set('Authorization', `bearer\t\t${firstToken}`)
    .send({ jsonrpc: '2.0', id: 'case-4', method: 'ping' });
  assertEqualOrThrow(tabBearerRes.status, 200, 'O(n) Bearer parser accepts tab-separated scheme');

  const missingSpaceBearer = await request(mcpBaseUrl)
    .post('/mcp')
    .set('Authorization', `Bearer${firstToken}`)
    .send({ jsonrpc: '2.0', id: 'case-5', method: 'ping' });
  assertEqualOrThrow(
    missingSpaceBearer.status,
    401,
    'Bearer without whitespace separator is rejected',
  );

  const manyTabsStart = Date.now();
  const manyTabsBearer = await request(mcpBaseUrl)
    .post('/mcp')
    .set('Authorization', `bearer${'\t'.repeat(4000)}`)
    .send({ jsonrpc: '2.0', id: 'case-6', method: 'ping' });
  assertEqualOrThrow(manyTabsBearer.status, 401, 'whitespace-only Bearer header returns 401');
  assertOrThrow(Date.now() - manyTabsStart < 1000, 'O(n) Bearer parser avoids ReDoS backtracking');

  const initDefaultRes = await request(mcpBaseUrl)
    .post('/mcp')
    .set('Authorization', `Bearer ${firstToken}`)
    .set(AI_MCP_TENANT_HEADER, tenantId)
    .send({
      jsonrpc: '2.0',
      id: 101,
      method: 'initialize',
      params: { protocolVersion: '2024-11-05' },
    });
  assertEqualOrThrow(
    initDefaultRes.status,
    200,
    'initialize with legacy 2024-11-05 falls back cleanly',
  );
  assertEqualOrThrow(
    initDefaultRes.body.result.protocolVersion,
    '2025-06-18',
    'legacy 2024-11-05 is not negotiated and defaults to 2025-06-18',
  );

  const initRes = await request(mcpBaseUrl)
    .post('/mcp')
    .set('Authorization', `Bearer ${firstToken}`)
    .set(AI_MCP_TENANT_HEADER, tenantId)
    .send({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2025-03-26' },
    });
  assertEqualOrThrow(initRes.status, 200, 'initialize succeeds');
  assertEqualOrThrow(
    initRes.body.result.protocolVersion,
    '2025-03-26',
    'protocolVersion 2025-03-26 negotiated',
  );
  assertEqualOrThrow(
    initRes.body.result.serverInfo.name,
    AI_MCP_SERVER_NAME,
    'serverInfo.name matches',
  );
  assertOrThrow(Boolean(initRes.body.result.capabilities?.tools), 'capabilities.tools advertised');

  const notifRes = await request(mcpBaseUrl)
    .post('/mcp')
    .set('Authorization', `Bearer ${firstToken}`)
    .send({ jsonrpc: '2.0', method: 'notifications/initialized' });
  assertEqualOrThrow(notifRes.status, 202, 'notifications/initialized returns 202');

  const notifArrayParams = await request(mcpBaseUrl)
    .post('/mcp')
    .set('Authorization', `Bearer ${firstToken}`)
    .send({ jsonrpc: '2.0', method: 'notifications/initialized', params: [] });
  assertEqualOrThrow(
    notifArrayParams.status,
    202,
    'ID-less notification with non-object array params returns 202 without error reply',
  );
  assertEqualOrThrow(notifArrayParams.text, '', 'notification 202 response body is empty');

  const notifNullParams = await request(mcpBaseUrl)
    .post('/mcp')
    .set('Authorization', `Bearer ${firstToken}`)
    .send({ jsonrpc: '2.0', method: 'notifications/progress', params: null });
  assertEqualOrThrow(
    notifNullParams.status,
    202,
    'ID-less notification with null params returns 202 without error reply',
  );

  // Bounded JSON-RPC 2.0 batching.
  const emptyBatch = await request(mcpBaseUrl)
    .post('/mcp')
    .set('Authorization', `Bearer ${firstToken}`)
    .send([]);
  assertEqualOrThrow(emptyBatch.status, 400, 'empty JSON-RPC batch rejected with 400');
  assertEqualOrThrow(
    emptyBatch.body.error.code,
    JSON_RPC_ERRORS.INVALID_REQUEST,
    'empty JSON-RPC batch returns -32600',
  );

  const oversizedBatch = await request(mcpBaseUrl)
    .post('/mcp')
    .set('Authorization', `Bearer ${firstToken}`)
    .send(
      Array.from({ length: 11 }, (_, idx) => ({ jsonrpc: '2.0', id: idx + 1, method: 'ping' })),
    );
  assertEqualOrThrow(oversizedBatch.status, 400, 'JSON-RPC batch > 10 items rejected with 400');
  assertEqualOrThrow(
    oversizedBatch.body.error.code,
    JSON_RPC_ERRORS.INVALID_REQUEST,
    'oversized batch returns -32600',
  );

  const notifOnlyBatch = await request(mcpBaseUrl)
    .post('/mcp')
    .set('Authorization', `Bearer ${firstToken}`)
    .send([
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', method: 'notifications/progress', params: [] },
    ]);
  assertEqualOrThrow(notifOnlyBatch.status, 202, 'notification-only batch returns 202');
  assertEqualOrThrow(notifOnlyBatch.text, '', 'notification-only batch has empty body');

  const mixedBatch = await request(mcpBaseUrl)
    .post('/mcp')
    .set('Authorization', `Bearer ${firstToken}`)
    .send([
      { jsonrpc: '2.0', id: 'b1', method: 'ping' },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 'b2', method: 'tools/list' },
    ]);
  assertEqualOrThrow(mixedBatch.status, 200, 'mixed JSON-RPC batch returns 200');
  assertOrThrow(Array.isArray(mixedBatch.body), 'mixed batch returns JSON array');
  assertEqualOrThrow(
    mixedBatch.body.length,
    2,
    'mixed batch omits notification from response array',
  );
  assertEqualOrThrow(mixedBatch.body[0].id, 'b1', 'batch response 1 matches ping id');
  assertEqualOrThrow(mixedBatch.body[1].id, 'b2', 'batch response 2 matches tools/list id');

  const nonStandardInitAlias = await request(mcpBaseUrl)
    .post('/mcp')
    .set('Authorization', `Bearer ${firstToken}`)
    .send({ jsonrpc: '2.0', id: 1001, method: 'initialized' });
  assertEqualOrThrow(
    nonStandardInitAlias.body.error.code,
    JSON_RPC_ERRORS.METHOD_NOT_FOUND,
    'non-standard initialized alias returns -32601',
  );

  const pingRes = await request(mcpBaseUrl)
    .post('/mcp')
    .set('Authorization', `Bearer ${firstToken}`)
    .send({ jsonrpc: '2.0', id: 'p1', method: 'ping' });
  assertEqualOrThrow(pingRes.status, 200, 'ping returns 200');
  assertEqualOrThrow(pingRes.body.id, 'p1', 'ping echoes JSON-RPC id');

  const listRes = await request(mcpBaseUrl)
    .post('/mcp')
    .set('Authorization', `Bearer ${firstToken}`)
    .send({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  assertEqualOrThrow(listRes.status, 200, 'tools/list succeeds');
  const listedNames: string[] = listRes.body.result.tools.map((t: { name: string }) => t.name);
  assertOrThrow(
    listedNames.includes('reports_sales_summary'),
    'read tool reports_sales_summary listed',
  );
  assertOrThrow(listedNames.includes('catalog_inspect'), 'read tool catalog_inspect listed');
  assertOrThrow(listedNames.includes('inventory_status'), 'read tool inventory_status listed');
  assertOrThrow(listedNames.includes('audit_filter'), 'read tool audit_filter listed');
  assertOrThrow(
    !listedNames.includes('catalog_describe'),
    'proposal tool catalog_describe NOT listed',
  );
  assertOrThrow(
    !listedNames.includes('catalog_propose'),
    'proposal tool catalog_propose NOT listed',
  );
  assertOrThrow(
    !listedNames.includes('settings_text_propose'),
    'proposal tool settings_text_propose NOT listed',
  );

  // 8. Real read-only semantic tool calls via MCP (verify data accuracy & zero PII).
  const salesCall = await request(mcpBaseUrl)
    .post('/mcp')
    .set('Authorization', `Bearer ${firstToken}`)
    .set(AI_MCP_TENANT_HEADER, tenantId)
    .send({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/call',
      params: {
        name: 'reports_sales_summary',
        arguments: { start_date: '2026-06-15', end_date: '2026-06-15' },
      },
    });
  assertEqualOrThrow(salesCall.status, 200, 'reports_sales_summary call succeeds');
  assertEqualOrThrow(salesCall.body.result.isError, false, 'reports_sales_summary isError=false');
  const salesText: string = salesCall.body.result.content[0].text;
  const salesPayload = JSON.parse(salesText);
  assertEqualOrThrow(salesPayload.ok, true, 'sales payload ok=true');
  assertEqualOrThrow(salesPayload.tenant_id, tenantId, 'sales payload carries bound tenant_id');
  assertEqualOrThrow(
    salesPayload.data.totals.orderCount,
    1,
    'sales summary reports real order count',
  );
  assertOrThrow(
    !salesText.includes('Jane SecretCustomer'),
    'sales tool output contains no customer PII',
  );
  assertOrThrow(!salesText.includes('+15550009999'), 'sales tool output contains no phone PII');

  const catalogCall = await request(mcpBaseUrl)
    .post('/mcp')
    .set('Authorization', `Bearer ${firstToken}`)
    .send({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'catalog_inspect', arguments: { search: 'Espresso' } },
    });
  assertEqualOrThrow(catalogCall.status, 200, 'catalog_inspect call succeeds');
  assertEqualOrThrow(catalogCall.body.result.isError, false, 'catalog_inspect isError=false');
  const catalogPayload = JSON.parse(catalogCall.body.result.content[0].text);
  assertEqualOrThrow(
    catalogPayload.data.products[0].name,
    'Espresso',
    'catalog_inspect returns seeded Espresso',
  );

  // Prohibited write/proposal tool rejected with JSON-RPC -32602.
  const writeAttempt = await request(mcpBaseUrl)
    .post('/mcp')
    .set('Authorization', `Bearer ${firstToken}`)
    .send({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: {
        name: 'catalog_propose',
        arguments: { changes: [{ product_id: 'prod-espresso', field: 'name', value: 'Hacked' }] },
      },
    });
  assertEqualOrThrow(writeAttempt.status, 200, 'prohibited proposal tool returns JSON-RPC error');
  assertEqualOrThrow(
    writeAttempt.body.error.code,
    JSON_RPC_ERRORS.INVALID_PARAMS,
    'prohibited tool uses -32602',
  );

  // Unknown method, malformed JSON, invalid JSON-RPC envelope, oversized body.
  const unknownMethod = await request(mcpBaseUrl)
    .post('/mcp')
    .set('Authorization', `Bearer ${firstToken}`)
    .send({ jsonrpc: '2.0', id: 6, method: 'resources/read' });
  assertEqualOrThrow(
    unknownMethod.body.error.code,
    JSON_RPC_ERRORS.METHOD_NOT_FOUND,
    'unknown method returns -32601',
  );

  const badRpc = await request(mcpBaseUrl)
    .post('/mcp')
    .set('Authorization', `Bearer ${firstToken}`)
    .send({ jsonrpc: '1.0', id: 7, method: 'ping' });
  assertEqualOrThrow(badRpc.status, 400, 'invalid jsonrpc version returns 400');
  assertEqualOrThrow(
    badRpc.body.error.code,
    JSON_RPC_ERRORS.INVALID_REQUEST,
    'invalid envelope returns -32600',
  );

  const parseErr = await request(mcpBaseUrl)
    .post('/mcp')
    .set('Authorization', `Bearer ${firstToken}`)
    .set('Content-Type', 'application/json')
    .send('{invalid-json');
  assertEqualOrThrow(parseErr.status, 400, 'malformed JSON returns 400');
  assertEqualOrThrow(
    parseErr.body.error.code,
    JSON_RPC_ERRORS.PARSE_ERROR,
    'malformed JSON returns -32700',
  );

  const oversized = await request(mcpBaseUrl)
    .post('/mcp')
    .set('Authorization', `Bearer ${firstToken}`)
    .send({ jsonrpc: '2.0', id: 8, method: 'ping', params: { pad: 'x'.repeat(530_000) } });
  assertEqualOrThrow(oversized.status, 413, 'oversized payload (>512KB) rejected with 413');

  // 9. Scoped RBAC enforcement: narrow token permissions & verify tools/list + tools/call deny immediately.
  const scopedRotate = await replaceToken(app, owner.authHeader, ['ai.use', 'reports.view']);
  assertEqualOrThrow(scopedRotate.status, 201, 'token rotation with narrowed permissions succeeds');
  const secondToken: string = scopedRotate.body.token;
  assertOrThrow(secondToken !== firstToken, 'rotated token differs from original token');

  // Old token is immediately invalidated.
  const staleTokenRes = await request(mcpBaseUrl)
    .post('/mcp')
    .set('Authorization', `Bearer ${firstToken}`)
    .send({ jsonrpc: '2.0', id: 9, method: 'ping' });
  assertEqualOrThrow(staleTokenRes.status, 401, 'previous token rejected after rotation');

  // New scoped token only sees reports tools, not catalog/inventory/audit.
  const scopedList = await request(mcpBaseUrl)
    .post('/mcp')
    .set('Authorization', `Bearer ${secondToken}`)
    .send({ jsonrpc: '2.0', id: 10, method: 'tools/list' });
  const scopedNames: string[] = scopedList.body.result.tools.map((t: { name: string }) => t.name);
  assertOrThrow(
    scopedNames.includes('reports_sales_summary'),
    'reports_sales_summary permitted in narrowed scope',
  );
  assertOrThrow(
    !scopedNames.includes('catalog_inspect'),
    'catalog_inspect omitted from narrowed scope',
  );
  assertOrThrow(!scopedNames.includes('audit_filter'), 'audit_filter omitted from narrowed scope');

  const deniedCall = await request(mcpBaseUrl)
    .post('/mcp')
    .set('Authorization', `Bearer ${secondToken}`)
    .send({
      jsonrpc: '2.0',
      id: 11,
      method: 'tools/call',
      params: { name: 'catalog_inspect', arguments: {} },
    });
  assertEqualOrThrow(deniedCall.status, 200, 'RBAC-denied read tool returns structured MCP error');
  assertEqualOrThrow(
    deniedCall.body.result.isError,
    true,
    'RBAC-denied read tool sets isError=true',
  );
  const deniedPayload = JSON.parse(deniedCall.body.result.content[0].text);
  assertEqualOrThrow(
    deniedPayload.code,
    'permission_denied',
    'RBAC denial returns permission_denied code',
  );

  // 10. Rate limit enforcement on loopback (post-auth 400/429 must not trip auth failure limiter,
  // bounded 1 rate_limited audit row per window, and failed auth never locks out valid 256-bit tokens).
  const countRateLimitAudits = (reasonCode: string): number =>
    (
      db
        .prepare(
          "SELECT COUNT(*) AS c FROM audit_log WHERE action = 'ai_mcp.tool_called' AND outcome = 'rate_limited' AND details_json LIKE ?",
        )
        .get(`%"reason_code":"${reasonCode}"%`) as { c: number }
    ).c;

  const callRateLimitAuditsBefore = countRateLimitAudits('rate_limited');
  resetAiMcpRateLimitersForTests({ authFailureLimit: 2, callLimit: 2 });
  const rl1 = await request(mcpBaseUrl)
    .post('/mcp')
    .set('Authorization', `Bearer ${secondToken}`)
    .send({ jsonrpc: '2.0', id: 12, method: 'ping' });
  const rl2 = await request(mcpBaseUrl)
    .post('/mcp')
    .set('Authorization', `Bearer ${secondToken}`)
    .send({ jsonrpc: '2.0', id: 13, method: 'ping' });
  const rl3 = await request(mcpBaseUrl)
    .post('/mcp')
    .set('Authorization', `Bearer ${secondToken}`)
    .send({ jsonrpc: '2.0', id: 14, method: 'ping' });
  const rl4 = await request(mcpBaseUrl)
    .post('/mcp')
    .set('Authorization', `Bearer ${secondToken}`)
    .send({ jsonrpc: '2.0', id: 15, method: 'ping' });
  const rl5 = await request(mcpBaseUrl)
    .post('/mcp')
    .set('Authorization', `Bearer ${secondToken}`)
    .send({ jsonrpc: '2.0', id: 16, method: 'ping' });
  assertEqualOrThrow(rl1.status, 200, 'rate limit call 1 allowed');
  assertEqualOrThrow(rl2.status, 200, 'rate limit call 2 allowed');
  assertEqualOrThrow(rl3.status, 429, 'rate limit call 3 rejected with 429');
  assertEqualOrThrow(
    rl3.body.error.message,
    'MCP rate limit exceeded',
    'call 3 hits call limiter rather than auth lockout',
  );
  assertEqualOrThrow(rl4.status, 429, 'rate limit call 4 rejected with 429');
  assertEqualOrThrow(
    rl5.body.error.message,
    'MCP rate limit exceeded',
    'repeated post-auth 429s never trip auth failure limiter',
  );
  assertEqualOrThrow(
    countRateLimitAudits('rate_limited') - callRateLimitAuditsBefore,
    1,
    'multiple throttled 429 calls write at most 1 rate_limited audit row per window',
  );

  resetAiMcpRateLimitersForTests({ authFailureLimit: 2, callLimit: 20 });
  for (let i = 0; i < 3; i += 1) {
    const badAuthenticated = await request(mcpBaseUrl)
      .post('/mcp')
      .set('Authorization', `Bearer ${secondToken}`)
      .send({ jsonrpc: '1.0', id: 100 + i, method: 'ping' });
    assertEqualOrThrow(badAuthenticated.status, 400, 'authenticated invalid envelope returns 400');
  }
  const afterPostAuthErrors = await request(mcpBaseUrl)
    .post('/mcp')
    .set('Authorization', `Bearer ${secondToken}`)
    .send({ jsonrpc: '2.0', id: 104, method: 'ping' });
  assertEqualOrThrow(
    afterPostAuthErrors.status,
    200,
    'post-auth 400 errors do not trip auth failure limiter',
  );

  const authRateLimitAuditsBefore = countRateLimitAudits('auth_rate_limited');
  const authFail1 = await request(mcpBaseUrl)
    .post('/mcp')
    .send({ jsonrpc: '2.0', id: 105, method: 'ping' });
  const authFail2 = await request(mcpBaseUrl)
    .post('/mcp')
    .send({ jsonrpc: '2.0', id: 106, method: 'ping' });
  const authFail3 = await request(mcpBaseUrl)
    .post('/mcp')
    .send({ jsonrpc: '2.0', id: 107, method: 'ping' });
  const authFail4 = await request(mcpBaseUrl)
    .post('/mcp')
    .send({ jsonrpc: '2.0', id: 108, method: 'ping' });
  assertEqualOrThrow(authFail1.status, 401, 'auth failure 1 returns 401');
  assertEqualOrThrow(authFail2.status, 401, 'auth failure 2 returns 401');
  assertEqualOrThrow(authFail3.status, 429, 'auth failure 3 trips auth failure limiter');
  assertEqualOrThrow(authFail4.status, 429, 'auth failure 4 remains throttled with 429');
  assertEqualOrThrow(
    authFail3.body.error.message,
    'Too many failed authentication attempts',
    'auth failure lockout returns expected error message',
  );
  assertEqualOrThrow(
    countRateLimitAudits('auth_rate_limited') - authRateLimitAuditsBefore,
    1,
    'repeated auth 429s write at most 1 auth_rate_limited audit row per window',
  );

  const validAfterSiblingLockout = await request(mcpBaseUrl)
    .post('/mcp')
    .set('Authorization', `Bearer ${secondToken}`)
    .send({ jsonrpc: '2.0', id: 109, method: 'ping' });
  assertEqualOrThrow(
    validAfterSiblingLockout.status,
    200,
    'valid 256-bit bearer token is never locked out by a stale sibling client hitting auth failure limit',
  );

  // Malformed JSON bodies count against the DB-free outer limiter before express.json.
  resetAiMcpRateLimitersForTests({ outerLimit: 2, authFailureLimit: 20, callLimit: 20 });
  const badBody1 = await request(mcpBaseUrl)
    .post('/mcp')
    .set('Content-Type', 'application/json')
    .send('{bad-json-1');
  const badBody2 = await request(mcpBaseUrl)
    .post('/mcp')
    .set('Content-Type', 'application/json')
    .send('{bad-json-2');
  const badBody3 = await request(mcpBaseUrl)
    .post('/mcp')
    .set('Content-Type', 'application/json')
    .send('{bad-json-3');
  assertEqualOrThrow(badBody1.status, 400, 'malformed JSON 1 hits parse error');
  assertEqualOrThrow(badBody2.status, 400, 'malformed JSON 2 hits parse error');
  assertEqualOrThrow(
    badBody3.status,
    429,
    'malformed JSON 3 is throttled by pre-parser outer rate limiter',
  );

  // Batch JSON-RPC tool calls cannot multiply past the per-minute tool-call budget.
  const toolBudgetAuditsBefore = countRateLimitAudits('tool_call_rate_limited');
  resetAiMcpRateLimitersForTests({ outerLimit: 100, authFailureLimit: 20, callLimit: 2 });
  const batchToolCalls = await request(mcpBaseUrl)
    .post('/mcp')
    .set('Authorization', `Bearer ${secondToken}`)
    .send([
      {
        jsonrpc: '2.0',
        id: 'bt1',
        method: 'tools/call',
        params: { name: 'reports_sales_summary', arguments: {} },
      },
      {
        jsonrpc: '2.0',
        id: 'bt2',
        method: 'tools/call',
        params: { name: 'reports_sales_summary', arguments: {} },
      },
      {
        jsonrpc: '2.0',
        id: 'bt3',
        method: 'tools/call',
        params: { name: 'reports_sales_summary', arguments: {} },
      },
      {
        jsonrpc: '2.0',
        id: 'bt4',
        method: 'tools/call',
        params: { name: 'reports_sales_summary', arguments: {} },
      },
    ]);
  assertEqualOrThrow(batchToolCalls.status, 200, 'batched tools/call returns 200 array');
  assertEqualOrThrow(batchToolCalls.body.length, 4, 'all 4 batch items return JSON-RPC entries');
  assertEqualOrThrow(batchToolCalls.body[0].result?.isError, false, 'batch tool call 1 succeeds');
  assertEqualOrThrow(batchToolCalls.body[1].result?.isError, false, 'batch tool call 2 succeeds');
  assertEqualOrThrow(
    batchToolCalls.body[2].error?.message,
    'MCP tool call rate limit exceeded',
    'batch tool call 3 blocked by per-minute tool-call budget',
  );
  assertEqualOrThrow(
    batchToolCalls.body[3].error?.message,
    'MCP tool call rate limit exceeded',
    'batch tool call 4 blocked by per-minute tool-call budget',
  );
  assertEqualOrThrow(
    countRateLimitAudits('tool_call_rate_limited') - toolBudgetAuditsBefore,
    1,
    'batched tool-call throttling writes at most 1 tool_call_rate_limited audit row per window',
  );
  resetAiMcpRateLimitersForTests();

  // 10a. Secondary read-only permission checks honor narrowed MCP allowedPermissions.
  db.prepare(
    "INSERT INTO supplies (id, name, base_unit, stock_quantity, low_stock_threshold, is_active, created_at, updated_at) VALUES ('sup-mcp-milk', 'Secret Oat Milk', 'l', 2, 5, 1, datetime('now'), datetime('now'))",
  ).run();
  db.prepare(
    `INSERT INTO cash_closures (
       scope, business_date, period_start, period_end,
       opening_float_cents, expected_cash_cents, counted_cash_cents, variance_cents,
       gross_collected_cents, refunded_cents, net_collected_cents,
       bill_count, refund_count,
       payment_methods_json, staff_sales_json, tax_components_json,
       pay_in_cents, pay_out_cents, safe_drop_cents, cash_movements_json,
       z_number, closed_by, notes, created_at
     ) VALUES (
       'day', '2026-06-15', '2026-06-15 00:00:00', '2026-06-15 23:59:59',
       10000, 10500, 10500, 0,
       1000, 0, 1000,
       1, 0, '[]', '[]', '[]',
       0, 0, 0, '[]',
       1, ?, 'Day note', '2026-06-15 23:59:00'
     )`,
  ).run(owner.userId);
  db.prepare(
    `INSERT INTO cash_closures (
       scope, business_date, period_start, period_end,
       opening_float_cents, expected_cash_cents, counted_cash_cents, variance_cents,
       gross_collected_cents, refunded_cents, net_collected_cents,
       bill_count, refund_count,
       payment_methods_json, staff_sales_json, tax_components_json,
       pay_in_cents, pay_out_cents, safe_drop_cents, cash_movements_json,
       z_number, closed_by, notes, created_at
     ) VALUES (
       'session', '2026-06-15', '2026-06-15 08:00:00', '2026-06-15 16:00:00',
       5000, 5500, 5500, 0,
       500, 0, 500,
       1, 0, '[]', '[]', '[]',
       0, 0, 0, '[]',
       2, ?, 'Shift note', '2026-06-15 16:00:00'
     )`,
  ).run(owner.userId);
  db.prepare(
    `INSERT INTO cash_sessions (opened_by, opened_by_name, opened_at, opening_float_cents, status)
     VALUES (?, 'Owner', '2026-06-15 17:00:00', 5000, 'open')`,
  ).run(owner.userId);

  const narrowSecondaryRotate = await replaceToken(app, owner.authHeader, [
    'ai.use',
    'audit.view',
    'inventory.manage',
    'reports.view',
    'cash.day-close',
  ]);
  assertEqualOrThrow(
    narrowSecondaryRotate.status,
    201,
    'narrowed token without secondary permissions succeeds',
  );
  const narrowSecondaryToken: string = narrowSecondaryRotate.body.token;

  const narrowAuditRes = await request(mcpBaseUrl)
    .post('/mcp')
    .set('Authorization', `Bearer ${narrowSecondaryToken}`)
    .send({
      jsonrpc: '2.0',
      id: 110,
      method: 'tools/call',
      params: { name: 'audit_filter', arguments: { category: 'security' } },
    });
  assertEqualOrThrow(narrowAuditRes.body.result.isError, false, 'narrowed audit_filter succeeds');
  const narrowAuditPayload = JSON.parse(narrowAuditRes.body.result.content[0].text);
  assertEqualOrThrow(
    narrowAuditPayload.data.events.length,
    0,
    'audit_filter hides security events without audit.security.view in allowedPermissions',
  );

  const narrowInvRes = await request(mcpBaseUrl)
    .post('/mcp')
    .set('Authorization', `Bearer ${narrowSecondaryToken}`)
    .send({
      jsonrpc: '2.0',
      id: 111,
      method: 'tools/call',
      params: { name: 'inventory_status', arguments: {} },
    });
  assertEqualOrThrow(narrowInvRes.body.result.isError, false, 'narrowed inventory_status succeeds');
  const narrowInvPayload = JSON.parse(narrowInvRes.body.result.content[0].text);
  assertEqualOrThrow(
    narrowInvPayload.data.supplies,
    undefined,
    'inventory_status omits supplies without supplies.manage in allowedPermissions',
  );
  assertEqualOrThrow(
    narrowInvPayload.data.summary.supplies,
    undefined,
    'inventory_status omits supplies summary without supplies.manage in allowedPermissions',
  );

  const narrowShiftsRes = await request(mcpBaseUrl)
    .post('/mcp')
    .set('Authorization', `Bearer ${narrowSecondaryToken}`)
    .send({
      jsonrpc: '2.0',
      id: 112,
      method: 'tools/call',
      params: {
        name: 'shifts_summary',
        arguments: { start_date: '2026-06-15', end_date: '2026-06-15' },
      },
    });
  assertEqualOrThrow(
    narrowShiftsRes.body.result.isError,
    false,
    'narrowed shifts_summary succeeds',
  );
  const narrowShiftsPayload = JSON.parse(narrowShiftsRes.body.result.content[0].text);
  assertEqualOrThrow(
    narrowShiftsPayload.data.openSessions.length,
    0,
    'shifts_summary hides open sessions without cash.shifts.view in allowedPermissions',
  );
  assertEqualOrThrow(
    narrowShiftsPayload.data.closures.some((c: { scope: string }) => c.scope === 'session'),
    false,
    'shifts_summary hides session closures without cash.shifts.view in allowedPermissions',
  );
  assertEqualOrThrow(
    narrowShiftsPayload.data.closures.some((c: { scope: string }) => c.scope === 'day'),
    true,
    'shifts_summary still returns day closures without cash.shifts.view',
  );

  const fullSecondaryRotate = await replaceToken(app, owner.authHeader, [
    'ai.use',
    'audit.view',
    'audit.security.view',
    'inventory.manage',
    'supplies.manage',
    'reports.view',
    'cash.day-close',
    'cash.shifts.view',
  ]);
  assertEqualOrThrow(
    fullSecondaryRotate.status,
    201,
    'token rotation accepts optional secondary read permissions',
  );
  const fullSecondaryToken: string = fullSecondaryRotate.body.token;

  const fullAuditRes = await request(mcpBaseUrl)
    .post('/mcp')
    .set('Authorization', `Bearer ${fullSecondaryToken}`)
    .send({
      jsonrpc: '2.0',
      id: 113,
      method: 'tools/call',
      params: { name: 'audit_filter', arguments: { category: 'security' } },
    });
  const fullAuditPayload = JSON.parse(fullAuditRes.body.result.content[0].text);
  assertOrThrow(
    fullAuditPayload.data.events.length > 0,
    'audit_filter returns security events when audit.security.view is granted',
  );

  const fullInvRes = await request(mcpBaseUrl)
    .post('/mcp')
    .set('Authorization', `Bearer ${fullSecondaryToken}`)
    .send({
      jsonrpc: '2.0',
      id: 114,
      method: 'tools/call',
      params: { name: 'inventory_status', arguments: {} },
    });
  const fullInvPayload = JSON.parse(fullInvRes.body.result.content[0].text);
  assertOrThrow(
    Array.isArray(fullInvPayload.data.supplies) && fullInvPayload.data.supplies.length > 0,
    'inventory_status returns supplies when supplies.manage is granted',
  );

  const fullShiftsRes = await request(mcpBaseUrl)
    .post('/mcp')
    .set('Authorization', `Bearer ${fullSecondaryToken}`)
    .send({
      jsonrpc: '2.0',
      id: 115,
      method: 'tools/call',
      params: {
        name: 'shifts_summary',
        arguments: { start_date: '2026-06-15', end_date: '2026-06-15' },
      },
    });
  const fullShiftsPayload = JSON.parse(fullShiftsRes.body.result.content[0].text);
  assertOrThrow(
    fullShiftsPayload.data.openSessions.length > 0 &&
      fullShiftsPayload.data.closures.some((c: { scope: string }) => c.scope === 'session'),
    'shifts_summary returns open sessions and session closures when cash.shifts.view is granted',
  );

  // 10b. Live permission revocation and bound-user deactivation fail closed immediately.
  const owner2Rotate = await replaceToken(app, owner2Auth);
  assertEqualOrThrow(owner2Rotate.status, 201, 'second owner with ai.manage can rotate MCP token');
  const owner2Token: string = owner2Rotate.body.token;

  db.prepare(
    "INSERT INTO user_permission_overrides (user_id, permission_id, effect, updated_by, updated_at) VALUES ('owner-2', 'reports.view', 'deny', ?, datetime('now'))",
  ).run(owner.userId);
  const afterPermRevokeList = await request(mcpBaseUrl)
    .post('/mcp')
    .set('Authorization', `Bearer ${owner2Token}`)
    .send({ jsonrpc: '2.0', id: 20, method: 'tools/list' });
  const afterRevokeNames: string[] = afterPermRevokeList.body.result.tools.map(
    (t: { name: string }) => t.name,
  );
  assertOrThrow(
    !afterRevokeNames.includes('reports_sales_summary'),
    'live revocation of reports.view immediately removes reports_sales_summary from tools/list',
  );

  db.prepare("UPDATE users SET is_active = 0 WHERE id = 'owner-2'").run();
  const deactivatedRes = await request(mcpBaseUrl)
    .post('/mcp')
    .set('Authorization', `Bearer ${owner2Token}`)
    .send({ jsonrpc: '2.0', id: 21, method: 'ping' });
  assertEqualOrThrow(
    deactivatedRes.status,
    401,
    'deactivated bound staff user immediately invalidates MCP token',
  );

  // 10c. Re-enabling MCP as a different principal mints a fresh token and invalidates prior secret.
  const reboundOwnerRes = await request(app)
    .put('/api/ai/mcp/config')
    .set(owner.authHeader)
    .send({ enabled: true });
  assertEqualOrThrow(reboundOwnerRes.status, 200, 'owner re-enabling after owner-2 succeeds');
  assertEqualOrThrow(
    reboundOwnerRes.body.token,
    undefined,
    're-enabling never hands out a token while others exist',
  );
  const reboundToken = await replaceToken(app, owner.authHeader);
  const reboundOwnerToken: string = reboundToken.body.token;
  assertOrThrow(
    typeof reboundOwnerToken === 'string' && reboundOwnerToken !== owner2Token,
    'a new token replaces the revoked one',
  );
  const oldOwner2TokenAfterRebind = await request(mcpBaseUrl)
    .post('/mcp')
    .set('Authorization', `Bearer ${owner2Token}`)
    .send({ jsonrpc: '2.0', id: 22, method: 'ping' });
  assertEqualOrThrow(
    oldOwner2TokenAfterRebind.status,
    401,
    'prior principal token stays invalid after owner rebinds MCP',
  );
  const newOwnerPing = await request(mcpBaseUrl)
    .post('/mcp')
    .set('Authorization', `Bearer ${reboundOwnerToken}`)
    .send({ jsonrpc: '2.0', id: 23, method: 'ping' });
  assertEqualOrThrow(newOwnerPing.status, 200, 'newly minted owner token works immediately');

  // Re-enabling by the same principal keeps existing token and restarts dedicated listener cleanly.
  await request(app).put('/api/ai/mcp/config').set(owner.authHeader).send({ enabled: false });
  assertEqualOrThrow(isAiMcpServerRunning(), false, 'dedicated MCP listener stops on disable');
  const sameOwnerReenable = await request(app)
    .put('/api/ai/mcp/config')
    .set(owner.authHeader)
    .send({ enabled: true });
  assertEqualOrThrow(sameOwnerReenable.status, 200, 'same owner re-enable succeeds');
  assertEqualOrThrow(
    sameOwnerReenable.body.token,
    undefined,
    'same owner re-enable does not mint a new token',
  );
  const reboundAddr = getAiMcpServerAddress();
  assertOrThrow(
    Boolean(reboundAddr && reboundAddr.address === '127.0.0.1'),
    'dedicated MCP listener re-binds strictly on 127.0.0.1 after re-enable',
  );
  const activeMcpBaseUrl = `http://127.0.0.1:${reboundAddr.port}`;
  const sameOwnerPing = await request(activeMcpBaseUrl)
    .post('/mcp')
    .set('Authorization', `Bearer ${reboundOwnerToken}`)
    .send({ jsonrpc: '2.0', id: 24, method: 'ping' });
  assertEqualOrThrow(sameOwnerPing.status, 200, 'same owner existing token remains valid');

  // 10d. Oversized quote/backslash-dense tool output truncates strictly within 32 KB UTF-8 cap.
  const denseDescription = 'quote"and\\slash"'.repeat(30);
  for (let i = 0; i < 50; i += 1) {
    const prodId = `prod-dense-${i}`;
    seedProduct(db, prodId, 'cat-coffee', `Dense Product ${i} "quoted\\name"`, 5.0);
    db.prepare('UPDATE products SET description = ? WHERE id = ?').run(denseDescription, prodId);
  }
  const oversizedToolRes = await request(activeMcpBaseUrl)
    .post('/mcp')
    .set('Authorization', `Bearer ${reboundOwnerToken}`)
    .send({
      jsonrpc: '2.0',
      id: 25,
      method: 'tools/call',
      params: { name: 'catalog_inspect', arguments: { limit: 50 } },
    });
  assertEqualOrThrow(oversizedToolRes.status, 200, 'oversized catalog_inspect returns 200');
  const oversizedText: string = oversizedToolRes.body.result.content[0].text;
  assertOrThrow(
    Buffer.byteLength(oversizedText, 'utf8') <= AI_TOOL_RESULT_MAX_BYTES,
    'quote/backslash-dense truncated MCP tool payload stays strictly within 32 KB cap',
  );
  const oversizedParsed = JSON.parse(oversizedText);
  assertEqualOrThrow(oversizedParsed.truncated, true, 'oversized MCP payload marks truncated=true');
  assertEqualOrThrow(
    oversizedParsed.maxBytes,
    AI_TOOL_RESULT_MAX_BYTES,
    'oversized MCP payload reports maxBytes',
  );

  // 10e. Database maintenance lock rejects /mcp with 503 JSON before touching SQLite.
  await withDatabaseMaintenanceLock(async () => {
    const maintRes = await request(activeMcpBaseUrl)
      .post('/mcp')
      .set('Authorization', `Bearer ${reboundOwnerToken}`)
      .send({ jsonrpc: '2.0', id: 26, method: 'ping' });
    assertEqualOrThrow(maintRes.status, 503, 'MCP returns 503 during database maintenance');
    assertOrThrow(
      String(maintRes.headers['content-type'] || '').includes('application/json'),
      'MCP maintenance rejection returns JSON (not HTML)',
    );
    assertEqualOrThrow(
      maintRes.body.error,
      'Database maintenance in progress',
      'MCP maintenance 503 returns structured JSON error',
    );
  });
  const afterMaintRes = await request(activeMcpBaseUrl)
    .post('/mcp')
    .set('Authorization', `Bearer ${reboundOwnerToken}`)
    .send({ jsonrpc: '2.0', id: 27, method: 'ping' });
  assertEqualOrThrow(afterMaintRes.status, 200, 'MCP resumes returning 200 after maintenance ends');

  // 10f. applyAiMcpConfig retains DB admission reservation until lifecycle settles (blocks overlapping restore).
  await withDatabaseMaintenanceLock(async () => {
    let rejectedUnderMaint = false;
    try {
      await applyAiMcpConfig(owner.userId, { enabled: false });
    } catch (err: any) {
      rejectedUnderMaint = err?.statusCode === 503;
    }
    assertOrThrow(
      rejectedUnderMaint,
      'applyAiMcpConfig fails closed with 503 while database maintenance is active',
    );
  });

  // Simulate client disconnect releasing the HTTP reservation while applyAiMcpConfig is still binding.
  await applyAiMcpConfig(owner.userId, { enabled: false });
  let releaseDelayedListen!: () => void;
  let listenStarted!: () => void;
  const listenStartedPromise = new Promise<void>((resolve) => {
    listenStarted = resolve;
  });
  const delayedListenGate = new Promise<void>((resolve) => {
    releaseDelayedListen = resolve;
  });
  const savedListenForOverlap = http.Server.prototype.listen;
  http.Server.prototype.listen = function (this: http.Server, ...args: any[]) {
    if (args[1] === '127.0.0.1') {
      listenStarted();
      void delayedListenGate.then(() => {
        (savedListenForOverlap as any).apply(this, args);
      });
      return this;
    }
    return (savedListenForOverlap as any).apply(this, args);
  } as typeof http.Server.prototype.listen;

  const simulatedHttpReservation = acquireDatabaseRequestReservation();
  assertOrThrow(Boolean(simulatedHttpReservation), 'acquired simulated HTTP DB reservation');
  let maintenanceEntered = false;
  try {
    const applyPromise = applyAiMcpConfig(
      owner.userId,
      { enabled: true },
      simulatedHttpReservation,
    );
    await listenStartedPromise;
    // Client disconnects -> HTTP layer releases its own refcount.
    simulatedHttpReservation.release();
    assertOrThrow(
      getActiveDatabaseRequestsCount() >= 1,
      'applyAiMcpConfig retains DB reservation after simulated HTTP client disconnect',
    );
    const maintenancePromise = withDatabaseMaintenanceLock(async () => {
      maintenanceEntered = true;
      const committedFlag = db
        .prepare("SELECT value FROM settings WHERE key = 'ai_mcp_enabled'")
        .get() as { value: string } | undefined;
      assertEqualOrThrow(
        committedFlag?.value,
        'true',
        'database maintenance lock waits until in-flight applyAiMcpConfig commits to SQLite',
      );
      assertEqualOrThrow(
        isAiMcpServerRunning(),
        true,
        'database maintenance lock waits until in-flight applyAiMcpConfig binds listener',
      );
    });
    await new Promise((resolve) => setTimeout(resolve, 40));
    assertEqualOrThrow(
      maintenanceEntered,
      false,
      'maintenance lock does not overlap in-flight applyAiMcpConfig after client disconnect',
    );
    releaseDelayedListen();
    await applyPromise;
    await maintenancePromise;
    assertEqualOrThrow(
      maintenanceEntered,
      true,
      'maintenance lock runs after applyAiMcpConfig drains',
    );
    assertEqualOrThrow(
      getActiveDatabaseRequestsCount(),
      0,
      'DB reservation count drains cleanly to 0 after applyAiMcpConfig settles',
    );
  } finally {
    http.Server.prototype.listen = savedListenForOverlap;
  }

  // 11. Disable MCP and confirm listener closes completely (TCP refused) & port is deterministic.
  const portBeforeDisable = reboundAddr.port;
  const persistedPortRow = db
    .prepare("SELECT value FROM settings WHERE key = 'ai_mcp_port'")
    .get() as { value: string } | undefined;
  assertEqualOrThrow(
    persistedPortRow?.value,
    String(portBeforeDisable),
    'bound MCP port is persisted in settings.ai_mcp_port',
  );
  const disableRes = await request(app)
    .put('/api/ai/mcp/config')
    .set(owner.authHeader)
    .send({ enabled: false });
  assertEqualOrThrow(disableRes.status, 200, 'owner disables MCP');
  assertEqualOrThrow(disableRes.body.enabled, false, 'MCP enabled flag is false');
  assertEqualOrThrow(disableRes.body.endpointUrl, null, 'endpointUrl is null after disable');
  assertEqualOrThrow(disableRes.body.bindError, null, 'bindError is null after disable');
  assertEqualOrThrow(isAiMcpServerRunning(), false, 'dedicated MCP listener stopped after disable');
  await expectTcpRefused(portBeforeDisable);

  // Port determinism & bindError: occupying persisted port fails closed with 503 and surfaces bindError (never hops ports).
  const blocker = net.createServer();
  await new Promise<void>((resolve, reject) => {
    blocker.once('error', reject);
    blocker.listen(portBeforeDisable, '127.0.0.1', () => resolve());
  });
  try {
    const busyEnable = await request(app)
      .put('/api/ai/mcp/config')
      .set(owner.authHeader)
      .send({ enabled: true });
    assertEqualOrThrow(
      busyEnable.status,
      503,
      'enable fails with 503 when persisted MCP port is occupied instead of hopping ports',
    );
    assertEqualOrThrow(isAiMcpServerRunning(), false, 'listener does not hop to another port');

    // Simulate startup with ai_mcp_enabled='true' while persisted port is occupied.
    upsert.run('ai_mcp_enabled', 'true');
    let startupBindFailed = false;
    try {
      await syncAiMcpServerState();
    } catch {
      startupBindFailed = true;
    }
    assertOrThrow(startupBindFailed, 'syncAiMcpServerState throws when persisted port is busy');
    const busyStatus = await request(app).get('/api/ai/mcp/status').set(owner.authHeader);
    assertEqualOrThrow(busyStatus.status, 200, 'status returns 200 while reporting bindError');
    assertEqualOrThrow(busyStatus.body.enabled, true, 'status shows enabled=true');
    assertEqualOrThrow(
      busyStatus.body.endpointUrl,
      null,
      'status shows endpointUrl=null when unbound',
    );
    assertOrThrow(
      typeof busyStatus.body.bindError === 'string' &&
        busyStatus.body.bindError.includes(String(portBeforeDisable)),
      'status surfaces actionable bindError naming the occupied port',
    );
    upsert.run('ai_mcp_enabled', 'false');
    await syncAiMcpServerState();
  } finally {
    await new Promise<void>((resolve) => blocker.close(() => resolve()));
  }

  // Re-enabling after blocker frees the port binds the exact persisted port again.
  const reenableSamePort = await request(app)
    .put('/api/ai/mcp/config')
    .set(owner.authHeader)
    .send({ enabled: true });
  assertEqualOrThrow(
    reenableSamePort.status,
    200,
    're-enable succeeds once persisted port is free',
  );
  assertEqualOrThrow(
    getAiMcpServerAddress()?.port,
    portBeforeDisable,
    're-enable binds the exact persisted port deterministically',
  );
  assertEqualOrThrow(reenableSamePort.body.bindError, null, 'bindError clears on successful bind');
  await request(app).put('/api/ai/mcp/config').set(owner.authHeader).send({ enabled: false });

  // Concurrent enable + disable transitions stay serialized and keep DB and listener synchronized.
  const [concurrentEnable, concurrentDisable] = await Promise.all([
    request(app).put('/api/ai/mcp/config').set(owner.authHeader).send({ enabled: true }),
    request(app).put('/api/ai/mcp/config').set(owner.authHeader).send({ enabled: false }),
  ]);
  assertEqualOrThrow(concurrentEnable.status, 200, 'concurrent enable succeeds');
  assertEqualOrThrow(concurrentDisable.status, 200, 'concurrent disable succeeds');
  const statusAfterConcurrent = await request(app).get('/api/ai/mcp/status').set(owner.authHeader);
  assertEqualOrThrow(
    isAiMcpServerRunning(),
    statusAfterConcurrent.body.enabled,
    'listener state matches persisted enabled flag after concurrent enable/disable',
  );
  assertEqualOrThrow(
    Boolean(statusAfterConcurrent.body.endpointUrl),
    statusAfterConcurrent.body.enabled,
    'endpointUrl presence matches persisted enabled flag after concurrent enable/disable',
  );
  if (statusAfterConcurrent.body.enabled) {
    await request(app).put('/api/ai/mcp/config').set(owner.authHeader).send({ enabled: false });
  }

  // 12. Audit log verification: all lifecycle & tool events recorded with ZERO token leakage.
  const auditRows = db
    .prepare(
      "SELECT action, outcome, source, entity_id, details_json, search_text FROM audit_log WHERE action LIKE 'ai_mcp%'",
    )
    .all() as {
    action: string;
    outcome: string;
    source: string;
    entity_id: string;
    details_json: string | null;
    search_text: string | null;
  }[];
  const actions = new Set(auditRows.map((r) => r.action));
  assertOrThrow(actions.has('ai_mcp.enabled'), 'audit log records ai_mcp.enabled');
  assertOrThrow(actions.has('ai_mcp_token.created'), 'audit log records ai_mcp_token.created');
  assertOrThrow(actions.has('ai_mcp_token.revoked'), 'audit log records ai_mcp_token.revoked');
  assertOrThrow(actions.has('ai_mcp.disabled'), 'audit log records ai_mcp.disabled');
  assertOrThrow(actions.has('ai_mcp.tool_called'), 'audit log records ai_mcp.tool_called');

  const toolCalls = auditRows.filter((r) => r.action === 'ai_mcp.tool_called');
  assertOrThrow(
    toolCalls.some((r) => r.entity_id === 'reports_sales_summary' && r.outcome === 'success'),
    'audit logs successful MCP tool call',
  );
  assertOrThrow(
    toolCalls.some((r) => r.entity_id === 'catalog_inspect' && r.outcome === 'denied'),
    'audit logs RBAC-denied MCP tool call',
  );
  assertOrThrow(
    toolCalls.some((r) => r.outcome === 'rate_limited'),
    'audit logs rate-limited MCP call',
  );

  const enabledAuditRows = auditRows.filter((r) => r.action === 'ai_mcp.enabled');
  const initialMintValues = enabledAuditRows.map((r) =>
    r.details_json ? JSON.parse(r.details_json).initial_mint : undefined,
  );
  assertOrThrow(
    initialMintValues.includes(true) && initialMintValues.includes(false),
    'ai_mcp.enabled audit details record boolean initial_mint without redaction',
  );

  for (const row of auditRows) {
    const combined = `${row.details_json || ''} ${row.search_text || ''}`;
    assertOrThrow(!combined.includes(firstToken), 'audit_log never leaks first bearer token');
    assertOrThrow(!combined.includes(secondToken), 'audit_log never leaks second bearer token');
    assertOrThrow(!combined.includes(owner2Token), 'audit_log never leaks owner-2 bearer token');
    assertOrThrow(
      !combined.includes(reboundOwnerToken),
      'audit_log never leaks rebound owner bearer token',
    );
  }

  // 13. Restore credential invalidation and backup scrubbing clear only ai_mcp_* settings and stop listener.
  upsert.run('aiXmcpYkeep', 'preserve-me');
  await request(app).put('/api/ai/mcp/config').set(owner.authHeader).send({ enabled: true });
  assertEqualOrThrow(isAiMcpServerRunning(), true, 'listener active before restore invalidation');
  invalidateIntegrationCredentials(db);
  await syncAiMcpServerState();
  assertEqualOrThrow(
    isAiMcpServerRunning(),
    false,
    'syncAiMcpServerState stops listener after restore credential invalidation',
  );
  const afterInvalidateMcp = db
    .prepare("SELECT key FROM settings WHERE key LIKE 'ai\\_mcp\\_%' ESCAPE '\\'")
    .all() as { key: string }[];
  assertEqualOrThrow(
    afterInvalidateMcp.length,
    0,
    'invalidateIntegrationCredentials removes all ai_mcp_* keys',
  );
  assertEqualOrThrow(
    db.prepare('SELECT COUNT(*) FROM ai_mcp_tokens').pluck().get(),
    0,
    'a restore ends every MCP token',
  );
  const keptAfterInvalidate = db
    .prepare("SELECT value FROM settings WHERE key = 'aiXmcpYkeep'")
    .get() as { value: string } | undefined;
  assertEqualOrThrow(
    keptAfterInvalidate?.value,
    'preserve-me',
    'invalidateIntegrationCredentials escapes underscores and preserves non-MCP keys',
  );

  await request(app).put('/api/ai/mcp/config').set(owner.authHeader).send({ enabled: true });
  clearAiPrivateDataForBackup(db);
  await syncAiMcpServerState();
  const remainingMcpSettings = db
    .prepare("SELECT key FROM settings WHERE key LIKE 'ai\\_mcp\\_%' ESCAPE '\\'")
    .all() as { key: string }[];
  assertEqualOrThrow(remainingMcpSettings.length, 0, 'backup scrubbing removes all ai_mcp_* keys');
  assertEqualOrThrow(
    db.prepare('SELECT COUNT(*) FROM ai_mcp_tokens').pluck().get(),
    0,
    'backups carry no MCP token',
  );
  const keptAfterScrub = db
    .prepare("SELECT value FROM settings WHERE key = 'aiXmcpYkeep'")
    .get() as { value: string } | undefined;
  assertEqualOrThrow(
    keptAfterScrub?.value,
    'preserve-me',
    'backup scrubbing escapes underscores and preserves non-MCP keys',
  );

  // Pre-AI backup without AI tables or ai_mcp_* rows skips unnecessary VACUUM.
  const DatabaseCtor = require('better-sqlite3');
  const legacyDbPath = path.join(testDir, 'legacy-no-ai.db');
  const legacyDb = new DatabaseCtor(legacyDbPath);
  try {
    legacyDb.exec(
      "CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT, updated_at TEXT); INSERT INTO settings (key, value, updated_at) VALUES ('business_name', 'Cafe', '2026-01-01');",
    );
    const legacyExecOriginal = legacyDb.exec.bind(legacyDb);
    let vacuumCalled = false;
    legacyDb.exec = (sql: string) => {
      if (/\bVACUUM\b/i.test(sql)) vacuumCalled = true;
      return legacyExecOriginal(sql);
    };
    clearAiPrivateDataForBackup(legacyDb);
    assertEqualOrThrow(
      vacuumCalled,
      false,
      'clearAiPrivateDataForBackup skips VACUUM when zero AI tables and zero ai_mcp_* rows exist',
    );
    legacyDb.exec(
      "INSERT INTO settings (key, value, updated_at) VALUES ('ai_mcp_token_hash', 'salt:hash', '2026-01-01');",
    );
    clearAiPrivateDataForBackup(legacyDb);
    assertEqualOrThrow(
      vacuumCalled,
      true,
      'clearAiPrivateDataForBackup runs VACUUM when ai_mcp_* rows are scrubbed',
    );
  } finally {
    legacyDb.close();
  }

  await stopAiMcpServer();
  closeDatabase();
  console.log('✅ All AI Local MCP security, protocol, RBAC, and audit tests passed.');
}

main()
  .catch((err) => {
    console.error('❌ AI Local MCP test failed:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    try {
      await stopAiMcpServer();
    } catch {
      /* best effort */
    }
    try {
      fs.rmSync(testDir, { recursive: true, force: true });
    } catch {
      /* best effort */
    }
  });
