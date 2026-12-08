/**
 * FEL contingency: access numbers, contingency events, the background sweep and the
 * /api/fel contingency and access-range endpoints, against a fake Ainnova server.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/fel-contingency.test.ts
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-fel-contingency-'));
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
const { getInstallationId } = require('../main/services/fel/fel-settings');
const { resetFelAfterDatabaseReplacement } = require('../main/db');
const {
  runFelSweep,
  startFelSweeper,
  stopFelSweeper,
} = require('../main/services/fel/fel-sweeper');
const { activateDemoRuntime, deactivateDemoRuntime } = require('../main/demo/runtime');

const TZ = 'America/Guatemala';
const FIRST = 100000000;
const LAST = 100000029;

const fake = {
  mode: 'ok' as 'ok' | 'timeout',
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
      if (fake.mode === 'timeout') return;
      const receptor = body.DocElectronico.Encabezado.Receptor;
      const reply = (payload: unknown) => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(payload));
      };
      if (fake.rejectNits.has(receptor.NITReceptor)) {
        reply({ Resultado: '12 - NIT DEL RECEPTOR NO ES VALIDO' });
        return;
      }
      const n = fake.requests.length;
      reply({
        Resultado: {
          Serie: 'FAC1',
          Preimpreso: String(5000 + n),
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
const infoDoc = (request: { body: any }) => request.body.DocElectronico.Encabezado.InfoDoc;
const sqlTime = (msAgo: number) =>
  new Date(Date.now() - msAgo).toISOString().replace('T', ' ').replace(/\..*$/, '');
const localFecha = (msAgo = 0) =>
  new Intl.DateTimeFormat('en-GB', {
    timeZone: TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date(Date.now() - msAgo));
const DAY = 24 * 3600 * 1000;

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
  setSetting('timezone', TZ);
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
  db.prepare('UPDATE products SET requires_kitchen = 0').run();

  const app = createApp({
    '/api/orders': orderRoutes,
    '/api/bills': billRoutes,
    '/api/fel': felRoutes,
  });
  const { baseUrl, server } = await startServer(app);
  const call = (method: string, url: string, body?: unknown, headers = authHeader) =>
    api(baseUrl, url, { method, body, headers });

  const paidBill = async (): Promise<number> => {
    const order = await call('POST', '/api/orders', {
      type: 'takeaway',
      items: [{ product_id: 'prod-cafe', quantity: 1 }],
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
  const certify = (billId: number, body: Record<string, unknown> = {}) =>
    call('POST', `/api/fel/bills/${billId}/certify`, body);
  const contingency = (billId: number, body: Record<string, unknown> = {}, headers = authHeader) =>
    call('POST', `/api/fel/bills/${billId}/contingency`, body, headers);
  const docOf = (billId: number) =>
    db.prepare('SELECT * FROM fel_documents WHERE bill_id = ? ORDER BY sequence DESC').get(billId);
  const range = () =>
    db.prepare('SELECT * FROM fel_access_number_ranges WHERE establecimiento = 2').get();
  const openEvents = () =>
    db.prepare('SELECT * FROM fel_contingency_events WHERE ended_at IS NULL').all() as any[];
  const offline = (on: boolean) => setSetting('offline_mode', on ? 'true' : 'false');

  // Timestamps have one-second resolution; the pauses keep each step in its own second.
  const nextSecond = () => new Promise((resolve) => setTimeout(resolve, 1100));

  try {
    console.log('\n0. setup: settings, credentials and an access range through the API');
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
    const noRange = await call('GET', '/api/fel/access-range');
    assertEqualOrThrow(noRange.status, 200, 'access range readable before it exists');
    assertEqualOrThrow(noRange.data.range, null, 'no range yet');
    const badRange = await call('PUT', '/api/fel/access-range', {
      from: 5,
      to: 10,
    });
    assertEqualOrThrow(badRange.status, 400, 'out-of-bounds range refused');
    const setRange = await call('PUT', '/api/fel/access-range', {
      from: FIRST,
      to: LAST,
    });
    assertEqualOrThrow(setRange.status, 200, `range saved ${why(setRange)}`);
    assertEqualOrThrow(setRange.data.range.total, 30, 'range total');
    assertEqualOrThrow(setRange.data.range.remaining, 30, 'range remaining');
    const deniedRange = await call('GET', '/api/fel/access-range', undefined, serverAuth);
    assertEqualOrThrow(deniedRange.status, 403, 'server cannot read the access range');

    console.log('\n1. contingency assigns sequential numbers and never reuses after void');
    offline(true);
    const billOld = await paidBill();
    await certify(billOld);
    const bill1 = await paidBill();
    const pending1 = await certify(bill1);
    assertEqualOrThrow(pending1.data.status, 'pending', 'offline certify leaves pending');
    assertEqualOrThrow(pending1.data.print, null, 'a pending document without number has no print');
    const c1 = await contingency(bill1, { motivo: 'Sin internet' });
    assertEqualOrThrow(c1.status, 200, `contingency issued ${why(c1)}`);
    assertEqualOrThrow(c1.data.status, 'pending', 'contingency document stays pending');
    assertEqualOrThrow(c1.data.numeroAcceso, FIRST, 'first access number');
    const print = c1.data.print;
    assertEqualOrThrow(print.mode, 'contingency', 'contingency print mode');
    assertEqualOrThrow(print.title, 'DOCUMENTO EN CONTINGENCIA', 'contingency title');
    const labels = print.rows.map((r: any) => r.label);
    assertOrThrow(labels.includes('No. de Acceso'), 'access number row');
    assertEqualOrThrow(
      print.rows.find((r: any) => r.label === 'No. de Acceso').value,
      String(FIRST),
      'access number printed',
    );
    assertOrThrow(
      labels.includes('NIT receptor') && labels.includes('Nombre receptor'),
      'receptor',
    );
    assertOrThrow(
      !labels.includes('Serie') && !labels.includes('Autorización'),
      'no serie or authorization',
    );
    assertOrThrow(String(print.legend).includes('verificador-integrado'), 'default legend');
    assertOrThrow(
      print.phrases.includes('Certificador: AINNOVA, SOCIEDAD ANONIMA NIT: 56407734'),
      'certifier',
    );
    assertEqualOrThrow(print.emitter.nit, '1234567K', 'emitter nit');
    const row1 = docOf(bill1);
    assertEqualOrThrow(
      JSON.parse(row1.payload_json).Encabezado.InfoDoc.NumeroAcceso,
      String(FIRST),
      'payload carries NumeroAcceso',
    );
    assertOrThrow(row1.contingency_event_id, 'document linked to an event');
    const event = openEvents();
    assertEqualOrThrow(event.length, 1, 'one open event');
    assertEqualOrThrow(event[0].motivo, 'Sin internet', 'event motivo');
    assertEqualOrThrow(event[0].establecimiento, 2, 'event establecimiento');
    assertEqualOrThrow(
      db
        .prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'fel.contingency_issued'")
        .get().n,
      1,
      'contingency audited',
    );

    const bill2 = await paidBill();
    const c2 = await contingency(bill2);
    assertEqualOrThrow(c2.data.numeroAcceso, FIRST + 1, 'second number without prior certify');
    const c2again = await contingency(bill2);
    assertEqualOrThrow(c2again.data.numeroAcceso, FIRST + 1, 'repeat call keeps the number');
    assertEqualOrThrow(openEvents()[0].document_count, 2, 'repeat call is not counted');
    assertEqualOrThrow(openEvents()[0].id, event[0].id, 'event reused');
    assertEqualOrThrow(
      openEvents()[0].motivo,
      'Sin internet',
      'the open event keeps its first motivo',
    );
    db.prepare("UPDATE fel_documents SET status = 'voided' WHERE bill_id = ?").run(bill1);
    const bill3 = await paidBill();
    const c3 = await contingency(bill3);
    assertEqualOrThrow(c3.data.numeroAcceso, FIRST + 2, 'a voided number is never reused');

    console.log('\n2. 20 concurrent contingency calls on different bills get 20 distinct numbers');
    const many: number[] = [];
    for (let i = 0; i < 20; i++) many.push(await paidBill());
    const results = await Promise.all(many.map((id) => contingency(id)));
    const numbers = results.map((r) => r.data.numeroAcceso);
    assertOrThrow(
      results.every((r) => r.status === 200),
      'all 20 issued',
    );
    assertEqualOrThrow(new Set(numbers).size, 20, '20 distinct numbers');
    assertEqualOrThrow(Math.min(...numbers), FIRST + 3, 'continues the sequence');
    assertEqualOrThrow(Math.max(...numbers), FIRST + 22, 'no gaps');
    assertEqualOrThrow(range().next_value, FIRST + 23, 'next_value advanced by 20');

    console.log('\n3. lowWarning below 10 %, exhausted range → 409 with nothing consumed');
    let status = await call('GET', '/api/fel/access-range');
    assertEqualOrThrow(status.data.range.remaining, 7, '7 remaining');
    assertEqualOrThrow(status.data.range.lowWarning, false, 'no warning at 7/30');
    const tail: number[] = [];
    for (let i = 0; i < 5; i++) tail.push(await paidBill());
    for (const id of tail) await contingency(id);
    status = await call('GET', '/api/fel/access-range');
    assertEqualOrThrow(status.data.range.remaining, 2, '2 remaining');
    assertEqualOrThrow(status.data.range.lowWarning, true, 'warning at 2/30');
    const last2 = [await paidBill(), await paidBill()];
    for (const id of last2) await contingency(id);
    assertEqualOrThrow(docOf(last2[1]).numero_acceso, LAST, 'last number used');
    const billX = await paidBill();
    await certify(billX);
    const beforeX = docOf(billX);
    const countBefore = openEvents()[0].document_count;
    const exhausted = await contingency(billX);
    assertEqualOrThrow(exhausted.status, 409, 'exhausted range refused');
    assertEqualOrThrow(exhausted.data.code, 'fel_access_range_exhausted', 'exhausted code');
    assertEqualOrThrow(range().next_value, LAST + 1, 'next_value unchanged');
    assertEqualOrThrow(JSON.stringify(docOf(billX)), JSON.stringify(beforeX), 'document unchanged');
    assertEqualOrThrow(openEvents()[0].document_count, countBefore, 'event count unchanged');
    const billY = await paidBill();
    const exhaustedNew = await contingency(billY);
    assertEqualOrThrow(exhaustedNew.status, 409, 'exhausted for a bill without document');
    assertEqualOrThrow(docOf(billY), undefined, 'no document created');

    console.log('\n4. a new range above every issued number is accepted');
    const backwards = await call('PUT', '/api/fel/access-range', {
      from: FIRST + 5,
      to: FIRST + 20,
    });
    assertEqualOrThrow(backwards.status, 400, 'a range that re-includes issued numbers is refused');
    const ahead = await call('PUT', '/api/fel/access-range', {
      from: FIRST + 100,
      to: FIRST + 199,
    });
    assertEqualOrThrow(ahead.status, 200, `range above accepted ${why(ahead)}`);
    assertEqualOrThrow(range().next_value, FIRST + 100, 'next_value jumps to from');
    const cx = await contingency(billX);
    assertEqualOrThrow(cx.data.numeroAcceso, FIRST + 100, 'issues from the new range');
    assertEqualOrThrow(
      openEvents()[0].document_count,
      db
        .prepare('SELECT COUNT(*) AS n FROM fel_documents WHERE contingency_event_id = ?')
        .get(event[0].id).n,
      'document_count matches the documents in the event',
    );

    console.log('\n5. contingency refused for rejected and certified documents');
    offline(false);
    await nextSecond();
    fake.requests = [];
    const billR = await paidBill();
    const rejected = await certify(billR, { receptor: '9997' });
    assertEqualOrThrow(rejected.data.status, 'rejected', 'rejected by Ainnova');
    const refused = await contingency(billR);
    assertEqualOrThrow(refused.status, 409, 'contingency refused for rejected');
    assertEqualOrThrow(refused.data.code, 'fel_contingency_not_allowed', 'not allowed code');
    assertEqualOrThrow(docOf(billR).numero_acceso, null, 'no number assigned');
    const billOk = await paidBill();
    await certify(billOk);
    const refusedCertified = await contingency(billOk);
    assertEqualOrThrow(refusedCertified.status, 409, 'contingency refused for certified');
    const deniedServer = await contingency(billOk, {}, serverAuth);
    assertEqualOrThrow(deniedServer.status, 403, 'server role cannot issue contingency');
    const badMotivo = await contingency(billOk, { motivo: 'x'.repeat(300) });
    assertEqualOrThrow(badMotivo.status, 400, 'overlong motivo refused');

    console.log(
      '\n6. the sweep certifies contingency first, with NumeroAcceso and the same referencia',
    );
    const oldFecha = '01/01/2026';
    const oldRow = docOf(billOld);
    const oldPayload = JSON.parse(oldRow.payload_json);
    oldPayload.Encabezado.InfoDoc.Fecha = oldFecha;
    db.prepare('UPDATE fel_documents SET payload_json = ?, next_attempt_at = ? WHERE id = ?').run(
      JSON.stringify(oldPayload),
      sqlTime(60_000),
      oldRow.id,
    );
    const issuedFecha = localFecha(2 * DAY);
    const row2 = docOf(bill2);
    const payload2 = JSON.parse(row2.payload_json);
    payload2.Encabezado.InfoDoc.Fecha = issuedFecha;
    db.prepare('UPDATE fel_documents SET payload_json = ? WHERE id = ?').run(
      JSON.stringify(payload2),
      row2.id,
    );
    fake.requests = [];
    const sweep = await runFelSweep(Date.now());
    assertOrThrow(sweep.attempted >= 30, `attempted ${sweep.attempted}`);
    assertEqualOrThrow(sweep.certified, sweep.attempted, 'every attempt certified');
    const firstPlain = fake.requests.findIndex((r) => infoDoc(r).NumeroAcceso === '');
    const lastContingency = fake.requests
      .map((r) => infoDoc(r).NumeroAcceso !== '')
      .lastIndexOf(true);
    assertOrThrow(firstPlain > lastContingency, 'contingency documents are sent first');
    const sent2 = fake.requests.find(
      (r) => infoDoc(r).Referencia === `FC-${getInstallationId()}-${bill2}-0`,
    );
    assertOrThrow(sent2, 'bill2 sent with its referencia');
    assertEqualOrThrow(infoDoc(sent2).NumeroAcceso, String(FIRST + 1), 'NumeroAcceso sent');
    assertEqualOrThrow(infoDoc(sent2).Fecha, issuedFecha, 'contingency keeps its issue date');
    const sentOld = fake.requests.find(
      (r) => infoDoc(r).Referencia === `FC-${getInstallationId()}-${billOld}-0`,
    );
    assertEqualOrThrow(infoDoc(sentOld).Fecha, localFecha(), 'old pending document gets today');
    assertEqualOrThrow(
      JSON.parse(docOf(billOld).payload_json).Encabezado.InfoDoc.Fecha,
      localFecha(),
      'refreshed fecha is stored',
    );
    assertEqualOrThrow(docOf(bill2).status, 'certified', 'bill2 certified');
    assertEqualOrThrow(docOf(bill2).numero_acceso, FIRST + 1, 'number kept after certify');
    const certifiedView = await call('GET', `/api/fel/bills/${bill2}`);
    assertEqualOrThrow(certifiedView.data.print.mode, 'certified', 'reprint uses FEL data');
    assertEqualOrThrow(docOf(bill1).status, 'voided', 'voided document left alone');
    assertEqualOrThrow(docOf(billR).status, 'rejected', 'rejected document not retried');

    console.log('\n7. event closes after the last contingency document certifies');
    const closed = db.prepare('SELECT * FROM fel_contingency_events WHERE id = ?').get(event[0].id);
    assertOrThrow(closed.ended_at, 'event closed');
    const firstCertified = db
      .prepare('SELECT MIN(certified_at) AS t FROM fel_documents WHERE certified_at > ?')
      .get(closed.started_at).t;
    assertEqualOrThrow(closed.ended_at, firstCertified, 'ended_at is the first certification');
    assertEqualOrThrow(closed.document_count, 31, 'document_count counts every issuance');

    console.log('\n8. stale certifying is resent with the same referencia, one certified row');
    offline(true);
    const billS = await paidBill();
    await certify(billS);
    const billFresh = await paidBill();
    await certify(billFresh);
    offline(false);
    const staleRow = docOf(billS);
    db.prepare(
      "UPDATE fel_documents SET status = 'certifying', attempts = 1, updated_at = ?, next_attempt_at = NULL WHERE id = ?",
    ).run(sqlTime(5 * 60_000), staleRow.id);
    db.prepare(
      "UPDATE fel_documents SET status = 'certifying', attempts = 1, updated_at = ?, next_attempt_at = NULL WHERE bill_id = ?",
    ).run(sqlTime(10_000), billFresh);
    fake.requests = [];
    const staleSweep = await runFelSweep(Date.now());
    assertEqualOrThrow(staleSweep.attempted, 1, 'only the stale document is attempted');
    assertEqualOrThrow(fake.requests.length, 1, 'one request');
    assertEqualOrThrow(
      infoDoc(fake.requests[0]).Referencia,
      staleRow.referencia,
      'same referencia',
    );
    const staleRows = db.prepare('SELECT * FROM fel_documents WHERE bill_id = ?').all(billS);
    assertEqualOrThrow(staleRows.length, 1, 'one row');
    assertEqualOrThrow(staleRows[0].status, 'certified', 'certified');
    assertEqualOrThrow(docOf(billFresh).status, 'certifying', 'a fresh send is left alone');
    db.prepare("UPDATE fel_documents SET status = 'certified' WHERE bill_id = ?").run(billFresh);

    console.log('\n9. sweep backfills paid bills without a document; ignores pre-activation');
    const billBackfill = await paidBill();
    const billRecent = await paidBill();
    const billBefore = await paidBill();
    db.prepare('UPDATE bills SET paid_at = ? WHERE id = ?').run(sqlTime(10 * 60_000), billBackfill);
    db.prepare("UPDATE bills SET paid_at = '2000-01-01 00:00:00' WHERE id = ?").run(billBefore);
    fake.requests = [];
    const backfill = await runFelSweep(Date.now());
    assertEqualOrThrow(backfill.created, 1, 'one document created');
    assertEqualOrThrow(docOf(billBackfill).status, 'certified', 'backfilled bill certified');
    assertEqualOrThrow(docOf(billBackfill).receptor_nit, 'CF', 'backfill uses CF');
    assertEqualOrThrow(docOf(billBefore), undefined, 'pre-activation bill ignored');
    assertEqualOrThrow(docOf(billRecent), undefined, 'a just-paid bill is left to the cashier');

    console.log('\n10. event windows: a lingering rejected document does not hold the event open');
    await nextSecond();
    offline(true);
    const billBad = await paidBill();
    const cBad = await contingency(billBad, { receptor: '9997' });
    assertEqualOrThrow(cBad.status, 200, `contingency with NIT ${why(cBad)}`);
    assertEqualOrThrow(cBad.data.receptorNit, '9997', 'receiver stored');
    const billGood = await paidBill();
    await contingency(billGood);
    const event2 = openEvents();
    assertEqualOrThrow(event2.length, 1, 'a new event opens');
    assertOrThrow(event2[0].id !== event[0].id, 'not the closed event');
    assertEqualOrThrow(
      event2[0].motivo,
      'Falla de conectividad con el certificador',
      'default motivo',
    );
    offline(false);
    await nextSecond();
    await runFelSweep(Date.now());
    const badRow = docOf(billBad);
    assertEqualOrThrow(badRow.status, 'rejected', 'rejected by Ainnova');
    assertEqualOrThrow(badRow.needs_review, 1, 'needs review');
    assertEqualOrThrow(badRow.contingency_event_id, event2[0].id, 'keeps its event for the report');
    const closed2 = db
      .prepare('SELECT * FROM fel_contingency_events WHERE id = ?')
      .get(event2[0].id);
    assertEqualOrThrow(
      closed2.ended_at,
      docOf(billGood).certified_at,
      'event ends at the first certification despite the rejected document',
    );
    assertEqualOrThrow(closed2.document_count, 2, 'second event counts two documents');

    offline(true);
    const billNext = await paidBill();
    await contingency(billNext);
    const event3 = openEvents();
    assertEqualOrThrow(event3.length, 1, 'a second outage opens its own event');
    assertOrThrow(event3[0].id !== event2[0].id, 'not folded into the earlier event');
    assertEqualOrThrow(
      docOf(billNext).contingency_event_id,
      event3[0].id,
      'linked to the new event',
    );
    offline(false);
    await nextSecond();
    const billOnline = await paidBill();
    const onlineCert = await certify(billOnline);
    assertEqualOrThrow(onlineCert.data.status, 'certified', 'online certification works again');
    offline(true);
    const billNext2 = await paidBill();
    await contingency(billNext2);
    const ended3 = db
      .prepare('SELECT * FROM fel_contingency_events WHERE id = ?')
      .get(event3[0].id);
    assertOrThrow(ended3.ended_at, 'an outage after recovery closes the previous event');
    assertEqualOrThrow(
      ended3.ended_at,
      docOf(billOnline).certified_at,
      'ended at the first certification after it began',
    );
    assertOrThrow(
      docOf(billNext2).contingency_event_id !== event3[0].id,
      'the new outage gets a new event',
    );
    assertEqualOrThrow(openEvents().length, 1, 'one open event');
    offline(false);
    const badPayload = JSON.parse(badRow.payload_json);
    badPayload.Encabezado.InfoDoc.Fecha = localFecha(5 * DAY);
    db.prepare('UPDATE fel_documents SET payload_json = ? WHERE id = ?').run(
      JSON.stringify(badPayload),
      badRow.id,
    );
    const badView = await call('GET', `/api/fel/bills/${billBad}`);
    assertEqualOrThrow(badView.data.print.mode, 'contingency', 'rejected contingency still prints');
    assertOrThrow(badView.data.contingencyAgeHours > 96, 'contingency age in hours');
    const reviewList = await call('GET', '/api/fel/documents?status=needs_review');
    const listed = reviewList.data.documents.find((d: any) => d.billId === billBad);
    assertEqualOrThrow(listed.nearDeadline, true, 'near deadline after 96 h');
    const notNear = (await call('GET', '/api/fel/documents')).data.documents.find(
      (d: any) => d.billId === bill2,
    );
    assertEqualOrThrow(notNear.nearDeadline, false, 'certified documents are never near deadline');
    fake.requests = [];
    const fixed = await certify(billBad, { receptor: '7654324' });
    assertEqualOrThrow(fixed.data.status, 'certified', 'corrected receiver certifies');
    assertEqualOrThrow(docOf(billBad).numero_acceso, FIRST + 101, 'access number column kept');
    assertEqualOrThrow(docOf(billBad).referencia, badRow.referencia, 'same referencia');
    assertEqualOrThrow(docOf(billBad).receptor_nit, '7654324', 'new receiver stored');
    assertEqualOrThrow(infoDoc(fake.requests[0]).Referencia, badRow.referencia, 'referencia sent');
    assertEqualOrThrow(infoDoc(fake.requests[0]).NumeroAcceso, String(FIRST + 101), 'same number');
    assertEqualOrThrow(infoDoc(fake.requests[0]).Fecha, localFecha(5 * DAY), 'same issue date');
    await runFelSweep(Date.now());
    assertEqualOrThrow(
      openEvents().length,
      0,
      'remaining events close once their documents certify',
    );
    assertEqualOrThrow(
      db.prepare('SELECT ended_at FROM fel_contingency_events WHERE id = ?').get(event2[0].id)
        .ended_at,
      closed2.ended_at,
      'a closed event keeps its end time',
    );

    console.log('\n11. contingency events report and mark as reported');
    const events = await call('GET', '/api/fel/contingency-events');
    assertEqualOrThrow(events.status, 200, 'events listed');
    assertEqualOrThrow(events.data.events.length, 4, 'four events');
    const deniedEvents = await call('GET', '/api/fel/contingency-events', undefined, serverAuth);
    assertEqualOrThrow(deniedEvents.status, 403, 'server cannot list events');
    const reported = await call('POST', `/api/fel/contingency-events/${event[0].id}/reported`);
    assertEqualOrThrow(reported.status, 200, `marked reported ${why(reported)}`);
    assertOrThrow(reported.data.event.reportedAt, 'reportedAt set');
    assertEqualOrThrow(reported.data.event.reportedBy, 'owner-test-001', 'reportedBy');
    assertOrThrow(
      db.prepare("SELECT 1 FROM audit_log WHERE action = 'fel.contingency_reported'").get(),
      'reporting audited',
    );
    const missingEvent = await call('POST', '/api/fel/contingency-events/99999/reported');
    assertEqualOrThrow(missingEvent.status, 404, 'missing event is 404');

    console.log('\n12. the sweeper does nothing in demo or offline mode');
    const billIdle = await paidBill();
    db.prepare('UPDATE bills SET paid_at = ? WHERE id = ?').run(sqlTime(10 * 60_000), billIdle);
    offline(true);
    const billQueued = await paidBill();
    await certify(billQueued);
    db.prepare('UPDATE fel_documents SET next_attempt_at = NULL WHERE bill_id = ?').run(billQueued);
    fake.requests = [];
    const offlineSweep = await runFelSweep(Date.now());
    assertEqualOrThrow(
      JSON.stringify(offlineSweep),
      '{"created":0,"attempted":0,"certified":0}',
      'offline sweep idle',
    );
    offline(false);
    activateDemoRuntime(userData);
    const demoSweep = await runFelSweep(Date.now());
    deactivateDemoRuntime();
    assertEqualOrThrow(
      JSON.stringify(demoSweep),
      '{"created":0,"attempted":0,"certified":0}',
      'demo sweep idle',
    );
    assertEqualOrThrow(fake.requests.length, 0, 'no Ainnova request in demo or offline');
    assertEqualOrThrow(docOf(billIdle), undefined, 'no backfill in demo or offline');
    const online = await runFelSweep(Date.now());
    assertEqualOrThrow(online.created, 1, 'backfill resumes online');
    assertEqualOrThrow(docOf(billQueued).status, 'certified', 'queued document certifies online');

    console.log('\n13. backfill is not stalled by 101 non-invoiceable paid bills');
    const template = await paidBill();
    const columns = (db.prepare('PRAGMA table_info(bills)').all() as { name: string }[])
      .map((c) => c.name)
      .filter((name) => name !== 'id');
    const overrides: Record<string, string> = {
      bill_number: "bill_number || '-zero-' || ?",
      total: '0',
      service_charge: '0',
      round_off: '0',
      paid_at: '?',
    };
    const clone = db.prepare(
      `INSERT INTO bills (${columns.join(', ')})
       SELECT ${columns.map((c) => overrides[c] ?? c).join(', ')} FROM bills WHERE id = ?`,
    );
    for (let i = 0; i < 101; i++) clone.run(String(i), sqlTime(10 * 60_000), template);
    db.prepare('UPDATE bills SET paid_at = ? WHERE id = ?').run(sqlTime(10 * 60_000), template);
    const billNewer = await paidBill();
    db.prepare('UPDATE bills SET paid_at = ? WHERE id = ?').run(sqlTime(10 * 60_000), billNewer);
    const stall = await runFelSweep(Date.now());
    assertEqualOrThrow(stall.created, 2, 'only invoiceable bills are backfilled');
    assertEqualOrThrow(docOf(billNewer).status, 'certified', 'the newer bill is backfilled');

    console.log('\n14. retry backoff is 1, 2, 5, 10, 30 then every 30 minutes per round');
    fake.mode = 'timeout';
    const billBack = await paidBill();
    const delays: number[] = [];
    const delayOf = () => {
      const row = docOf(billBack);
      const at = (t: string) => new Date(`${t.replace(' ', 'T')}Z`).getTime();
      return Math.round((at(row.next_attempt_at) - at(row.updated_at)) / 60_000);
    };
    await certify(billBack);
    delays.push(delayOf());
    for (let round = 0; round < 5; round++) {
      db.prepare('UPDATE fel_documents SET next_attempt_at = ? WHERE bill_id = ?').run(
        sqlTime(1000),
        billBack,
      );
      await runFelSweep(Date.now());
      delays.push(delayOf());
    }
    assertEqualOrThrow(delays.join(','), '1,2,5,10,30,30', 'backoff schedule');
    assertEqualOrThrow(docOf(billBack).attempts, 12, 'two sends per round');

    console.log('\n15. stopping the sweeper cancels a hanging send');
    process.env.FLO_FEL_TIMEOUT_MS = '8000';
    db.prepare('UPDATE fel_documents SET next_attempt_at = ? WHERE bill_id = ?').run(
      sqlTime(1000),
      billBack,
    );
    fake.requests = [];
    startFelSweeper();
    const hanging = runFelSweep(Date.now());
    for (let i = 0; i < 100 && fake.requests.length === 0; i++) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assertEqualOrThrow(fake.requests.length, 1, 'a send is hanging');
    const stopStarted = Date.now();
    await stopFelSweeper();
    const stopMs = Date.now() - stopStarted;
    assertOrThrow(stopMs < 1000, `stop resolved in ${stopMs} ms`);
    const stopped = await hanging;
    assertEqualOrThrow(stopped.attempted, 1, 'one document attempted');
    assertEqualOrThrow(fake.requests.length, 1, 'no immediate retry after cancel');
    assertEqualOrThrow(docOf(billBack).status, 'pending', 'left pending for the next run');
    assertEqualOrThrow(docOf(billBack).last_error, 'Ainnova request cancelled', 'cancel recorded');
    process.env.FLO_FEL_TIMEOUT_MS = '300';
    fake.mode = 'ok';
    db.prepare('UPDATE fel_documents SET next_attempt_at = ? WHERE bill_id = ?').run(
      sqlTime(1000),
      billBack,
    );
    const resumed = await runFelSweep(Date.now());
    assertEqualOrThrow(resumed.certified, 1, 'a later run works after stop');

    console.log('\n16. a contingency document keeps its receiver until it is rejected');
    offline(true);
    const billLocked = await paidBill();
    const issuedLocked = await contingency(billLocked);
    assertEqualOrThrow(issuedLocked.status, 200, `contingency issued ${why(issuedLocked)}`);
    const changed = await certify(billLocked, { receptor: '7654324' });
    assertEqualOrThrow(changed.status, 409, 'receiver change refused');
    assertEqualOrThrow(changed.data.code, 'fel_contingency_receiver_locked', 'locked code');
    assertEqualOrThrow(docOf(billLocked).receptor_nit, 'CF', 'receiver unchanged');
    const sameReceiver = await certify(billLocked, { receptor: 'cf' });
    assertEqualOrThrow(sameReceiver.status, 200, `same receiver is accepted ${why(sameReceiver)}`);

    console.log(
      '\n17. after a database replacement contingency waits for the range to be confirmed',
    );
    const billBeforeRestore = await paidBill();
    await certify(billBeforeRestore);
    const referenciaBefore = docOf(billBeforeRestore).referencia;
    const installBefore = getInstallationId();
    db.transaction(() => resetFelAfterDatabaseReplacement(db))();
    assertOrThrow(getInstallationId() !== installBefore, 'installation id regenerated');
    const reviewStatus = await call('GET', '/api/fel/access-range');
    assertEqualOrThrow(reviewStatus.data.needsReview, true, 'range flagged for review');
    const rangeBefore = JSON.stringify(range());
    const billAfterRestore = await paidBill();
    const blocked = await contingency(billAfterRestore);
    assertEqualOrThrow(blocked.status, 409, 'contingency refused until the range is confirmed');
    assertEqualOrThrow(blocked.data.code, 'fel_access_range_needs_review', 'needs review code');
    assertEqualOrThrow(JSON.stringify(range()), rangeBefore, 'no access number consumed');
    const pendingAfter = await certify(billAfterRestore);
    assertEqualOrThrow(pendingAfter.data.status, 'pending', 'offline certify still pending');
    assertOrThrow(
      docOf(billAfterRestore).referencia.startsWith(`FC-${getInstallationId()}-`),
      'new documents use the new installation id',
    );
    assertEqualOrThrow(
      docOf(billBeforeRestore).referencia,
      referenciaBefore,
      'existing documents keep their referencia',
    );
    const current = range();
    const confirmed = await call('PUT', '/api/fel/access-range', {
      from: current.range_from,
      to: current.range_to,
    });
    assertEqualOrThrow(confirmed.status, 200, `range confirmed ${why(confirmed)}`);
    assertEqualOrThrow(confirmed.data.needsReview, false, 'saving the range clears the flag');
    const allowed = await contingency(billAfterRestore);
    assertEqualOrThrow(allowed.status, 200, `contingency allowed again ${why(allowed)}`);
    offline(false);
    db.prepare('UPDATE fel_documents SET next_attempt_at = ? WHERE bill_id = ?').run(
      sqlTime(1000),
      billBeforeRestore,
    );
    await runFelSweep(Date.now());
    assertEqualOrThrow(
      docOf(billBeforeRestore).status,
      'certified',
      'old pending resend certifies',
    );
    assertEqualOrThrow(
      docOf(billBeforeRestore).referencia,
      referenciaBefore,
      'resent with its stored referencia',
    );

    console.log('\nAll FEL contingency tests passed');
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
