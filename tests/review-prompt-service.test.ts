/**
 * Review prompt backend: routes, permissions, stored state, launch counting, and active-day
 * counting across store-timezone boundaries.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/review-prompt-service.test.ts
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-review-prompt-'));
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron') {
    return {
      app: {
        isPackaged: true,
        getPath: () => testDir,
        getVersion: () => '3.19.0',
      },
    };
  }
  return originalLoad.apply(this, arguments as any);
};

const {
  initTestDb,
  createApp,
  startServer,
  seedOwnerUser,
  api,
  assertOrThrow,
  assertEqualOrThrow,
} = require('./helpers/test-setup');
const { registerRoutes } = require('../main/routes/index');
const service = require('../main/services/review-prompt');
const { getSettingValue, upsertSettings } = require('../main/db');

const DAY = 24 * 60 * 60 * 1000;

function sqlTime(ms: number): string {
  return new Date(ms).toISOString().replace('T', ' ').replace(/\..*$/, '');
}

function insertCompletedOrder(db: any, id: number, completedAtMs: number) {
  const at = sqlTime(completedAtMs);
  db.prepare(
    `INSERT INTO orders (id, order_number, type, status, subtotal, total, created_at, updated_at, completed_at)
     VALUES (?, ?, 'takeaway', 'completed', 10, 10, ?, ?, ?)`,
  ).run(id, `R-${id}`, at, at, at);
}

function insertClosure(db: any, zNumber: number, atMs: number, userId: string) {
  db.prepare(
    `INSERT INTO cash_closures (business_date, period_start, period_end, expected_cash_cents,
       counted_cash_cents, variance_cents, gross_collected_cents, refunded_cents, net_collected_cents,
       bill_count, refund_count, z_number, closed_by, created_at)
     VALUES ('2026-11-01', ?, ?, 0, 0, 0, 0, 0, 0, 0, 0, ?, ?, ?)`,
  ).run(sqlTime(atMs - DAY), sqlTime(atMs), zNumber, userId, sqlTime(atMs));
}

async function main() {
  console.log('Review prompt service tests');
  console.log('='.repeat(56));

  const db = initTestDb();
  const owner = seedOwnerUser(db);
  const app = createApp({});
  registerRoutes(app);
  const { baseUrl, server } = await startServer(app);

  console.log('\n1. Corrupt state falls back to defaults');
  for (const raw of ['{not json', 'null', '[1,2]', '{"asks":"x"}']) {
    upsertSettings({ [service.REVIEW_STATE_SETTING]: raw });
    const state = service.readReviewPromptState();
    assertEqualOrThrow(state.asks, 0, `state ${raw} reads as defaults`);
    assertEqualOrThrow(state.declined, false, 'and never throws');
  }
  upsertSettings({ [service.REVIEW_STATE_SETTING]: '' });

  console.log('\n2. Launch counting');
  service.recordReviewLaunch('3.19.0', Date.now());
  assertEqualOrThrow(
    getSettingValue(service.REVIEW_LAUNCH_COUNT_SETTING),
    null,
    'a launch before setup completes is not counted',
  );
  upsertSettings({ onboarding_completed: 'true' });
  service.recordReviewLaunch('3.19.0', Date.parse('2026-12-01T00:00:00Z'));
  service.recordReviewLaunch('3.19.0', Date.parse('2026-12-01T00:00:00Z'));
  assertEqualOrThrow(
    getSettingValue(service.REVIEW_LAUNCH_COUNT_SETTING),
    '1',
    'one launch per process, however often it is called',
  );
  assertEqualOrThrow(
    getSettingValue(service.REVIEW_LAST_SEEN_VERSION_SETTING),
    '3.19.0',
    'the running version is remembered',
  );
  assertEqualOrThrow(
    getSettingValue(service.REVIEW_VERSION_CHANGED_AT_SETTING),
    null,
    'the first version stamp is not an update',
  );

  console.log('\n3. Active days follow the store timezone (Asia/Kolkata, UTC+5:30)');
  const nov1 = Date.parse('2026-11-01T00:00:00Z');
  // 22:30 and 23:59 local on Nov 1, then 00:01 local on Nov 2. One UTC date, two business days.
  insertCompletedOrder(db, 7001, nov1 + 17 * 60 * 60 * 1000);
  insertCompletedOrder(db, 7002, nov1 + 18 * 60 * 60 * 1000 + 29 * 60 * 1000);
  insertCompletedOrder(db, 7003, nov1 + 18 * 60 * 60 * 1000 + 31 * 60 * 1000);
  assertEqualOrThrow(
    service.countActiveBusinessDays(),
    2,
    'orders either side of local midnight are two days, not one UTC day',
  );
  db.prepare(
    `INSERT INTO orders (id, order_number, type, status, subtotal, total, created_at, updated_at, completed_at)
     VALUES (7004, 'R-7004', 'takeaway', 'cancelled', 10, 10, ?, ?, ?)`,
  ).run(sqlTime(nov1 + 5 * DAY), sqlTime(nov1 + 5 * DAY), sqlTime(nov1 + 5 * DAY));
  assertEqualOrThrow(service.countActiveBusinessDays(), 2, 'cancelled orders do not count');

  console.log('\n4. Permissions on the routes');
  const jwt = require('jsonwebtoken');
  const { getJWTSecret } = require('../main/routes/auth');
  db.prepare(
    `INSERT INTO users (id, name, email, password, role, is_active, created_at, updated_at)
     VALUES ('cashier-review', 'Cashier', 'cashier@test.local', 'x', 'server', 1, datetime('now'), datetime('now'))`,
  ).run();
  const staff = {
    Authorization: `Bearer ${jwt.sign(
      { userId: 'cashier-review', email: 'cashier@test.local', role: 'server' },
      getJWTSecret(),
      { expiresIn: '1h' },
    )}`,
  };
  assertEqualOrThrow(
    (await api(baseUrl, '/api/review-prompt/eligibility', { headers: staff })).status,
    403,
    'staff cannot read eligibility',
  );
  assertEqualOrThrow(
    (await api(baseUrl, '/api/review-prompt/eligibility')).status,
    401,
    'anonymous callers are refused',
  );
  for (const event of ['shown', 'accepted', 'snoozed', 'declined']) {
    const res = await api(baseUrl, '/api/review-prompt/events', {
      method: 'POST',
      headers: staff,
      body: { event },
    });
    assertEqualOrThrow(res.status, 403, `staff cannot record ${event}`);
  }
  assertEqualOrThrow(service.readReviewPromptState().asks, 0, 'refused calls changed nothing');

  console.log('\n5. Eligibility is conservative by default');
  const first = await api(baseUrl, '/api/review-prompt/eligibility', {
    headers: owner.authHeader,
  });
  assertEqualOrThrow(first.status, 200, 'the owner can read eligibility');
  assertEqualOrThrow(first.data.decision.show, false, 'a young install is not asked');
  assertEqualOrThrow(typeof first.data.decision.reason, 'string', 'the refusal carries a code');
  assertOrThrow(['mas', 'msstore', 'github'].includes(first.data.destination), 'destination id');
  assertEqualOrThrow(first.data.orders, 3, 'the card reads real local order counts');

  console.log('\n6. A client cannot force an ask');
  const forced = await api(baseUrl, '/api/review-prompt/events', {
    method: 'POST',
    headers: owner.authHeader,
    body: { event: 'shown' },
  });
  assertEqualOrThrow(forced.status, 409, '"shown" is refused while the rules say no');
  assertEqualOrThrow(service.readReviewPromptState().asks, 0, 'no ask was recorded');
  const bad = await api(baseUrl, '/api/review-prompt/events', {
    method: 'POST',
    headers: owner.authHeader,
    body: { event: 'maybe' },
  });
  assertEqualOrThrow(bad.status, 400, 'an unknown event is rejected');

  console.log('\n7. Owner answers are stored and are terminal');
  const snooze = await api(baseUrl, '/api/review-prompt/events', {
    method: 'POST',
    headers: owner.authHeader,
    body: { event: 'snoozed' },
  });
  assertEqualOrThrow(snooze.status, 200, 'snooze is recorded');
  const snoozeUntil = service.readReviewPromptState().snoozedUntil;
  assertOrThrow(
    snoozeUntil !== null && snoozeUntil - Date.now() > 29 * DAY,
    'snooze lasts about a month',
  );
  await api(baseUrl, '/api/review-prompt/events', {
    method: 'POST',
    headers: owner.authHeader,
    body: { event: 'declined' },
  });
  assertEqualOrThrow(service.readReviewPromptState().declined, true, '"Don\'t ask again" sticks');
  await api(baseUrl, '/api/review-prompt/events', {
    method: 'POST',
    headers: owner.authHeader,
    body: { event: 'accepted' },
  });
  assertEqualOrThrow(service.readReviewPromptState().completed, true, 'accepted is stored');

  console.log('\n8. Closed shifts and the signals behind the day-close moment');
  const closedAt = Date.now() - 10 * 60 * 1000;
  insertClosure(db, 1, closedAt, owner.userId);
  const signals = service.gatherReviewSignals();
  assertEqualOrThrow(signals.closedShifts, 1, 'a closure counts as a closed shift');
  assertOrThrow(
    signals.lastShiftClosedAtMs !== null && Math.abs(signals.lastShiftClosedAtMs - closedAt) < 2000,
    'the authoritative close timestamp is read from the backend',
  );

  console.log('\n9. An eligible Microsoft Store install is asked exactly once');
  const realPlatform = process.platform;
  const realExecPath = process.execPath;
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
  Object.defineProperty(process, 'execPath', {
    value: 'C:\\Program Files\\WindowsApps\\Flo\\Flo.exe',
    configurable: true,
  });
  try {
    upsertSettings({
      [service.REVIEW_STATE_SETTING]: '',
      [service.REVIEW_LAUNCH_COUNT_SETTING]: '6',
    });
    db.prepare('UPDATE users SET created_at = ? WHERE id = ?').run(
      sqlTime(Date.now() - 60 * DAY),
      owner.userId,
    );
    for (let i = 0; i < 120; i += 1) {
      insertCompletedOrder(db, 8000 + i, nov1 + (10 + (i % 6)) * DAY + i * 60_000);
    }
    const eligible = await api(baseUrl, '/api/review-prompt/eligibility', {
      headers: owner.authHeader,
    });
    assertEqualOrThrow(
      eligible.data.channel,
      'msstore',
      'the channel is detected from the install',
    );
    assertEqualOrThrow(eligible.data.decision.show, true, 'thresholds met after a day close');
    assertEqualOrThrow(
      eligible.data.decision.variant,
      'dayClose',
      'first ask uses the day-close copy',
    );
    const shownOnce = await api(baseUrl, '/api/review-prompt/events', {
      method: 'POST',
      headers: owner.authHeader,
      body: { event: 'shown' },
    });
    assertEqualOrThrow(shownOnce.status, 200, 'the ask is recorded');
    assertEqualOrThrow(service.readReviewPromptState().asks, 1, 'one ask counted');
    const shownTwice = await api(baseUrl, '/api/review-prompt/events', {
      method: 'POST',
      headers: owner.authHeader,
      body: { event: 'shown' },
    });
    assertEqualOrThrow(shownTwice.status, 409, 'a second ask inside the cooldown is refused');
    assertEqualOrThrow(service.readReviewPromptState().asks, 1, 'and not counted');
  } finally {
    Object.defineProperty(process, 'platform', { value: realPlatform, configurable: true });
    Object.defineProperty(process, 'execPath', { value: realExecPath, configurable: true });
  }

  server.close();
  console.log('\nreview-prompt-service: all checks passed');
  process.exit(0);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
