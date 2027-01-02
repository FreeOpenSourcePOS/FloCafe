/**
 * An add-on group maximum of 0 means no limit in every place that reads it.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/addon-group-no-limit.test.ts
 */
const Module = require('module');
const originalLoad = Module._load;
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-addon-no-limit-'));
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron') {
    return {
      app: { isPackaged: true, getPath: () => testDir, getVersion: () => 'test' },
      safeStorage: {
        isEncryptionAvailable: () => true,
        encryptString: (value: string) => Buffer.from(value, 'utf8'),
        decryptString: (value: Buffer) => value.toString('utf8'),
      },
    };
  }
  return originalLoad.apply(this, [request, parent, isMain]);
};
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'addon-group-no-limit-secret';

const request = require('supertest');
const express = require('express');
const expressRateLimit = require('express-rate-limit');
const { initTestDb, seedOwnerUser, closeDatabase } = require('./helpers/test-setup');
const { upsertSettings } = require('../main/db');
const { requireAuth } = require('../main/server');
const { registerRoutes } = require('../main/routes');
const { changeContextMiddleware } = require('../main/services/change-context');
const { releaseScheduledOrder } = require('../main/services/scheduled-orders');
const { buildPublicMenu } = require('../main/services/gateway/menu');
const { buildPartnerMenuSnapshot } = require('../main/services/partners/menu-snapshot');

type Bounds = {
  is_required?: boolean;
  min_selection?: number;
  max_selection: number;
  allow_multiple_quantities?: boolean;
};

