/**
 * Consolidated kitchen station & KDS/KOT integration tests:
 *   - Issue #133: KDS / KOT printing settings toggles and checkout print authz.
 *   - Issue #134 (management): Kitchen station CRUD, printer link, category moves, chef assignments.
 *   - Issue #134 (routing): Station-based KOT & KDS category/subcategory routing (Scenarios A-I).
 *
 * Uses one Electron process and a cloned pre-migrated SQLite template DB so each section
 * runs against a clean database without paying 3 cold process + migration startups.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/kitchen-stations-invariants.test.ts
 */

const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-kitchen-stations-'));
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron') {
    return { app: { isPackaged: true, getPath: () => testDir, getVersion: () => 'test' } };
  }
  return originalLoad.apply(this, arguments as any);
};

process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-kitchen-stations';

const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const express = require('express');
const request = require('supertest');
const {
  initTestDb,
  createApp,
  startServer,
  seedOwnerUser,
  seedCategory,
  seedProduct,
  api,
  assert,
  assertEqual,
  getResults,
  closeDatabase,
  now,
} = require('./helpers/test-setup');
const {
  initDatabase,
  getDatabase,
  expandCategoryIdsWithSubcategories,
  getKdsStationCategoryIds,
  getKdsStationRoutingScope,
  isKdsStationItemAllowed,
} = require('../main/db');
const { settingsRoutes } = require('../main/routes/settings');
const { kdsRoutes } = require('../main/routes/kds');
const { kitchenRoutes } = require('../main/routes/kitchen');
const { kdsInfoRoutes } = require('../main/routes/kds-info');
const { kitchenStationRoutes } = require('../main/routes/kitchen-stations');
const { printerRoutes, routeItemsToStations } = require('../main/routes/printers');
const { getJWTSecret } = require('../main/routes/auth');

const templateDbPath = path.join(testDir, 'template-flo.db');

function resetDbFromTemplate(): any {
  try {
    closeDatabase();
  } catch {
    /* first call */
  }
  const liveDbPath = path.join(testDir, 'flo.db');
  for (const suffix of ['', '-wal', '-shm']) {
    const file = `${liveDbPath}${suffix}`;
    if (fs.existsSync(file)) fs.unlinkSync(file);
  }
  const marker = path.join(testDir, '.flo-db-initialized');
  if (fs.existsSync(marker)) fs.unlinkSync(marker);

  if (!fs.existsSync(templateDbPath)) {
    const db = initTestDb();
    db.pragma('wal_checkpoint(TRUNCATE)');
    closeDatabase();
    fs.copyFileSync(liveDbPath, templateDbPath);
    for (const suffix of ['-wal', '-shm']) {
      const file = `${liveDbPath}${suffix}`;
      if (fs.existsSync(file)) fs.unlinkSync(file);
    }
    initDatabase();
    return getDatabase();
  }

  fs.copyFileSync(templateDbPath, liveDbPath);
  initDatabase();
  return getDatabase();
}

function seedUser(db: any, id: string, role: string, email: string) {
  db.prepare(`
    INSERT OR REPLACE INTO users (id, name, email, password, role, pin_hash, is_active, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)
  `).run(
    id,
    `${role} user`,
    email,
    bcrypt.hashSync('testpass123', 10),
    role,
    bcrypt.hashSync('1234', 10),
    now(),
    now(),
  );
  const token = jwt.sign({ userId: id, email, role }, getJWTSecret(), { expiresIn: '1h' });
  return { Authorization: `Bearer ${token}` };
}

