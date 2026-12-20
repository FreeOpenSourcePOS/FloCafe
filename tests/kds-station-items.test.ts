/**
 * KDS stations that pick single menu items: a station limited to items has no categories and must
 * still show only its items, on the main API and on the standalone KDS server, and refuse status
 * changes on anything else. Also covers every-item stations, per-user category limits and an item
 * shared by two stations.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/kds-station-items.test.ts
 */
import request from 'supertest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const Module = require('module');
const originalLoad = Module._load;
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-kds-station-items-'));
Module._load = function (requestName: string, parent: unknown, isMain: boolean) {
  if (requestName === 'electron') {
    return { app: { isPackaged: true, getPath: () => testDir, getVersion: () => 'test' } };
  }
  return originalLoad.apply(this, arguments as any);
};
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-kds-station-items';

const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const { startKdsServer, stopKdsServer, getKdsPort } =
  require('../main/kds-server') as typeof import('../main/kds-server');
const { initDatabase, closeDatabase, getDatabase, now, getKdsStationRoutingScope } =
  require('../main/db') as typeof import('../main/db');
const {
  createApp,
  startServer,
  assertOrThrow,
  assertEqualOrThrow,
} = require('./helpers/test-setup');
const { kdsRoutes } = require('../main/routes/kds');
const { buildActiveOrdersSnapshot } = require('../main/services/kds');
const { orderItemRoutes } = require('../main/routes/order-items');
const { getJWTSecret } = require('../main/routes/auth');

const PASSWORD = 'KitchenPass123!';

