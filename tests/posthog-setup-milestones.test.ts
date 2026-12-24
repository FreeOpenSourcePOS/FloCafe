/**
 * The setup funnel on a fresh install: setup records when the install started, so the first hourly
 * check an hour later does not tag setup's own facts as backfilled. An install that has no stamp,
 * as an upgraded store, still backfills old facts.
 *
 * Usage: npm run test:telemetry
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const Module = require('module');
const originalLoad = Module._load;
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-setup-milestones-'));
process.env.FLO_E2E_DB_PATH = path.join(testDir, 'flo.db');

interface CapturedEvent {
  event?: string;
  properties?: Record<string, unknown>;
}

/** `flushed` is what a shutdown would still send; an event on an abandoned client never leaves. */
const clients: Array<{ events: CapturedEvent[]; flushed: CapturedEvent[] }> = [];

Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron') {
    return { app: { isPackaged: false, getPath: () => testDir, getVersion: () => 'test' } };
  }
  if (request === 'posthog-node') {
    return {
      PostHog: class {
        events: CapturedEvent[] = [];
        flushed: CapturedEvent[] = [];
        constructor() {
          clients.push(this);
        }
        capture(payload: CapturedEvent) {
          this.events.push(payload);
        }
        captureException() {}
        alias() {}
        async shutdown() {
          this.flushed.push(...this.events);
        }
      },
    };
  }
  return originalLoad.apply(this, arguments as any);
};

Object.defineProperty(process, 'type', { value: 'browser', configurable: true });

const express = require('express');
const request = require('supertest');
const {
  initDatabase,
  getDatabase,
  closeDatabase,
  getSettingValue,
  upsertSettings,
  now,
} = require('../main/db');
const { authRoutes } = require('../main/routes/auth');
const {
  capturePostHogUsage,
  checkPostHogMilestones,
  stopPostHog,
  syncPostHogIdentity,
} = require('../main/services/posthog');
const setupChecks: Array<() => void> = [];
const setupTimers: unknown[] = [];
const { activateDemoRuntime, deactivateDemoRuntime } = require('../main/demo/runtime');

const HOUR_MS = 60 * 60_000;
const RealDate = Date;
let shiftMs = 0;

/** The first check runs later than setup; only the clock has to say so. */
(globalThis as any).Date = class extends RealDate {
  constructor(...args: any[]) {
    super(...((args.length ? args : [RealDate.now() + shiftMs]) as [any]));
  }
  static now() {
    return RealDate.now() + shiftMs;
  }
};