async function runIssue133() {
  console.log('\n=== Section 1: Issue #133 — KDS / KOT printing toggles ===');
  const db = resetDbFromTemplate();
  const ownerAuth = seedUser(db, 'issue133-owner', 'owner', 'issue133-owner@test.local');
  const cashierAuth = seedUser(db, 'issue133-cashier', 'cashier', 'issue133-cashier@test.local');
  const waiterAuth = seedUser(db, 'issue133-server', 'server', 'issue133-server@test.local');
  const chefAuth = seedUser(db, 'issue133-chef', 'chef', 'issue133-chef@test.local');

  const app = createApp({
    '/api/settings': settingsRoutes,
    '/api/kds': kdsRoutes,
    '/api/kitchen': kitchenRoutes,
    '/api/kds-info': kdsInfoRoutes,
    '/api/printers': printerRoutes,
  });

  console.log('\n1. Defaults match pre-toggle always-on behavior');
  const kdsDefault = await request(app).get('/api/settings/kds_enabled').set(ownerAuth);
  assertEqual(kdsDefault.status, 200, 'GET /api/settings/kds_enabled succeeds');
  assertEqual(kdsDefault.body.setting?.value, 'true', 'kds_enabled defaults to "true"');

  const kotDefault = await request(app).get('/api/settings/kot_printing_enabled').set(ownerAuth);
  assertEqual(kotDefault.status, 200, 'GET /api/settings/kot_printing_enabled succeeds');
  assertEqual(kotDefault.body.setting?.value, 'true', 'kot_printing_enabled defaults to "true"');

  console.log('\n1b. Cashiers can reach checkout print handlers, but not printer management');
  const cashierBillRes = await request(app)
    .post('/api/printers/print-bill')
    .set(cashierAuth)
    .send({ billId: 999999 });
  assertEqual(cashierBillRes.status, 400, 'cashier reaches POST /api/printers/print-bill handler');
  assertEqual(
    cashierBillRes.body.error,
    'No default printer configured. Add a printer in Settings.',
    'cashier print-bill fails at printer validation, not role gating',
  );

  const cashierKotRes = await request(app)
    .post('/api/printers/print-kot')
    .set(cashierAuth)
    .send({ orderId: 999999 });
  assertEqual(cashierKotRes.status, 400, 'cashier reaches POST /api/printers/print-kot handler');
  assertEqual(
    cashierKotRes.body.error,
    'No default printer configured. Add a printer in Settings.',
    'cashier print-kot fails at printer validation, not role gating',
  );

  assertEqual(
    (await request(app).post('/api/printers/print-bill').set(waiterAuth).send({ billId: 999999 }))
      .status,
    403,
    'server remains forbidden from POST /api/printers/print-bill',
  );
  const waiterKotRes = await request(app)
    .post('/api/printers/print-kot')
    .set(waiterAuth)
    .send({ orderId: 999999 });
  assertEqual(waiterKotRes.status, 400, 'server reaches POST /api/printers/print-kot handler');
  assertEqual(
    waiterKotRes.body.error,
    'No default printer configured. Add a printer in Settings.',
    'server print-kot fails at printer validation, not role gating',
  );
  assertEqual(
    (await request(app).post('/api/printers/print-bill').send({ billId: 999999 })).status,
    401,
    'unauthenticated POST /api/printers/print-bill remains rejected',
  );
  assertEqual(
    (await request(app).post('/api/printers/print-kot').send({ orderId: 999999 })).status,
    401,
    'unauthenticated POST /api/printers/print-kot remains rejected',
  );
  assertEqual(
    (await request(app).post('/api/printers').set(cashierAuth).send({})).status,
    403,
    'cashier remains forbidden from printer management',
  );

  console.log('\n2. KDS enabled — endpoints reachable');
  assertEqual(
    (await request(app).get('/api/kds/orders').set(chefAuth)).status,
    200,
    'GET /api/kds/orders 200 when enabled',
  );
  assertEqual(
    (await request(app).get('/api/kds/display?station_id=none').set(chefAuth)).status,
    404,
    'GET /api/kds/display 404 for unknown station (not gated — reaches the handler)',
  );
  assertEqual(
    (await request(app).get('/api/kitchen/orders').set(chefAuth)).status,
    200,
    'GET /api/kitchen/orders 200 when enabled',
  );
  assertEqual(
    (await request(app).get('/api/kds-info').set(chefAuth)).status,
    200,
    'GET /api/kds-info 200 when enabled',
  );
  assertEqual(
    (await request(app).get('/api/kds/pairing').set(chefAuth)).status,
    200,
    'GET /api/kds/pairing 200 when enabled',
  );

  const pairingRes = await request(app).post('/api/kds/pairing').set(ownerAuth).send({});
  assertEqual(pairingRes.status, 201, 'POST /api/kds/pairing 201 when enabled');
  const tokenCountBefore = db.prepare('SELECT COUNT(*) as c FROM kds_pairing_tokens').get().c;
  assert(tokenCountBefore > 0, 'a pairing token row exists before disabling KDS');

  console.log('\n3. kds_enabled = false — REST endpoints 403, pairing/websocket-style 404');
  const disableKds = await request(app)
    .put('/api/settings/kds_enabled')
    .set(ownerAuth)
    .send({ value: 'false' });
  assertEqual(disableKds.status, 200, 'PUT /api/settings/kds_enabled false succeeds');

  const ordersRes = await request(app).get('/api/kds/orders').set(chefAuth);
  assertEqual(ordersRes.status, 403, 'GET /api/kds/orders 403 when KDS disabled');
  assertEqual(
    ordersRes.body.error,
    'KDS is disabled for this business',
    'GET /api/kds/orders has a clear error message',
  );

  const displayRes = await request(app).get('/api/kds/display?station_id=none').set(chefAuth);
  assertEqual(displayRes.status, 403, 'GET /api/kds/display 403 when KDS disabled');

  const statusRes = await request(app)
    .patch('/api/kds/items/1/status')
    .set(chefAuth)
    .send({ status: 'preparing' });
  assertEqual(statusRes.status, 403, 'PATCH /api/kds/items/:id/status 403 when KDS disabled');

  const kitchenRes = await request(app).get('/api/kitchen/orders').set(chefAuth);
  assertEqual(kitchenRes.status, 403, 'GET /api/kitchen/orders 403 when KDS disabled');
  assertEqual(
    kitchenRes.body.error,
    'KDS is disabled for this business',
    'GET /api/kitchen/orders has a clear error message',
  );

  const kdsInfoRes = await request(app).get('/api/kds-info').set(chefAuth);
  assertEqual(kdsInfoRes.status, 403, 'GET /api/kds-info 403 when KDS disabled');

  const pairingGetRes = await request(app).get('/api/kds/pairing').set(chefAuth);
  assertEqual(
    pairingGetRes.status,
    404,
    'GET /api/kds/pairing 404 when KDS disabled (pretend it does not exist)',
  );

  const pairingPostRes = await request(app).post('/api/kds/pairing').set(ownerAuth).send({});
  assertEqual(pairingPostRes.status, 404, 'POST /api/kds/pairing 404 when KDS disabled');

  const pairingWrongRoleRes = await request(app).get('/api/kds/pairing').set(ownerAuth);
  assertEqual(
    pairingWrongRoleRes.status,
    404,
    'GET /api/kds/pairing still 404 for an allowed role when KDS disabled',
  );

  console.log('\n4. Disabling KDS invalidates outstanding pairing tokens');
  const tokenCountAfter = db.prepare('SELECT COUNT(*) as c FROM kds_pairing_tokens').get().c;
  assertEqual(tokenCountAfter, 0, 'kds_pairing_tokens is empty after disabling KDS');

  console.log('\n5. Re-enabling KDS restores normal behavior');
  const enableKds = await request(app)
    .put('/api/settings/kds_enabled')
    .set(ownerAuth)
    .send({ value: 'true' });
  assertEqual(enableKds.status, 200, 'PUT /api/settings/kds_enabled true succeeds');
  assertEqual(
    (await request(app).get('/api/kds/orders').set(chefAuth)).status,
    200,
    'GET /api/kds/orders 200 again after re-enabling',
  );
  assertEqual(
    (await request(app).get('/api/kds/pairing').set(chefAuth)).status,
    200,
    'GET /api/kds/pairing 200 again after re-enabling',
  );

  console.log('\n6. kot_printing_enabled = false blocks POST /api/printers/print-kot');
  const disableKot = await request(app)
    .put('/api/settings/kot_printing_enabled')
    .set(ownerAuth)
    .send({ value: 'false' });
  assertEqual(disableKot.status, 200, 'PUT /api/settings/kot_printing_enabled false succeeds');

  const printKotRes = await request(app)
    .post('/api/printers/print-kot')
    .set(ownerAuth)
    .send({ orderId: 999999 });
  assertEqual(
    printKotRes.status,
    403,
    'POST /api/printers/print-kot 403 when KOT printing disabled',
  );
  assertEqual(
    printKotRes.body.error,
    'KOT printing is disabled for this business',
    'POST /api/printers/print-kot has a clear error message',
  );

  const enableKot = await request(app)
    .put('/api/settings/kot_printing_enabled')
    .set(ownerAuth)
    .send({ value: 'true' });
  assertEqual(enableKot.status, 200, 'PUT /api/settings/kot_printing_enabled true succeeds');
  const printKotAfterRes = await request(app)
    .post('/api/printers/print-kot')
    .set(ownerAuth)
    .send({ orderId: 999999 });
  assert(
    printKotAfterRes.status !== 403 ||
      printKotAfterRes.body.error !== 'KOT printing is disabled for this business',
    'POST /api/printers/print-kot no longer blocked by the KOT-disabled gate once re-enabled',
  );
}

