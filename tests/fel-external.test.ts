/**
 * Sales invoiced outside FloCafe (SAT portal): marking, unmarking, and how the mark keeps
 * certification, the sweep and contingency away from the bill. Driven over HTTP against a
 * fake Ainnova server.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/fel-external.test.ts
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-fel-external-'));
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron')
    return {
      app: { isPackaged: true, getPath: () => userData, getVersion: () => 'test' },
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
process.env.FLO_E2E_DB_PATH = path.join(userData, 'upgrade.db');
process.env.FLO_FEL_TIMEOUT_MS = '300';
delete process.env.FLO_MATRIX_OFFLINE;

const jwt = require('jsonwebtoken');
const dbModule = require('../main/db');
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
const { runFelSweep } = require('../main/services/fel/fel-sweeper');

const fake = {
  mode: 'ok' as 'ok' | 'timeout',
  delayMs: 0,
  requests: [] as { service: string; body: any }[],
  rejectNits: new Set<string>(['9997']),
};

function startFakeAinnova(): Promise<{ url: string; server: any }> {
  const server = http.createServer((req: any, res: any) => {
    let raw = '';
    req.on('data', (chunk: Buffer) => (raw += chunk));
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : null;
      fake.requests.push({ service: withAinnovaParams(req.headers).servicio, body });
      if (fake.mode === 'timeout') return;
      const reply = (payload: unknown) =>
        setTimeout(() => {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(payload));
        }, fake.delayMs);
      if (withAinnovaParams(req.headers).servicio === 'AnulaDTE') {
        reply({ Resultado: 'ANULADO' });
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
          Nombre: 'Consumidor Final',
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

function sqlTime(msAgo: number): string {
  return new Date(Date.now() - msAgo).toISOString().replace('T', ' ').replace(/\..*$/, '');
}

function tableExists(db: any, name: string): boolean {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
}

function migrationChecks(): void {
  console.log('\n0. migration v140 on upgrade from 139 and on a fresh database');
  const { MIGRATIONS } = dbModule;
  const index = MIGRATIONS.findIndex((m: { version: number }) => m.version === 140);
  assertOrThrow(index >= 0, 'migration v140 is registered');
  assertEqualOrThrow(MIGRATIONS[index].name, 'add_fel_external_sales', 'v140 name');
  const later = MIGRATIONS.splice(index);
  try {
    dbModule.initDatabase();
    const db = dbModule.getDatabase();
    assertEqualOrThrow(dbModule.getCurrentSchemaVersion(), 139, 'store stops at v139');
    assertOrThrow(!tableExists(db, 'fel_external_sales'), 'no external table at v139');
    const ts = new Date().toISOString();
    const order = db
      .prepare(
        `INSERT INTO orders (order_number, status, created_at, updated_at) VALUES ('ORD-U', 'completed', ?, ?)`,
      )
      .run(ts, ts);
    db.prepare(
      `INSERT INTO bills (bill_number, order_id, total, created_at, updated_at) VALUES ('B-U', ?, 10, ?, ?)`,
    ).run(order.lastInsertRowid, ts, ts);
  } finally {
    MIGRATIONS.push(...later);
  }
  dbModule.closeDatabase();
  dbModule.initDatabase();
  const upgraded = dbModule.getDatabase();
  assertEqualOrThrow(upgraded.pragma('user_version', { simple: true }), 141, 'upgraded to 141');
  assertOrThrow(tableExists(upgraded, 'fel_external_sales'), 'external table after upgrade');
  assertEqualOrThrow(
    upgraded.prepare('SELECT COUNT(*) AS n FROM bills').get().n,
    1,
    'upgrade keeps bills',
  );
  dbModule.closeDatabase();
  process.env.FLO_E2E_DB_PATH = path.join(userData, 'fresh.db');
}

async function main() {
  migrationChecks();
  const fakeServer = await startFakeAinnova();
  process.env.FLO_FEL_URL_OVERRIDE = fakeServer.url;

  const db = initTestDb();
  assertEqualOrThrow(db.pragma('user_version', { simple: true }), 141, 'fresh database at 141');
  assertOrThrow(tableExists(db, 'fel_external_sales'), 'external table on a fresh database');
  const setSetting = (key: string, value: string) =>
    db
      .prepare('INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, ?)')
      .run(key, value, now());
  setSetting('country', 'GT');
  setSetting('currency', 'GTQ');
  setSetting('timezone', 'America/Guatemala');
  setSetting('taxes_enabled', 'false');
  setSetting('loyalty_enabled', 'false');

  const { authHeader, userId: ownerId } = seedOwnerUser(db);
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
  const call = (method: string, url: string, body?: unknown, headers: any = authHeader) =>
    api(baseUrl, url, { method, body, headers });

  const paidBill = async (): Promise<number> => {
    const order = await call('POST', '/api/orders', {
      type: 'takeaway',
      items: [{ product_id: 'prod-cafe', quantity: 1 }],
    });
    assertEqualOrThrow(order.status, 201, `order created ${why(order, 201)}`);
    const bill = await call('POST', '/api/bills/generate', { order_id: order.data.order.id });
    assertEqualOrThrow(bill.status, 201, 'bill generated');
    const id = Number(bill.data.bill.id);
    const row = db.prepare('SELECT total FROM bills WHERE id = ?').get(id);
    const paid = await call('POST', `/api/bills/${id}/payment`, {
      method: 'cash',
      amount: row.total,
    });
    assertEqualOrThrow(paid.status, 200, `bill paid ${why(paid)}`);
    // Old enough for the sweep's grace period.
    db.prepare('UPDATE bills SET paid_at = ? WHERE id = ?').run(sqlTime(10 * 60_000), id);
    return id;
  };
  const certify = (billId: number, body: Record<string, unknown> = {}) =>
    call('POST', `/api/fel/bills/${billId}/certify`, body);
  const mark = (billId: number, headers: any = authHeader) =>
    call('POST', `/api/fel/bills/${billId}/external`, {}, headers);
  const unmark = (billId: number, headers: any = authHeader) =>
    call('DELETE', `/api/fel/bills/${billId}/external`, undefined, headers);
  const docs = (billId: number) =>
    db
      .prepare('SELECT * FROM fel_documents WHERE bill_id = ? ORDER BY sequence')
      .all(billId) as any[];
  const marked = (billId: number) =>
    !!db.prepare('SELECT 1 FROM fel_external_sales WHERE bill_id = ?').get(billId);
  const audits = (action: string, billId: number) =>
    db
      .prepare('SELECT * FROM audit_log WHERE action = ? AND entity_id = ?')
      .all(action, String(billId)) as any[];
  const actor = { type: 'staff', id: 'owner-test' };

  try {
    console.log('\n1. setup');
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
    const range = await call('PUT', '/api/fel/access-range', { from: 100000000, to: 100000099 });
    assertEqualOrThrow(range.status, 200, `range ${why(range)}`);

    console.log('\n2. marking a paid bill without a document never calls Ainnova');
    fake.requests = [];
    const billA = await paidBill();
    const markedA = await mark(billA);
    assertEqualOrThrow(markedA.status, 200, `marked ${why(markedA)}`);
    assertEqualOrThrow(markedA.data.status, 'external', 'view is external');
    assertEqualOrThrow(markedA.data.print.mode, 'external', 'view carries the external snapshot');
    assertEqualOrThrow(markedA.data.print.title, 'COMPROBANTE NO FISCAL', 'non-fiscal title');
    assertEqualOrThrow(markedA.data.print.rows.length, 0, 'no FEL rows');
    assertEqualOrThrow(markedA.data.print.phrases.length, 0, 'no FEL phrases');
    assertEqualOrThrow(markedA.data.print.legend, null, 'no legend');
    assertOrThrow(marked(billA), 'mark stored');
    assertEqualOrThrow(fake.requests.length, 0, 'no Ainnova request');
    const markedRow = db.prepare('SELECT * FROM fel_external_sales WHERE bill_id = ?').get(billA);
    assertEqualOrThrow(markedRow.marked_by, ownerId, 'marked_by is the actor');
    assertOrThrow(!!markedRow.marked_at, 'marked_at stored');
    const markAudit = audits('fel.external_marked', billA);
    assertEqualOrThrow(markAudit.length, 1, 'mark audited once');
    assertEqualOrThrow(markAudit[0].category, 'payments', 'audit category');
    assertEqualOrThrow(markAudit[0].severity, 'notable', 'audit severity');
    const again = await mark(billA);
    assertEqualOrThrow(again.status, 200, 'marking again is idempotent');
    assertEqualOrThrow(audits('fel.external_marked', billA).length, 1, 'no second audit');
    const view = await call('GET', `/api/fel/bills/${billA}`);
    assertEqualOrThrow(view.data.status, 'external', 'GET view is external');

    console.log('\n3. certify, contingency and mutability on a marked bill');
    const afterCertify = await certify(billA, { receptor: '1234567-9' });
    assertEqualOrThrow(afterCertify.status, 200, `certify answers ${why(afterCertify)}`);
    assertEqualOrThrow(afterCertify.data.status, 'external', 'certify returns external');
    assertEqualOrThrow(docs(billA).length, 0, 'certify created no document');
    assertEqualOrThrow(fake.requests.length, 0, 'certify sent nothing');
    const contingency = await call('POST', `/api/fel/bills/${billA}/contingency`, {});
    assertEqualOrThrow(contingency.status, 409, `contingency refused ${why(contingency, 409)}`);
    assertEqualOrThrow(contingency.data.code, 'fel_bill_external', 'contingency code');
    assertEqualOrThrow(docs(billA).length, 0, 'contingency created no document');
    felService.assertBillFelMutable(db, billA);
    const correct = await call('POST', `/api/fel/bills/${billA}/correct-receiver`, {
      receptor: 'CF',
    });
    assertEqualOrThrow(correct.status, 409, `receiver correction refused ${why(correct, 409)}`);
    assertEqualOrThrow(correct.data.code, 'fel_bill_external', 'correction code');

    console.log('\n4. the sweep never backfills a marked bill, paid or partially refunded');
    const billPartial = await paidBill();
    assertEqualOrThrow((await mark(billPartial)).status, 200, 'second bill marked');
    db.prepare("UPDATE bills SET payment_status = 'partially_refunded' WHERE id = ?").run(
      billPartial,
    );
    const control = await paidBill();
    await runFelSweep(Date.now());
    assertEqualOrThrow(docs(billA).length, 0, 'marked paid bill skipped');
    assertEqualOrThrow(docs(billPartial).length, 0, 'marked partially refunded bill skipped');
    assertEqualOrThrow(docs(control).length, 1, 'the sweep did backfill an unmarked bill');
    assertEqualOrThrow(
      fake.requests.filter((r) => r.body?.DocElectronico).length,
      1,
      'only the unmarked bill was sent',
    );

    console.log('\n5. the external list');
    const list = await call('GET', '/api/fel/documents?status=external');
    assertEqualOrThrow(list.status, 200, `list ${why(list)}`);
    const listed = list.data.externalSales.find((s: any) => s.billId === billA);
    assertOrThrow(!!listed, 'marked bill listed');
    const billRow = db.prepare('SELECT bill_number, total FROM bills WHERE id = ?').get(billA);
    assertEqualOrThrow(listed.billNumber, billRow.bill_number, 'bill number listed');
    assertEqualOrThrow(Number(listed.total), Number(billRow.total), 'total listed');
    assertEqualOrThrow(listed.markedBy, ownerId, 'marked_by listed');
    assertOrThrow(!!listed.markedByName, 'marked_by name listed');
    assertOrThrow(!!listed.markedAt, 'marked_at listed');
    assertOrThrow(
      !list.data.externalSales.some((s: any) => s.billId === control),
      'unmarked bills are not listed',
    );
    assertOrThrow(Array.isArray(list.data.documents), 'documents key kept for list consumers');

    console.log('\n6. unmark then certify certifies normally');
    const unmarked = await unmark(billA);
    assertEqualOrThrow(unmarked.status, 200, `unmarked ${why(unmarked)}`);
    assertEqualOrThrow(unmarked.data.status, 'none', 'unmarked bill needs an invoice again');
    assertOrThrow(!marked(billA), 'mark removed');
    assertEqualOrThrow(audits('fel.external_unmarked', billA).length, 1, 'unmark audited');
    const nowCertified = await certify(billA);
    assertEqualOrThrow(nowCertified.data.status, 'certified', `certified ${why(nowCertified)}`);

    console.log('\n7. marking is refused once FloCafe may have issued an invoice');
    const refused = async (billId: number, label: string) => {
      const before = JSON.stringify(docs(billId));
      const res = await mark(billId);
      assertEqualOrThrow(res.status, 409, `${label}: refused ${why(res, 409)}`);
      assertEqualOrThrow(res.data.code, 'fel_external_not_allowed', `${label}: code`);
      assertOrThrow(!marked(billId), `${label}: not marked`);
      assertEqualOrThrow(JSON.stringify(docs(billId)), before, `${label}: documents unchanged`);
    };
    await refused(billA, 'certified');
    const billVoiding = await paidBill();
    assertEqualOrThrow((await certify(billVoiding)).data.status, 'certified', 'certified');
    db.prepare("UPDATE fel_documents SET status = 'voiding' WHERE bill_id = ?").run(billVoiding);
    await refused(billVoiding, 'voiding');
    const billContingency = await paidBill();
    const issued = await call('POST', `/api/fel/bills/${billContingency}/contingency`, {});
    assertEqualOrThrow(issued.status, 200, `contingency issued ${why(issued)}`);
    assertOrThrow(docs(billContingency)[0].numero_acceso !== null, 'has numero de acceso');
    await refused(billContingency, 'contingency');
    const billUnconfirmed = await paidBill();
    fake.mode = 'timeout';
    await certify(billUnconfirmed);
    fake.mode = 'ok';
    const sent = docs(billUnconfirmed)[0];
    assertOrThrow(sent.attempts > 0 && sent.status !== 'rejected', 'send left unconfirmed');
    await refused(billUnconfirmed, 'unconfirmed send');

    console.log('\n8. a never-sent pending or a rejected document is superseded by the mark');
    const billPending = await paidBill();
    assertOrThrow(felService.createPendingDocument(billPending, actor), 'pending created');
    fake.requests = [];
    const markPending = await mark(billPending);
    assertEqualOrThrow(markPending.status, 200, `pending marked ${why(markPending)}`);
    assertEqualOrThrow(markPending.data.status, 'external', 'bill is external');
    const superseded = docs(billPending)[0];
    assertEqualOrThrow(superseded.status, 'voided', 'pending document voided');
    assertEqualOrThrow(superseded.void_reason, 'superseded_external', 'superseded_external');
    assertEqualOrThrow(fake.requests.length, 0, 'no Ainnova request to supersede');
    await runFelSweep(Date.now());
    assertEqualOrThrow(docs(billPending).length, 1, 'sweep adds nothing to a marked bill');
    assertEqualOrThrow(docs(billPending)[0].needs_review, 0, 'superseded document not flagged');
    fake.requests = [];
    const reissued = await felService.reissueAfterRefund(billPending, actor);
    assertEqualOrThrow(reissued.status, 'external', 'a refund never reissues a marked bill');
    assertEqualOrThrow(docs(billPending).length, 1, 'no reissue document');
    assertEqualOrThrow(fake.requests.length, 0, 'the refund path sends nothing');

    const billRejected = await paidBill();
    const rejected = await certify(billRejected, { receptor: '9997' });
    assertEqualOrThrow(rejected.data.status, 'rejected', 'rejected by Ainnova');
    const markRejected = await mark(billRejected);
    assertEqualOrThrow(markRejected.status, 200, `rejected marked ${why(markRejected)}`);
    assertEqualOrThrow(docs(billRejected)[0].void_reason, 'superseded_external', 'superseded');

    console.log('\n9. unmarking a superseded bill certifies with the next sequence');
    const unmarkPending = await unmark(billPending);
    assertEqualOrThrow(unmarkPending.data.status, 'none', 'needs an invoice again');
    const certifiedPending = await certify(billPending);
    assertEqualOrThrow(
      certifiedPending.data.status,
      'certified',
      `certified ${why(certifiedPending)}`,
    );
    const pendingDocs = docs(billPending);
    assertEqualOrThrow(pendingDocs.length, 2, 'a new document');
    assertEqualOrThrow(pendingDocs[1].sequence, 1, 'next sequence');
    assertEqualOrThrow(pendingDocs[0].status, 'voided', 'superseded document kept');
    const billBackfill = await paidBill();
    assertOrThrow(felService.createPendingDocument(billBackfill, actor), 'pending created');
    assertEqualOrThrow((await mark(billBackfill)).status, 200, 'marked');
    assertEqualOrThrow((await unmark(billBackfill)).status, 200, 'unmarked');
    await runFelSweep(Date.now());
    const backfilled = docs(billBackfill);
    assertEqualOrThrow(backfilled.length, 2, 'the sweep backfills an unmarked superseded bill');
    assertEqualOrThrow(backfilled[1].status, 'certified', 'and certifies it');

    console.log('\n10. roles without payments.take get 403');
    const billServer = await paidBill();
    const deniedMark = await mark(billServer, serverAuth);
    assertEqualOrThrow(deniedMark.status, 403, 'server cannot mark');
    const deniedUnmark = await unmark(billServer, serverAuth);
    assertEqualOrThrow(deniedUnmark.status, 403, 'server cannot unmark');
    assertOrThrow(!marked(billServer), 'not marked');

    console.log('\n11. concurrent mark and certify never leave both');
    fake.delayMs = 150;
    for (const order of ['certify-first', 'mark-first']) {
      const billId = await paidBill();
      const results =
        order === 'certify-first'
          ? await Promise.all([certify(billId), mark(billId)])
          : (await Promise.all([mark(billId), certify(billId)])).reverse();
      const isMarked = marked(billId);
      const isCertified = docs(billId).some((d: any) => d.status === 'certified');
      assertOrThrow(!(isMarked && isCertified), `${order}: never external and certified`);
      assertOrThrow(isMarked || isCertified, `${order}: one of them won`);
      const finalView = await call('GET', `/api/fel/bills/${billId}`);
      assertEqualOrThrow(
        finalView.data.status,
        isMarked ? 'external' : 'certified',
        `${order}: view matches`,
      );
      assertOrThrow(
        results.every((r: any) => r.status === 200 || r.data?.code === 'fel_external_not_allowed'),
        `${order}: responses are a view or the refusal`,
      );
    }
    fake.delayMs = 0;

    console.log('\n12. a marked bill cannot be hard-deleted');
    const delOrder = await call('POST', '/api/orders', {
      type: 'takeaway',
      items: [{ product_id: 'prod-cafe', quantity: 1 }],
    });
    const delGenerated = await call('POST', '/api/bills/generate', {
      order_id: delOrder.data.order.id,
    });
    const delBillId = Number(delGenerated.data.bill.id);
    db.prepare("UPDATE orders SET status = 'cancelled' WHERE id = ?").run(delOrder.data.order.id);
    const eligible = await call('GET', `/api/bills/${delBillId}/retention`);
    assertEqualOrThrow(eligible.data.canDelete, true, 'an unmarked cancelled bill is deletable');
    db.prepare(
      "INSERT INTO fel_external_sales (bill_id, marked_by, marked_at) VALUES (?, 'owner-test', ?)",
    ).run(delBillId, now());
    const impact = await call('GET', `/api/bills/${delBillId}/retention`);
    assertEqualOrThrow(impact.data.canDelete, false, 'retention impact hides delete');
    const deleted = await call('POST', `/api/bills/${delBillId}/retention`, {
      action: 'delete',
      confirmation: delGenerated.data.bill.bill_number,
    });
    assertEqualOrThrow(deleted.status, 409, `delete refused ${why(deleted, 409)}`);
    assertEqualOrThrow(deleted.data.code, 'fel_bill_has_documents', 'delete refusal code');
    assertOrThrow(marked(delBillId), 'mark kept');

    console.log('\nAll FEL external tests passed');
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
