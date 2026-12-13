/**
 * The 30-day question for a store that turned product analytics off: when it is due, when it is
 * not, that the answer restarts the clock, and the one event a re-ask sends when it ends in an on
 * level. The never-answered default stays as it is.
 *
 * Usage: npm run test:telemetry
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const Module = require('module');
const originalLoad = Module._load;
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-product-analytics-reask-'));
process.env.FLO_E2E_DB_PATH = path.join(testDir, 'flo.db');

interface CapturedEvent {
  event?: string;
  properties?: Record<string, unknown>;
}

const clients: Array<{ events: CapturedEvent[] }> = [];

Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron') {
    return { app: { isPackaged: false, getPath: () => testDir, getVersion: () => 'test' } };
  }
  if (request === 'posthog-node') {
    return {
      PostHog: class {
        events: CapturedEvent[] = [];
        constructor() {
          clients.push(this);
        }
        capture(payload: CapturedEvent) {
          this.events.push(payload);
        }
        captureException() {}
        alias() {}
        async shutdown() {}
      },
    };
  }
  return originalLoad.apply(this, arguments as any);
};

Object.defineProperty(process, 'type', { value: 'browser', configurable: true });

const express = require('express');
const request = require('supertest');
const jwt = require('jsonwebtoken');
const { initDatabase, getDatabase, getSettingValue, closeDatabase, now } = require('../main/db');
const { getJWTSecret } = require('../main/routes/auth');
const { settingsRoutes } = require('../main/routes/settings');
const {
  productAnalyticsReaskDue,
  productAnalyticsAnswerAt,
  ANSWERED_AT_SETTING,
} = require('../main/services/product-analytics-reask');
const {
  productAnalyticsChoicePending,
  readProductAnalyticsLevel,
} = require('../main/services/posthog-identity');
const { readProductAnalyticsChoice } = require('../main/services/product-analytics-choice');
const { capturePostHogUsage } = require('../main/services/posthog');

const DAY_MS = 24 * 60 * 60_000;
const OWNER_ID = 'owner-reask';

function setSetting(key: string, value: string | null): void {
  const db = getDatabase();
  if (value === null) {
    db.prepare('DELETE FROM settings WHERE key = ?').run(key);
    return;
  }
  db.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  ).run(key, value, now());
}

/** A SQLite timestamp `days` days behind now, in the form the app writes. */
function daysAgo(days: number): string {
  return new Date(Date.now() - days * DAY_MS).toISOString().replace('T', ' ').slice(0, 19);
}

function setOwnerCreatedAt(value: string): void {
  const db = getDatabase();
  db.prepare('DELETE FROM users').run();
  db.prepare(
    `INSERT INTO users (id, name, email, password, role, is_active, created_at, updated_at)
     VALUES (?, 'Owner', 'owner@reask.test', 'x', 'owner', 1, ?, ?)`,
  ).run(OWNER_ID, value, value);
}

/** A store that chose off: telemetry off, onboarding done, level stored as off. */
function offStore(): void {
  setSetting('telemetry_enabled', 'false');
  setSetting('anonymous_data_consent', 'false');
  setSetting('onboarding_completed', 'true');
  setSetting('product_analytics_level', 'off');
}

function clearEvents(): void {
  for (const client of clients) client.events.length = 0;
}

function optInEvents(): CapturedEvent[] {
  return clients.flatMap((c) => c.events).filter((e) => e.event === 'product_analytics_opted_in');
}

function settingsApp() {
  const app = express();
  app.use(express.json());
  app.use((req: any, res: any, next: any) => {
    const header = req.headers.authorization;
    if (!header?.startsWith('Bearer ')) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    req.user = jwt.verify(header.slice(7), getJWTSecret());
    next();
  });
  app.use('/api/settings', settingsRoutes);
  return app;
}

function token(): string {
  return jwt.sign({ userId: OWNER_ID, email: 'owner@reask.test', role: 'owner' }, getJWTSecret(), {
    expiresIn: '1h',
  });
}

function assertOrThrow(condition: unknown, message: string): void {
  if (!condition) throw new Error(message);
}