function setSetting(key: string, value: string): void {
  getDatabase()
    .prepare(
      `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    )
    .run(key, value, now());
}

function milestoneEvents(event: string): CapturedEvent[] {
  return clients.flatMap((c) => c.events).filter((item) => item.event === event);
}

function clearEvents(): void {
  for (const client of clients) client.events.length = 0;
}

async function runSetup(): Promise<number> {
  const app = express();
  app.use(express.json());
  app.use('/api/auth', authRoutes);
  const response = await request(app).post('/api/auth/setup/initialize').send({
    name: 'Owner',
    email: 'owner@setup-milestones.test',
    password: 'TestPass123',
    business_type: 'restaurant',
    business_name: 'Milestone Cafe',
    setup_profile: 'demo',
    service_model: 'qsr',
    terms_accepted: true,
    country: 'AR',
    currency: 'ARS',
    timezone: 'America/Argentina/Buenos_Aires',
    owner_approval_pin: '2468',
    owner_approval_pin_confirmation: '2468',
  });
  return response.status;
}

async function main() {
  process.env.NODE_ENV = 'development';
  process.env.FLO_POSTHOG_DEV = '1';
  process.env.FLO_POSTHOG_DEV_TOKEN = 'phc_dev_test';
  delete process.env.CI;

  initDatabase();
  setSetting('telemetry_enabled', 'true');
  setSetting('product_analytics_level', 'anonymous');

  console.log('Testing the setup milestones on a fresh install...');
  try {
    // With usage off, setup writes no stamp: the clock starts only when the event can be sent.
    upsertSettings({ telemetry_enabled: 'false' });
    capturePostHogUsage('setup_completed', {});
    if (getSettingValue('posthog_milestones_since')) {
      throw new Error('setup with usage off writes no milestone stamp');
    }
    upsertSettings({ telemetry_enabled: 'true' });

    const realSetTimeout = globalThis.setTimeout;
    (globalThis as any).setTimeout = (callback: () => void, ms?: number) => {
      const timer = realSetTimeout(callback, ms);
      if (ms === 5 * 60_000) {
        setupChecks.push(callback);
        setupTimers.push(timer);
      }
      return timer;
    };
    const status = await runSetup();
    globalThis.setTimeout = realSetTimeout;
    if (status !== 200) throw new Error(`setup failed with status ${status}`);
    if (!getSettingValue('posthog_milestones_since')) {
      throw new Error('setup records when this install started');
    }

    // A product that setup leaves behind. It shares the stamp's second, so it is not older than it.
    getDatabase()
      .prepare(
        `INSERT INTO products (id, name, price, created_at) VALUES ('p-setup', 'Coffee', 100, ?)`,
      )
      .run(now());
    // The stamp is the owner row setup wrote, not the moment the event was captured.
    const ownerRow = getDatabase()
      .prepare('SELECT created_at AS at FROM users ORDER BY rowid ASC LIMIT 1')
      .get() as { at: string };
    if (getSettingValue('posthog_milestones_since') !== ownerRow.at) {
      throw new Error('the milestone stamp is the owner row time');
    }
    shiftMs = HOUR_MS;
    clearEvents();
    checkPostHogMilestones();
    shiftMs = 0;
    const live = milestoneEvents('first_product_created');
    if (live.length !== 1) throw new Error('the first product is one milestone');
    if ('backfilled' in (live[0].properties ?? {})) {
      throw new Error('a fact from setup is not backfilled when the first check runs later');
    }

    // An install with no stamp, as an upgraded store: old facts stay backfilled.
    getDatabase()
      .prepare(
        "DELETE FROM settings WHERE key IN ('posthog_milestones_since', 'posthog_milestones_sent')",
      )
      .run();
    getDatabase().prepare('DELETE FROM products').run();
    const old = new Date(Date.now() - 48 * HOUR_MS).toISOString().replace('T', ' ').slice(0, 19);
    getDatabase()
      .prepare(`INSERT INTO products (id, name, price, created_at) VALUES ('p-old', 'Tea', 100, ?)`)
      .run(old);
    clearEvents();
    checkPostHogMilestones();
    const backfilled = milestoneEvents('first_product_created');
    if (backfilled.length !== 1) throw new Error('an install with no stamp still reports the fact');
    if (backfilled[0].properties?.backfilled !== true) {
      throw new Error('an install with no stamp backfills a fact from before the first check');
    }

    // A session shorter than the hourly check: setup schedules one check, and quitting runs another.
    const forget = () => {
      getDatabase().prepare("DELETE FROM settings WHERE key = 'posthog_milestones_sent'").run();
      clearEvents();
    };
    const expectSent = (count: number, when: string) => {
      const sent = milestoneEvents('first_product_created').length;
      if (sent !== count) throw new Error(`${when} sends ${count} milestone(s), sent ${sent}`);
    };
    if (setupChecks.length !== 1) throw new Error('setup schedules one milestone check');
    if ((setupTimers[0] as { hasRef: () => boolean }).hasRef()) {
      throw new Error('the scheduled check does not keep the app running');
    }

    // Usage off with diagnostics on: a client exists, and no milestone is sent or marked sent.
    forget();
    upsertSettings({ telemetry_enabled: 'false', diagnostics_transmission_enabled: 'true' });
    syncPostHogIdentity();
    setupChecks[0]();
    await stopPostHog();
    expectSent(0, 'sharing off');
    if (getSettingValue('posthog_milestones_sent')) {
      throw new Error('sharing off marks no milestone as sent');
    }
    upsertSettings({ telemetry_enabled: 'true' });
    forget();
    setupChecks[0]();
    expectSent(1, 'the check scheduled by setup');
    forget();
    const realClearTimeout = globalThis.clearTimeout;
    const cleared = new Set<unknown>();
    (globalThis as any).clearTimeout = (timer: any) => {
      cleared.add(timer);
      realClearTimeout(timer);
    };
    await stopPostHog({ flush: false });
    globalThis.clearTimeout = realClearTimeout;
    if (!cleared.has(setupTimers[0])) throw new Error('a stop cancels the scheduled check');
    expectSent(0, 'a stop that discards the queue');
    activateDemoRuntime(testDir);
    await stopPostHog();
    deactivateDemoRuntime();
    expectSent(0, 'quitting Demo mode');
    syncPostHogIdentity();
    await stopPostHog();
    expectSent(1, 'quitting');
    const flushed = clients.flatMap((c) => c.flushed);
    if (!flushed.some((item) => item.event === 'first_product_created')) {
      throw new Error('the quit milestone is on the client that gets flushed');
    }

    console.log('  ✓ setup schedules a milestone check');
    console.log('  ✓ quitting checks the milestones, except in Demo mode');
    console.log('  ✓ a stop cancels the scheduled check');
    console.log('  ✓ the scheduled check does not keep the app running');
    console.log('  ✓ sharing off sends and marks nothing');
    console.log('  ✓ setup with usage off writes no stamp');
    console.log('  ✓ setup records when the install started');
    console.log('  ✓ a fact from setup is not backfilled');
    console.log('  ✓ an install with no stamp still backfills old facts');
    console.log('✅ Setup milestone checks passed');
  } finally {
    closeDatabase();
    fs.rmSync(testDir, { recursive: true, force: true });
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
