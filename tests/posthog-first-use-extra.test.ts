/**
 * The two first uses that ride on the counts added later: a photo in the AI chat, and a device
 * approved in FloConnect. Each fires once per installation.
 *
 * Usage: npm run test:telemetry
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');

const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-first-use-extra-'));
process.env.FLO_E2E_DB_PATH = path.join(testDir, 'flo.db');

Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron') {
    return { app: { isPackaged: false, getPath: () => testDir, getVersion: () => 'test' } };
  }
  return originalLoad.apply(this, arguments as any);
};

const { assertEqualOrThrow, assertOrThrow, initTestDb } = require('./helpers/test-setup');
const { getSettingValue, closeDatabase } = require('../main/db');
const { readDailyUsageSummary } = require('../main/services/posthog');
const { bumpUsageCounter } = require('../main/services/usage-counters');
const { featuresInUse } = require('../main/services/usage-feature-counts');
const { reportFeatureFirstUse } = require('../main/services/usage-first-use');

function run() {
  console.log('Testing the extra first uses...');
  try {
    const db = initTestDb();
    readDailyUsageSummary(); // Drain anything a previous step counted.

    bumpUsageCounter('ai_image_messages');
    db.prepare(
      `INSERT INTO audit_log (occurred_at, actor_type, category, action, entity_type, severity, outcome, source)
       VALUES (datetime('now'), 'staff', 'security', 'connect.device_paired', 'device', 'critical', 'success', 'app')`,
    ).run();
    const counts = readDailyUsageSummary();
    const inUse = featuresInUse(counts);
    assertOrThrow(inUse.includes('ai_image'), 'a photo in the chat is a feature in use');
    assertOrThrow(inUse.includes('flo_connect_paired'), 'an approved device is a feature in use');

    // The row is written before the sends: a write that fails sends nothing.
    const secondCounts = (() => readDailyUsageSummary())();
    const sentFirst: string[] = [];
    const realPrepare = db.prepare.bind(db);
    (db as any).prepare = (sql: string) => {
      const statement = realPrepare(sql);
      if (sql.includes('INSERT INTO settings')) {
        return {
          ...statement,
          run: () => {
            throw new Error('disk full');
          },
        };
      }
      return statement;
    };
    let threw = false;
    try {
      reportFeatureFirstUse(
        secondCounts,
        (_e: string, properties: any) => sentFirst.push(properties.feature),
        { installOlderThanDay: false },
      );
    } catch {
      threw = true;
    }
    (db as any).prepare = realPrepare;
    assertEqualOrThrow(threw, true, 'a failed write stops the report');
    assertEqualOrThrow(sentFirst.length, 0, 'nothing is sent when the row cannot be stored');

    const fresh = { installOlderThanDay: false };
    const sent: Array<Record<string, unknown>> = [];
    reportFeatureFirstUse(
      counts,
      (_event: string, properties: any) => sent.push(properties),
      fresh,
    );
    const features = sent.map((item) => item.feature);
    assertEqualOrThrow(features.filter((f) => f === 'ai_image').length, 1, 'the photo fires once');
    assertEqualOrThrow(
      features.filter((f) => f === 'flo_connect_paired').length,
      1,
      'the pairing fires once',
    );
    assertOrThrow(
      getSettingValue('telemetry_features_first_seen')?.includes('flo_connect_paired'),
      'the settings row remembers the pairing',
    );

    const again: any[] = [];
    reportFeatureFirstUse(
      readDailyUsageSummary(),
      (_e, properties) => again.push(properties),
      fresh,
    );
    assertEqualOrThrow(again.length, 0, 'the next ping reports neither of them again');
    console.log('  ✓ a photo in the AI chat is a first use once');
    console.log('  ✓ an approved FloConnect device is a first use once');
    console.log('✅ Extra first-use checks passed');
  } finally {
    closeDatabase();
    fs.rmSync(testDir, { recursive: true, force: true });
  }
}

try {
  run();
} finally {
  Module._load = originalLoad;
}
