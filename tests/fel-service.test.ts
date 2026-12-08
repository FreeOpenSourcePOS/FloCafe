/**
 * FEL certification: the bill state machine, the /api/fel endpoints and their audit,
 * driven over HTTP against a fake Ainnova server.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/fel-service.test.ts
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-fel-service-'));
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

const jwt = require('jsonwebtoken');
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
const { orderRoutes } = require('../main/routes/orders');
const { billRoutes } = require('../main/routes/bills');
const { felRoutes } = require('../main/routes/fel');
const felService = require('../main/services/fel/fel-service');
const { getInstallationId } = require('../main/services/fel/fel-settings');
const { activateDemoRuntime, deactivateDemoRuntime } = require('../main/demo/runtime');

const SECRETS = {
  basicUser: 'basic-login-user',
  basicPass: 'BasicSecretPass-9931',
  wsUser: 'ws-consumer-user',
  wsPass: 'WsSecretPass-7720',
};

type Mode = 'ok' | 'timeout' | 'auth_error';
const fake = {
  mode: 'ok' as Mode,
  delayMs: 0,
  requests: [] as { headers: Record<string, string>; body: any }[],
  rejectNits: new Set<string>(['9997']),
};

function startFakeAinnova(): Promise<{ url: string; server: any }> {
  const server = http.createServer((req: any, res: any) => {
    let raw = '';
    req.on('data', (chunk: Buffer) => (raw += chunk));
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : null;
      fake.requests.push({ headers: withAinnovaParams(req.headers), body });
      if (fake.mode === 'timeout') return; // never answers
      if (fake.mode === 'auth_error') {
        res.writeHead(401, { 'Content-Type': 'text/plain' });
        res.end('Unauthorized');
        return;
      }
      const reply = (payload: unknown) =>
        setTimeout(() => {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(payload));
        }, fake.delayMs);
      if (withAinnovaParams(req.headers).servicio === 'AnulaDTE') {
        reply({ Resultado: '1 - NO EXISTE EL DOCUMENTO' });
        return;
      }
      const receptor = body.DocElectronico.Encabezado.Receptor;
      if (fake.rejectNits.has(receptor.NITReceptor)) {
        reply({ Resultado: '12 - NIT DEL RECEPTOR NO ES VALIDO' });
        return;
      }
      const n = fake.requests.length;
      reply({
        Resultado: {
          Serie: 'FAC1',
          Preimpreso: String(1000 + n),
          NumeroAutorizacion: `AUTH-${n}-UUID`,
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

function referenciaOf(request: { body: any }): string {
  return request.body.DocElectronico.Encabezado.InfoDoc.Referencia;
}

async function main() {
  const fakeServer = await startFakeAinnova();
  process.env.FLO_FEL_URL_OVERRIDE = fakeServer.url;

  const db = initTestDb();
  const setSetting = (key: string, value: string) =>
    db
      .prepare('INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, ?)')
      .run(key, value, now());
  setSetting('country', 'GT');
  setSetting('currency', 'GTQ');
  setSetting('timezone', 'America/Guatemala');
  setSetting('taxes_enabled', 'false');
  setSetting('loyalty_enabled', 'false');

  const { authHeader } = seedOwnerUser(db);
  const { getJWTSecret } = require('../main/routes/auth');
  db.prepare(
    `INSERT INTO users (id, name, email, password, role, is_active, created_at, updated_at)
     VALUES ('server-1', 'Server', 'server@test.local', 'x', 'server', 1, ?, ?)`,
  ).run(now(), now());
  const serverAuth = {
    Authorization: `Bearer ${jwt.sign({ userId: 'server-1', role: 'server' }, getJWTSecret())}`,
  };

  seedCategory(db, 'cat-fel', 'FEL');
  seedProduct(db, 'prod-cafe', 'cat-fel', 'Cafe', 25);
  seedProduct(db, 'prod-big', 'cat-fel', 'Banquete', 2500);
  seedProduct(db, 'prod-free', 'cat-fel', 'Agua', 0);
  db.prepare('UPDATE products SET requires_kitchen = 0').run();

  const app = createApp({
    '/api/orders': orderRoutes,
    '/api/bills': billRoutes,
    '/api/fel': felRoutes,
  });
  const { baseUrl, server } = await startServer(app);
  const responses: unknown[] = [];
  const call = async (method: string, url: string, body?: unknown, headers = authHeader) => {
    const res = await api(baseUrl, url, { method, body, headers });
    if (url.startsWith('/api/fel')) responses.push(res.data);
    return res;
  };

  const paidBill = async (productId: string, quantity = 1): Promise<number> => {
    const order = await call('POST', '/api/orders', {
      type: 'takeaway',
      items: [{ product_id: productId, quantity }],
    });
    assertEqualOrThrow(order.status, 201, `order created ${why(order, 201)}`);
    const bill = await call('POST', '/api/bills/generate', {
      order_id: order.data.order.id,
    });
    assertEqualOrThrow(bill.status, 201, 'bill generated');
    const id = Number(bill.data.bill.id);
    const row = db.prepare('SELECT total, payment_status FROM bills WHERE id = ?').get(id);
    if (row.payment_status !== 'paid') {
      const paid = await call('POST', `/api/bills/${id}/payment`, {
        method: 'cash',
        amount: row.total,
      });
      assertEqualOrThrow(paid.status, 200, `bill paid ${why(paid)}`);
    }
    return id;
  };
  const certify = (billId: number, body: Record<string, unknown> = {}, headers = authHeader) =>
    call('POST', `/api/fel/bills/${billId}/certify`, body, headers);
  const docsFor = (billId: number) =>
    db.prepare('SELECT * FROM fel_documents WHERE bill_id = ?').all(billId) as any[];

  try {
    console.log('\n0. settings and credentials endpoints validate and never echo keys');
    const invalid = await call('PUT', '/api/fel/settings', {
      establecimiento: 0,
    });
    assertEqualOrThrow(invalid.status, 400, 'establecimiento 0 refused');
    const badRegime = await call('PUT', '/api/fel/settings', {
      regime: 'otro',
    });
    assertEqualOrThrow(badRegime.status, 400, 'unknown regime refused');
    const badEnabled = await call('PUT', '/api/fel/settings', {
      enabled: 'yes',
    });
    assertEqualOrThrow(badEnabled.status, 400, 'non-boolean enabled refused');
    const badNit = await call('PUT', '/api/fel/settings', {
      nitEmisor: '12-AB',
    });
    assertEqualOrThrow(badNit.status, 400, 'malformed emitter NIT refused');
    const unknownKey = await call('PUT', '/api/fel/settings', {
      enabledAt: '2020-01-01',
    });
    assertEqualOrThrow(unknownKey.status, 400, 'unknown or read-only key refused');

    const creds = await call('PUT', '/api/fel/credentials', SECRETS);
    assertEqualOrThrow(creds.status, 200, `credentials saved ${why(creds)}`);
    assertEqualOrThrow(creds.data.credentials.wsPassLast4, '7720', 'only the last 4 are hinted');

    const saved = await call('PUT', '/api/fel/settings', {
      enabled: true,
      regime: 'general',
      nitEmisor: ' 1234567-k ',
      establecimiento: 2,
      maquina: '1',
      nombreComercial: 'Cafe Flo',
      razonSocial: 'Flo, S.A.',
      direccionEmisor: 'Zona 1',
    });
    assertEqualOrThrow(saved.status, 200, `settings saved ${why(saved)}`);
    assertEqualOrThrow(saved.data.settings.nitEmisor, '1234567K', 'emitter NIT normalized');
    assertEqualOrThrow(saved.data.settings.enabled, true, 'enabled');
    const read = await call('GET', '/api/fel/settings');
    assertEqualOrThrow(read.status, 200, 'settings read');
    assertEqualOrThrow(read.data.credentials.wsUser, SECRETS.wsUser, 'hints readable');

    const forbiddenSettings = await call('GET', '/api/fel/settings', undefined, serverAuth);
    assertEqualOrThrow(forbiddenSettings.status, 403, 'server cannot read FEL settings');

    console.log('\n1. connection test uses AnulaDTE with a nonexistent document');
    const test = await call('POST', '/api/fel/settings/test', {});
    assertEqualOrThrow(test.status, 200, 'test endpoint responds');
    assertEqualOrThrow(
      test.data.ok,
      true,
      `connection ok ${test.data.ok ? '' : JSON.stringify(test.data)}`,
    );
    assertEqualOrThrow(fake.requests.at(-1)!.headers.servicio, 'AnulaDTE', 'uses AnulaDTE');
    fake.mode = 'auth_error';
    const failedTest = await call('POST', '/api/fel/settings/test', {});
    assertEqualOrThrow(failedTest.data.ok, false, 'an auth failure is a failed test');
    fake.mode = 'ok';
    fake.requests = [];

    console.log('\n2. certify success stores serie, preimpreso, autorizacion and Ainnova name');
    const billA = await paidBill('prod-cafe', 2);
    const certified = await certify(billA, { receptor: '1234567-9' });
    assertEqualOrThrow(certified.status, 200, `certified ${why(certified)}`);
    assertEqualOrThrow(certified.data.status, 'certified', 'status certified');
    assertEqualOrThrow(certified.data.serie, 'FAC1', 'serie stored');
    assertEqualOrThrow(certified.data.preimpreso, '1001', 'preimpreso stored');
    assertEqualOrThrow(certified.data.autorizacion, 'AUTH-1-UUID', 'autorizacion stored');
    assertEqualOrThrow(certified.data.receptorNit, '12345679', 'receiver NIT normalized');
    assertEqualOrThrow(certified.data.receptorNombre, 'EMPRESA PRUEBA', 'Ainnova name kept');
    assertOrThrow(certified.data.certifiedAt, 'certifiedAt set');
    const sent = fake.requests[0];
    assertEqualOrThrow(sent.headers.nitemisor, '1234567K', 'emitter NIT header');
    assertEqualOrThrow(sent.headers.establecimiento, '2', 'establecimiento header');
    assertEqualOrThrow(sent.headers.tipodoc, '1', 'general regime is TipoDoc 1');
    const installId = getInstallationId();
    assertEqualOrThrow(referenciaOf(sent), `FC-${installId}-${billA}-0`, 'referencia format');
    assertOrThrow(
      /^\d{2}\/\d{2}\/\d{4}$/.test(sent.body.DocElectronico.Encabezado.InfoDoc.Fecha),
      'fecha is DD/MM/YYYY',
    );
    const print = certified.data.print;
    assertEqualOrThrow(print.mode, 'certified', 'print snapshot mode');
    assertEqualOrThrow(print.title, 'FACTURA', 'general regime title');
    assertEqualOrThrow(print.emitter.nit, '1234567K', 'print emitter nit');
    assertEqualOrThrow(
      print.rows.map((r: any) => r.label).join('|'),
      'Serie|Número|Autorización|Fecha certificación|NIT receptor|Nombre receptor',
      'print rows',
    );
    assertEqualOrThrow(print.legend, null, 'no legend when certified');
    assertOrThrow(
      print.phrases.includes('Certificador: AINNOVA, SOCIEDAD ANONIMA NIT: 56407734'),
      'certifier',
    );
    const audit = db
      .prepare("SELECT * FROM audit_log WHERE action = 'fel.certified' AND entity_id = ?")
      .get(String(certified.data.documentId));
    assertOrThrow(audit, 'certification audited');
    assertEqualOrThrow(audit.actor_id, 'owner-test-001', 'audit attributed to the caller');

    const again = await certify(billA, { receptor: 'CF' });
    assertEqualOrThrow(again.data.status, 'certified', 'already certified');
    assertEqualOrThrow(fake.requests.length, 1, 'already certified makes no request');
    assertEqualOrThrow(docsFor(billA).length, 1, 'one document');

    let locked = '';
    try {
      felService.assertBillFelMutable(db, billA);
    } catch (error: any) {
      locked = `${error.statusCode}:${error.code}`;
    }
    assertEqualOrThrow(locked, '409:fel_bill_locked', 'certified bill is locked');

    console.log('\n3. GET /api/bills/:id and GET /api/fel/bills/:id include the FEL view');
    const billView = await call('GET', `/api/bills/${billA}`);
    assertEqualOrThrow(billView.data.bill.fel.status, 'certified', 'bill carries fel view');
    assertEqualOrThrow(billView.data.bill.fel.autorizacion, 'AUTH-1-UUID', 'bill fel data');
    const felView = await call('GET', `/api/fel/bills/${billA}`);
    assertEqualOrThrow(felView.data.status, 'certified', 'fel view endpoint');
    const missing = await call('GET', '/api/fel/bills/999999');
    assertEqualOrThrow(missing.status, 404, 'missing bill is 404');
    const missingCertify = await certify(999999);
    assertEqualOrThrow(missingCertify.status, 404, 'certify of missing bill is 404');

    console.log('\n4. two concurrent certify calls produce one request and one certified row');
    fake.requests = [];
    fake.delayMs = 150;
    const billB = await paidBill('prod-cafe');
    const [first, second] = await Promise.all([certify(billB), certify(billB)]);
    fake.delayMs = 0;
    assertEqualOrThrow(fake.requests.length, 1, 'one Ainnova request');
    assertEqualOrThrow(first.data.status, 'certified', 'first certified');
    assertEqualOrThrow(second.data.autorizacion, first.data.autorizacion, 'same result');
    const rowsB = docsFor(billB);
    assertEqualOrThrow(rowsB.length, 1, 'one row');
    assertEqualOrThrow(rowsB[0].receptor_nit, 'CF', 'default receiver is CF');

    console.log('\n5. CF with total 2500.00 → 400 fel_nit_required, no request');
    fake.requests = [];
    const billBig = await paidBill('prod-big');
    const cfBig = await certify(billBig, { receptor: 'c/f' });
    assertEqualOrThrow(cfBig.status, 400, 'CF over the limit refused');
    assertEqualOrThrow(cfBig.data.code, 'fel_nit_required', 'fel_nit_required');
    assertEqualOrThrow(fake.requests.length, 0, 'no Ainnova request');
    assertEqualOrThrow(docsFor(billBig).length, 0, 'no row created');
    const badReceiver = await certify(billBig, { receptor: '12AB' });
    assertEqualOrThrow(badReceiver.status, 400, 'malformed receiver NIT refused');
    const nitBig = await certify(billBig, { receptor: '5544335' });
    assertEqualOrThrow(nitBig.data.status, 'certified', 'with NIT it certifies');

    console.log('\n6. timeout twice → pending, referencia unchanged on retry');
    fake.requests = [];
    fake.mode = 'timeout';
    const billC = await paidBill('prod-cafe');
    const pending = await certify(billC);
    assertEqualOrThrow(pending.status, 200, 'pending responds 200');
    assertEqualOrThrow(pending.data.status, 'pending', 'pending after two timeouts');
    assertEqualOrThrow(fake.requests.length, 2, 'one immediate retry');
    assertEqualOrThrow(
      referenciaOf(fake.requests[0]),
      referenciaOf(fake.requests[1]),
      'retry keeps referencia',
    );
    const pendingRow = docsFor(billC)[0];
    assertOrThrow(pendingRow.next_attempt_at, 'next_attempt_at scheduled');
    assertEqualOrThrow(pendingRow.attempts, 2, 'attempts counted');
    let pendingLocked = false;
    try {
      felService.assertBillFelMutable(db, billC);
    } catch {
      pendingLocked = true;
    }
    assertOrThrow(pendingLocked, 'pending bill is locked');
    fake.mode = 'ok';
    const unresolved = await certify(billC, { receptor: '7654324' });
    assertEqualOrThrow(unresolved.status, 409, 'a new NIT on an unconfirmed send is refused');
    assertEqualOrThrow(unresolved.data.code, 'fel_send_unresolved', 'fel_send_unresolved');
    assertEqualOrThrow(fake.requests.length, 2, 'no request for the refused change');
    const afterRefusal = docsFor(billC)[0];
    for (const column of ['status', 'receptor_nit', 'payload_json', 'attempts', 'last_error']) {
      assertEqualOrThrow(afterRefusal[column], pendingRow[column], `row ${column} unchanged`);
    }
    const retried = await certify(billC, { receptor: 'CF' });
    assertEqualOrThrow(retried.data.status, 'certified', 'retry with the same NIT certifies');
    assertEqualOrThrow(
      JSON.stringify(fake.requests[2].body),
      JSON.stringify(fake.requests[0].body),
      'the stored payload is resent unchanged',
    );
    assertEqualOrThrow(docsFor(billC)[0].attempts, 3, 'every request is counted');
    assertEqualOrThrow(
      referenciaOf(fake.requests[2]),
      referenciaOf(fake.requests[0]),
      'referencia unchanged',
    );
    assertEqualOrThrow(docsFor(billC).length, 1, 'still one row');

    console.log('\n7. rejected then corrected receptor → certified with same referencia');
    fake.requests = [];
    const billD = await paidBill('prod-cafe');
    const rejected = await certify(billD, { receptor: '9997' });
    assertEqualOrThrow(rejected.status, 200, 'rejection responds 200');
    assertEqualOrThrow(rejected.data.status, 'rejected', 'rejected');
    assertEqualOrThrow(rejected.data.lastError, 'NIT DEL RECEPTOR NO ES VALIDO', 'message');
    assertEqualOrThrow(fake.requests.length, 1, 'a rejection is not retried');
    const corrected = await certify(billD, { receptor: '7654324' });
    assertEqualOrThrow(corrected.data.status, 'certified', 'corrected certifies');
    assertEqualOrThrow(
      referenciaOf(fake.requests[1]),
      referenciaOf(fake.requests[0]),
      'same referencia',
    );
    assertEqualOrThrow(
      fake.requests[1].body.DocElectronico.Encabezado.Receptor.NITReceptor,
      '7654324',
      'payload rebuilt with the new receiver',
    );
    assertOrThrow(
      db
        .prepare("SELECT 1 FROM audit_log WHERE action = 'fel.rejected' AND entity_id = ?")
        .get(String(rejected.data.documentId)),
      'rejection audited',
    );

    console.log('\n8. zero-total bill → not_required, no row');
    const billZero = await paidBill('prod-free');
    db.prepare(
      "UPDATE bills SET payment_status = 'paid', paid_at = COALESCE(paid_at, ?) WHERE id = ?",
    ).run(now(), billZero);
    const zero = await certify(billZero);
    assertEqualOrThrow(zero.data.status, 'not_required', 'zero total not required');
    assertEqualOrThrow(docsFor(billZero).length, 0, 'no row for zero total');

    console.log('\n9. unpaid or pre-activation bills are not required');
    const unpaidOrder = await call('POST', '/api/orders', {
      type: 'takeaway',
      items: [{ product_id: 'prod-cafe', quantity: 1 }],
    });
    const unpaidBill = await call('POST', '/api/bills/generate', {
      order_id: unpaidOrder.data.order.id,
    });
    const unpaid = await certify(Number(unpaidBill.data.bill.id));
    assertEqualOrThrow(unpaid.data.status, 'not_required', 'unpaid is not required');
    const billOld = await paidBill('prod-cafe');
    db.prepare("UPDATE bills SET paid_at = '2000-01-01 00:00:00' WHERE id = ?").run(billOld);
    const old = await certify(billOld);
    assertEqualOrThrow(old.data.status, 'not_required', 'paid before activation');

    console.log('\n10. demo mode and offline mode → pending without request');
    fake.requests = [];
    activateDemoRuntime(userData);
    const billDemo = await paidBill('prod-cafe');
    const demo = await certify(billDemo);
    deactivateDemoRuntime();
    assertEqualOrThrow(demo.data.status, 'pending', 'demo → pending');
    assertEqualOrThrow(demo.data.lastError, 'offline', 'demo → offline error');
    setSetting('offline_mode', 'true');
    const billOffline = await paidBill('prod-cafe');
    const offline = await certify(billOffline);
    const offlineTest = await call('POST', '/api/fel/settings/test', {});
    const offlineNewNit = await certify(billOffline, { receptor: '7654324' });
    setSetting('offline_mode', 'false');
    assertEqualOrThrow(offlineNewNit.status, 200, 'a never-sent document accepts a new NIT');
    assertEqualOrThrow(offlineNewNit.data.receptorNit, '7654324', 'payload rebuilt offline');
    assertEqualOrThrow(docsFor(billOffline)[0].attempts, 0, 'nothing was sent offline');
    assertEqualOrThrow(offline.data.status, 'pending', 'offline → pending');
    assertEqualOrThrow(offline.data.lastError, 'offline', 'offline error');
    assertEqualOrThrow(offlineTest.data.ok, false, 'connection test fails offline');
    assertEqualOrThrow(fake.requests.length, 0, 'no Ainnova request offline or in demo');
    const backOnline = await certify(billOffline);
    assertEqualOrThrow(backOnline.data.status, 'certified', 'certifies once back online');
    assertEqualOrThrow(
      fake.requests[0].body.DocElectronico.Encabezado.Receptor.NITReceptor,
      '7654324',
      'the rebuilt receiver is sent',
    );

    console.log('\n11. a bill that no longer matches its lines is held for review, not sent');
    fake.requests = [];
    const billBroken = await paidBill('prod-cafe');
    db.prepare('UPDATE bills SET total = total + 1 WHERE id = ?').run(billBroken);
    const broken = await certify(billBroken);
    assertEqualOrThrow(broken.status, 200, 'internal error responds 200');
    assertEqualOrThrow(broken.data.status, 'rejected', 'internal error is rejected');
    assertEqualOrThrow(broken.data.lastError, 'internal:fel_total_mismatch', 'internal code');
    assertEqualOrThrow(broken.data.needsReview, true, 'needs review');
    assertEqualOrThrow(fake.requests.length, 0, 'never sent to Ainnova');

    console.log('\n12. documents list filters by status');
    const list = await call('GET', '/api/fel/documents?status=rejected');
    assertEqualOrThrow(list.status, 200, 'list ok');
    assertOrThrow(
      list.data.documents.every((d: any) => d.status === 'rejected') &&
        list.data.documents.some((d: any) => d.billId === billBroken),
      'rejected documents listed',
    );
    assertOrThrow(
      list.data.documents.every((d: any) => !('payload_json' in d) && !('payloadJson' in d)),
      'no payloads in the list',
    );
    const badStatus = await call('GET', '/api/fel/documents?status=bogus');
    assertEqualOrThrow(badStatus.status, 400, 'unknown status refused');

    console.log('\n13. server role without payments.take gets 403 on certify');
    const billServer = await paidBill('prod-cafe');
    const denied = await certify(billServer, {}, serverAuth);
    assertEqualOrThrow(denied.status, 403, 'server cannot certify');

    console.log('\n14. credentials never appear in any /api/fel response or audit row');
    const basicHeader = Buffer.from(`${SECRETS.basicUser}:${SECRETS.basicPass}`).toString('base64');
    const haystack = JSON.stringify(responses);
    for (const secret of [SECRETS.basicPass, SECRETS.wsPass, basicHeader]) {
      assertOrThrow(!haystack.includes(secret), 'no secret in /api/fel responses');
    }
    const auditText = JSON.stringify(db.prepare('SELECT * FROM audit_log').all());
    for (const secret of Object.values(SECRETS).concat(basicHeader)) {
      assertOrThrow(!auditText.includes(secret), 'no credential in the audit log');
    }
    assertOrThrow(
      db.prepare("SELECT 1 FROM audit_log WHERE action = 'fel.settings_updated'").get(),
      'settings changes audited',
    );

    console.log('\nAll FEL service tests passed');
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
