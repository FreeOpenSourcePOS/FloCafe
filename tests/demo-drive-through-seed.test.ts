/**
 * The Harbor & Bean showcase seed includes drive-through orders with snapshots and enables the type.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/demo-drive-through-seed.test.ts
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-dt-seed-'));
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron')
    return { app: { isPackaged: true, getPath: () => testDir, getVersion: () => 'test' } };
  return originalLoad.apply(this, arguments as any);
};
process.env.JWT_SECRET = 'test-secret-dt-seed';
const { initDatabase, getDatabase, closeDatabase } = require('../main/db');
const { seedHarborBean } = require('../scripts/demo/seed-harbor-bean.cjs');
const { getDriveThroughConfig } = require('../main/services/drive-through');
const { assertOrThrow, assertEqualOrThrow } = require('./helpers/test-setup');

initDatabase();
const db = getDatabase();
seedHarborBean(db);
const n = (db.prepare("SELECT COUNT(*) c FROM orders WHERE type = 'drive_through'").get() as any).c;
assertOrThrow(n >= 1, 'seed has drive-through orders');
const snaps = (db.prepare('SELECT COUNT(*) c FROM order_drive_through').get() as any).c;
assertEqualOrThrow(snaps, n, 'every drive-through order has a snapshot');
assertEqualOrThrow(getDriveThroughConfig(db).enabled, true, 'the type is enabled in the demo');
closeDatabase();
console.log('demo drive-through seed checks passed');