async function main() {
  initDatabase();
  const db = getDatabase();
  db.prepare(
    "INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES ('kds_enabled', 'true', ?)",
  ).run(now());
  const hash = bcrypt.hashSync(PASSWORD, 10);

  for (const [id, name] of [
    ['cat-a', 'Drinks'],
    ['cat-b', 'Food'],
  ]) {
    db.prepare('INSERT INTO categories (id, name, sort_order) VALUES (?, ?, 1)').run(id, name);
  }
  for (const [id, cat, name] of [
    ['pa', 'cat-a', 'Cola'],
    ['pb1', 'cat-b', 'Burger'],
    ['pb2', 'cat-b', 'Fries'],
  ]) {
    db.prepare(
      'INSERT INTO products (id, category_id, name, price, is_active, sort_order) VALUES (?, ?, ?, 5, 1, 1)',
    ).run(id, cat, name);
  }
  const station = (
    id: string,
    mode: string | null,
    cats: string[] | null,
    prods: string[] | null,
  ) =>
    db
      .prepare(
        `INSERT INTO kitchen_stations (id, name, category_ids, routing_mode, product_ids, is_active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
      )
      .run(
        id,
        id,
        cats ? JSON.stringify(cats) : null,
        mode,
        prods ? JSON.stringify(prods) : null,
        now(),
        now(),
      );
  station('s-items', 'selected', null, ['pb1']);
  station('s-items2', 'selected', ['cat-a'], ['pb1']);
  station('s-all', 'all', ['cat-a'], null);
  station('s-rest', 'rest', null, null);

  const chef = (id: string, stationId: string, cats?: string[]) => {
    db.prepare(
      `INSERT INTO users (id, name, email, password, role, is_active, station_assignments_configured, category_ids, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'chef', 1, 1, ?, ?, ?)`,
    ).run(id, id, `${id}@flo.local`, hash, cats ? JSON.stringify(cats) : null, now(), now());
    db.prepare('INSERT INTO station_users (user_id, station_id, created_at) VALUES (?, ?, ?)').run(
      id,
      stationId,
      now(),
    );
  };
  chef('chef-items', 's-items');
  chef('chef-items2', 's-items2');
  chef('chef-all', 's-all');
  chef('chef-rest', 's-rest');
  chef('chef-narrow', 's-items', ['cat-a']);

  db.prepare(
    `INSERT INTO orders (order_number, type, status, subtotal, total, created_at, updated_at) VALUES ('KDS-ITEMS-1', 'takeaway', 'pending', 15, 15, ?, ?)`,
  ).run(now(), now());
  const orderId = (
    db.prepare("SELECT id FROM orders WHERE order_number = 'KDS-ITEMS-1'").get() as any
  ).id;
  const itemIds: Record<string, number> = {};
  for (const [pid, name] of [
    ['pa', 'Cola'],
    ['pb1', 'Burger'],
    ['pb2', 'Fries'],
  ]) {
    db.prepare(
      `INSERT INTO order_items (order_id, product_id, product_name, unit_price, quantity, subtotal, tax_amount, total, status, created_at, updated_at)
       VALUES (?, ?, ?, 5, 1, 5, 0, 5, 'pending', ?, ?)`,
    ).run(orderId, pid, name, now(), now());
    itemIds[pid] = (
      db
        .prepare('SELECT id FROM order_items WHERE order_id = ? AND product_id = ?')
        .get(orderId, pid) as any
    ).id;
  }

  console.log('─── scope: items-only station is limited, not open ───');
  const scope = getKdsStationRoutingScope(db, ['s-items'], [])!;
  assertEqualOrThrow(
    JSON.stringify(scope.categoryIdsByStation['s-items']),
    '[]',
    'no categories but not unrestricted',
  );
  assertEqualOrThrow(scope.hasUnrestrictedStation, false, 'items-only station is not unrestricted');
  assertEqualOrThrow(JSON.stringify(scope.tablelessProductIds), '["pb1"]', 'its items are listed');
  assertEqualOrThrow(
    getKdsStationRoutingScope(db, ['s-all'], [])!.hasUnrestrictedStation,
    true,
    'an every-item station ignores stale categories',
  );
  assertEqualOrThrow(
    getKdsStationRoutingScope(db, ['s-rest'], [])!.hasUnrestrictedStation,
    false,
    'a saved everything-else station is not open to picked items',
  );
  db.prepare("UPDATE kitchen_stations SET routing_mode = NULL WHERE id = 's-rest'").run();
  assertEqualOrThrow(
    getKdsStationRoutingScope(db, ['s-rest'], [])!.hasUnrestrictedStation,
    true,
    'a station without a saved mode still shows everything',
  );
  db.prepare("UPDATE kitchen_stations SET routing_mode = 'rest' WHERE id = 's-rest'").run();
  const narrowed = getKdsStationRoutingScope(db, ['s-items'], ['cat-a'])!;
  assertEqualOrThrow(
    narrowed.tablelessProductIds.length,
    0,
    'a per-user category limit narrows the picked items',
  );

  const seen = (orders: any[]) =>
    orders.flatMap((o) => o.items.map((i: any) => i.product_id)).sort();

  console.log('─── standalone KDS server ───');
  await startKdsServer();
  try {
    const base = `http://127.0.0.1:${getKdsPort()}`;
    const login = async (id: string) =>
      (
        await request(base)
          .post('/api/auth/login')
          .send({ email: `${id}@flo.local`, password: PASSWORD })
      ).body.access_token as string;
    const ordersFor = async (id: string) => {
      const res = await request(base)
        .get('/api/kds/orders')
        .set('Authorization', `Bearer ${await login(id)}`);
      assertEqualOrThrow(res.status, 200, `${id} loads orders`);
      return seen(res.body.orders ?? res.body);
    };
    assertEqualOrThrow(
      (await ordersFor('chef-items')).join(),
      'pb1',
      'items-only station shows exactly its item',
    );
    assertEqualOrThrow(
      (await ordersFor('chef-items2')).join(),
      'pa,pb1',
      'categories and items add up',
    );
    assertEqualOrThrow(
      (await ordersFor('chef-all')).join(),
      'pa,pb1,pb2',
      'every-item station shows everything',
    );
    assertEqualOrThrow(
      (await ordersFor('chef-rest')).join(),
      'pb2',
      'everything-else station leaves out what other stations picked',
    );
    assertEqualOrThrow(
      (await ordersFor('chef-narrow')).join(),
      '',
      'a chef limited to other categories sees none of the picked items',
    );

    const token = await login('chef-items');
    const restToken = await login('chef-rest');
    const patch = (pid: string, tok = token) =>
      request(base)
        .patch(`/api/kds/items/${itemIds[pid]}/status`)
        .set('Authorization', `Bearer ${tok}`)
        .send({ status: 'preparing' });
    assertEqualOrThrow(
      (await patch('pb2')).status,
      403,
      'status change on an item the station did not pick is refused',
    );
    assertEqualOrThrow(
      (await patch('pa')).status,
      403,
      'status change on another category is refused',
    );
    assertEqualOrThrow(
      (await patch('pb1', restToken)).status,
      403,
      'everything-else station cannot change a picked item',
    );
    assertEqualOrThrow(
      db.prepare('SELECT status FROM order_items WHERE id = ?').get(itemIds.pb2).status,
      'pending',
      'refused change leaves the item alone',
    );
    const accepted = await patch('pb1');
    assertEqualOrThrow(
      accepted.status,
      200,
      `picked item can change (${JSON.stringify(accepted.body)})`,
    );

    console.log('─── item at two stations shares one status ───');
    assertEqualOrThrow(
      (await ordersFor('chef-items2')).join(),
      'pa,pb1',
      'second station still lists the shared item',
    );
    const shared = await request(base)
      .get('/api/kds/orders')
      .set('Authorization', `Bearer ${await login('chef-items2')}`);
    const status = shared.body.orders
      .flatMap((o: any) => o.items)
      .find((i: any) => i.product_id === 'pb1').status;
    assertEqualOrThrow(status, 'preparing', 'the other station sees the status the first one set');

    const cats = await request(base).get('/api/categories').set('Authorization', `Bearer ${token}`);
    assertEqualOrThrow(
      JSON.stringify(cats.body.categories.map((c: any) => c.id)),
      '["cat-b"]',
      'the category filter shows only the category of the picked item',
    );
    db.prepare("UPDATE order_items SET status = 'pending'").run();
  } finally {
    await stopKdsServer();
  }

  console.log('─── main API ───');
  const app = createApp({ '/api/kds': kdsRoutes, '/api/order-items': orderItemRoutes });
  const { baseUrl, server } = await startServer(app);
  try {
    const auth = (id: string) => ({
      Authorization: `Bearer ${jwt.sign({ userId: id, email: `${id}@flo.local`, role: 'chef' }, getJWTSecret(), { expiresIn: '1h' })}`,
    });
    const ordersFor = async (id: string) => {
      const res = await request(baseUrl).get('/api/kds/orders').set(auth(id));
      assertEqualOrThrow(res.status, 200, `${id} loads orders`);
      return seen(res.body.orders);
    };
    assertEqualOrThrow(
      (await ordersFor('chef-items')).join(),
      'pb1',
      'items-only station shows exactly its item',
    );
    assertEqualOrThrow(
      (await ordersFor('chef-items2')).join(),
      'pa,pb1',
      'categories and items add up',
    );
    assertEqualOrThrow(
      (await ordersFor('chef-all')).join(),
      'pa,pb1,pb2',
      'every-item station shows everything',
    );
    assertEqualOrThrow(
      (await ordersFor('chef-rest')).join(),
      'pb2',
      'everything-else station matches its ticket',
    );
    const restSnapshot = (cats: string[]) =>
      JSON.parse(buildActiveOrdersSnapshot(cats, ['s-rest'], true));
    assertEqualOrThrow(seen(restSnapshot([]).orders).join(), 'pb2', 'live snapshot matches');
    assertEqualOrThrow(restSnapshot([]).counts.pending, 1, 'live counts match');
    assertEqualOrThrow(
      seen(restSnapshot(['cat-a']).orders).join(),
      '',
      'a category limit applies on top of everything else',
    );
    assertEqualOrThrow(
      (await ordersFor('chef-narrow')).join(),
      '',
      'per-user category limits still narrow',
    );

    const display = await request(baseUrl)
      .get('/api/kds/display?station_id=s-items')
      .set(auth('chef-items'));
    assertEqualOrThrow(display.status, 200, 'station display loads');
    assertEqualOrThrow(
      JSON.stringify(display.body).includes('Fries'),
      false,
      'station display hides items it did not pick',
    );
    assertEqualOrThrow(
      JSON.stringify(display.body).includes('Burger'),
      true,
      'station display shows the picked item',
    );

    const restDisplay = JSON.stringify(
      (await request(baseUrl).get('/api/kds/display?station_id=s-rest').set(auth('chef-rest')))
        .body,
    );
    assertOrThrow(
      restDisplay.includes('Fries') && !restDisplay.includes('Burger'),
      'everything-else display leaves out picked items',
    );

    const kdsPatch = (pid: string) =>
      request(baseUrl)
        .patch(`/api/kds/items/${itemIds[pid]}/status`)
        .set(auth('chef-items'))
        .send({ status: 'preparing' });
    assertEqualOrThrow(
      (await kdsPatch('pb2')).status,
      403,
      'KDS route refuses an item the station did not pick',
    );
    const itemPatch = (pid: string) =>
      request(baseUrl)
        .patch(`/api/order-items/${itemIds[pid]}/status`)
        .set(auth('chef-items'))
        .send({ status: 'preparing' });
    assertEqualOrThrow(
      (await itemPatch('pb2')).status,
      403,
      'order-items route refuses an item the station did not pick',
    );
    assertEqualOrThrow(
      (await itemPatch('pa')).status,
      403,
      'order-items route refuses another category',
    );
    assertOrThrow([200, 204].includes((await kdsPatch('pb1')).status), 'picked item can change');
  } finally {
    server.close();
  }
  console.log('all KDS station item checks passed');
}

main().then(
  () => {
    closeDatabase();
    process.exit(0);
  },
  (error) => {
    console.error(error);
    process.exit(1);
  },
);