function assertEqualOrThrow(actual: unknown, expected: unknown, message: string): void {
  if (actual !== expected) {
    throw new Error(
      `${message} — expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
    );
  }
}

async function main() {
  process.env.NODE_ENV = 'development';
  process.env.FLO_POSTHOG_DEV = '1';
  process.env.FLO_POSTHOG_DEV_TOKEN = 'phc_reask_test';
  delete process.env.CI;
  delete process.env.FLO_MATRIX_OFFLINE;
  delete process.env.FLO_OFFLINE_MATRIX;

  initDatabase();
  console.log('Testing the 30-day product analytics question...');
  try {
    const app = settingsApp();
    const auth = { Authorization: `Bearer ${token()}` };

    // 29 days is too early, 30 days is due.
    offStore();
    setOwnerCreatedAt(daysAgo(400));
    setSetting(ANSWERED_AT_SETTING, daysAgo(29));
    assertEqualOrThrow(productAnalyticsReaskDue(), false, 'an answer 29 days ago is not due');
    // The boundary: one millisecond short of 30 days is not due, exactly 30 days is.
    const fixedNow = Date.parse('2026-06-30T12:00:00Z');
    const exactlyThirtyDays = new Date(fixedNow - 30 * DAY_MS)
      .toISOString()
      .replace('T', ' ')
      .slice(0, 19);
    setSetting(ANSWERED_AT_SETTING, exactlyThirtyDays);
    assertEqualOrThrow(
      productAnalyticsReaskDue(fixedNow - 1),
      false,
      'a millisecond short of 30 days is not due',
    );
    assertEqualOrThrow(productAnalyticsReaskDue(fixedNow), true, 'exactly 30 days is due');

    // A store that was already off with no date is due once, and its answer restarts the clock.
    setSetting(ANSWERED_AT_SETTING, null);
    setOwnerCreatedAt(daysAgo(400));
    assertEqualOrThrow(productAnalyticsReaskDue(), true, 'an old install with no date is due');
    const answered = await request(app)
      .put('/api/settings/product-analytics')
      .set(auth)
      .send({ level: 'off' });
    assertEqualOrThrow(answered.status, 200, 'the answer is saved');
    assertOrThrow(
      getSettingValue(ANSWERED_AT_SETTING),
      'the PUT writes the date the owner answered',
    );
    assertEqualOrThrow(productAnalyticsReaskDue(), false, 'an answer restarts the 30 days');

    // A new install that chose off at setup is not due: its clock starts when setup ran.
    setSetting(ANSWERED_AT_SETTING, null);
    setOwnerCreatedAt(now());
    assertEqualOrThrow(
      productAnalyticsReaskDue(),
      false,
      'a store that chose off at setup is not asked again right away',
    );

    // A store that turned telemetry off before the level setting existed is still asked.
    setSetting('product_analytics_level', null);
    setSetting('telemetry_enabled', 'false');
    setSetting('cloud_services_disabled_by_user', 'false');
    setOwnerCreatedAt(daysAgo(31));
    assertEqualOrThrow(productAnalyticsReaskDue(), true, 'an old off install with no level is due');

    // A store that stopped all cloud services is not asked: that was not a sharing answer.
    setSetting('cloud_services_disabled_by_user', 'true');
    assertEqualOrThrow(
      productAnalyticsReaskDue(),
      false,
      'a store that stopped cloud services is not asked again',
    );
    setSetting('cloud_services_disabled_by_user', 'false');
    offStore();

    // The GET reports the due question, and the dialog knows it is a re-ask.
    setSetting(ANSWERED_AT_SETTING, daysAgo(31));
    const choice = await request(app).get('/api/settings/product-analytics').set(auth);
    assertEqualOrThrow(choice.status, 200, 'the choice is read');
    assertEqualOrThrow(choice.body.choice_pending, true, 'the re-ask is pending');
    assertEqualOrThrow(choice.body.reask, true, 'the dialog is told it is a re-ask');
    assertEqualOrThrow(
      choice.body.asked_before,
      true,
      'a stored level means this install has seen the question',
    );

    // An install with no level and no date has never seen the question, so no "asked before" line.
    setSetting('product_analytics_level', null);
    setSetting(ANSWERED_AT_SETTING, null);
    setOwnerCreatedAt(daysAgo(40));
    const neverAsked = await request(app).get('/api/settings/product-analytics').set(auth);
    assertEqualOrThrow(neverAsked.body.reask, true, 'an old off install is due');
    assertEqualOrThrow(
      neverAsked.body.asked_before,
      false,
      'an install that was never asked shows no asked-before line',
    );
    offStore();
    setSetting(ANSWERED_AT_SETTING, daysAgo(31));

    // One event when an off store turns sharing on, and none for off or a change elsewhere.
    // While off, a capture fills the consent cache with `off`; the answer has to read it again.
    clearEvents();
    capturePostHogUsage('feature_used', { feature: 'pos' });
    assertEqualOrThrow(
      clients.flatMap((c) => c.events).length,
      0,
      'nothing leaves while usage data is off',
    );
    const optedIn = await request(app)
      .put('/api/settings/product-analytics')
      .set(auth)
      .send({ level: 'full' });
    assertEqualOrThrow(optedIn.status, 200, 'the opt-in is saved');
    const events = optInEvents();
    assertEqualOrThrow(events.length, 1, 'an off store that turns sharing on sends one event');
    assertEqualOrThrow(events[0].properties?.from, 'off', 'it says the store was off');
    assertEqualOrThrow(
      events[0].properties?.via,
      'settings',
      'an answer from Settings says it came from Settings',
    );

    // The same answer from the dialog says which question asked.
    offStore();
    setSetting(ANSWERED_AT_SETTING, daysAgo(31));
    clearEvents();
    await request(app)
      .put('/api/settings/product-analytics')
      .set(auth)
      .send({ level: 'anonymous', via: 'reask' });
    const fromDialog = optInEvents();
    assertEqualOrThrow(fromDialog.length, 1, 'a dialog answer sends one event');
    assertEqualOrThrow(fromDialog[0].properties?.via, 'reask', 'the dialog answer says reask');

    clearEvents();
    await request(app)
      .put('/api/settings/product-analytics')
      .set(auth)
      .send({ level: 'anonymous' });
    assertEqualOrThrow(optInEvents().length, 0, 'a change that is not a re-ask sends nothing');
    offStore();
    setSetting(ANSWERED_AT_SETTING, daysAgo(31));
    clearEvents();
    await request(app).put('/api/settings/product-analytics').set(auth).send({ level: 'off' });
    assertEqualOrThrow(optInEvents().length, 0, 'answering off again sends nothing');

    // The default for a store that never answered is untouched.
    setSetting('telemetry_enabled', 'true');
    setSetting('onboarding_completed', 'true');
    setSetting('product_analytics_level', null);
    setSetting(ANSWERED_AT_SETTING, null);
    assertEqualOrThrow(
      readProductAnalyticsLevel(),
      'anonymous',
      'a store that never answered still shares anonymously',
    );
    assertEqualOrThrow(
      productAnalyticsChoicePending(),
      true,
      'the first-time question is still asked',
    );
    assertOrThrow(productAnalyticsAnswerAt(), 'the answer date falls back to the install start');
    assertEqualOrThrow(
      readProductAnalyticsChoice().reask,
      false,
      'a never-answered store has no re-ask',
    );

    console.log('  ✓ 29 days is not due, 30 days is');
    console.log('  ✓ an old install with no date is due once, then its answer restarts the clock');
    console.log('  ✓ a store that chose off at setup is not due right away');
    console.log('  ✓ the PUT writes the answer date');
    console.log('  ✓ one opt-in event only when an off store turns sharing on');
    console.log('  ✓ via tells a Settings answer from a dialog answer');
    console.log('  ✓ asked_before is false for an install that was never asked');
    console.log('  ✓ the never-answered default is unchanged');
    console.log('✅ Product analytics re-ask checks passed');
  } finally {
    closeDatabase();
    fs.rmSync(testDir, { recursive: true, force: true });
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
