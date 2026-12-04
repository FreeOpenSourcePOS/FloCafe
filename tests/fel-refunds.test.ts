/**
 * FEL on refunds: certified bills are immutable, refunds void the document at Ainnova before the
 * refund is recorded and reissue the remainder, and the receiver can be corrected by void and
 * reissue. Runs the real routes against a fake Ainnova server that answers GeneraDTE and AnulaDTE.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/fel-refunds.test.ts
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-fel-refunds-'));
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
const localCompact = () => {
  const [d, m, y] = new Intl.DateTimeFormat('en-GB', {
    timeZone: TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  })
    .format(new Date())
    .split('/');
  return `${y}${m}${d}`;
};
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

  const { userId: ownerId, authHeader } = seedOwnerUser(db);
  db.prepare('UPDATE users SET pin_hash = ? WHERE id = ?').run(bcrypt.hashSync(PIN, 4), ownerId);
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
  const audits = (action: string, entityId: number) =>
    db
      .prepare('SELECT * FROM audit_log WHERE action = ? AND entity_id = ?')
      .all(action, String(entityId)) as any[];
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

    console.log('\n1. a certified bill refuses discounts, charges and order changes');
    const locked = await certifiedBill();
    const billDiscount = await call('POST', `/api/bills/${locked.billId}/discount`, {
      type: 'amount',
      value: 5,
      reason: 'promo',
    });
    assertEqualOrThrow(billDiscount.status, 409, `bill discount refused ${why(billDiscount, 409)}`);
    assertEqualOrThrow(billDiscount.data.code, 'fel_bill_locked', 'bill discount code');
    const charges = await call('PATCH', `/api/bills/${locked.billId}/charges`, {
      charge_id: 'service_charge',
      waived: true,
    });
    assertEqualOrThrow(charges.status, 409, `charges refused ${why(charges, 409)}`);
    assertEqualOrThrow(charges.data.code, 'fel_bill_locked', 'charges code');
    const orderDiscount = await call('POST', `/api/orders/${locked.orderId}/discount`, {
      type: 'amount',
      value: 5,
    });
    assertEqualOrThrow(orderDiscount.status, 409, `order discount ${why(orderDiscount, 409)}`);
    assertEqualOrThrow(orderDiscount.data.code, 'fel_bill_locked', 'order discount code');
    const convert = await call('PATCH', `/api/orders/${locked.orderId}/convert-to-takeaway`, {});
    assertEqualOrThrow(convert.status, 409, `convert refused ${why(convert, 409)}`);
    assertEqualOrThrow(convert.data.code, 'fel_bill_locked', 'convert code');
    const unlocked = await paidBill();
    const freeConvert = await call(
      'PATCH',
      `/api/orders/${unlocked.orderId}/convert-to-takeaway`,
      {},
    );
    assertEqualOrThrow(freeConvert.status, 400, 'a bill without a document gets the usual answer');

    console.log('\n2. full refund voids the document and creates no reissue');
    const full = await certifiedBill(undefined, ['prod-cafe']);
    fake.requests = [];
    const fullRefund = await refund(full.billId, { amount: 25, reason: 'Cliente insatisfecho' });
    assertEqualOrThrow(fullRefund.status, 201, `full refund ${why(fullRefund, 201)}`);
    const fullDocs = docs(full.billId);
    assertEqualOrThrow(fullDocs.length, 1, 'no reissued document');
    assertEqualOrThrow(fullDocs[0].status, 'voided', 'document voided');
    assertEqualOrThrow(fullDocs[0].void_reason, 'Cliente insatisfecho', 'void reason stored');
    assertOrThrow(Boolean(fullDocs[0].voided_at), 'voided_at set');
    assertEqualOrThrow(anulaRequests().length, 1, 'one AnulaDTE call');
    assertEqualOrThrow(generaRequests().length, 0, 'no GeneraDTE call');
    const anula = anulaRequests()[0].headers;
    assertEqualOrThrow(anula.nitemisor, '1234567K', 'AnulaDTE NitEmisor');
    assertEqualOrThrow(anula.serie, fullDocs[0].serie, 'AnulaDTE Serie');
    assertEqualOrThrow(anula.preimpreso, fullDocs[0].preimpreso, 'AnulaDTE Preimpreso');
    assertEqualOrThrow(anula.nitcomprador, 'CF', 'AnulaDTE NitComprador');
    assertEqualOrThrow(anula.fechaanulacion, localCompact(), 'FechaAnulacion is local AAAAMMDD');
    assertEqualOrThrow(anula.motivoanulacion, 'Cliente insatisfecho', 'MotivoAnulacion');
    const voidAudit = audits('fel.voided', fullDocs[0].id);
    assertEqualOrThrow(voidAudit.length, 1, 'void audited');
    assertEqualOrThrow(voidAudit[0].actor_id, ownerId, 'void attributed to the caller');
    assertEqualOrThrow(fullRefund.data.fel.status, 'voided', 'refund response carries FEL view');

    console.log('\n3. item refund voids and reissues without that item');
    const itemBill = await certifiedBill('7654321');
    fake.requests = [];
    const itemRefund = await refund(itemBill.billId, {
      order_item_id: itemBill.items['prod-pastel'],
    });
    assertEqualOrThrow(itemRefund.status, 201, `item refund ${why(itemRefund, 201)}`);
    const itemDocs = docs(itemBill.billId);
    assertEqualOrThrow(itemDocs.length, 2, 'a second sequence exists');
    assertEqualOrThrow(itemDocs[0].status, 'voided', 'first document voided');
    assertEqualOrThrow(itemDocs[0].void_reason, 'Reembolso', 'default void reason');
    assertEqualOrThrow(anulaRequests()[0].headers.motivoanulacion, 'Reembolso', 'default motivo');
    assertEqualOrThrow(anulaRequests()[0].headers.nitcomprador, '7654321', 'void uses receptor');
    assertEqualOrThrow(itemDocs[1].status, 'certified', 'reissue certified');
    assertEqualOrThrow(itemDocs[1].sequence, 1, 'sequence + 1');
    assertOrThrow(itemDocs[1].referencia.endsWith('-1'), `referencia ${itemDocs[1].referencia}`);
    assertOrThrow(itemDocs[1].referencia !== itemDocs[0].referencia, 'new referencia');
    assertEqualOrThrow(itemDocs[1].receptor_nit, '7654321', 'same receptor');
    assertEqualOrThrow(itemDocs[1].total, '25.00', 'reissued total without the pastel');
    const reissueBody = generaRequests()[0].body.DocElectronico;
    assertEqualOrThrow(reissueBody.Detalles.Productos.length, 1, 'one line left');
    assertEqualOrThrow(reissueBody.Detalles.Productos[0].Descripcion, 'Cafe', 'cafe kept');
    assertEqualOrThrow(audits('fel.reissued', itemDocs[1].id).length, 1, 'reissue audited');
    const anulaBeforeGenera =
      fake.requests.findIndex((r) => r.service === 'AnulaDTE') <
      fake.requests.findIndex((r) => r.service !== 'AnulaDTE');
    assertOrThrow(anulaBeforeGenera, 'void happens before reissue');
    const view = await call('GET', `/api/fel/bills/${itemBill.billId}`);
    assertEqualOrThrow(view.data.documentId, itemDocs[1].id, 'view shows the reissue');
    assertEqualOrThrow(view.data.print.mode, 'certified', 'reissue prints certified');

    console.log('\n4. amount refund reissues with an extra prorated discount');
    const amountBill = await certifiedBill();
    fake.requests = [];
    const amountRefund = await refund(amountBill.billId, { amount: 10, reason: 'Ajuste' });
    assertEqualOrThrow(amountRefund.status, 201, `amount refund ${why(amountRefund, 201)}`);
    const amountDocs = docs(amountBill.billId);
    assertEqualOrThrow(amountDocs[1].status, 'certified', 'amount reissue certified');
    assertEqualOrThrow(amountDocs[1].total, '55.00', 'reissued total = paid - refunded');
    const totales = generaRequests()[0].body.DocElectronico.Encabezado.Totales;
    assertEqualOrThrow(totales.Total, 55, 'Totales.Total');
    assertEqualOrThrow(totales.Descuento, 10, 'refund became a discount');
    assertEqualOrThrow(
      generaRequests()[0].body.DocElectronico.Detalles.Productos.length,
      2,
      'both lines kept',
    );

    console.log('\n5. a second refund voids the reissue and issues sequence 2');
    fake.requests = [];
    const second = await refund(amountBill.billId, {
      order_item_id: amountBill.items['prod-cafe'],
    });
    assertEqualOrThrow(second.status, 201, `second refund ${why(second, 201)}`);
    const secondDocs = docs(amountBill.billId);
    assertEqualOrThrow(secondDocs.length, 3, 'three sequences');
    assertEqualOrThrow(secondDocs[1].status, 'voided', 'sequence 1 voided');
    assertEqualOrThrow(secondDocs[2].status, 'certified', 'sequence 2 certified');
    assertOrThrow(secondDocs[2].referencia.endsWith('-2'), 'referencia -2');
    assertEqualOrThrow(anulaRequests()[0].headers.serie, secondDocs[1].serie, 'voids sequence 1');

    console.log('\n6. void failure leaves no refund and the document certified');
    const failBill = await certifiedBill();
    for (const mode of ['reject', 'timeout'] as const) {
      fake.anula = mode;
      fake.requests = [];
      const failed = await refund(failBill.billId, { amount: 10 });
      assertEqualOrThrow(failed.status, 502, `void ${mode} refused ${why(failed, 502)}`);
      assertEqualOrThrow(failed.data.code, 'fel_void_failed', `void ${mode} code`);
      assertOrThrow(typeof failed.data.error === 'string' && failed.data.error.length > 0, 'msg');
      assertEqualOrThrow(refundCount(failBill.billId), 0, `no refund after void ${mode}`);
      const failDocs = docs(failBill.billId);
      assertEqualOrThrow(failDocs.length, 1, `no reissue after void ${mode}`);
      assertEqualOrThrow(failDocs[0].status, 'certified', `still certified after void ${mode}`);
      assertEqualOrThrow(generaRequests().length, 0, `no GeneraDTE after void ${mode}`);
    }
    assertEqualOrThrow(
      db.prepare('SELECT payment_status FROM bills WHERE id = ?').get(failBill.billId)
        .payment_status,
      'paid',
      'bill still paid',
    );
    fake.anula = 'ok';
    const retried = await refund(failBill.billId, { amount: 10 });
    assertEqualOrThrow(
      retried.status,
      201,
      `refund works once Ainnova answers ${why(retried, 201)}`,
    );

    console.log('\n7. a document from a previous month cannot be voided');
    const oldBill = await certifiedBill();
    db.prepare('UPDATE fel_documents SET certified_at = ? WHERE bill_id = ?').run(
      sqlTime(40 * DAY),
      oldBill.billId,
    );
    fake.requests = [];
    const closed = await refund(oldBill.billId, { amount: 10 });
    assertEqualOrThrow(closed.status, 409, `previous month refused ${why(closed, 409)}`);
    assertEqualOrThrow(closed.data.code, 'fel_void_month_closed', 'month closed code');
    assertEqualOrThrow(refundCount(oldBill.billId), 0, 'no refund for a closed month');
    assertEqualOrThrow(fake.requests.length, 0, 'no Ainnova call for a closed month');
    assertEqualOrThrow(docs(oldBill.billId)[0].status, 'certified', 'still certified');

    console.log('\n8. an uncertified contingency document blocks refunds');
    offline(true);
    const contBill = await paidBill();
    await certify(contBill.billId);
    const cont = await call('POST', `/api/fel/bills/${contBill.billId}/contingency`, {});
    assertEqualOrThrow(cont.status, 200, `contingency ${why(cont)}`);
    offline(false);
    fake.requests = [];
    const contRefund = await refund(contBill.billId, { amount: 10 });
    assertEqualOrThrow(contRefund.status, 409, `contingency refused ${why(contRefund, 409)}`);
    assertEqualOrThrow(contRefund.data.code, 'fel_contingency_pending', 'contingency code');
    assertEqualOrThrow(refundCount(contBill.billId), 0, 'no refund for pending contingency');
    assertEqualOrThrow(fake.requests.length, 0, 'no Ainnova call for pending contingency');

    console.log('\n9. a never-sent pending document is superseded without Ainnova');
    offline(true);
    const pendBill = await paidBill();
    const pend = await certify(pendBill.billId);
    assertEqualOrThrow(pend.data.status, 'pending', 'offline leaves pending');
    fake.requests = [];
    const pendRefund = await refund(pendBill.billId, {
      order_item_id: pendBill.items['prod-pastel'],
    });
    assertEqualOrThrow(pendRefund.status, 201, `pending refund ${why(pendRefund, 201)}`);
    const pendDocs = docs(pendBill.billId);
    assertEqualOrThrow(pendDocs[0].status, 'voided', 'pending superseded');
    assertEqualOrThrow(
      pendDocs[0].void_reason,
      'superseded_before_certification',
      'superseded reason',
    );
    assertEqualOrThrow(fake.requests.length, 0, 'no Ainnova call while offline');
    assertEqualOrThrow(pendDocs[1].status, 'pending', 'new sequence waits offline');
    assertEqualOrThrow(pendDocs[1].total, '25.00', 'new sequence reflects the refund');
    offline(false);
    db.prepare('UPDATE fel_documents SET next_attempt_at = NULL WHERE id = ?').run(pendDocs[1].id);
    await runFelSweep(Date.now());
    assertEqualOrThrow(docs(pendBill.billId)[1].status, 'certified', 'sweep certifies sequence 1');
    assertEqualOrThrow(docs(pendBill.billId)[0].needs_review, 0, 'superseded doc not flagged');

    console.log('\n10. a failed reissue stays pending for the sweep');
    const reBill = await certifiedBill();
    fake.genera = 'timeout';
    const reRefund = await refund(reBill.billId, { amount: 5 });
    assertEqualOrThrow(
      reRefund.status,
      201,
      `refund kept when reissue fails ${why(reRefund, 201)}`,
    );
    assertEqualOrThrow(docs(reBill.billId)[1].status, 'pending', 'reissue pending');
    fake.genera = 'ok';
    db.prepare('UPDATE fel_documents SET next_attempt_at = NULL WHERE bill_id = ?').run(
      reBill.billId,
    );
    await runFelSweep(Date.now());
    const reDocs = docs(reBill.billId);
    assertEqualOrThrow(reDocs[1].status, 'certified', 'sweep certifies the reissue');
    assertEqualOrThrow(reDocs[1].total, '60.00', 'reissue total');
    assertEqualOrThrow(reDocs.length, 2, 'no extra sequence from the sweep');

    console.log('\n11. crash between void and refund: sweep flags for review, no reissue');
    const crashBill = await certifiedBill();
    db.prepare(
      "UPDATE fel_documents SET status = 'voided', voided_at = ?, void_reason = 'Reembolso' WHERE bill_id = ?",
    ).run(sqlTime(5 * 60_000), crashBill.billId);
    fake.requests = [];
    await runFelSweep(Date.now());
    const crashDocs = docs(crashBill.billId);
    assertEqualOrThrow(crashDocs.length, 1, 'no automatic reissue');
    assertEqualOrThrow(crashDocs[0].needs_review, 1, 'flagged for review');
    assertEqualOrThrow(fake.requests.length, 0, 'no Ainnova call');
    assertEqualOrThrow(docs(full.billId)[0].needs_review, 0, 'voided with refund not flagged');
    assertEqualOrThrow(
      docs(itemBill.billId)[0].needs_review,
      0,
      'voided with next seq not flagged',
    );
    const reviewList = await call('GET', '/api/fel/documents?status=needs_review');
    assertOrThrow(
      reviewList.data.documents.some(
        (d: any) => d.billId === crashBill.billId || d.bill_id === crashBill.billId,
      ),
      'crash document is listed for review',
    );

    console.log('\n12. idempotent replay does not void or reissue twice');
    const idemBill = await certifiedBill();
    fake.requests = [];
    const idemHeaders = { ...authHeader, 'Idempotency-Key': 'fel-refund-idem-1' };
    const body = { order_item_id: idemBill.items['prod-pastel'] };
    const firstIdem = await refund(idemBill.billId, body, idemHeaders);
    assertEqualOrThrow(firstIdem.status, 201, `idempotent refund ${why(firstIdem, 201)}`);
    const requestsAfterFirst = fake.requests.length;
    const replayed = await refund(idemBill.billId, body, idemHeaders);
    assertEqualOrThrow(replayed.status, 201, 'replay accepted');
    assertEqualOrThrow(replayed.data.refund.id, firstIdem.data.refund.id, 'same refund');
    assertEqualOrThrow(fake.requests.length, requestsAfterFirst, 'replay makes no Ainnova call');
    assertEqualOrThrow(docs(idemBill.billId).length, 2, 'still two sequences');
    assertEqualOrThrow(refundCount(idemBill.billId), 1, 'one refund row');
    const raceBill = await certifiedBill();
    fake.requests = [];
    fake.anulaDelayMs = 150;
    const raceHeaders = { ...authHeader, 'Idempotency-Key': 'fel-refund-idem-2' };
    const raceBody = { order_item_id: raceBill.items['prod-pastel'] };
    const firstRace = refund(raceBill.billId, raceBody, raceHeaders);
    const retryRace = call(
      'POST',
      '/api/refunds',
      { bill_id: raceBill.billId, method: 'cash', approver_id: ownerId, ...raceBody },
      raceHeaders,
    );
    const [r1, r2] = await Promise.all([firstRace, retryRace]);
    fake.anulaDelayMs = 0;
    assertEqualOrThrow(r1.status, 201, `first concurrent refund ${why(r1, 201)}`);
    assertEqualOrThrow(r2.status, 201, `retry without PIN waits for the void ${why(r2, 201)}`);
    assertEqualOrThrow(r2.data.refund.id, r1.data.refund.id, 'retry replays the same refund');
    assertEqualOrThrow(anulaRequests().length, 1, 'one void for concurrent retries');
    assertEqualOrThrow(generaRequests().length, 1, 'one reissue for concurrent retries');
    assertEqualOrThrow(docs(raceBill.billId).length, 2, 'two sequences after concurrent retries');

    console.log('\n13. the per-bill lock covers the whole refund');
    const lockBill = await certifiedBill();
    fake.requests = [];
    fake.anulaDelayMs = 150;
    const refundPromise = refund(lockBill.billId, { amount: 5 });
    for (let i = 0; i < 100 && anulaRequests().length === 0; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const concurrentCertify = await certify(lockBill.billId);
    const lockRefund = await refundPromise;
    fake.anulaDelayMs = 0;
    assertEqualOrThrow(lockRefund.status, 201, `refund under lock ${why(lockRefund, 201)}`);
    assertEqualOrThrow(concurrentCertify.status, 200, 'concurrent certify answered');
    assertEqualOrThrow(concurrentCertify.data.status, 'certified', 'certify sees the final state');
    assertEqualOrThrow(concurrentCertify.data.documentId, docs(lockBill.billId)[1].id, 'reissue');
    assertEqualOrThrow(generaRequests().length, 1, 'only the reissue was sent');
    assertEqualOrThrow(docs(lockBill.billId).length, 2, 'two sequences');

    console.log('\n14. correct-receiver voids and reissues the same amount with a new NIT');
    const recBill = await certifiedBill();
    fake.requests = [];
    const denied = await call(
      'POST',
      `/api/fel/bills/${recBill.billId}/correct-receiver`,
      { receptor: '7654321' },
      serverAuth,
    );
    assertEqualOrThrow(denied.status, 403, 'server role cannot correct the receiver');
    const badNit = await call('POST', `/api/fel/bills/${recBill.billId}/correct-receiver`, {
      receptor: 12,
    });
    assertEqualOrThrow(badNit.status, 400, 'invalid receptor refused');
    assertEqualOrThrow(fake.requests.length, 0, 'nothing sent for bad input');
    const corrected = await call('POST', `/api/fel/bills/${recBill.billId}/correct-receiver`, {
      receptor: '7654321',
    });
    assertEqualOrThrow(corrected.status, 200, `receiver corrected ${why(corrected)}`);
    assertEqualOrThrow(corrected.data.status, 'certified', 'reissued certified');
    assertEqualOrThrow(corrected.data.receptorNit, '7654321', 'new NIT');
    const recDocs = docs(recBill.billId);
    assertEqualOrThrow(recDocs[0].status, 'voided', 'old document voided');
    assertEqualOrThrow(recDocs[1].total, recDocs[0].total, 'same amount');
    assertEqualOrThrow(recDocs[1].receptor_nit, '7654321', 'stored new NIT');
    assertOrThrow(recDocs[1].referencia.endsWith('-1'), 'reissue referencia -1');
    assertEqualOrThrow(anulaRequests()[0].headers.nitcomprador, 'CF', 'void used the old NIT');
    assertEqualOrThrow(refundCount(recBill.billId), 0, 'no refund recorded');
    offline(true);
    const contBill2 = await paidBill();
    await certify(contBill2.billId);
    await call('POST', `/api/fel/bills/${contBill2.billId}/contingency`, {});
    offline(false);
    const notCertified = await call('POST', `/api/fel/bills/${contBill2.billId}/correct-receiver`, {
      receptor: '7654321',
    });
    assertEqualOrThrow(notCertified.status, 409, 'uncertified contingency cannot be corrected');
    assertEqualOrThrow(notCertified.data.code, 'fel_contingency_pending', 'contingency code');
    fake.anula = 'reject';
    const recFail = await certifiedBill();
    const recFailed = await call('POST', `/api/fel/bills/${recFail.billId}/correct-receiver`, {
      receptor: '7654321',
    });
    fake.anula = 'ok';
    assertEqualOrThrow(recFailed.status, 502, 'void failure refuses the correction');
    assertEqualOrThrow(docs(recFail.billId).length, 1, 'no reissue when the void fails');
    assertEqualOrThrow(docs(recFail.billId)[0].status, 'certified', 'still certified');

    console.log('\n15. a bill with FEL documents cannot be hard-deleted');
    const delOrder = await call('POST', '/api/orders', {
      type: 'takeaway',
      items: [{ product_id: 'prod-cafe', quantity: 1 }],
    });
    const delGenerated = await call('POST', '/api/bills/generate', {
      order_id: delOrder.data.order.id,
    });
    const delBill = {
      billId: Number(delGenerated.data.bill.id),
      orderId: String(delOrder.data.order.id),
    };
    const billNumber = delGenerated.data.bill.bill_number;
    db.prepare("UPDATE orders SET status = 'cancelled' WHERE id = ?").run(delBill.orderId);
    const eligible = await call('GET', `/api/bills/${delBill.billId}/retention`);
    assertEqualOrThrow(eligible.data.canDelete, true, 'without documents the bill is deletable');
    db.prepare(
      `INSERT INTO fel_documents (bill_id, sequence, referencia, nit_emisor, tipo_doc, establecimiento,
         maquina, receptor_nit, total, status, created_at, updated_at)
       VALUES (?, 0, ?, '1234567K', 1, 2, '1', 'CF', '25.00', 'rejected', ?, ?)`,
    ).run(delBill.billId, `FC-del-${delBill.billId}-0`, now(), now());
    const impact = await call('GET', `/api/bills/${delBill.billId}/retention`);
    assertEqualOrThrow(impact.data.canDelete, false, 'retention impact hides delete');
    const deleted = await call('POST', `/api/bills/${delBill.billId}/retention`, {
      action: 'delete',
      confirmation: billNumber,
    });
    assertEqualOrThrow(deleted.status, 409, `delete refused ${why(deleted, 409)}`);
    assertEqualOrThrow(deleted.data.code, 'fel_bill_has_documents', 'delete refusal code');
    assertOrThrow(
      Boolean(db.prepare('SELECT 1 FROM bills WHERE id = ?').get(delBill.billId)),
      'bill kept',
    );

    console.log('\n16. a void interrupted mid-request is flagged for review, never re-voided');
    const stuckBill = await certifiedBill();
    const freshBill = await certifiedBill();
    db.prepare("UPDATE fel_documents SET status = 'voiding', updated_at = ? WHERE bill_id = ?").run(
      sqlTime(5 * 60_000),
      stuckBill.billId,
    );
    db.prepare("UPDATE fel_documents SET status = 'voiding', updated_at = ? WHERE bill_id = ?").run(
      sqlTime(10_000),
      freshBill.billId,
    );
    fake.requests = [];
    await runFelSweep(Date.now());
    const stuck = docs(stuckBill.billId)[0];
    assertEqualOrThrow(stuck.needs_review, 1, 'stale voiding flagged');
    assertEqualOrThrow(stuck.last_error, 'internal:void_unconfirmed', 'stale voiding reason');
    assertEqualOrThrow(stuck.status, 'voiding', 'stale voiding left as is');
    assertEqualOrThrow(docs(freshBill.billId)[0].needs_review, 0, 'fresh voiding not flagged');
    assertEqualOrThrow(anulaRequests().length, 0, 'the sweep never voids on its own');
    const stuckList = await call('GET', '/api/fel/documents?status=needs_review');
    assertOrThrow(
      stuckList.data.documents.some((d: any) => d.billId === stuckBill.billId),
      'stale voiding is listed for review',
    );

    console.log('\n17. a bill refunded before any document is backfilled for the remainder');
    const earlyBill = await paidBill();
    const earlyRefund = await refund(earlyBill.billId, { amount: 10 });
    assertEqualOrThrow(earlyRefund.status, 201, `early refund ${why(earlyRefund, 201)}`);
    assertEqualOrThrow(docs(earlyBill.billId).length, 0, 'no document yet');
    assertEqualOrThrow(
      db.prepare('SELECT payment_status FROM bills WHERE id = ?').get(earlyBill.billId)
        .payment_status,
      'partially_refunded',
      'bill partially refunded',
    );
    await runFelSweep(Date.now() + 6 * 60_000);
    const earlyDocs = docs(earlyBill.billId);
    assertEqualOrThrow(earlyDocs.length, 1, 'backfill created a document');
    assertEqualOrThrow(earlyDocs[0].status, 'certified', 'backfilled document certified');
    assertEqualOrThrow(earlyDocs[0].total, '55.00', 'backfill invoices paid - refunded');

    console.log('\n18. a refund that fails after the void reissues the sale as it stands');
    const lateFail = await certifiedBill();
    const goodHash = db.prepare('SELECT pin_hash FROM users WHERE id = ?').get(ownerId).pin_hash;
    fake.requests = [];
    fake.anulaDelayMs = 150;
    const failing = refund(lateFail.billId, { amount: 10 });
    for (let i = 0; i < 100 && anulaRequests().length === 0; i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    assertEqualOrThrow(anulaRequests().length, 1, 'void in flight');
    // The approver's PIN changes mid-void, so createRefund refuses the pre-verified approval.
    db.prepare('UPDATE users SET pin_hash = ? WHERE id = ?').run(
      bcrypt.hashSync('1357', 4),
      ownerId,
    );
    const failedLate = await failing;
    fake.anulaDelayMs = 0;
    db.prepare('UPDATE users SET pin_hash = ? WHERE id = ?').run(goodHash, ownerId);
    assertEqualOrThrow(failedLate.status, 403, `refund refused after void ${why(failedLate, 403)}`);
    assertEqualOrThrow(refundCount(lateFail.billId), 0, 'no refund row');
    const lateDocs = docs(lateFail.billId);
    assertEqualOrThrow(lateDocs.length, 2, 'reissued at sequence + 1');
    assertEqualOrThrow(lateDocs[0].status, 'voided', 'original voided');
    assertEqualOrThrow(lateDocs[1].status, 'certified', 'reissue certified');
    assertEqualOrThrow(lateDocs[1].total, '65.00', 'reissue for the full amount');
    assertOrThrow(lateDocs[1].referencia.endsWith('-1'), 'reissue referencia -1');
    assertEqualOrThrow(
      db.prepare('SELECT payment_status FROM bills WHERE id = ?').get(lateFail.billId)
        .payment_status,
      'paid',
      'bill still paid',
    );

    console.log('\n19. a sent but unconfirmed document is resolved before the refund');
    const unconfirmed = async () => {
      fake.genera = 'timeout';
      const bill = await paidBill();
      const res = await certify(bill.billId);
      fake.genera = 'ok';
      assertEqualOrThrow(res.data.status, 'pending', 'send unconfirmed');
      assertOrThrow(docs(bill.billId)[0].attempts > 0, 'document was sent');
      return bill;
    };
    const resentOk = await unconfirmed();
    fake.requests = [];
    const okRefund = await refund(resentOk.billId, { amount: 10 });
    assertEqualOrThrow(okRefund.status, 201, `resend certified then voided ${why(okRefund, 201)}`);
    const okDocs = docs(resentOk.billId);
    assertOrThrow(Boolean(okDocs[0].serie), 'the resend certified the document');
    assertEqualOrThrow(okDocs[0].status, 'voided', 'then it was voided');
    assertEqualOrThrow(okDocs[0].void_reason, 'Reembolso', 'voided at Ainnova');
    assertEqualOrThrow(anulaRequests().length, 1, 'one AnulaDTE');
    assertEqualOrThrow(okDocs[1].status, 'certified', 'reissue certified');
    assertEqualOrThrow(okDocs[1].total, '55.00', 'reissue total');

    const resentRejected = await unconfirmed();
    fake.rejectReferencias.add(docs(resentRejected.billId)[0].referencia);
    fake.requests = [];
    const rejRefund = await refund(resentRejected.billId, { amount: 10 });
    assertEqualOrThrow(rejRefund.status, 201, `rejected resend superseded ${why(rejRefund, 201)}`);
    const rejDocs = docs(resentRejected.billId);
    assertEqualOrThrow(rejDocs[0].status, 'voided', 'rejected document retired');
    assertEqualOrThrow(rejDocs[0].void_reason, 'superseded_before_certification', 'superseded');
    assertEqualOrThrow(anulaRequests().length, 0, 'nothing to void at Ainnova');
    assertEqualOrThrow(rejDocs[1].status, 'certified', 'reissue certified');
    assertEqualOrThrow(rejDocs[1].total, '55.00', 'reissue total');
    assertEqualOrThrow(refundCount(resentRejected.billId), 1, 'refund recorded');

    const resentDown = await unconfirmed();
    fake.genera = 'timeout';
    fake.requests = [];
    const downRefund = await refund(resentDown.billId, { amount: 10 });
    fake.genera = 'ok';
    assertEqualOrThrow(downRefund.status, 409, `unresolved send refused ${why(downRefund, 409)}`);
    assertEqualOrThrow(downRefund.data.code, 'fel_send_unresolved', 'unresolved code');
    assertEqualOrThrow(refundCount(resentDown.billId), 0, 'no refund while unresolved');
    assertEqualOrThrow(anulaRequests().length, 0, 'no void while unresolved');
    assertEqualOrThrow(docs(resentDown.billId).length, 1, 'no new sequence');
    assertEqualOrThrow(docs(resentDown.billId)[0].status, 'pending', 'still pending');

    console.log('\nAll FEL refund tests passed');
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
