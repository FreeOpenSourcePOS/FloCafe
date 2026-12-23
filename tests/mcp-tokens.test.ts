/** Named MCP tokens: limits, live scope, expiry, revocation, and the move from settings (v170). */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const assert = require('node:assert/strict');

const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-mcp-tokens-'));
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron') {
    return { app: { isPackaged: true, getPath: () => testDir, getVersion: () => 'test' } };
  }
  return originalLoad.apply(this, arguments as any);
};
process.env.NODE_ENV = 'test';

const {
  initDatabase,
  getDatabase,
  getCurrentSchemaVersion,
  MIGRATIONS,
  closeDatabase,
} = require('../main/db');
const crypto = require('node:crypto');

const LEGACY_ID = 'abcdef012345';
const LEGACY_TOKEN = `flo_mcp_${LEGACY_ID}_${'5e'.repeat(32)}`;

function migrateTo(version: number, all: any[]) {
  MIGRATIONS.length = 0;
  MIGRATIONS.push(...all.filter((m) => m.version <= version));
}

function status(run: () => unknown): number {
  try {
    run();
  } catch (error: any) {
    return error.statusCode ?? -1;
  }
  return 200;
}

function main() {
  const all = MIGRATIONS.slice();
  migrateTo(169, all);
  initDatabase();
  const db = getDatabase();
  assert.equal(getCurrentSchemaVersion(), 169);
  const user = db.prepare(
    `INSERT INTO users (id, name, email, password, role, is_active, created_at, updated_at)
     VALUES (?, ?, ?, 'x', ?, 1, datetime('now'), datetime('now'))`,
  );
  user.run('o1', 'Owner', 'o@x.local', 'owner');
  user.run('o2', 'Second', 's@x.local', 'owner');
  const put = db.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, datetime('now'))
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  );
  const salt = '0a'.repeat(16);
  const hash = crypto.createHash('sha256').update(`${salt}:${LEGACY_TOKEN}`).digest('hex');
  put.run('ai_mcp_enabled', 'true');
  put.run('ai_mcp_tenant_id', 'store_1');
  put.run('ai_mcp_port', '3004');
  put.run('ai_mcp_token_id', LEGACY_ID);
  put.run('ai_mcp_token_hash', `${salt}:${hash}`);
  put.run('ai_mcp_token_created_at', '2026-01-02 03:04:05');
  put.run('ai_mcp_bound_user_id', 'o1');
  put.run('ai_mcp_bound_role', 'owner');
  put.run('ai_mcp_allowed_permissions', '["ai.use","reports.view"]');

  migrateTo(Infinity, all);
  for (const migration of all) {
    if (migration.version <= getCurrentSchemaVersion()) continue;
    db.transaction(() => {
      migration.up();
      db.pragma(`user_version = ${migration.version}`);
    })();
  }

  const tokens = require('../main/services/mcp/tokens');
  const { hasPermission } = require('../main/services/authorization');
  const { withPermissionCeiling } = require('../main/services/permission-ceiling');
  const auth = (token: string) => tokens.authenticateAiMcpBearerToken(`Bearer ${token}`);

  // The token in use before the upgrade keeps working and gains nothing.
  const moved = auth(LEGACY_TOKEN);
  assert.equal(moved.ok, true);
  assert.equal(moved.auth.access, 'lookups');
  assert.deepEqual([...moved.auth.allowedPermissions].sort(), ['ai.use', 'reports.view']);
  const left = db.prepare("SELECT key FROM settings WHERE key LIKE 'ai_mcp_%' ORDER BY key").all();
  assert.deepEqual(
    left.map((row: { key: string }) => row.key),
    ['ai_mcp_enabled', 'ai_mcp_port', 'ai_mcp_tenant_id'],
  );

  const made = tokens.createMcpToken('o1', {
    label: '  Claude   Code ',
    access: 'write',
    permissions: ['catalog.manage', 'orders.read'],
  });
  assert.equal(made.summary.label, 'Claude Code');
  const days = (Date.parse(`${made.summary.expires_at.replace(' ', 'T')}Z`) - Date.now()) / 864e5;
  assert.ok(days > 89 && days <= 90, 'a new token lasts 90 days unless told otherwise');
  assert.equal(auth(made.token).ok, true);
  assert.equal(auth(LEGACY_TOKEN).ok, true, 'tokens work side by side');
  assert.equal(auth(made.token.slice(0, -1) + (made.token.endsWith('0') ? '1' : '0')).ok, false);

  const base = { label: 'x', access: 'read', permissions: ['orders.read'] };
  const create = (over: object, actor = 'o1') =>
    status(() => tokens.createMcpToken(actor, { ...base, ...over }));
  assert.equal(create({ label: ' ' }), 400);
  assert.equal(create({ access: 'admin' }), 400);
  assert.equal(create({ permissions: [] }), 400);
  assert.equal(create({ permissions: ['nope'] }), 400);
  assert.equal(create({ expires_in_days: 0 }), 400);
  assert.equal(create({ expires_in_days: 366 }), 400);
  assert.equal(
    create({ access: 'lookups', permissions: ['catalog.manage', 'staff.privileged.manage'] }),
    400,
    'a lookups token cannot hold permissions no lookup uses',
  );

  // A person cannot hand out, or widen a token with, a permission they do not hold.
  const deny = db.prepare(
    `INSERT INTO user_permission_overrides (user_id, permission_id, effect, updated_by, updated_at)
     VALUES (?, ?, 'deny', 'o1', datetime('now'))`,
  );
  deny.run('o2', 'refunds.view');
  assert.equal(create({ permissions: ['refunds.view'] }, 'o2'), 403);
  assert.equal(
    status(() => tokens.updateMcpToken('o2', made.summary.id, { access: 'read' })),
    403,
    'only its creator changes a token',
  );

  // Losing a permission narrows the token at once.
  deny.run('o1', 'orders.read');
  assert.equal(auth(made.token).auth.allowedPermissions.has('orders.read'), false);
  db.prepare("DELETE FROM user_permission_overrides WHERE user_id = 'o1'").run();

  // The ceiling applies to its own person only, and only while it runs.
  withPermissionCeiling('o1', new Set(['orders.read']), () => {
    assert.equal(hasPermission('o1', 'orders.read'), true);
    assert.equal(hasPermission('o1', 'catalog.manage'), false);
    assert.equal(hasPermission('o1', 'authorization.manage'), false);
    assert.equal(hasPermission('o2', 'catalog.manage'), true);
  });
  assert.equal(hasPermission('o1', 'catalog.manage'), true);

  const narrowed = tokens.updateMcpToken('o1', made.summary.id, {
    access: 'read',
    permissions: ['orders.read'],
    expires_in_days: null,
  });
  assert.equal(narrowed.expires_at, null);
  assert.equal(auth(made.token).auth.access, 'read');

  db.prepare('UPDATE ai_mcp_tokens SET expires_at = ? WHERE id = ?').run(
    '2020-01-01 00:00:00',
    made.summary.id,
  );
  assert.equal(auth(made.token).reasonCode, 'expired_token');
  assert.equal(tokens.resolveMcpToken(made.summary.id), null);

  tokens.revokeMcpToken('o1', LEGACY_ID);
  assert.equal(auth(LEGACY_TOKEN).ok, false, 'a revoked token stops at once');
  assert.equal(
    status(() => tokens.revokeMcpToken('o1', LEGACY_ID)),
    404,
  );

  for (let i = tokens.getAiMcpStatus().tokens.length; i < 20; i += 1) {
    assert.equal(create({ label: `t${i}` }), 200);
  }
  assert.equal(create({}), 409, 'the number of tokens is limited');
  db.prepare("UPDATE users SET is_active = 0 WHERE id = 'o1'").run();
  assert.equal(
    tokens.getAiMcpStatus().tokens.some((t: { active: boolean }) => t.active),
    false,
    'deactivating the person ends their tokens',
  );
  const audited = JSON.stringify(db.prepare('SELECT * FROM audit_log').all());
  assert.ok(audited.includes('ai_mcp_token.created') && !audited.includes(made.token));

  closeDatabase();
  console.log('MCP token tests passed');
}

try {
  main();
} finally {
  fs.rmSync(testDir, { recursive: true, force: true });
}
