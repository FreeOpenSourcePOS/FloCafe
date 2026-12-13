import * as assert from 'node:assert/strict';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const Module = require('module');
const originalLoad = Module._load;
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-posthog-service-'));
process.env.FLO_E2E_DB_PATH = path.join(testDir, 'flo.db');

interface CapturedEvent {
  distinctId?: string;
  event?: string;
  properties?: Record<string, unknown>;
}

interface RecordedClient {
  token: string;
  options: {
    host?: string;
  };
  events: CapturedEvent[];
  shutdowns: number;
}

const clients: RecordedClient[] = [];

Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron') {
    return {
      app: {
        isPackaged: false, // Unpackaged development environment
        getPath: () => testDir,
        getVersion: () => '2.7.2-dev',
      },
    };
  }
  if (request === 'posthog-node') {
    return {
      PostHog: class {
        token: string;
        options: RecordedClient['options'];
        events: CapturedEvent[] = [];
        shutdowns = 0;
        constructor(token: string, options: RecordedClient['options']) {
          this.token = token;
          this.options = options;
          clients.push(this);
        }
        capture(payload: CapturedEvent) {
          this.events.push(payload);
        }
        captureException() {}
        alias() {}
        async shutdown() {
          this.shutdowns += 1;
        }
      },
    };
  }
  return originalLoad.apply(this, arguments as any);
};

Object.defineProperty(process, 'type', { value: 'browser', configurable: true });

const { initDatabase, getDatabase, closeDatabase, getSettingValue, now } = require('../main/db');
const { bumpUsageCounter } = require('../main/services/usage-counters');
const { telemetry, sendEvent, TELEMETRY_URL } = require('../main/services/telemetry');