async function runIssue134Management() {
  console.log('\n=== Section 2: Issue #134 — Station management API ===');
  const db = resetDbFromTemplate();
  const { authHeader } = seedOwnerUser(db);
  seedCategory(db, 'cat-bev', 'Beverages');
  seedCategory(db, 'cat-food', 'Food');
  db.prepare('INSERT INTO categories (id, name, is_active) VALUES (?, ?, 0)').run(
    'cat-inactive',
    'Inactive',
  );
  db.prepare(
    "INSERT INTO categories (id, name, is_active, deleted_at) VALUES (?, ?, 1, datetime('now'))",
  ).run('cat-deleted', 'Deleted');

  db.prepare(
    `INSERT INTO printers (id, name, connection_type, ip_address, port) VALUES ('pr-bar', 'Bar Printer', 'network', '192.168.1.70', 9100)`,
  ).run();
  db.prepare(
    `INSERT INTO users (id, name, email, password, role) VALUES ('u-bar-staff', 'Bar Chef', 'bar@test.com', 'x', 'chef')`,
  ).run();
  db.prepare(
    `INSERT INTO users (id, name, email, password, role) VALUES ('u-bar-staff-2', 'Bar Chef 2', 'bar2@test.com', 'x', 'chef')`,
  ).run();

  const app = express();
  app.use(express.json());
  app.use((req: any, res: any, next: any) => {
    const h = req.headers.authorization;
    if (!h?.startsWith('Bearer ')) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    try {
      req.user = jwt.verify(h.split(' ')[1], getJWTSecret());
      next();
    } catch {
      res.status(401).json({ error: 'Invalid token' });
    }
  });
  app.use('/api/kitchen-stations', kitchenStationRoutes);
  app.use('/api/printers', printerRoutes);

  const { baseUrl, server } = await startServer(app);
  try {
    let stationId: string;

    console.log('\n─── Scenario A: creating a station assigns a real id ───');
    {
      const res = await api(baseUrl, '/api/kitchen-stations', {
        method: 'POST',
        body: { name: 'Bar', category_ids: ['cat-bev'], printer_id: 'pr-bar' },
        headers: authHeader,
      });
      assertEqual(res.status, 201, 'A: station created');
      assert(!!res.data.kitchenStation.id, 'A: created station has a non-null id');
      assertEqual(
        res.data.kitchenStation.printer_id,
        'pr-bar',
        'A: printer_id persisted on create',
      );
      stationId = res.data.kitchenStation.id;

      const getRes = await api(baseUrl, `/api/kitchen-stations/${stationId}`, {
        headers: authHeader,
      });
      assertEqual(getRes.status, 200, 'A: created station is fetchable by its id');
      assertEqual(
        getRes.data.kitchenStation.printer.id,
        'pr-bar',
        'A: fetched station includes the linked printer object',
      );
    }

    console.log('\n─── Scenario B: printer_id must reference a real printer ───');
    {
      const res = await api(baseUrl, '/api/kitchen-stations', {
        method: 'POST',
        body: { name: 'Ghost Station', printer_id: 'does-not-exist' },
        headers: authHeader,
      });
      assertEqual(res.status, 400, 'B: rejects an unknown printer_id');

      const emptyCreate = await api(baseUrl, '/api/kitchen-stations', {
        method: 'POST',
        body: { name: 'Empty Printer', printer_id: '' },
        headers: authHeader,
      });
      assertEqual(emptyCreate.status, 400, 'B: rejects an empty printer_id on create');

      const emptyUpdate = await api(baseUrl, `/api/kitchen-stations/${stationId!}`, {
        method: 'PUT',
        body: { printer_id: '' },
        headers: authHeader,
      });
      assertEqual(emptyUpdate.status, 400, 'B: rejects an empty printer_id on update');

      const clearUpdate = await api(baseUrl, `/api/kitchen-stations/${stationId!}`, {
        method: 'PUT',
        body: { printer_id: null },
        headers: authHeader,
      });
      assertEqual(clearUpdate.status, 200, 'B: allows explicit printer clearing');
      const restoreUpdate = await api(baseUrl, `/api/kitchen-stations/${stationId!}`, {
        method: 'PUT',
        body: { printer_id: 'pr-bar' },
        headers: authHeader,
      });
      assertEqual(restoreUpdate.status, 200, 'B: allows restoring a valid printer assignment');
    }

    console.log(
      '\n─── Scenario C: selecting an assigned category moves it to the current station ───',
    );
    {
      const secondBar = await api(baseUrl, '/api/kitchen-stations', {
        method: 'POST',
        body: { name: 'Second Bar', category_ids: ['cat-bev'], printer_id: 'pr-bar' },
        headers: authHeader,
      });
      assertEqual(
        secondBar.status,
        201,
        'C: allows selecting a category assigned to another station',
      );
      assertEqual(
        secondBar.data.reassignedFrom[0].station_name,
        'Bar',
        'C: reports the station the category moved from',
      );
      const originalAfterMove = db
        .prepare('SELECT category_ids FROM kitchen_stations WHERE id = ?')
        .get(stationId) as { category_ids: string };
      assertEqual(
        originalAfterMove.category_ids,
        '[]',
        'C: removes the moved category from its previous station',
      );

      const malformed = await api(baseUrl, '/api/kitchen-stations', {
        method: 'POST',
        body: { name: 'Malformed', category_ids: 'cat-food', printer_id: 'pr-bar' },
        headers: authHeader,
      });
      assertEqual(malformed.status, 400, 'C: rejects category_ids that are not an array');

      const unknownCreate = await api(baseUrl, '/api/kitchen-stations', {
        method: 'POST',
        body: { name: 'Unknown Category', category_ids: ['cat-missing'], printer_id: 'pr-bar' },
        headers: authHeader,
      });
      assertEqual(unknownCreate.status, 400, 'C: rejects an unknown category on create');

      for (const [categoryId, label] of [
        ['cat-inactive', 'inactive'],
        ['cat-deleted', 'deleted'],
      ]) {
        const invalidCategoryCreate = await api(baseUrl, '/api/kitchen-stations', {
          method: 'POST',
          body: { name: `${label} Category`, category_ids: [categoryId], printer_id: 'pr-bar' },
          headers: authHeader,
        });
        assertEqual(invalidCategoryCreate.status, 400, `C: rejects ${label} category on create`);
        const createdStation = db
          .prepare('SELECT id FROM kitchen_stations WHERE name = ?')
          .get(`${label} Category`);
        assert(!createdStation, `C: rejected ${label} category does not create a station`);
      }

      const unknownUpdate = await api(baseUrl, `/api/kitchen-stations/${stationId!}`, {
        method: 'PUT',
        body: { category_ids: ['cat-missing'] },
        headers: authHeader,
      });
      assertEqual(unknownUpdate.status, 400, 'C: rejects an unknown category on update');

      const prep = await api(baseUrl, '/api/kitchen-stations', {
        method: 'POST',
        body: { name: 'Prep', category_ids: ['cat-food'], printer_id: 'pr-bar' },
        headers: authHeader,
      });
      assertEqual(prep.status, 201, 'C: allows an unassigned category on a new station');

      const selfUpdate = await api(baseUrl, `/api/kitchen-stations/${stationId!}`, {
        method: 'PUT',
        body: { category_ids: ['cat-bev'] },
        headers: authHeader,
      });
      assertEqual(selfUpdate.status, 200, 'C: allows moving a category back during update');

      for (const [categoryId, label] of [
        ['cat-inactive', 'inactive'],
        ['cat-deleted', 'deleted'],
      ]) {
        const invalidCategoryUpdate = await api(baseUrl, `/api/kitchen-stations/${stationId!}`, {
          method: 'PUT',
          body: { category_ids: [categoryId] },
          headers: authHeader,
        });
        assertEqual(invalidCategoryUpdate.status, 400, `C: rejects ${label} category on update`);
        const stationAfterRejectedUpdate = db
          .prepare('SELECT category_ids FROM kitchen_stations WHERE id = ?')
          .get(stationId!) as { category_ids: string };
        assertEqual(
          stationAfterRejectedUpdate.category_ids,
          '["cat-bev"]',
          `C: rejected ${label} category update preserves current assignment`,
        );
      }

      const secondBarAfterMove = db
        .prepare('SELECT category_ids FROM kitchen_stations WHERE id = ?')
        .get(secondBar.data.kitchenStation.id) as { category_ids: string };
      assertEqual(
        secondBarAfterMove.category_ids,
        '[]',
        'C: moving a category back clears it from the other station',
      );

      const movingUpdate = await api(
        baseUrl,
        `/api/kitchen-stations/${prep.data.kitchenStation.id}`,
        {
          method: 'PUT',
          body: { category_ids: ['cat-food', 'cat-bev'] },
          headers: authHeader,
        },
      );
      assertEqual(movingUpdate.status, 200, "C: update can claim another station's category");
      const originalAfterUpdate = db
        .prepare('SELECT category_ids FROM kitchen_stations WHERE id = ?')
        .get(stationId) as { category_ids: string };
      assertEqual(
        originalAfterUpdate.category_ids,
        '[]',
        'C: update removes the claimed category from the previous station',
      );

      db.prepare('UPDATE categories SET is_active = 0 WHERE id = ?').run('cat-bev');
      db.prepare("UPDATE categories SET deleted_at = datetime('now') WHERE id = ?").run('cat-food');
      const retainedRetiredCategories = await api(
        baseUrl,
        `/api/kitchen-stations/${prep.data.kitchenStation.id}`,
        {
          method: 'PUT',
          body: { name: 'Prep Updated', category_ids: ['cat-food', 'cat-bev'] },
          headers: authHeader,
        },
      );
      assertEqual(
        retainedRetiredCategories.status,
        200,
        'C: station edits can retain categories deactivated after assignment',
      );
      assertEqual(
        retainedRetiredCategories.data.kitchenStation.name,
        'Prep Updated',
        'C: unrelated station edits still persist with retired categories assigned',
      );

      const newlyAssignedRetiredCategories = await api(
        baseUrl,
        `/api/kitchen-stations/${prep.data.kitchenStation.id}`,
        {
          method: 'PUT',
          body: { category_ids: ['cat-food', 'cat-bev', 'cat-inactive', 'cat-deleted'] },
          headers: authHeader,
        },
      );
      assertEqual(
        newlyAssignedRetiredCategories.status,
        400,
        'C: update rejects newly assigned inactive or deleted categories',
      );
      const stationAfterRejectedRetiredAssignment = db
        .prepare('SELECT category_ids FROM kitchen_stations WHERE id = ?')
        .get(prep.data.kitchenStation.id) as { category_ids: string };
      assertEqual(
        stationAfterRejectedRetiredAssignment.category_ids,
        '["cat-food","cat-bev"]',
        'C: rejected retired categories preserve existing station assignments',
      );
    }

    console.log(
      '\n─── Scenario D: printer updates preserve omitted fields and protect defaults ───',
    );
    {
      const create = await api(baseUrl, '/api/printers', {
        method: 'POST',
        body: {
          name: 'Receipt Printer',
          connection_type: 'network',
          ip_address: '192.168.1.71',
          port: 9200,
          is_default: true,
        },
        headers: authHeader,
      });
      assertEqual(create.status, 201, 'C: printer created');
      const printerId = create.data.printer.id;

      const invalidType = await api(baseUrl, `/api/printers/${printerId}`, {
        method: 'PUT',
        body: { connection_type: 'serial' },
        headers: authHeader,
      });
      assertEqual(invalidType.status, 400, 'C: rejects invalid connection type on update');
      const invalidPort = await api(baseUrl, `/api/printers/${printerId}`, {
        method: 'PUT',
        body: { port: 0 },
        headers: authHeader,
      });
      assertEqual(invalidPort.status, 400, 'C: rejects invalid port on update');

      const renamed = await api(baseUrl, `/api/printers/${printerId}`, {
        method: 'PUT',
        body: { name: 'Renamed Printer' },
        headers: authHeader,
      });
      assertEqual(renamed.status, 200, 'C: partial update succeeds');
      assertEqual(renamed.data.printer.port, 9200, 'C: omitted port is preserved');
      assertEqual(renamed.data.printer.ip_address, '192.168.1.71', 'C: omitted IP is preserved');

      const second = await api(baseUrl, '/api/printers', {
        method: 'POST',
        body: { name: 'Second Printer', connection_type: 'usb' },
        headers: authHeader,
      });
      assertEqual(second.status, 201, 'C: second printer created');
      const deleted = await api(baseUrl, `/api/printers/${printerId}`, {
        method: 'DELETE',
        headers: authHeader,
      });
      assertEqual(deleted.status, 200, 'C: default printer deletion succeeds with a replacement');
      const printers = await api(baseUrl, '/api/printers', { headers: authHeader });
      assertEqual(
        printers.data.printers.filter((p: any) => p.is_default === 1).length,
        1,
        'C: replacement default is selected',
      );
      const removeSeed = await api(baseUrl, '/api/printers/pr-bar', {
        method: 'DELETE',
        headers: authHeader,
      });
      assertEqual(removeSeed.status, 200, 'C: non-default printer can be deleted');
      const soleDelete = await api(baseUrl, `/api/printers/${second.data.printer.id}`, {
        method: 'DELETE',
        headers: authHeader,
      });
      assertEqual(soleDelete.status, 409, 'C: prevents deleting the only default printer');
    }

    console.log('\n─── Scenario D2: assigning staff to a station ───');
    {
      const res = await api(baseUrl, `/api/kitchen-stations/${stationId!}/users`, {
        method: 'PUT',
        body: { user_ids: ['u-bar-staff', 'u-bar-staff-2'] },
        headers: authHeader,
      });
      assertEqual(res.status, 200, 'C: user assignment succeeds');
      assertEqual(res.data.users.length, 2, 'C: multiple chefs can share one station');
      assert(
        res.data.users.some((user: any) => user.id === 'u-bar-staff'),
        'C: first chef is assigned',
      );
      assert(
        res.data.users.some((user: any) => user.id === 'u-bar-staff-2'),
        'C: second chef is assigned',
      );

      const getRes = await api(baseUrl, `/api/kitchen-stations/${stationId!}`, {
        headers: authHeader,
      });
      assertEqual(
        getRes.data.kitchenStation.users.length,
        2,
        'C: GET station reflects all assigned chefs',
      );
    }

    console.log('\n─── Scenario E: re-assigning replaces the previous set, not additive ───');
    {
      db.prepare(
        `INSERT INTO users (id, name, email, password, role) VALUES ('u-bar-staff-3', 'Bar Chef 3', 'bar3@test.com', 'x', 'chef')`,
      ).run();
      const res = await api(baseUrl, `/api/kitchen-stations/${stationId!}/users`, {
        method: 'PUT',
        body: { user_ids: ['u-bar-staff-3'] },
        headers: authHeader,
      });
      assertEqual(res.status, 200, 'D: re-assignment succeeds');
      assertEqual(res.data.users.length, 1, 'D: exactly one user after replace');
      assertEqual(
        res.data.users[0].id,
        'u-bar-staff-3',
        'D: the new user replaced the old set, not appended',
      );
    }

    console.log('\n─── Scenario F: assigning an unknown user_id is rejected ───');
    {
      const res = await api(baseUrl, `/api/kitchen-stations/${stationId!}/users`, {
        method: 'PUT',
        body: { user_ids: ['nonexistent-user'] },
        headers: authHeader,
      });
      assertEqual(res.status, 400, 'E: rejects an unknown user_id');
    }

    console.log(
      '\n─── Scenario G: assigning a non-chef or inactive chef is rejected (issue #833) ───',
    );
    {
      db.prepare(
        `INSERT INTO users (id, name, email, password, role) VALUES ('u-cashier', 'Front Cashier', 'cashier@test.com', 'x', 'cashier')`,
      ).run();
      db.prepare(
        `INSERT INTO users (id, name, email, password, role, is_active) VALUES ('u-chef-inactive', 'Retired Chef', 'retired@test.com', 'x', 'chef', 0)`,
      ).run();

      const cashierRes = await api(baseUrl, `/api/kitchen-stations/${stationId!}/users`, {
        method: 'PUT',
        body: { user_ids: ['u-cashier'] },
        headers: authHeader,
      });
      assertEqual(cashierRes.status, 400, 'G: rejects assigning a cashier to a kitchen station');

      const inactiveChefRes = await api(baseUrl, `/api/kitchen-stations/${stationId!}/users`, {
        method: 'PUT',
        body: { user_ids: ['u-chef-inactive'] },
        headers: authHeader,
      });
      assertEqual(
        inactiveChefRes.status,
        400,
        'G: rejects assigning an inactive chef to a kitchen station',
      );

      const mixedRes = await api(baseUrl, `/api/kitchen-stations/${stationId!}/users`, {
        method: 'PUT',
        body: { user_ids: ['u-bar-staff-3', 'u-cashier'] },
        headers: authHeader,
      });
      assertEqual(mixedRes.status, 400, 'G: rejects a mixed batch containing one non-chef');

      const unchanged = await api(baseUrl, `/api/kitchen-stations/${stationId!}`, {
        headers: authHeader,
      });
      assertEqual(
        unchanged.data.kitchenStation.users.length,
        1,
        'G: rejected assignment attempts leave the existing chef assignment untouched',
      );
      assertEqual(
        unchanged.data.kitchenStation.users[0].id,
        'u-bar-staff-3',
        'G: existing assignment from Scenario E is preserved',
      );
    }
  } finally {
    server.close();
  }
}

