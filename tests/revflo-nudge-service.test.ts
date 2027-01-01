/**
 * RevFlo nudge backend: routes, permissions, activation, and stored answers against a database.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/revflo-nudge-service.test.ts
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-revflo-nudge-'));
let secureStorage = true;
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron') {
    return {
      app: { isPackaged: true, getPath: () => testDir, getVersion: () => '3.19.0' },
      safeStorage: { isEncryptionAvailable: () => secureStorage },
    };
  }
  return originalLoad.apply(this, arguments as any);
};
delete process.env.FLO_MATRIX_OFFLINE;

const {
  initTestDb,
  createApp,
  startServer,
  seedOwnerUser,
  seedManagerUser,
  api,
  assertOrThrow,
  assertEqualOrThrow,
} = require('./helpers/test-setup');
const { registerRoutes } = require('../main/routes/index');
const service = require('../main/services/revflo-nudge');
const activation = require('../main/services/connect/activation');
const { getSettingValue, upsertSettings } = require('../main/db');

const DAY = 24 * 60 * 60 * 1000;

function sqlTime(ms: number): string {
  return new Date(ms).toISOString().replace('T', ' ').replace(/\..*$/, '');
}

async function main() {
  console.log('RevFlo nudge service tests');
  const db = initTestDb();
  const owner = seedOwnerUser(db);
  const manager = seedManagerUser(db);
  const app = createApp({});
  registerRoutes(app);
  const { baseUrl, server } = await startServer(app);

  const read = (who: { authHeader: Record<string, string> }) =>
    api(baseUrl, '/api/revflo-nudge/eligibility', { headers: who.authHeader });
  const send = (who: { authHeader: Record<string, string> }, event: string) =>
    api(baseUrl, '/api/revflo-nudge/events', {
      method: 'POST',
      headers: who.authHeader,
      body: { event },
    });

  assertEqualOrThrow(
    (await api(baseUrl, '/api/revflo-nudge/eligibility')).status,
    401,
    'anonymous callers are refused',
  );
  const jwt = require('jsonwebtoken');
  const { getJWTSecret } = require('../main/routes/auth');
  db.prepare(
    `INSERT INTO users (id, name, email, password, role, is_active, created_at, updated_at)
     VALUES ('server-revflo', 'Server', 'server@test.local', 'x', 'server', 1, datetime('now'), datetime('now'))`,
  ).run();
  const staff = {
    authHeader: {
      Authorization: `Bearer ${jwt.sign(
        { userId: 'server-revflo', email: 'server@test.local', role: 'server' },
        getJWTSecret(),
        { expiresIn: '1h' },
      )}`,
    },
  };
  assertEqualOrThrow((await read(staff)).status, 403, 'staff cannot read eligibility');
  assertEqualOrThrow((await send(staff, 'declined')).status, 403, 'staff cannot answer');

  console.log('1. A young store is not asked, and cannot be forced to be');
  upsertSettings({ onboarding_completed: 'true' });
  let res = await read(owner);
  assertEqualOrThrow(res.status, 200, 'the owner can read eligibility');
  assertEqualOrThrow(res.data.show, false, 'no card yet');
  assertEqualOrThrow(res.data.buttonVisible, true, 'the button does not wait for thresholds');
  assertEqualOrThrow(res.data.activated, false, 'nothing paired');
  assertEqualOrThrow((await send(owner, 'shown')).status, 409, '"shown" is refused');
  assertEqualOrThrow(service.readRevfloNudgeState().asks, 0, 'no ask recorded');
  assertEqualOrThrow((await send(owner, 'maybe')).status, 400, 'unknown events are rejected');

  console.log('2. An established store is asked');
  db.prepare('UPDATE users SET created_at = ?').run(sqlTime(Date.now() - 10 * DAY));
  const at = sqlTime(Date.now() - DAY);
  for (let i = 0; i < 20; i += 1) {
    db.prepare(
      `INSERT INTO orders (id, order_number, type, status, subtotal, total, created_at, updated_at, completed_at)
       VALUES (?, ?, 'takeaway', 'completed', 10, 10, ?, ?, ?)`,
    ).run(9000 + i, `RF-${i}`, at, at, at);
  }
  assertEqualOrThrow((await read(owner)).data.show, true, 'thresholds met');

  console.log('3. While RevFlo is off only the owner can finish');
  assertEqualOrThrow((await read(manager)).status, 403, 'managers cannot pair by default');
  db.prepare(
    `INSERT INTO role_permission_overrides (role, permission_id, effect, updated_by, created_at, updated_at)
     VALUES ('manager', 'mobile-access.manage', 'allow', ?, datetime('now'), datetime('now'))`,
  ).run(owner.userId);
  res = await read(manager);
  assertEqualOrThrow(res.status, 200, 'a manager may pair phones');
  assertEqualOrThrow(res.data.show, false, 'but cannot turn RevFlo on');
  assertEqualOrThrow(res.data.buttonVisible, false, 'so no button either');
  assertEqualOrThrow((await send(manager, 'shown')).status, 409, 'and no ask');
  for (const answer of ['accepted', 'snoozed', 'declined']) {
    assertEqualOrThrow((await send(manager, answer)).status, 409, `${answer} does not count`);
  }
  assertEqualOrThrow((await read(owner)).data.show, true, "the owner's card is untouched");
  upsertSettings({ connect_enabled: '1' });
  res = await read(manager);
  assertEqualOrThrow(res.data.show, true, 'once on, a manager can pair');
  assertEqualOrThrow(res.data.activated, false, 'enabled without a phone is not activated');

  console.log('4. Nothing is asked when RevFlo cannot run');
  secureStorage = false;
  res = await read(owner);
  assertEqualOrThrow(res.data.buttonVisible, false, 'no secure storage, no button');
  assertEqualOrThrow(res.data.show, false, 'and no card');
  secureStorage = true;

  console.log('5. Answers');
  assertEqualOrThrow((await send(owner, 'shown')).status, 200, 'the ask is recorded');
  assertEqualOrThrow((await send(owner, 'shown')).status, 409, 'cooldown');
  assertEqualOrThrow(service.readRevfloNudgeState().asks, 1, 'counted once');
  await send(owner, 'accepted');
  assertOrThrow(
    service.readRevfloNudgeState().snoozedUntil - Date.now() > 13 * DAY,
    'accepting only snoozes',
  );
  await send(owner, 'declined');
  res = await read(owner);
  assertEqualOrThrow(res.data.show, false, 'declined stops the card');
  assertEqualOrThrow(res.data.buttonVisible, true, 'the button stays');

  console.log('6. A pairing in the audit log activates an existing store for good');
  assertEqualOrThrow(activation.isRevfloActivated(), false, 'no pairing yet');
  upsertSettings({ connect_device_names: '{"d1":"Owner phone"}' });
  assertEqualOrThrow(activation.isRevfloActivated(), true, 'a named phone is proof of pairing');
  upsertSettings({ connect_device_names: '', [activation.REVFLO_ACTIVATED_SETTING]: '' });
  assertEqualOrThrow(activation.isRevfloActivated(), false, 'back to unpaired');
  db.prepare(
    `INSERT INTO audit_log (occurred_at, actor_type, category, action, entity_type, severity, outcome, source)
     VALUES (datetime('now'), 'staff', 'security', 'connect.device_paired', 'device', 'critical', 'success', 'app')`,
  ).run();
  res = await read(owner);
  assertEqualOrThrow(res.data.activated, true, 'the audit row counts');
  assertEqualOrThrow(res.data.buttonVisible, false, 'button gone');
  assertEqualOrThrow(res.data.show, false, 'card gone');
  assertEqualOrThrow(
    getSettingValue(activation.REVFLO_ACTIVATED_SETTING),
    '1',
    'remembered, so pruning the audit log cannot bring the nudge back',
  );

  server.close();
  console.log('revflo-nudge-service: all checks passed');
  process.exit(0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