function setSetting(key: string, value: string) {
  getDatabase()
    .prepare(
      `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
    )
    .run(key, value, now());
}

function allCapturedEvents(): CapturedEvent[] {
  return clients.flatMap((c) => c.events);
}

function clearCapturedEvents(): void {
  for (const c of clients) {
    c.events.length = 0;
  }
}

async function main() {
  initDatabase();

  const originalFetch = globalThis.fetch;
  const originalSetInterval = globalThis.setInterval;
  let capturedIntervalCallback: (() => void) | null = null;
  globalThis.setInterval = ((handler: TimerHandler, timeout?: number, ...args: any[]) => {
    if (typeof handler === 'function') {
      capturedIntervalCallback = handler as () => void;
    }
    return originalSetInterval(handler, timeout, ...args);
  }) as typeof setInterval;

  const collectorRequests: Array<{ url: string; body: unknown }> = [];
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    collectorRequests.push({
      url: String(url),
      body: init?.body ? JSON.parse(String(init.body)) : null,
    });
    return new Response(null, { status: 204 });
  }) as typeof fetch;

  try {
    // Verify FLO_POSTHOG_DEV=1 forwards usage events and checks without collector traffic.
    console.log('Testing PostHog dev opt-in behavior...');

    process.env.NODE_ENV = 'development';
    process.env.FLO_POSTHOG_DEV = '1';
    process.env.FLO_POSTHOG_DEV_TOKEN = 'phc_dev_test';
    delete process.env.FLO_TELEMETRY_DEV;
    delete process.env.FLO_MATRIX_OFFLINE;
    delete process.env.FLO_OFFLINE_MATRIX;
    delete process.env.CI;
    delete process.env.E2E_TASK_LOCAL_PORTS;
    delete process.env.FLO_E2E_SKIP_OPTIONAL_NETWORK;

    setSetting('telemetry_enabled', 'true');
    setSetting('product_analytics_level', 'anonymous');

    collectorRequests.length = 0;
    clearCapturedEvents();

    const orderCreatedResult = await sendEvent('order_created', { order_type: 'dine_in' });
    assert.equal(orderCreatedResult, false, 'sendEvent returns false when collector is suppressed');

    await sendEvent('feature_used', { feature: 'split_checks', action: 'enabled' });

    // The launch ping waits for the startup update check, so give the store a status first.
    const { recordUpdateStatusForMeasurement } = require('../main/update-state');
    recordUpdateStatusForMeasurement({ status: 'ready-to-install', version: '9.9.9' });
    telemetry.start();

    const events = allCapturedEvents();

    assert.equal(
      collectorRequests.length,
      0,
      'FloAdmin collector must receive 0 requests when FLO_TELEMETRY_DEV is unset in dev',
    );

    assert.ok(
      events.length > 0,
      'PostHog received 0 events because telemetry was suppressed in unpackaged dev with FLO_POSTHOG_DEV=1',
    );
    assert.ok(
      events.some((e) => e.event === 'feature_used'),
      'PostHog should receive mirrored feature_used event',
    );
    assert.ok(
      events.some((e) => e.event === 'app_launch'),
      'PostHog should receive app_launch event from telemetry.start()',
    );
    assert.ok(
      events.some((e) => e.event === 'daily_ping'),
      'PostHog should receive daily_ping event from runPostHogDailyChecks()',
    );

    // Test the hourly PostHog interval callback
    clearCapturedEvents();
    collectorRequests.length = 0;
    setSetting('posthog_last_daily_ping', '2020-01-01 00:00:00');
    setSetting('posthog_last_daily_ping_at', '2020-01-01 00:00:00');
    assert.ok(capturedIntervalCallback, 'Hourly interval callback should be registered');
    capturedIntervalCallback!();

    assert.ok(
      allCapturedEvents().some((e) => e.event === 'daily_ping'),
      'Hourly interval callback should send daily_ping to PostHog',
    );
    assert.equal(
      collectorRequests.length,
      0,
      'FloAdmin collector must receive 0 requests from hourly interval execution',
    );

    // The daily ping reports the update state the updater last reached.
    const { maybeSendPostHogDailyPing } = require('../main/services/posthog');
    const { scrubPostHogEvent } = require('../shared/posthog-scrub');

    function lastDailyPing(): Record<string, any> {
      const pings = allCapturedEvents().filter((e) => e.event === 'daily_ping');
      assert.equal(pings.length, 1, 'exactly one daily ping per window');
      return (pings[0].properties ?? {}) as Record<string, any>;
    }

    clearCapturedEvents();
    setSetting('posthog_last_daily_ping_at', '2020-01-01 00:00:00');
    recordUpdateStatusForMeasurement({ status: 'check-failed', reason: 'download-failed' });
    maybeSendPostHogDailyPing();
    const failedUpdate = lastDailyPing();
    assert.equal(failedUpdate.update_status, 'check-failed', 'the update state is reported');
    assert.equal(failedUpdate.update_available, false, 'a failed check offers no update');
    assert.equal(failedUpdate.update_channel, 'stable', 'the configured channel is reported');
    assert.equal(
      failedUpdate.update_reason,
      'download-failed',
      'the reason is reported when known',
    );

    clearCapturedEvents();
    setSetting('posthog_last_daily_ping_at', '2020-01-01 00:00:00');
    recordUpdateStatusForMeasurement({ status: 'available', version: '9.9.9' });
    maybeSendPostHogDailyPing();
    const availableUpdate = lastDailyPing();
    assert.equal(availableUpdate.update_status, 'available');
    assert.equal(availableUpdate.update_available, true, 'an available update is reported');
    assert.equal(
      'update_reason' in availableUpdate,
      false,
      'no reason key unless the check or download failed',
    );

    // The allowlist keeps the four update properties on their own, with their plain values.
    const scrubbedUpdate = scrubPostHogEvent(
      {
        event: 'daily_ping',
        properties: {
          update_status: 'ready-to-install',
          update_available: true,
          update_channel: 'beta',
          update_reason: 'manifest-missing',
        },
      },
      { telemetryEnabled: true, accountLinked: false, allowExceptions: false },
    );
    assert.deepEqual(
      {
        update_status: scrubbedUpdate.properties.update_status,
        update_available: scrubbedUpdate.properties.update_available,
        update_channel: scrubbedUpdate.properties.update_channel,
        update_reason: scrubbedUpdate.properties.update_reason,
      },
      {
        update_status: 'ready-to-install',
        update_available: true,
        update_channel: 'beta',
        update_reason: 'manifest-missing',
      },
      'the update enums survive the scrubber unchanged',
    );

    // With automatic checks off, no status is coming, so the ping does not wait or report one.
    clearCapturedEvents();
    setSetting('posthog_last_daily_ping_at', '2020-01-01 00:00:00');
    setSetting('updates.auto_check_enabled', 'false');
    recordUpdateStatusForMeasurement({ status: 'not-checked-yet' });
    maybeSendPostHogDailyPing();
    const withoutChecks = allCapturedEvents().filter((e) => e.event === 'daily_ping');
    assert.equal(withoutChecks.length, 1, 'the ping does not wait when no check is coming');
    assert.equal(
      'update_status' in (withoutChecks[0].properties ?? {}),
      false,
      'no status is reported before the first check',
    );
    assert.equal('update_available' in (withoutChecks[0].properties ?? {}), false, 'and no flag');
    setSetting('updates.auto_check_enabled', 'true');

    // A launch ping waits for the startup update check instead of reporting not-checked-yet.
    clearCapturedEvents();
    setSetting('posthog_last_daily_ping_at', '2020-01-01 00:00:00');
    recordUpdateStatusForMeasurement({ status: 'not-checked-yet' });
    maybeSendPostHogDailyPing();
    assert.equal(
      allCapturedEvents().filter((e) => e.event === 'daily_ping').length,
      0,
      'no ping while the update check has not answered',
    );
    assert.equal(
      getSettingValue('posthog_last_daily_ping_at'),
      '2020-01-01 00:00:00',
      'a waiting ping stores nothing, so it is not lost',
    );
    recordUpdateStatusForMeasurement({ status: 'ready-to-install', version: '9.9.9' });
    maybeSendPostHogDailyPing();
    const afterStatus = allCapturedEvents().filter((e) => e.event === 'daily_ping');
    assert.equal(afterStatus.length, 1, 'the ping goes out once the check answered');
    assert.equal(
      afterStatus[0].properties?.update_status,
      'ready-to-install',
      'the ping reports the status the check reached',
    );

    // A check that never answers costs one wait, then the ping sends what it has.
    clearCapturedEvents();
    setSetting('posthog_last_daily_ping_at', '2020-01-01 00:00:00');
    recordUpdateStatusForMeasurement({ status: 'not-checked-yet' });
    maybeSendPostHogDailyPing(Date.now(), true);
    const bounded = allCapturedEvents().filter((e) => e.event === 'daily_ping');
    assert.equal(bounded.length, 1, 'the bounded wait sends the ping anyway');
    assert.equal(
      'update_status' in (bounded[0].properties ?? {}),
      false,
      'a check that never answered is not reported as a state',
    );
    recordUpdateStatusForMeasurement({ status: 'ready-to-install', version: '9.9.9' });

    // First use is backfilled only on the first ping of an install that is more than a day old.
    const ownerAgo = (hours: number) => {
      const at = new Date(Date.now() - hours * 60 * 60_000)
        .toISOString()
        .replace('T', ' ')
        .slice(0, 19);
      // Earlier steps in this file leave staff rows behind, and the email is unique.
      getDatabase().prepare('DELETE FROM ai_conversations').run();
      getDatabase().prepare('DELETE FROM users').run();
      getDatabase()
        .prepare(
          `INSERT INTO users (id, name, email, password, role, is_active, created_at, updated_at)
           VALUES ('u-first', 'Owner', 'owner@example.com', 'x', 'owner', 1, ?, ?)`,
        )
        .run(at, at);
    };
    const firstUses = () =>
      allCapturedEvents()
        .filter((e) => e.event === 'feature_used')
        .map((e) => e.properties ?? {});
    const aiConversation = () =>
      getDatabase()
        .prepare(
          `INSERT INTO ai_conversations (id, user_id, title, created_at, updated_at)
           VALUES (?, 'u-first', '', ?, ?)`,
        )
        .run(`c-${Math.random()}`, now(), now());
    const qrCode = () =>
      getDatabase()
        .prepare(
          `INSERT INTO table_qr_codes (id, kind, token, enabled, created_at)
           VALUES (?, ?, ?, 1, ?)`,
        )
        .run(`q-${Math.random()}`, 'counter', `t-${Math.random()}`, now());

    const clearFirstSeen = () =>
      getDatabase()
        .prepare('DELETE FROM settings WHERE key = ?')
        .run('telemetry_features_first_seen');

    ownerAgo(48);
    clearFirstSeen();
    aiConversation();
    clearCapturedEvents();
    setSetting('posthog_last_daily_ping_at', '2020-01-01 00:00:00');
    maybeSendPostHogDailyPing();
    const firstPing = firstUses();
    assert.equal(firstPing.length > 0, true, 'the first ping reports the features in use');
    assert.equal(
      firstPing.every((item) => item.backfilled === true),
      true,
      'the first ping on an old install marks its first uses as backfilled',
    );

    // A feature first seen on a later ping is live, not an old fact.
    qrCode();
    clearCapturedEvents();
    setSetting('posthog_last_daily_ping_at', '2020-01-01 00:00:00');
    maybeSendPostHogDailyPing();
    const later = firstUses();
    assert.equal(later.length, 1, 'the new feature is one first use');
    assert.equal('backfilled' in later[0], false, 'a later first use is live, not backfilled');

    // The first ping stores the row even when the store uses nothing yet, so the next first use is
    // live rather than an old fact.
    getDatabase().prepare('DELETE FROM table_qr_codes').run();
    getDatabase().prepare('DELETE FROM ai_conversations').run();
    clearFirstSeen();
    clearCapturedEvents();
    setSetting('posthog_last_daily_ping_at', '2020-01-01 00:00:00');
    maybeSendPostHogDailyPing();
    assert.equal(firstUses().length, 0, 'a store using nothing reports no first use');
    assert.equal(
      getSettingValue('telemetry_features_first_seen'),
      '[]',
      'the first ping leaves the row behind even with nothing in use',
    );
    qrCode();
    clearCapturedEvents();
    setSetting('posthog_last_daily_ping_at', '2020-01-01 00:00:00');
    maybeSendPostHogDailyPing();
    const afterEmpty = firstUses();
    assert.equal(afterEmpty.length, 1, 'the feature is one first use');
    assert.equal(
      'backfilled' in afterEmpty[0],
      false,
      'a first use after the first ping is live, not backfilled',
    );

    // A new install reports without backfilled on its first ping too.
    ownerAgo(1);
    clearFirstSeen();
    clearCapturedEvents();
    setSetting('posthog_last_daily_ping_at', '2020-01-01 00:00:00');
    maybeSendPostHogDailyPing();
    const fresh = firstUses();
    assert.equal(fresh.length > 0, true, 'a fresh install reports the features in use');
    assert.equal(
      fresh.every((item) => !('backfilled' in item)),
      true,
      'a fresh install marks no first use as backfilled',
    );
    getDatabase().prepare('DELETE FROM users').run();

    // Three database-derived milestones, sent once each, and their setup profile.
    const { checkPostHogMilestones } = require('../main/services/posthog');
    const db = getDatabase();
    const ago = (hours: number) =>
      new Date(Date.now() - hours * 60 * 60_000).toISOString().replace('T', ' ').slice(0, 19);

    // An install that has been pinging for two days: milestones newer than that are live ones.
    setSetting('setup_profile', 'express');
    setSetting('posthog_milestones_since', ago(48));
    db.prepare(
      `INSERT INTO users (id, name, email, password, role, is_active, created_at, updated_at)
       VALUES ('u-mile', 'Owner', 'owner@example.com', 'x', 'owner', 1, ?, ?)`,
    ).run(ago(10), ago(10));
    db.prepare(
      `INSERT INTO products (id, name, price, created_at) VALUES ('p-mile', 'Coffee', 100, ?)`,
    ).run(ago(5));

    clearCapturedEvents();
    checkPostHogMilestones();
    const products = allCapturedEvents().filter((e) => e.event === 'first_product_created');
    assert.equal(products.length, 1, 'the first product is one milestone');
    assert.equal(products[0].properties?.hours_since_setup, 5, 'it reports when it happened');
    assert.equal(products[0].properties?.setup_profile, 'express', 'the setup profile rides along');
    assert.equal('backfilled' in (products[0].properties ?? {}), false, 'a live milestone is not');

    clearCapturedEvents();
    checkPostHogMilestones();
    assert.equal(
      allCapturedEvents().filter((e) => e.event === 'first_product_created').length,
      0,
      'a milestone is sent once per install',
    );

    // A profile setup never writes is free text and must not leave the machine.
    setSetting('setup_profile', 'my secret store name');
    const freeTextRun = allCapturedEvents().length;
    db.prepare("DELETE FROM settings WHERE key = 'posthog_milestones_sent'").run();
    clearCapturedEvents();
    checkPostHogMilestones();
    const freeTextMilestone = allCapturedEvents().filter(
      (e) => e.event === 'first_product_created',
    );
    assert.equal(freeTextMilestone.length, 1, `the milestone still fires: ${freeTextRun}`);
    assert.equal(
      'setup_profile' in (freeTextMilestone[0].properties ?? {}),
      false,
      'a profile that is not a known one is left out',
    );
    setSetting('setup_profile', 'express');

    // A receipt printed after the first check is a live milestone, not a backfilled one.
    db.prepare(`INSERT INTO orders (order_number, created_at) VALUES ('o-mile', ?)`).run(ago(1));
    const orderId = (db.prepare(`SELECT id FROM orders WHERE order_number = 'o-mile'`).get() as any)
      .id;
    db.prepare(`INSERT INTO bills (bill_number, order_id) VALUES ('b-mile', ?)`).run(orderId);
    const billId = (db.prepare(`SELECT id FROM bills WHERE bill_number = 'b-mile'`).get() as any)
      .id;
    db.prepare(`INSERT INTO print_logs (bill_id, user_id, printed_at) VALUES (?, 'u-mile', ?)`).run(
      billId,
      ago(72),
    );
    clearCapturedEvents();
    checkPostHogMilestones();
    const receipts = allCapturedEvents().filter((e) => e.event === 'first_receipt_printed');
    assert.equal(receipts.length, 1, 'the first receipt is one milestone');
    assert.equal(
      receipts[0].properties?.backfilled,
      true,
      'a receipt from before the first check on this install is backfilled',
    );

    // The main print route writes no row, so a print since boot fires the receipt milestone once.
    db.prepare('DELETE FROM print_logs').run();
    setSetting(
      'posthog_milestones_sent',
      (getSettingValue('posthog_milestones_sent') ?? '')
        .split(',')
        .filter((event) => event && event !== 'first_receipt_printed')
        .join(','),
    );
    bumpUsageCounter('bill_prints');
    clearCapturedEvents();
    checkPostHogMilestones();
    const printedWithoutRow = allCapturedEvents().filter(
      (e) => e.event === 'first_receipt_printed',
    );
    assert.equal(printedWithoutRow.length, 1, 'a print with no row is the receipt milestone');
    assert.equal(
      'backfilled' in (printedWithoutRow[0].properties ?? {}),
      false,
      'a print since boot happened after the first check, so it is not backfilled',
    );
    clearCapturedEvents();
    checkPostHogMilestones();
    assert.equal(
      allCapturedEvents().filter((e) => e.event === 'first_receipt_printed').length,
      0,
      'the receipt milestone is sent once per install',
    );

    // An upgraded store: its first order is older than the stamp and it has no print row, so the
    // print it makes after the release is an old fact, not a live one.
    const oldOrder = db
      .prepare(`INSERT INTO orders (order_number, created_at) VALUES ('o-old-print', ?)`)
      .run(ago(72));
    setSetting(
      'posthog_milestones_sent',
      (getSettingValue('posthog_milestones_sent') ?? '')
        .split(',')
        .filter((event) => event && event !== 'first_receipt_printed')
        .join(','),
    );
    clearCapturedEvents();
    checkPostHogMilestones();
    const upgradedPrint = allCapturedEvents().filter((e) => e.event === 'first_receipt_printed');
    assert.equal(upgradedPrint.length, 1, 'the print on an upgraded store is one milestone');
    assert.equal(
      upgradedPrint[0].properties?.backfilled,
      true,
      `a print with no row on an old store is backfilled: ${JSON.stringify(upgradedPrint[0].properties)}`,
    );
    db.prepare('DELETE FROM orders WHERE id = ?').run(oldOrder.lastInsertRowid);

    // A row and a print since boot: the earlier one is the milestone time, so a store with an old
    // row is not reported as a fresh print.
    setSetting(
      'posthog_milestones_sent',
      (getSettingValue('posthog_milestones_sent') ?? '')
        .split(',')
        .filter((event) => event && event !== 'first_receipt_printed')
        .join(','),
    );
    db.prepare(`INSERT INTO print_logs (bill_id, user_id, printed_at) VALUES (?, 'u-mile', ?)`).run(
      billId,
      ago(72),
    );
    clearCapturedEvents();
    checkPostHogMilestones();
    const both = allCapturedEvents().filter((e) => e.event === 'first_receipt_printed');
    assert.equal(both.length, 1, 'the receipt milestone is one event');
    assert.equal(
      both[0].properties?.backfilled,
      true,
      'the older of the row and the boot print decides, so this one is backfilled',
    );
    db.prepare('DELETE FROM print_logs').run();

    // A per-staff session closure is not the day close.
    const closure = db.prepare(
      `INSERT INTO cash_closures (scope, business_date, period_start, period_end, expected_cash_cents,
         counted_cash_cents, variance_cents, gross_collected_cents, refunded_cents, net_collected_cents,
         bill_count, refund_count, z_number, closed_by, created_at)
       VALUES (?, ?, ?, ?, 0, 0, 0, 0, 0, 0, 0, 0, ?, 'u-mile', ?)`,
    );
    closure.run('session', '2026-01-01', ago(20), ago(20), 9001, ago(20));
    clearCapturedEvents();
    checkPostHogMilestones();
    assert.equal(
      allCapturedEvents().filter((e) => e.event === 'first_day_closed').length,
      0,
      'a session closure is not a day close',
    );
    closure.run('day', '2026-01-02', ago(1), ago(1), 9002, ago(1));
    clearCapturedEvents();
    checkPostHogMilestones();
    assert.equal(
      allCapturedEvents().filter((e) => e.event === 'first_day_closed').length,
      1,
      'the first day close is a milestone',
    );

    // The allowlist keeps the three events and the setup profile, and drops anything else.
    for (const event of ['first_product_created', 'first_receipt_printed', 'first_day_closed']) {
      const kept = scrubPostHogEvent(
        {
          event,
          properties: { setup_profile: 'demo', hours_since_setup: 5, customer_name: 'Ada' },
        },
        { telemetryEnabled: true, accountLinked: false, allowExceptions: false },
      );
      assert.equal(kept?.event, event, `${event} is an allowed usage event`);
      assert.deepEqual(kept?.properties?.setup_profile, 'demo', `${event} keeps the setup profile`);
      assert.equal(
        'customer_name' in (kept?.properties ?? {}),
        false,
        `${event} keeps no unlisted property`,
      );
    }

    await telemetry.stop();

    // Verify PostHog and collector remain suppressed when any gate is closed.
    console.log('Testing suppression gates...');

    // Gate 1: telemetry consent disabled
    setSetting('telemetry_enabled', 'false');
    collectorRequests.length = 0;
    clearCapturedEvents();
    telemetry.start();
    await sendEvent('feature_used', { feature: 'split_checks' });
    await telemetry.stop();
    assert.equal(allCapturedEvents().length, 0, 'No PostHog events when telemetry is disabled');
    assert.equal(collectorRequests.length, 0, 'No collector requests when telemetry is disabled');

    // Gate 2: FLO_MATRIX_OFFLINE=1
    setSetting('telemetry_enabled', 'true');
    process.env.FLO_MATRIX_OFFLINE = '1';
    collectorRequests.length = 0;
    clearCapturedEvents();
    telemetry.start();
    await sendEvent('feature_used', { feature: 'split_checks' });
    await telemetry.stop();
    assert.equal(allCapturedEvents().length, 0, 'No PostHog events under FLO_MATRIX_OFFLINE');
    assert.equal(collectorRequests.length, 0, 'No collector requests under FLO_MATRIX_OFFLINE');
    delete process.env.FLO_MATRIX_OFFLINE;

    // Gate 3: CI=true
    process.env.CI = 'true';
    collectorRequests.length = 0;
    clearCapturedEvents();
    telemetry.start();
    await sendEvent('feature_used', { feature: 'split_checks' });
    await telemetry.stop();
    assert.equal(allCapturedEvents().length, 0, 'No PostHog events under CI');
    assert.equal(collectorRequests.length, 0, 'No collector requests under CI');
    delete process.env.CI;

    // Gate 4: NODE_ENV=test
    process.env.NODE_ENV = 'test';
    collectorRequests.length = 0;
    clearCapturedEvents();
    telemetry.start();
    await sendEvent('feature_used', { feature: 'split_checks' });
    await telemetry.stop();
    assert.equal(allCapturedEvents().length, 0, 'No PostHog events under NODE_ENV=test');
    assert.equal(collectorRequests.length, 0, 'No collector requests under NODE_ENV=test');
    process.env.NODE_ENV = 'development';

    // Gate 5: FLO_POSTHOG_DEV unset in unpackaged dev
    delete process.env.FLO_POSTHOG_DEV;
    collectorRequests.length = 0;
    clearCapturedEvents();
    telemetry.start();
    await sendEvent('feature_used', { feature: 'split_checks' });
    await telemetry.stop();
    assert.equal(allCapturedEvents().length, 0, 'No PostHog events when FLO_POSTHOG_DEV is unset');
    assert.equal(
      collectorRequests.length,
      0,
      'No collector requests when FLO_POSTHOG_DEV is unset',
    );

    console.log('✅ PostHog dev opt-in and suppression checks passed');
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.setInterval = originalSetInterval;
    delete process.env.FLO_POSTHOG_DEV;
    delete process.env.FLO_POSTHOG_DEV_TOKEN;
    delete process.env.FLO_E2E_DB_PATH;
    try {
      closeDatabase();
    } catch {}
    fs.rmSync(testDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