function runIssue134Routing() {
  console.log('\n=== Section 3: Issue #134 — Station-based KOT & KDS routing ===');
  const db = resetDbFromTemplate();

  seedCategory(db, 'cat-food', 'Food');
  seedCategory(db, 'cat-bev', 'Beverages');
  seedCategory(db, 'cat-dessert', 'Desserts');
  seedProduct(db, 'prod-food', 'cat-food', 'Sandwich', 150);
  seedProduct(db, 'prod-bev', 'cat-bev', 'Cola', 40);
  seedProduct(db, 'prod-dessert', 'cat-dessert', 'Brownie', 90);

  console.log('\n─── Scenario A: no stations configured — single ticket, default printer ───');
  {
    const items = [{ product_id: 'prod-food' }, { product_id: 'prod-bev' }];
    const groups = routeItemsToStations(db, items);
    assertEqual(groups.length, 1, 'A: exactly one group');
    assertEqual(groups[0].stationName, 'Kitchen', 'A: falls back to the generic Kitchen label');
    assert(groups[0].printer === null, 'A: printer is null (caller falls back to default printer)');
    assertEqual(groups[0].items.length, 2, 'A: both items stay in the one ticket');
  }

  console.log('\n─── Scenario B: bar station configured — beverages split to bar printer ───');
  {
    db.prepare(
      `INSERT INTO printers (id, name, connection_type, ip_address, port) VALUES ('pr-bar', 'Bar Printer', 'network', '192.168.1.60', 9100)`,
    ).run();
    db.prepare(
      `INSERT INTO kitchen_stations (id, name, category_ids, printer_id, is_active) VALUES ('stn-bar', 'Bar', ?, 'pr-bar', 1)`,
    ).run(JSON.stringify(['cat-bev']));

    const items = [{ product_id: 'prod-food' }, { product_id: 'prod-bev' }];
    const groups = routeItemsToStations(db, items);
    assertEqual(groups.length, 2, 'B: two groups — bar and fallback kitchen');

    const bar = groups.find((g: any) => g.stationName === 'Bar');
    assert(!!bar, 'B: a Bar group exists');
    assertEqual(bar.items.length, 1, 'B: Bar group has exactly the beverage');
    assertEqual(bar.items[0].product_id, 'prod-bev', 'B: Bar group item is the beverage');
    assertEqual(bar.printer.id, 'pr-bar', 'B: Bar group is routed to the bar printer');

    const kitchen = groups.find((g: any) => g.stationName === 'Kitchen');
    assert(!!kitchen, 'B: unmatched food item still lands on a fallback Kitchen ticket');
    assertEqual(kitchen.items.length, 1, 'B: Kitchen group has just the food item');
    assert(kitchen.printer === null, 'B: fallback Kitchen group uses the default printer');
  }

  console.log('\n─── Scenario C: two fully-covered stations — everything routed, no fallback ───');
  {
    db.prepare(
      `INSERT INTO printers (id, name, connection_type, ip_address, port) VALUES ('pr-kitchen', 'Kitchen Printer', 'network', '192.168.1.61', 9100)`,
    ).run();
    db.prepare(
      `INSERT INTO kitchen_stations (id, name, category_ids, printer_id, is_active) VALUES ('stn-kitchen', 'Kitchen', ?, 'pr-kitchen', 1)`,
    ).run(JSON.stringify(['cat-food', 'cat-dessert']));

    const items = [
      { product_id: 'prod-food' },
      { product_id: 'prod-bev' },
      { product_id: 'prod-dessert' },
    ];
    const groups = routeItemsToStations(db, items);
    assertEqual(groups.length, 2, 'C: two groups — Kitchen and Bar, no generic fallback');
    assert(
      !groups.some((g: any) => g.printer === null),
      'C: no group falls back to the default printer',
    );

    const kitchenGroup = groups.find((g: any) => g.stationName === 'Kitchen');
    assertEqual(kitchenGroup.items.length, 2, 'C: Kitchen group has food + dessert');
    const barGroup = groups.find((g: any) => g.stationName === 'Bar');
    assertEqual(barGroup.items.length, 1, 'C: Bar group has just the beverage');
  }

  console.log('\n─── Scenario D: inactive station is ignored ───');
  {
    db.prepare(`UPDATE kitchen_stations SET is_active = 0 WHERE id = 'stn-bar'`).run();
    const items = [{ product_id: 'prod-bev' }];
    const groups = routeItemsToStations(db, items);
    assertEqual(groups.length, 1, 'D: only the fallback Kitchen group remains');
    assertEqual(
      groups[0].stationName,
      'Kitchen',
      'D: beverage falls back once its station is deactivated',
    );
    db.prepare(`UPDATE kitchen_stations SET is_active = 1 WHERE id = 'stn-bar'`).run();
  }

  console.log('\n─── Scenario E: station with no printer linked is skipped (misconfigured) ───');
  {
    db.prepare(
      `INSERT INTO kitchen_stations (id, name, category_ids, printer_id, is_active) VALUES ('stn-dessert', 'Dessert', ?, NULL, 1)`,
    ).run(JSON.stringify(['cat-dessert']));
    const items = [{ product_id: 'prod-dessert' }];
    const groups = routeItemsToStations(db, items);
    assertEqual(
      groups.length,
      1,
      'E: dessert still routes via the station that has both a printer and the category',
    );
    assertEqual(
      groups[0].stationName,
      'Kitchen',
      'E: unlinked Dessert station is ignored in favor of the configured one',
    );
  }

  console.log('\n─── Scenario F: WebUSB station printer is skipped for backend KOT routing ───');
  {
    db.prepare('UPDATE kitchen_stations SET is_active = 0').run();
    db.prepare(
      `INSERT INTO printers (id, name, connection_type, ip_address, port) VALUES ('pr-webusb', 'Browser WebUSB', 'webusb', null, null)`,
    ).run();
    db.prepare(
      `INSERT INTO kitchen_stations (id, name, category_ids, printer_id, is_active) VALUES ('stn-webusb', 'Browser Bar', ?, 'pr-webusb', 1)`,
    ).run(JSON.stringify(['cat-bev']));

    const groups = routeItemsToStations(db, [{ product_id: 'prod-bev' }]);
    assertEqual(groups.length, 1, 'F: WebUSB station falls back to one generic Kitchen group');
    assertEqual(
      groups[0].stationName,
      'Kitchen',
      'F: WebUSB station does not receive backend KOT items',
    );
    assert(
      groups[0].printer === null,
      'F: fallback group leaves printer selection to the backend fallback',
    );
  }

  console.log(
    '\n─── Scenario G: subcategory inherits parent category station & chef KDS/KOT routing ───',
  );
  {
    db.prepare(`UPDATE kitchen_stations SET is_active = 0 WHERE id = 'stn-webusb'`).run();
    db.prepare(
      `UPDATE kitchen_stations SET is_active = 1, category_ids = ? WHERE id = 'stn-bar'`,
    ).run(JSON.stringify(['cat-bev']));
    db.prepare(
      `UPDATE kitchen_stations SET is_active = 1, category_ids = ? WHERE id = 'stn-kitchen'`,
    ).run(JSON.stringify(['cat-food']));

    db.prepare(
      `INSERT INTO categories (id, name, parent_id, is_active) VALUES ('cat-bev-hot', 'Hot Beverages', 'cat-bev', 1)`,
    ).run();
    seedProduct(db, 'prod-espresso', 'cat-bev-hot', 'Espresso', 80);

    const barStationCats = getKdsStationCategoryIds(db, ['stn-bar']);
    assert(
      Array.isArray(barStationCats) &&
        barStationCats.includes('cat-bev') &&
        barStationCats.includes('cat-bev-hot'),
      'G: getKdsStationCategoryIds expands assigned parent category to include child subcategory',
    );

    const barScope = getKdsStationRoutingScope(db, ['stn-bar'], ['cat-bev']);
    assert(!!barScope, 'G: getKdsStationRoutingScope returns a valid scope for stn-bar');
    assert(
      isKdsStationItemAllowed(
        ['stn-bar'],
        barScope.tablelessCategoryIds,
        null,
        'cat-bev-hot',
        undefined,
        barScope.hasUnrestrictedStation,
      ),
      'G: getKdsStationRoutingScope + isKdsStationItemAllowed permits child subcategory for station and chef assigned to parent category',
    );
    assert(
      !isKdsStationItemAllowed(
        ['stn-bar'],
        barScope.tablelessCategoryIds,
        null,
        'cat-food',
        undefined,
        barScope.hasUnrestrictedStation,
      ),
      'G: getKdsStationRoutingScope + isKdsStationItemAllowed still blocks unrelated category',
    );
    assert(
      isKdsStationItemAllowed(
        ['stn-bar'],
        barScope.tablelessCategoryIds,
        'stn-bar',
        'cat-bev-hot',
        barScope.categoryIdsByStation['stn-bar'],
        barScope.hasUnrestrictedStation,
      ),
      'G: table-assigned order on stn-bar permits child subcategory of parent category',
    );

    const expandedChefCats = expandCategoryIdsWithSubcategories(db, ['cat-bev']);
    assert(
      expandedChefCats.includes('cat-bev') && expandedChefCats.includes('cat-bev-hot'),
      'G: chef userCategoryIds assigned to parent category expands to include child subcategory on KDS',
    );

    const groups = routeItemsToStations(db, [
      { product_id: 'prod-espresso' },
      { product_id: 'prod-food' },
    ]);
    assertEqual(groups.length, 2, 'G: subcategory beverage and food split into their two stations');
    const barGroup = groups.find((g: any) => g.stationName === 'Bar');
    assert(!!barGroup, 'G: Bar group receives item from child subcategory of cat-bev');
    assertEqual(barGroup.items.length, 1, 'G: Bar group has 1 item');
    assertEqual(
      barGroup.items[0].product_id,
      'prod-espresso',
      'G: Espresso routed to Bar printer via parent category',
    );
    assertEqual(barGroup.printer.id, 'pr-bar', 'G: Bar printer used for child subcategory item');
  }

  console.log(
    '\n─── Scenario H: explicit subcategory assignment on Station B overrides parent on Station A ───',
  );
  {
    db.prepare(
      `INSERT INTO printers (id, name, connection_type, ip_address, port) VALUES ('pr-coffee', 'Coffee Printer', 'network', '192.168.1.62', 9100)`,
    ).run();
    db.prepare(
      `INSERT INTO kitchen_stations (id, name, category_ids, printer_id, is_active) VALUES ('stn-coffee', 'Coffee Bar', ?, 'pr-coffee', 1)`,
    ).run(JSON.stringify(['cat-bev-hot']));

    const groups = routeItemsToStations(db, [
      { product_id: 'prod-bev' },
      { product_id: 'prod-espresso' },
    ]);
    assertEqual(
      groups.length,
      2,
      'H: parent beverage and explicit child subcategory split across Station A and Station B',
    );

    const barGroup = groups.find((g: any) => g.stationName === 'Bar');
    assert(!!barGroup, 'H: Station A (Bar) still receives direct parent category items');
    assertEqual(barGroup.items.length, 1, 'H: Bar group has 1 item');
    assertEqual(barGroup.items[0].product_id, 'prod-bev', 'H: Cola stays on Bar');
    assertEqual(barGroup.printer.id, 'pr-bar', 'H: Bar uses pr-bar');

    const coffeeGroup = groups.find((g: any) => g.stationName === 'Coffee Bar');
    assert(
      !!coffeeGroup,
      'H: Station B (Coffee Bar) receives explicitly assigned subcategory items',
    );
    assertEqual(coffeeGroup.items.length, 1, 'H: Coffee Bar group has 1 item');
    assertEqual(
      coffeeGroup.items[0].product_id,
      'prod-espresso',
      'H: Espresso routes to Coffee Bar instead of parent Bar',
    );
    assertEqual(coffeeGroup.printer.id, 'pr-coffee', 'H: Coffee Bar uses pr-coffee');

    const barCatsAfterOverride = getKdsStationCategoryIds(db, ['stn-bar']);
    assert(
      Array.isArray(barCatsAfterOverride) &&
        barCatsAfterOverride.includes('cat-bev') &&
        !barCatsAfterOverride.includes('cat-bev-hot'),
      'H: getKdsStationCategoryIds excludes child subcategory explicitly claimed by Station B from Station A',
    );
    const coffeeCatsAfterOverride = getKdsStationCategoryIds(db, ['stn-coffee']);
    assert(
      Array.isArray(coffeeCatsAfterOverride) && coffeeCatsAfterOverride.includes('cat-bev-hot'),
      'H: getKdsStationCategoryIds includes explicitly claimed child subcategory on Station B',
    );
    const barScopeAfterOverride = getKdsStationRoutingScope(db, ['stn-bar'], ['cat-bev']);
    assert(
      !!barScopeAfterOverride &&
        !isKdsStationItemAllowed(
          ['stn-bar'],
          barScopeAfterOverride.tablelessCategoryIds,
          null,
          'cat-bev-hot',
          undefined,
          barScopeAfterOverride.hasUnrestrictedStation,
        ),
      'H: Station A KDS scope does not duplicate child subcategory items claimed by Station B',
    );
    const coffeeScopeAfterOverride = getKdsStationRoutingScope(db, ['stn-coffee'], ['cat-bev']);
    assert(
      !!coffeeScopeAfterOverride &&
        isKdsStationItemAllowed(
          ['stn-coffee'],
          coffeeScopeAfterOverride.tablelessCategoryIds,
          null,
          'cat-bev-hot',
          undefined,
          coffeeScopeAfterOverride.hasUnrestrictedStation,
        ),
      'H: Station B KDS scope allows child subcategory items for chef assigned to parent category',
    );
  }

  console.log(
    '\n─── Scenario I: unrestricted station (category_ids: []) with printer catches unmatched items ───',
  );
  {
    db.prepare(
      `INSERT INTO printers (id, name, connection_type, ip_address, port) VALUES ('pr-all', 'All-Categories Printer', 'network', '192.168.1.63', 9100)`,
    ).run();
    db.prepare(
      `INSERT INTO kitchen_stations (id, name, category_ids, printer_id, is_active) VALUES ('stn-all', 'Main Line', '[]', 'pr-all', 1)`,
    ).run();

    const groups = routeItemsToStations(db, [
      { product_id: 'prod-espresso' },
      { product_id: 'prod-bev' },
      { product_id: 'prod-dessert' },
    ]);
    assertEqual(
      groups.length,
      3,
      'I: explicit subcategory, parent category, and unrestricted station each receive their item without default fallback',
    );
    assert(
      !groups.some((g: any) => g.printer === null),
      'I: no items fall back to the default kitchen printer when an unrestricted station has a printer',
    );
    const allGroup = groups.find((g: any) => g.stationName === 'Main Line');
    assert(
      !!allGroup,
      'I: unrestricted station (category_ids: []) receives unmatched category item',
    );
    assertEqual(allGroup.items.length, 1, 'I: Main Line has 1 item');
    assertEqual(allGroup.items[0].product_id, 'prod-dessert', 'I: Brownie routes to Main Line');
    assertEqual(allGroup.printer.id, 'pr-all', 'I: Main Line uses pr-all');
  }
}

async function main() {
  console.log('Consolidated Kitchen Stations & KDS/KOT Invariants (#133, #134)');
  console.log('='.repeat(64));
  try {
    await runIssue133();
    await runIssue134Management();
    runIssue134Routing();
  } finally {
    try {
      closeDatabase();
    } catch {
      /* ignore */
    }
    Module._load = originalLoad;
    try {
      fs.rmSync(testDir, { recursive: true, force: true });
    } catch {
      /* ignore */
    }
  }

  const { passed, failed, total } = getResults();
  console.log(`\n${'='.repeat(64)}`);
  console.log(`Results: ${passed}/${total} passed, ${failed} failed`);
  if (failed > 0) {
    console.error('FAILED');
    process.exit(1);
  } else {
    console.log('ALL PASSED');
  }
}

main().catch((err) => {
  console.error('Test crashed:', err);
  try {
    closeDatabase();
  } catch {
    /* ignore */
  }
  Module._load = originalLoad;
  try {
    fs.rmSync(testDir, { recursive: true, force: true });
  } catch {
    /* ignore */
  }
  process.exit(1);
});
