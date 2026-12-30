/**
 * First-run setup saves the store's order types: valid and omitted choices, refusals that write
 * nothing, rollback, and setup after a currency reset.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/setup-order-types.test.ts
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-setup-types-'));
let testDir = root;
Module._load = function (request: string) {
  if (request === 'electron')
    return {
      app: { isPackaged: true, getPath: () => testDir, getVersion: () => 'test' },
      safeStorage: {
        isEncryptionAvailable: () => true,
        encryptString: (value: string) => Buffer.from(value, 'utf8'),
        decryptString: (value: Buffer) => value.toString('utf8'),
      },
    };
  return originalLoad.apply(this, arguments as any);
};
process.env.JWT_SECRET = 'test-secret-setup-order-types';

const assert = require('node:assert/strict');
const express = require('express');
const request = require('supertest');
const db = require('../main/db');
const { authRoutes } = require('../main/routes/auth');
const { cloudSync } = require('../main/services/cloud-sync');
const { isMasterPinSet } = require('../main/services/master-pin');
const { getOrderTypeSettings } = require('../main/services/order-type-settings');
const { getDriveThroughConfig } = require('../main/services/drive-through');

cloudSync.reload = () => {};
cloudSync.refreshRegistrationProfile = () => {};

const app = express();
app.use(express.json());
app.use('/api/auth', authRoutes);

const payload = {
  name: 'Owner',
  email: 'owner@example.com',
  password: 'TestPass123',
  setup_profile: 'express',
  service_model: 'qsr',
  terms_accepted: true,
  country: 'US',
  master_pin: '1234',
  owner_approval_pin: '5678',
  owner_approval_pin_confirmation: '5678',
};
const setup = (extra: object = {}) =>
  request(app)
    .post('/api/auth/setup/initialize')
    .send({ ...payload, ...extra });

const count = (sql: string) => db.getDatabase().prepare(sql).get().n as number;
const users = () => count('SELECT COUNT(*) AS n FROM users');
const typeRows = () =>
  count("SELECT COUNT(*) AS n FROM settings WHERE key = 'order_type_settings'");

function freshDatabase() {
  db.closeDatabase();
  testDir = fs.mkdtempSync(path.join(root, 'db-'));
  db.initDatabase();
}

async function main() {
  freshDatabase();
  for (const [order_types, code] of [
    [null, 'order_types_invalid'],
    ['takeaway', 'order_types_invalid'],
    [['takeaway'], 'order_types_invalid'],
    [{ enabled: [] }, 'order_types_invalid'],
    [{ enabled: ['picnic'] }, 'order_types_invalid'],
    [{ enabled: ['takeaway'], default: 'dine_in' }, 'default_order_type_invalid'],
  ] as const) {
    const res = await setup({ order_types });
    const label = JSON.stringify(order_types);
    assert.equal(res.status, 400, `refused ${label}: ${JSON.stringify(res.body)}`);
    assert.equal(res.body.code, code, label);
    assert.ok(res.body.error, label);
    assert.equal(users(), 0, `${label} creates no user`);
    assert.equal(typeRows(), 0, `${label} writes no setting`);
    assert.equal(isMasterPinSet(), false, `${label} leaves the Master PIN unset`);
  }

  // A failing save rolls the whole setup back, and it can be retried.
  db.getDatabase().exec(
    `CREATE TRIGGER fail_types BEFORE INSERT ON settings WHEN NEW.key = 'order_type_settings'
     BEGIN SELECT RAISE(ABORT, 'simulated'); END`,
  );
  const choice = { enabled: ['takeaway', 'drive_through'], default: 'drive_through' };
  assert.equal((await setup({ order_types: choice })).status, 500);
  assert.equal(users(), 0, 'rollback removes the owner');
  db.getDatabase().exec('DROP TRIGGER fail_types');

  const saved = await setup({ order_types: choice });
  assert.equal(saved.status, 200, JSON.stringify(saved.body));
  assert.deepEqual(getOrderTypeSettings(db.getDatabase()), choice);
  assert.equal(getDriveThroughConfig(db.getDatabase()).enabled, true);
  assert.equal(
    db.getDatabase().prepare("SELECT value FROM settings WHERE key = 'service_model'").get().value,
    'qsr',
  );

  freshDatabase();
  const omitted = await setup({ service_model: 'finedine' });
  assert.equal(omitted.status, 200, JSON.stringify(omitted.body));
  assert.equal(typeRows(), 0, 'no order types sent, no row written');
  assert.equal(getDriveThroughConfig(db.getDatabase()).enabled, false);

  // Held orders without dine-in are a known refusal, not a 500.
  freshDatabase();
  const ts = db.now();
  db.getDatabase()
    .prepare(
      `INSERT INTO held_orders (id, table_id, items, created_at, updated_at) VALUES ('h1', 't1', '[]', ?, ?)`,
    )
    .run(ts, ts);
  const held = await setup({ order_types: { enabled: ['takeaway'], default: 'takeaway' } });
  assert.equal(held.status, 409, JSON.stringify(held.body));
  assert.equal(held.body.code, 'held_orders_exist');
  assert.equal(users(), 0);

  // A currency reset clears held orders, so setup afterwards can drop dine-in.
  const write = db
    .getDatabase()
    .prepare('INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, ?)');
  write.run('country', 'US', ts);
  write.run('currency', 'USD', ts);
  write.run('timezone', 'America/New_York', ts);
  await db.resetDatabaseForCurrencyChange('CAD', 'USD');
  assert.equal(count('SELECT COUNT(*) AS n FROM held_orders'), 0);
  const afterReset = await setup({
    currency: 'CAD',
    order_types: { enabled: ['takeaway'], default: 'takeaway' },
  });
  assert.equal(afterReset.status, 200, JSON.stringify(afterReset.body));
  assert.deepEqual(getOrderTypeSettings(db.getDatabase()).enabled, ['takeaway']);

  console.log('setup order types: all checks passed');
}

main()
  .then(() => {
    db.closeDatabase();
    fs.rmSync(root, { recursive: true, force: true });
    process.exit(0);
  })
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