async function main() {
  const db = initTestDb();
  const owner = seedOwnerUser(db);
  upsertSettings({ scheduled_orders_enabled: 'true' });
  const app = express();
  app.use(express.json());
  app.use(expressRateLimit({ windowMs: 60 * 1000, limit: 1000 }));
  app.use(requireAuth);
  app.use(changeContextMiddleware('pos'));
  registerRoutes(app);
  const call = (method: string, url: string, body?: unknown) =>
    (request(app) as any)[method](url).set(owner.authHeader).send(body);

  let sequence = 0;
  /** A product linked to one group of three add-ons, created through the real API. */
  const createGroup = async (bounds: Bounds) => {
    sequence += 1;
    const created = await call('post', '/api/addon-groups', {
      name: `Group ${sequence}`,
      ...bounds,
      addons: ['A', 'B', 'C'].map((name) => ({ name, price: 1 })),
    });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const group = created.body.addon_group;
    const productId = `product-${sequence}`;
    db.prepare('INSERT INTO products (id, name, price) VALUES (?, ?, 10)').run(
      productId,
      `Product ${sequence}`,
    );
    db.prepare('INSERT INTO addon_group_product (product_id, addon_group_id) VALUES (?, ?)').run(
      productId,
      group.id,
    );
    return { productId, group, ids: group.addons.map((addon: { id: string }) => addon.id) };
  };
  const order = (
    productId: string,
    addons: { id: string; quantity: number }[],
    extra: Record<string, unknown> = {},
  ) =>
    call('post', '/api/orders', {
      type: 'takeaway',
      items: [{ product_id: productId, quantity: 1, addons }],
      ...extra,
    });
  const pick = (ids: string[], quantity = 1) => ids.map((id) => ({ id, quantity }));

  const cases: [string, () => Promise<void>][] = [
    [
      'optional group: none, one, several and repeated add-ons are accepted',
      async () => {
        const { productId, ids } = await createGroup({
          max_selection: 0,
          allow_multiple_quantities: true,
        });
        for (const addons of [[], pick(ids.slice(0, 1)), pick(ids), pick(ids, 5)]) {
          const res = await order(productId, addons);
          assert.equal(res.status, 201, JSON.stringify(res.body));
        }
      },
    ],
    [
      'a positive maximum is still enforced',
      async () => {
        const { productId, ids } = await createGroup({ max_selection: 2 });
        assert.equal((await order(productId, pick(ids.slice(0, 2)))).status, 201);
        const res = await order(productId, pick(ids));
        assert.equal(res.status, 400);
        assert.match(res.body.error, /exceeds maximum allowed \(2\)/);
      },
    ],
    [
      'required group: still needs one, then has no limit',
      async () => {
        const { productId, ids } = await createGroup({ is_required: true, max_selection: 0 });
        assert.equal((await order(productId, [])).status, 400);
        for (const addons of [pick(ids.slice(0, 1)), pick(ids)]) {
          const res = await order(productId, addons);
          assert.equal(res.status, 201, JSON.stringify(res.body));
        }
      },
    ],
    [
      'minimum above 0: the minimum is enforced without a maximum',
      async () => {
        const { productId, ids } = await createGroup({ min_selection: 2, max_selection: 0 });
        assert.equal((await order(productId, pick(ids.slice(0, 1)))).status, 400);
        assert.equal((await order(productId, pick(ids.slice(0, 2)))).status, 201);
        assert.equal((await order(productId, pick(ids))).status, 201);
      },
    ],
    [
      'an existing group can be changed to no limit, but not to a maximum below its minimum',
      async () => {
        const { group } = await createGroup({ min_selection: 2, max_selection: 3 });
        const url = `/api/addon-groups/${group.id}`;
        assert.equal((await call('put', url, { max_selection: 1 })).status, 400);
        const res = await call('put', url, { max_selection: 0 });
        assert.equal(res.status, 200, JSON.stringify(res.body));
        const added = await call('post', `${url}/addons`, { name: 'D', price: 1 });
        assert.equal(added.status, 201, JSON.stringify(added.body));
      },
    ],
    [
      'a scheduled order is released when its group becomes no limit',
      async () => {
        const { productId, group, ids } = await createGroup({ max_selection: 3 });
        const created = await order(productId, pick(ids), {
          scheduled_for: new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 16),
        });
        assert.equal(created.status, 201, JSON.stringify(created.body));
        db.prepare('UPDATE addon_groups SET max_selection = 0 WHERE id = ?').run(group.id);
        const released = await releaseScheduledOrder(db, created.body.order.id, {
          trigger: 'manual',
          actorUserId: owner.userId,
        });
        assert.equal(released.outcome, 'released', JSON.stringify(released));
      },
    ],
    [
      'CSV import accepts a minimum with no maximum',
      async () => {
        const res = await call('post', '/api/menu-csv/import/addons', {
          csv: [
            'group_name,addon_name,price,group_required,group_min_select,group_max_select',
            'CSV group,One,1,yes,2,0',
            'CSV group,Two,1,yes,2,0',
          ].join('\n'),
        });
        assert.equal(res.body.failed, 0, JSON.stringify(res.body));
        const saved = db
          .prepare('SELECT min_selection, max_selection FROM addon_groups WHERE name = ?')
          .get('CSV group');
        assert.deepEqual({ ...saved }, { min_selection: 2, max_selection: 0 });
      },
    ],
    [
      'online ordering and partner menus publish no limit as null',
      async () => {
        const unlimited = await createGroup({ max_selection: 0 });
        const limited = await createGroup({ max_selection: 2 });
        const snapshot = buildPartnerMenuSnapshot();
        for (const groups of [buildPublicMenu().addon_groups, snapshot.modifier_groups]) {
          const maximum = (id: string) =>
            groups.find((group: { id: string }) => group.id === id).max_selection;
          assert.equal(maximum(unlimited.group.id), null);
          assert.equal(maximum(limited.group.id), 2);
        }
      },
    ],
  ];

  let failures = 0;
  for (const [name, run] of cases) {
    try {
      await run();
      console.log(`  ✓ ${name}`);
    } catch (error) {
      failures += 1;
      console.error(`  ✗ ${name}: ${(error as Error).message}`);
    }
  }
  closeDatabase();
  fs.rmSync(testDir, { recursive: true, force: true });
  assert.equal(failures, 0, `${failures} of ${cases.length} cases failed`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
