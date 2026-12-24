/**
 * POST /api/orders with type drive_through: snapshot saved, on_payment allowed, delivery still
 * refused, unknown type refused, takeaway untouched, bad vehicle refused, KDS chip hides the plate.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/drive-through-orders-api.test.ts
 */
const Module = require('module');
const expressRateLimit = require('express-rate-limit');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-dt-orders-'));
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron')
    return { app: { isPackaged: true, getPath: () => testDir, getVersion: () => 'test' } };
  return originalLoad.apply(this, arguments as any);
};
process.env.JWT_SECRET = 'test-secret-dt-orders';

const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const { WebSocket } = require('ws');
const { startKdsServer, stopKdsServer, getKdsPort } = require('../main/kds-server');
const { initDatabase, getDatabase, closeDatabase, now } = require('../main/db');
const { getJWTSecret } = require('../main/routes/auth');
const { orderRoutes } = require('../main/routes/orders');
const { customerRoutes } = require('../main/routes/customers');
const { orderTypeReportRoutes } = require('../main/routes/order-type-report');
const { driveThroughRoutes } = require('../main/routes/drive-through');
const { dtKds, driveThroughTicketFields } = require('../main/services/drive-through');
const { receiptExtraLines } = require('../main/services/receipt-extra-lines');
const { renderKotViaDocument } = require('../main/printers/document-kot');
const { assertOrThrow, assertEqualOrThrow } = require('./helpers/test-setup');

