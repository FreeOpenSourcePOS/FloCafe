/**
 * Order type settings: defaults, the shared drive-through switch, validation, the owner rule and
 * the held-order guard. Existing stores must see no change until the owner edits something.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/order-type-settings.test.ts
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-order-types-'));
Module._load = function (request: string) {
  if (request === 'electron')
    return { app: { isPackaged: true, getPath: () => testDir, getVersion: () => 'test' } };
  return originalLoad.apply(this, arguments as any);
};
process.env.JWT_SECRET = 'test-secret-order-types';

const assert = require('node:assert/strict');
const express = require('express');
const expressRateLimit = require('express-rate-limit');
const request = require('supertest');
const { initDatabase, getDatabase, closeDatabase, now } = require('../main/db');
const { orderTypeSettingsRoutes } = require('../main/routes/order-type-settings');
const { getDriveThroughConfig, saveDriveThroughConfig } = require('../main/services/drive-through');

async function main() {
  initDatabase();
  const db = getDatabase();
  const ts = now();
  for (const role of ['owner', 'manager', 'cashier'])
    db.prepare(
      `INSERT INTO users (id, name, email, password, role, is_active, created_at, updated_at)
       VALUES (?, ?, ?, 'x', ?, 1, ?, ?)`,
    ).run(role, role, `${role}@test.local`, role, ts, ts);

  const app = express();
  app.use(expressRateLimit({ windowMs: 60 * 1000, limit: 1000 }));
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    const role = String(req.headers['x-role'] || 'owner');
    req.user = { userId: role, role, email: `${role}@test.local` };
    next();
  });
  app.use('/api/settings/order-types', orderTypeSettingsRoutes);
  const get = (role = 'owner') => request(app).get('/api/settings/order-types').set('x-role', role);
  const put = (body: object, role = 'owner') =>
    request(app).put('/api/settings/order-types').set('x-role', role).send(body);

  const ALL = ['dine_in', 'takeaway', 'delivery', 'online'];
  assert.deepEqual((await get('cashier')).body.order_types, { enabled: ALL, default: 'dine_in' });

  // A store that already switched drive-through on keeps it, with no migration.
  saveDriveThroughConfig(db, { enabled: true, alert_minutes: 9 });
  assert.deepEqual((await get()).body.order_types.enabled, [...ALL, 'drive_through']);

  const two = await put({ enabled: ['drive_through', 'takeaway'], default: 'drive_through' });
  assert.equal(two.status, 200, JSON.stringify(two.body));
  assert.deepEqual(two.body.order_types, {
    enabled: ['takeaway', 'drive_through'],
    default: 'drive_through',
  });

  // Turning the default off moves it; drive-through details survive the switch.
  const off = await put({ enabled: ['takeaway'] });
  assert.deepEqual(off.body.order_types, { enabled: ['takeaway'], default: 'takeaway' });
  assert.equal(getDriveThroughConfig(db).enabled, false);
  assert.equal(getDriveThroughConfig(db).alert_minutes, 9);

  // Only drive-through on, then switched off through its own API: the POS still has types.
  await put({ enabled: ['drive_through'] });
  saveDriveThroughConfig(db, { enabled: false });
  assert.deepEqual((await get()).body.order_types.enabled, ALL);

  await put({ enabled: ['takeaway'] });
  for (const bad of [
    { enabled: [] },
    { enabled: ['picnic'] },
    { enabled: 'takeaway' },
    { default: 'dine_in' },
    { default: 'picnic' },
  ])
    assert.equal((await put(bad)).status, 400, `refused ${JSON.stringify(bad)}`);
  for (const role of ['manager', 'cashier'])
    assert.equal((await put({ enabled: ALL }, role)).status, 403, `${role} refused`);
  assert.deepEqual((await get()).body.order_types.enabled, ['takeaway'], 'refusals change nothing');

  // Held table orders are only reachable while dine-in is on.
  await put({ enabled: ALL });
  db.prepare(
    `INSERT INTO held_orders (id, table_id, items, created_at, updated_at) VALUES ('h1', 't1', '[]', ?, ?)`,
  ).run(ts, ts);
  const blocked = await put({ enabled: ['takeaway'] });
  assert.equal(blocked.status, 409);
  assert.equal(blocked.body.code, 'held_orders_exist');
  assert.equal((await put({ enabled: ['dine_in', 'takeaway'] })).status, 200, 'dine-in stays on');
  db.prepare('DELETE FROM held_orders').run();
  assert.equal((await put({ enabled: ['takeaway'] })).status, 200);

  const audited = db
    .prepare("SELECT COUNT(*) AS n FROM audit_log WHERE entity_id = 'order-types'")
    .get() as { n: number };
  assert.ok(audited.n > 0, 'changes are audited');

  closeDatabase();
  console.log('order type settings: all checks passed');
}

main()
  .then(() => {
    fs.rmSync(testDir, { recursive: true, force: true });
    process.exit(0);
  })
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
