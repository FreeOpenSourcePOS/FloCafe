/**
 * FEL test and production environments: a switch is refused while invoices are unresolved, and no
 * document or sale of one environment is ever sent, voided or reissued in the other.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/fel-environment.test.ts
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-fel-environment-'));
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron')
    return {
      app: {
        isPackaged: true,
        getPath: () => userData,
        getVersion: () => 'test',
      },
      safeStorage: {
        isEncryptionAvailable: () => true,
        encryptString: (value: string) =>
          Buffer.from(`sealed:${Buffer.from(value).toString('base64')}`),
        decryptString: (value: Buffer) =>
          Buffer.from(value.toString('utf8').slice('sealed:'.length), 'base64').toString('utf8'),
      },
    };
  return originalLoad.apply(this, [request, parent, isMain]);
};
process.env.NODE_ENV = 'test';
const { withAinnovaParams } = require('./helpers/ainnova-fake');
process.env.FLO_E2E_DB_PATH = path.join(userData, 'flo.db');
process.env.FLO_FEL_TIMEOUT_MS = '300';
delete process.env.FLO_MATRIX_OFFLINE;

const bcrypt = require('bcryptjs');
const {
  initTestDb,
  createApp,
  startServer,
  seedOwnerUser,
  seedCategory,
  seedProduct,
  api,
  assertOrThrow,
  assertEqualOrThrow,
  now,
} = require('./helpers/test-setup');
const dbModule = require('../main/db');
const settingsModule = require('../main/services/fel/fel-settings');
const credentialsModule = require('../main/services/fel/credentials');
const { orderRoutes } = require('../main/routes/orders');
const { billRoutes } = require('../main/routes/bills');
const { felRoutes } = require('../main/routes/fel');
const { refundRoutes } = require('../main/routes/refunds');
const { runFelSweep } = require('../main/services/fel/fel-sweeper');

const TZ = 'America/Guatemala';
const PIN = '2468';

type FakeRequest = { service: string; headers: Record<string, string>; body: any };
const fake = {
  genera: 'ok' as 'ok' | 'timeout',
  anula: 'ok' as 'ok' | 'reject' | 'timeout',
  anulaDelayMs: 0,
  rejectReferencias: new Set<string>(),
  requests: [] as FakeRequest[],
};

function startFakeAinnova(): Promise<{ url: string; server: any }> {
  const server = http.createServer((req: any, res: any) => {
    let raw = '';
    req.on('data', (chunk: Buffer) => (raw += chunk));
    req.on('end', () => {
      const service = String(withAinnovaParams(req.headers).servicio);
      const body = raw ? JSON.parse(raw) : null;
      fake.requests.push({ service, headers: withAinnovaParams(req.headers), body });
      const reply = (payload: unknown) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(payload));
      };
      if (service === 'AnulaDTE') {
        if (fake.anula === 'timeout') return;
        const answer = () =>
          reply({
            Resultado:
              fake.anula === 'ok'
                ? 'DOCUMENTO ANULADO EXITOSAMENTE'
                : '31 - EL DOCUMENTO NO PUEDE ANULARSE',
          });
        if (fake.anulaDelayMs) setTimeout(answer, fake.anulaDelayMs);
        else answer();
        return;
      }
      if (fake.genera === 'timeout') return;
      const receptor = body.DocElectronico.Encabezado.Receptor;
      if (fake.rejectReferencias.has(body.DocElectronico.Encabezado.InfoDoc.Referencia)) {
        reply({ Resultado: '12 - DATOS DEL DOCUMENTO INVALIDOS' });
        return;
      }
      const n = fake.requests.length;
      reply({
        Resultado: {
          Serie: 'FAC1',
          Preimpreso: String(7000 + n),
          NumeroAutorizacion: `AUTH-${n}-${body.DocElectronico.Encabezado.InfoDoc.Referencia}`,
          Nombre: receptor.NITReceptor === 'CF' ? 'Consumidor Final' : 'EMPRESA PRUEBA',
          Direccion: 'Ciudad',
        },
      });
    });
  });
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () =>
      resolve({ url: `http://127.0.0.1:${server.address().port}/fel`, server }),
    ),
  );
}

const why = (res: { status: number; data: unknown }, expected = 200) =>
  res.status === expected ? '' : JSON.stringify(res.data);
const sqlTime = (msAgo: number) =>
  new Date(Date.now() - msAgo).toISOString().replace('T', ' ').replace(/\..*$/, '');

function migrationChecks(): void {
  console.log('\n0a. migration v141 marks existing documents as test documents');
  const { MIGRATIONS } = dbModule;
  const index = MIGRATIONS.findIndex((m: { version: number }) => m.version === 141);
  assertEqualOrThrow(MIGRATIONS[index]?.name, 'add_fel_document_environment', 'v141 name');
  const later = MIGRATIONS.splice(index);
  try {
    dbModule.initDatabase();
    const db = dbModule.getDatabase();
    assertEqualOrThrow(dbModule.getCurrentSchemaVersion(), 140, 'store stops at v140');
    const order = db
      .prepare(
        `INSERT INTO orders (order_number, status, created_at, updated_at) VALUES ('ORD-U', 'completed', ?, ?)`,
      )
      .run(now(), now());
    const bill = db
      .prepare(
        `INSERT INTO bills (bill_number, order_id, total, created_at, updated_at) VALUES ('B-U', ?, 10, ?, ?)`,
      )
      .run(order.lastInsertRowid, now(), now());
    db.prepare(
      `INSERT INTO fel_documents (bill_id, referencia, nit_emisor, tipo_doc, establecimiento, maquina,
         receptor_nit, total, status, created_at, updated_at)
       VALUES (?, 'FC-U', '1234567K', 1, 1, '1', 'CF', '10.00', 'certified', ?, ?)`,
    ).run(bill.lastInsertRowid, now(), now());
  } finally {
    MIGRATIONS.push(...later);
  }
  dbModule.closeDatabase();
  dbModule.initDatabase();
  const upgraded = dbModule.getDatabase();
  assertEqualOrThrow(upgraded.pragma('user_version', { simple: true }), 141, 'upgraded to 141');
  const row = upgraded.prepare('SELECT status, environment FROM fel_documents').get();
  assertEqualOrThrow(row.status, 'certified', 'upgrade keeps the document');
  assertEqualOrThrow(row.environment, 'pruebas', 'existing documents are test documents');
  dbModule.closeDatabase();
  process.env.FLO_E2E_DB_PATH = path.join(userData, 'fresh.db');
}

const DAY = 24 * 3600 * 1000;

async function main() {
  migrationChecks();
  const fakeServer = await startFakeAinnova();
  process.env.FLO_FEL_URL_OVERRIDE = fakeServer.url;

  const db = initTestDb();
  const setSetting = (key: string, value: string) =>
    db
      .prepare('INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, ?)')
      .run(key, value, now());
  setSetting('country', 'GT');
  setSetting('currency', 'GTQ');
  setSetting('timezone', TZ);
  setSetting('taxes_enabled', 'false');
  setSetting('loyalty_enabled', 'false');

  const { userId: ownerId, authHeader } = seedOwnerUser(db);
  db.prepare('UPDATE users SET pin_hash = ? WHERE id = ?').run(bcrypt.hashSync(PIN, 4), ownerId);

  seedCategory(db, 'cat-fel', 'FEL');
  seedProduct(db, 'prod-cafe', 'cat-fel', 'Cafe', 25);
  seedProduct(db, 'prod-pastel', 'cat-fel', 'Pastel', 40);
  db.prepare('UPDATE products SET requires_kitchen = 0').run();

  const app = createApp({
    '/api/orders': orderRoutes,
    '/api/bills': billRoutes,
    '/api/fel': felRoutes,
    '/api/refunds': refundRoutes,
  });
  const { baseUrl, server } = await startServer(app);
  const call = (method: string, url: string, body?: unknown, headers: any = authHeader) =>
    api(baseUrl, url, { method, body, headers });

  const paidBill = async (
    products = ['prod-cafe', 'prod-pastel'],
  ): Promise<{ billId: number; orderId: string; items: Record<string, number> }> => {
    const order = await call('POST', '/api/orders', {
      type: 'takeaway',
      items: products.map((product_id) => ({ product_id, quantity: 1 })),
    });
    assertEqualOrThrow(order.status, 201, `order created ${why(order, 201)}`);
    const orderId = order.data.order.id;
    const bill = await call('POST', '/api/bills/generate', { order_id: orderId });
    assertEqualOrThrow(bill.status, 201, 'bill generated');
    const billId = Number(bill.data.bill.id);
    const row = db.prepare('SELECT total, payment_status FROM bills WHERE id = ?').get(billId);
    if (row.payment_status !== 'paid') {
      const paid = await call('POST', `/api/bills/${billId}/payment`, {
        method: 'cash',
        amount: row.total,
      });
      assertEqualOrThrow(paid.status, 200, `bill paid ${why(paid)}`);
    }
    const items: Record<string, number> = {};
    for (const item of db
      .prepare('SELECT id, product_id FROM order_items WHERE order_id = ?')
      .all(orderId) as { id: number; product_id: string }[]) {
      items[item.product_id] = item.id;
    }
    return { billId, orderId: String(orderId), items };
  };
  const certify = (billId: number, body: Record<string, unknown> = {}) =>
    call('POST', `/api/fel/bills/${billId}/certify`, body);
  const certifiedBill = async (receptor?: string, products?: string[]) => {
    const bill = await paidBill(products);
    const res = await certify(bill.billId, receptor ? { receptor } : {});
    assertEqualOrThrow(res.data.status, 'certified', `bill certified ${why(res)}`);
    return bill;
  };
  const refund = (billId: number, body: Record<string, unknown>, headers: any = authHeader) =>
    call(
      'POST',
      '/api/refunds',
      {
        bill_id: billId,
        method: 'cash',
        override_pin: PIN,
        approver_id: ownerId,
        ...body,
      },
      headers,
    );
  const docs = (billId: number) =>
    db
      .prepare('SELECT * FROM fel_documents WHERE bill_id = ? ORDER BY sequence')
      .all(billId) as any[];
  const refundCount = (billId: number) =>
    db.prepare('SELECT COUNT(*) AS n FROM refunds WHERE bill_id = ?').get(billId).n;
  const anulaRequests = () => fake.requests.filter((r) => r.service === 'AnulaDTE');
  const generaRequests = () => fake.requests.filter((r) => r.service !== 'AnulaDTE');
  const offline = (on: boolean) => setSetting('offline_mode', on ? 'true' : 'false');

  try {
    console.log('\n0. setup');
    const creds = await call('PUT', '/api/fel/credentials', {
      basicUser: 'basic-user',
      basicPass: 'BasicPass-1111',
      wsUser: 'ws-user',
      wsPass: 'WsPass-2222',
    });
    assertEqualOrThrow(creds.status, 200, `credentials ${why(creds)}`);
    const saved = await call('PUT', '/api/fel/settings', {
      enabled: true,
      regime: 'general',
      nitEmisor: '1234567K',
      establecimiento: 2,
      nombreComercial: 'Cafe Flo',
      razonSocial: 'Flo, S.A.',
      direccionEmisor: 'Zona 1',
    });
    assertEqualOrThrow(saved.status, 200, `settings ${why(saved)}`);
    setSetting('fel_enabled_at', sqlTime(3600_000));
    const rangeSaved = await call('PUT', '/api/fel/access-range', {
      from: 100000000,
      to: 100000099,
    });
    assertEqualOrThrow(rangeSaved.status, 200, `range ${why(rangeSaved)}`);

    const switchTo = (environment: string) => call('PUT', '/api/fel/settings', { environment });
    const credentialBody = (wsPass: string) => ({
      basicUser: 'basic-user',
      basicPass: 'BasicPass-1111',
      wsUser: 'ws-user',
      wsPass,
    });
    // Same-second sales compare as paid after the switch; back-date what was sold before it.
    const soldEarlier = (billId: number) =>
      db.prepare('UPDATE bills SET paid_at = ? WHERE id = ?').run(sqlTime(600_000), billId);

    console.log('\n1. an unknown environment is refused');
    assertEqualOrThrow((await switchTo('otra')).status, 400, 'unknown environment');

    console.log('\n2. a pending invoice blocks the switch');
    const certifiedTest = await certifiedBill(undefined, ['prod-cafe']);
    const pendingTest = await paidBill(['prod-cafe']);
    offline(true);
    await certify(pendingTest.billId);
    const blocked = await switchTo('produccion');
    assertEqualOrThrow(blocked.status, 409, `switch refused ${why(blocked, 409)}`);
    assertEqualOrThrow(blocked.data.code, 'fel_environment_unresolved', 'switch code');
    assertEqualOrThrow(settingsModule.getFelSettings().environment, 'pruebas', 'still in tests');
    offline(false);
    assertEqualOrThrow((await certify(pendingTest.billId)).data.status, 'certified', 'resolved');

    console.log('\n3. the switch uses the production URL and its own credentials');
    const rejectedTest = await paidBill();
    fake.rejectReferencias.add(`FC-${settingsModule.getInstallationId()}-${rejectedTest.billId}-0`);
    assertEqualOrThrow((await certify(rejectedTest.billId)).data.status, 'rejected', 'rejected');
    fake.rejectReferencias.clear();
    const uninvoicedTest = await paidBill();
    for (const b of [certifiedTest, pendingTest, rejectedTest, uninvoicedTest])
      soldEarlier(b.billId);
    const switched = await switchTo('produccion');
    assertEqualOrThrow(switched.status, 200, `switched ${why(switched)}`);
    assertEqualOrThrow(switched.data.settings.environment, 'produccion', 'production saved');
    assertEqualOrThrow(switched.data.credentials, null, 'test credentials are not used');
    delete process.env.FLO_FEL_URL_OVERRIDE;
    assertEqualOrThrow(
      settingsModule.felServiceUrl(),
      'https://dte.guatefacturas.com/appgf/prima/fel/prod/ServiciosFEL',
      'production url',
    );
    process.env.FLO_FEL_URL_OVERRIDE = fakeServer.url;
    const prodCreds = await call('PUT', '/api/fel/credentials', credentialBody('ProdPass-3333'));
    assertEqualOrThrow(prodCreds.status, 200, `production credentials ${why(prodCreds)}`);

    console.log('\n4. nothing sold in tests reaches production');
    fake.requests = [];
    await runFelSweep(Date.now() + DAY);
    await certify(uninvoicedTest.billId);
    const resend = await certify(rejectedTest.billId, { receptor: null });
    assertEqualOrThrow(resend.status, 409, `rejected test resend ${why(resend, 409)}`);
    assertEqualOrThrow(resend.data.code, 'fel_environment_mismatch', 'resend code');
    const testRefund = await refund(certifiedTest.billId, { amount: 25, reason: 'x' });
    assertEqualOrThrow(testRefund.status, 409, `test refund ${why(testRefund, 409)}`);
    assertEqualOrThrow(testRefund.data.code, 'fel_environment_mismatch', 'refund code');
    assertEqualOrThrow(refundCount(certifiedTest.billId), 0, 'refund not recorded');
    const correct = await call('POST', `/api/fel/bills/${certifiedTest.billId}/correct-receiver`, {
      receptor: '7654324',
    });
    assertEqualOrThrow(correct.data.code, 'fel_environment_mismatch', 'correction code');
    const partial = await refund(rejectedTest.billId, {
      order_item_id: rejectedTest.items['prod-cafe'],
    });
    assertEqualOrThrow(partial.status, 201, `uncertified test refund ${why(partial, 201)}`);
    assertEqualOrThrow(docs(rejectedTest.billId).length, 1, 'the remainder is not reissued');
    assertEqualOrThrow(docs(uninvoicedTest.billId).length, 0, 'uninvoiced test sale stays out');
    assertEqualOrThrow(fake.requests.length, 0, 'no request left the app');

    console.log('\n5. production sales certify and void in production');
    const prodBill = await certifiedBill(undefined, ['prod-cafe']);
    assertEqualOrThrow(docs(prodBill.billId)[0].environment, 'produccion', 'document environment');
    assertEqualOrThrow(generaRequests().length, 1, 'one production send');
    assertEqualOrThrow(generaRequests()[0].headers.clave, 'ProdPass-3333', 'production password');
    const prodRefund = await refund(prodBill.billId, { amount: 25, reason: 'x' });
    assertEqualOrThrow(prodRefund.status, 201, `production refund ${why(prodRefund, 201)}`);
    assertEqualOrThrow(anulaRequests().length, 1, 'voided in production');

    console.log('\n6. leaving production needs every sale invoiced');
    const kept = await certifiedBill(undefined, ['prod-cafe']);
    const uninvoiced = await paidBill(['prod-cafe']);
    const leave = await switchTo('pruebas');
    assertEqualOrThrow(leave.data.code, 'fel_environment_unresolved', 'uninvoiced sale blocks');
    fake.rejectReferencias.add(`FC-${settingsModule.getInstallationId()}-${uninvoiced.billId}-0`);
    assertEqualOrThrow((await certify(uninvoiced.billId)).data.status, 'rejected', 'rejected');
    const leaveRejected = await switchTo('pruebas');
    assertEqualOrThrow(leaveRejected.data.code, 'fel_environment_unresolved', 'rejection blocks');
    fake.rejectReferencias.clear();
    assertEqualOrThrow((await certify(uninvoiced.billId)).data.status, 'certified', 'certified');
    const back = await switchTo('pruebas');
    assertEqualOrThrow(back.status, 200, `back to tests ${why(back)}`);
    assertEqualOrThrow(
      credentialsModule.readFelCredentials().wsPass,
      'WsPass-2222',
      'test credentials are back',
    );
    const prodFromTest = await refund(kept.billId, { amount: 25, reason: 'x' });
    assertEqualOrThrow(
      prodFromTest.data.code,
      'fel_environment_mismatch',
      'a real invoice is never voided against the test service',
    );
    const same = settingsModule.getFelSettings().enabledAt;
    await call('PUT', '/api/fel/settings', { environment: 'pruebas', razonSocial: 'Otra' });
    assertEqualOrThrow(
      settingsModule.getFelSettings().enabledAt,
      same,
      'saving without a switch keeps the activation time',
    );
  } finally {
    server.close();
    fakeServer.server.close();
  }
}

main().then(
  () => process.exit(0),
  (error) => {
    console.error(error);
    process.exit(1);
  },
);