async function main() {
  initDatabase();
  const db = getDatabase();
  const ts = now();
  const setting = (k: string, v: string) =>
    db
      .prepare(
        `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      )
      .run(k, v, ts);
  setting('country', 'IN');
  setting('timezone', 'Asia/Kolkata');
  db.prepare(
    `INSERT INTO users (id, name, email, password, role, is_active, created_at, updated_at)
     VALUES ('o1', 'Owner', 'o1@test.local', ?, 'owner', 1, ?, ?)`,
  ).run(bcrypt.hashSync('pw', 10), ts, ts);
  db.prepare(`INSERT INTO categories (id, name, sort_order) VALUES ('c1', 'Test', 1)`).run();
  db.prepare(
    `INSERT INTO products (id, category_id, name, price, is_active, sort_order) VALUES ('p1', 'c1', 'Coffee', 100, 1, 1)`,
  ).run();

  const app = express();
  app.use(expressRateLimit({ windowMs: 60 * 1000, limit: 1000 }));
  app.use(express.json());
  app.use((req: any, _res: any, next: any) => {
    req.user = jwt.verify(String(req.headers.authorization).split(' ')[1], getJWTSecret());
    next();
  });
  app.use('/api/orders', orderRoutes);
  app.use('/api/drive-through', driveThroughRoutes);
  app.use('/api/customers', customerRoutes);
  app.use('/api/reports/order-types', orderTypeReportRoutes);
  const token = jwt.sign({ userId: 'o1', email: 'o1@test.local', role: 'owner' }, getJWTSecret(), {
    expiresIn: '1h',
  });
  const auth = { Authorization: `Bearer ${token}` };
  const create = (body: any) => request(app).post('/api/orders').set(auth).send(body);
  const items = [{ product_id: 'p1', quantity: 1 }];
  const check = (n: string) => console.log(`  ✓ ${n}`);

  const ok = await create({
    type: 'drive_through',
    items,
    drive_through: {
      lane: '1',
      call_out_name: 'Sam',
      vehicle_colour: 'Blue',
      vehicle_plate: 'XY 99',
    },
  });
  assertEqualOrThrow(
    ok.status,
    201,
    `drive-through order created: ${JSON.stringify(ok.body).slice(0, 200)}`,
  );
  const id = Number(ok.body.order?.id ?? ok.body.id);
  const snap: any = db.prepare('SELECT * FROM order_drive_through WHERE order_id = ?').get(id);
  assertEqualOrThrow(snap.call_out_name, 'Sam', 'snapshot saved');
  assertEqualOrThrow(snap.vehicle_plate, 'XY 99', 'plate stored');
  assertEqualOrThrow(
    (db.prepare('SELECT type FROM orders WHERE id = ?').get(id) as any).type,
    'drive_through',
    'type',
  );
  assertEqualOrThrow(
    dtKds(db, [{ id, type: 'drive_through' }])(id).drive_through.vehicle,
    'Blue',
    'kds chip',
  );
  check('drive-through order with snapshot');

  const kotText = (printPlate: boolean) => {
    setting(
      'drive_through_config',
      JSON.stringify({ enabled: true, show_plate: true, print_plate: printPlate }),
    );
    const order = { id, type: 'drive_through', order_number: 'ORD-1', created_at: ts, items: [] };
    const merged = { ...order, ...driveThroughTicketFields(db, order, 'Lane', 'Car number') };
    const out = renderKotViaDocument(
      merged,
      [{ product_name: 'Coffee', quantity: 1, status: 'pending' }],
      'Kitchen',
      {
        columns: 48,
        language: 'en',
        useUnicode: false,
        arabicShaping: false,
        cutMode: 'full',
      },
    );
    return out.lines.join('\n');
  };
  const withoutPlate = kotText(false);
  assertOrThrow(withoutPlate.includes('Lane 1'), 'lane printed');
  assertOrThrow(withoutPlate.includes('Blue'), 'car printed');
  assertOrThrow(withoutPlate.includes('Sam'), 'call-out name printed');
  assertOrThrow(!withoutPlate.includes('XY 99'), 'plate hidden by default');
  assertOrThrow(!withoutPlate.includes('Car number'), 'no plate label when off');
  const withPlate = kotText(true).replace(/\{[A-Z_/]+\}/g, '');
  assertOrThrow(
    withPlate.split('\n').some((l: string) => l.trim() === 'Car number: XY 99'),
    'plate on its own labelled line',
  );
  assertOrThrow(!withPlate.split('\n').some((l: string) => /Lane 1.*XY 99/.test(l)), 'not inline');
  const kdsOn = dtKds(db, [{ id, type: 'drive_through' }])(id).drive_through;
  assertEqualOrThrow(kdsOn.plate, 'XY 99', 'kds plate when on');
  kotText(false);
  const kdsOff = dtKds(db, [{ id, type: 'drive_through' }])(id).drive_through;
  assertEqualOrThrow(kdsOff.plate, null, 'kds plate null when off');
  assertOrThrow(!JSON.stringify(kdsOff).includes('XY 99'), 'kds payload has no plate when off');
  check('kitchen ticket lines');

  const bare = await create({ type: 'drive_through', items });
  assertEqualOrThrow(bare.status, 201, 'no capture fields required');
  check('all capture fields optional');

  const off = await create({ type: 'drive_through', items, dispatch_policy: 'on_payment' });
  assertEqualOrThrow(off.status, 409, 'on_payment needs multi-counter enabled, as for takeaway');
  setting('multi_counter_enabled', 'true');
  const pay = await create({ type: 'drive_through', items, dispatch_policy: 'on_payment' });
  assertEqualOrThrow(
    pay.status,
    201,
    `on_payment allowed: ${JSON.stringify(pay.body).slice(0, 200)}`,
  );
  const del = await create({ type: 'delivery', items, dispatch_policy: 'on_payment' });
  assertEqualOrThrow(del.status, 400, 'delivery on_payment still refused');
  const bad = await create({ type: 'curbside', items });
  assertEqualOrThrow(bad.status, 400, 'unknown type refused');
  const badVehicle = await create({
    type: 'drive_through',
    items,
    drive_through: { customer_vehicle_id: 'nope' },
  });
  assertEqualOrThrow(badVehicle.status, 400, 'bad vehicle refused');
  check('validation');

  const take = await create({ type: 'takeaway', items, drive_through: { lane: '9' } });
  assertEqualOrThrow(take.status, 201, 'takeaway created');
  const tid = Number(take.body.order?.id ?? take.body.id);
  assertEqualOrThrow(
    db.prepare('SELECT 1 FROM order_drive_through WHERE order_id = ?').get(tid),
    undefined,
    'no snapshot for takeaway',
  );
  check('takeaway untouched');

  const arrived = await request(app).post(`/api/drive-through/orders/${id}/arrived`).set(auth);
  assertEqualOrThrow(arrived.status, 200, 'arrived');
  assertOrThrow(!!arrived.body.driveThrough.arrived_at, 'arrived stamp');
  const stats = await request(app).get('/api/drive-through/stats').set(auth);
  assertEqualOrThrow(stats.status, 200, 'stats');
  assertOrThrow(stats.body.waiting.length >= 1, 'waiting cars listed');
  check('stage and stats routes');

  db.prepare("DELETE FROM settings WHERE key = 'drive_through_config'").run();
  const rep = await request(app).get('/api/reports/order-types').set(auth);
  assertEqualOrThrow(rep.status, 200, 'order type report');
  const types = rep.body.orderTypes.map((r: any) => r.type);
  assertOrThrow(types.includes('drive_through') && types.includes('takeaway'), 'both types listed');
  const dtRow = rep.body.orderTypes.find((r: any) => r.type === 'drive_through');
  assertEqualOrThrow(dtRow.orders, 3, 'three drive-through orders counted');
  check('order type breakdown');

  const cfg0 = await request(app).get('/api/drive-through/config').set(auth);
  assertEqualOrThrow(cfg0.body.config.enabled, false, 'disabled by default');
  const cfg1 = await request(app)
    .put('/api/drive-through/config')
    .set(auth)
    .send({ enabled: true, show_plate: true });
  assertEqualOrThrow(cfg1.body.config.enabled, true, 'enabled');
  assertEqualOrThrow(cfg1.body.config.print_plate, true, 'asking for the plate also shows it');
  const optOut = await request(app)
    .put('/api/drive-through/config')
    .set(auth)
    .send({ print_plate: false });
  assertEqualOrThrow(
    `${optOut.body.config.show_plate}/${optOut.body.config.print_plate}`,
    'true/false',
    'showing the plate can be turned off on its own',
  );
  const unrelated = await request(app)
    .put('/api/drive-through/config')
    .set(auth)
    .send({ show_plate: true, alert_minutes: 5 });
  assertEqualOrThrow(unrelated.body.config.print_plate, false, 'a later save keeps the opt-out');
  const cfgBad = await request(app)
    .put('/api/drive-through/config')
    .set(auth)
    .send({ enabled: 'yes' });
  assertEqualOrThrow(cfgBad.status, 400, 'non-boolean refused');
  check('drive-through config');

  const imp = (csv: string) =>
    request(app).post('/api/customers/import-csv').set(auth).send({ csv });
  const legacy = await imp('name,phone\nOld Timer,+919876500001\n');
  assertEqualOrThrow(legacy.body.created, 1, 'old CSV without new columns still imports');
  const rich = await imp(
    'name,phone,birthday,anniversary,nickname,dietary note\nNew One,+919876500002,--03-14,2015-06-01,Newbie,No nuts\nBad Date,+919876500003,2999-01-01,,,\n',
  );
  assertEqualOrThrow(rich.body.created, 1, 'valid profile row imported');
  assertEqualOrThrow(rich.body.invalid, 1, 'future birthday row rejected');
  const row: any = db.prepare("SELECT * FROM customers WHERE name = 'New One'").get();
  assertEqualOrThrow(row.birthday, '--03-14', 'birthday stored date-only');
  assertEqualOrThrow(row.nickname, 'Newbie', 'nickname stored');
  assertEqualOrThrow(row.marketing_consent ?? null, null, 'consent is never imported');
  check('customer CSV profile columns');

  const dtConfig = (patch: object) =>
    request(app).put('/api/drive-through/config').set(auth).send(patch);
  for (const patch of [
    { required_fields: ['plate'] },
    { required_fields: 'lane' },
    { alert_minutes: -1 },
    { alert_minutes: 2.5 },
    { alert_minutes: 241 },
  ]) {
    assertEqualOrThrow((await dtConfig(patch)).status, 400, `refused ${JSON.stringify(patch)}`);
  }
  await dtConfig({ required_fields: ['lane', 'vehicle_make'], alert_minutes: 1 });
  const missing = await create({ type: 'drive_through', items, drive_through: { lane: '2' } });
  assertEqualOrThrow(missing.status, 400, 'required make enforced');
  const complete = await create({
    type: 'drive_through',
    items,
    drive_through: { lane: '2', vehicle_model: 'Swift', vehicle_plate: 'ZZ 11' },
  });
  assertEqualOrThrow(complete.status, 201, 'model satisfies the make requirement');
  const cid = Number(complete.body.order?.id ?? complete.body.id);
  check('owner-required fields');

  db.prepare(
    "UPDATE order_drive_through SET arrived_at = '2000-01-01 00:00:00' WHERE order_id = ?",
  ).run(cid);
  await dtConfig({ show_plate: true, print_plate: true });
  const queue = await request(app).get('/api/drive-through/queue').set(auth);
  assertEqualOrThrow(queue.body.alert_minutes, 1, 'alert threshold');
  const car = queue.body.cars.find((c: any) => c.order_id === cid);
  assertOrThrow(!!car && car.lane === '2' && car.waiting_seconds > 60, 'waiting car listed');
  assertEqualOrThrow(car.plate, 'ZZ 11', 'queue carries the plate while it is shown');
  await dtConfig({ show_plate: true, print_plate: false });
  const hidden = await request(app).get('/api/drive-through/queue').set(auth);
  assertOrThrow(!JSON.stringify(hidden.body).includes('ZZ 11'), 'queue hides the plate when off');
  assertEqualOrThrow(hidden.body.cars[0].plate, null, 'queue plate is null when off');
  await dtConfig({ show_plate: true, print_plate: true });

  const snapshot = () => request(app).get(`/api/drive-through/orders/${cid}`).set(auth);
  await dtConfig({ print_plate: false });
  assertOrThrow(!JSON.stringify((await snapshot()).body).includes('ZZ 11'), 'plate withheld');
  const billLines = () => receiptExtraLines(db, { id: cid, type: 'drive_through' }, 'en').join('|');
  assertOrThrow(billLines().includes('2') && billLines().includes('Swift'), 'bill lane and car');
  assertOrThrow(!billLines().includes('ZZ 11'), 'bill hides the plate by default');
  await dtConfig({ show_plate: true, print_plate: true });
  assertEqualOrThrow((await snapshot()).body.driveThrough.print_plate, 'ZZ 11', 'print plate');
  assertOrThrow(billLines().includes('ZZ 11'), 'bill prints the plate when enabled');
  assertOrThrow(
    receiptExtraLines(db, { id: cid, type: 'drive_through' }, 'en').includes('Car number: ZZ 11'),
    'bill plate is its own labelled line',
  );

  // Config coupling: print implies ask, ask off implies print off, contradictions resolve on.
  const flags = async (patch: object) => {
    const res = await dtConfig(patch);
    return `${res.body.config.show_plate}/${res.body.config.print_plate}`;
  };
  await dtConfig({ show_plate: false, print_plate: false });
  assertEqualOrThrow(await flags({ print_plate: true }), 'true/true', 'print turns ask on');
  assertEqualOrThrow(await flags({ show_plate: false }), 'false/false', 'ask off turns print off');
  assertEqualOrThrow(
    await flags({ show_plate: false, print_plate: true }),
    'true/true',
    'contradictory pair resolves to both on',
  );
  const stored = JSON.parse(
    (db.prepare("SELECT value FROM settings WHERE key = 'drive_through_config'").get() as any)
      .value,
  );
  assertOrThrow(stored.show_plate === true && stored.print_plate === true, 'stored is normalised');
  setting('drive_through_config', JSON.stringify({ enabled: true, print_plate: true }));
  assertEqualOrThrow(
    (await request(app).get('/api/drive-through/config').set(auth)).body.config.show_plate,
    true,
    'a legacy config (print on, ask off) now asks',
  );

  // A plate-only order prints, shows and queues the plate.
  await dtConfig({ required_fields: [] });
  const only = await create({
    type: 'drive_through',
    items,
    drive_through: { vehicle_plate: 'ONLY 1' },
  });
  assertEqualOrThrow(only.status, 201, 'plate-only order');
  const oid = Number(only.body.order?.id ?? only.body.id);
  const onlyOrder = {
    id: oid,
    type: 'drive_through',
    order_number: 'O',
    created_at: ts,
    items: [],
  };
  assertOrThrow(
    driveThroughTicketFields(db, onlyOrder, 'Lane', 'Car number').special_instructions ===
      'Car number: ONLY 1',
    'plate-only ticket line',
  );
  assertOrThrow(
    receiptExtraLines(db, { id: oid, type: 'drive_through' }, 'en').join('|') ===
      'Car number: ONLY 1',
    'plate-only bill line',
  );
  assertEqualOrThrow(
    (await request(app).get(`/api/drive-through/orders/${oid}`).set(auth)).body.driveThrough
      .print_plate,
    'ONLY 1',
    'plate-only snapshot',
  );
  await dtConfig({ print_plate: false, show_plate: true });
  assertEqualOrThrow(
    Object.keys(driveThroughTicketFields(db, onlyOrder, 'Lane', 'Car number')).length,
    0,
    'plate-only ticket empty when off',
  );
  await dtConfig({ show_plate: true, print_plate: true });

  // An open kitchen screen gains and loses the plate as soon as the owner changes the setting.
  await startKdsServer();
  const ws = new WebSocket(`ws://127.0.0.1:${getKdsPort()}/kds`);
  try {
    const seen: string[] = [];
    ws.on('message', (raw: any) => seen.push(String(raw)));
    const nextSnapshot = async (label: string) => {
      for (let i = 0; i < 100; i++) {
        const found = seen.find((m) => m.includes('"call_out_name"'));
        if (found) {
          seen.length = 0;
          return found;
        }
        await new Promise((resolve) => setTimeout(resolve, 30));
      }
      throw new Error(`no KDS snapshot: ${label}`);
    };
    await new Promise((resolve, reject) => ws.once('open', resolve).once('error', reject));
    ws.send(JSON.stringify({ type: 'auth', token }));
    assertOrThrow((await nextSnapshot('connect')).includes('ZZ 11'), 'KDS shows the plate');
    await dtConfig({ print_plate: false });
    assertOrThrow(!(await nextSnapshot('off')).includes('ZZ 11'), 'KDS drops the plate at once');
    await dtConfig({ print_plate: true });
    assertOrThrow((await nextSnapshot('on')).includes('ZZ 11'), 'KDS regains the plate at once');
    check('open kitchen screen follows the plate setting');
  } finally {
    ws.terminate();
    await stopKdsServer();
  }

  await request(app).post(`/api/drive-through/orders/${cid}/handed-off`).set(auth);
  const after = await request(app).get('/api/drive-through/queue').set(auth);
  assertOrThrow(!after.body.cars.some((c: any) => c.order_id === cid), 'handed-off car leaves');
  check('queue, snapshot and bill lines');

  closeDatabase();
  console.log('all drive-through order api checks passed');
}
main().catch((e) => {
  console.error(e);
  process.exit(1);
});
