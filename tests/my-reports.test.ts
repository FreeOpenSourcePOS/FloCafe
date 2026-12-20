/**
 * Staff-scoped reporting: reports.own.view scope, /api/my-reports endpoints and the
 * own-shift gate on the existing shift report routes.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const Module = require('module');
const originalLoad = Module._load;
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-my-reports-'));
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron') {
    return {
      app: {
        isPackaged: true,
        getPath: () => testDir,
        getVersion: () => 'test',
      },
      safeStorage: {
        isEncryptionAvailable: () => true,
        getSelectedStorageBackend: () => 'keychain',
        encryptString: (value: string) => Buffer.from(value, 'utf8'),
        decryptString: (value: Buffer) => value.toString('utf8'),
      },
    };
  }
  return originalLoad.apply(this, arguments as any);
};
process.env.JWT_SECRET = 'test-secret-my-reports';

const express = require('express');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const {
  initTestDb,
  closeDatabase,
  now,
  seedOwnerUser,
  assertOrThrow,
  assertEqualOrThrow,
} = require('./helpers/test-setup');
const { getJWTSecret } = require('../main/routes/auth');
const { PERMISSION_DEFINITIONS } = require('../shared/permissions');

const ts = (iso: string) => new Date(iso).toISOString().replace('T', ' ').replace(/\..*$/, '');

async function main() {
  console.log('Staff-scoped reports (my-reports) tests');
  try {
    const db = initTestDb();
    seedOwnerUser(db);
    const set = (k: string, v: string) =>
      db
        .prepare(
          `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
        )
        .run(k, v, now());
    set('country', 'IN');
    set('currency', 'INR');
    set('timezone', 'Asia/Kolkata');
    set('business_day_start_time', '04:00');

    const users: Array<[string, string, string]> = [
      ['u-c1', 'Cara Cashier', 'cashier'],
      ['u-c2', 'Cole Cashier', 'cashier'],
      ['u-srv', 'Sam Server', 'server'],
      ['u-mgr', 'Mia Manager', 'manager'],
    ];
    for (const [id, name, role] of users) {
      db.prepare(
        `INSERT INTO users (id, name, email, password, role, is_active, created_at, updated_at)
         VALUES (?, ?, ?, 'x', ?, 1, ?, ?)`,
      ).run(id, name, `${id}@t.local`, role, now(), now());
    }

    const defaults = PERMISSION_DEFINITIONS.find((p: any) => p.id === 'reports.own.view');
    assertOrThrow(!!defaults, 'reports.own.view is a registered permission');
    assertEqualOrThrow(
      [...defaults.defaultRoles].sort().join(','),
      'cashier,manager,owner',
      'reports.own.view ships to owner, manager and cashier only',
    );

    const open = (by: string, byName: string, openedIso: string, closedIso?: string) =>
      Number(
        db
          .prepare(
            `INSERT INTO cash_sessions (opened_by, opened_by_name, opened_at, opening_float_cents, status, closed_at)
             VALUES (?, ?, ?, 0, ?, ?)`,
          )
          .run(
            by,
            byName,
            ts(openedIso),
            closedIso ? 'closed' : 'open',
            closedIso ? ts(closedIso) : null,
          ).lastInsertRowid,
      );
    const c1Shift = open('u-c1', 'Cara Cashier', '2026-09-10T02:00:00Z');
    const c2Shift = open('u-c2', 'Cole Cashier', '2026-09-10T02:00:00Z', '2026-09-10T11:00:00Z');
    const closureId = Number(
      db
        .prepare(
          `INSERT INTO cash_closures (scope, business_date, period_start, period_end, expected_cash_cents,
             counted_cash_cents, variance_cents, gross_collected_cents, refunded_cents, net_collected_cents,
             bill_count, refund_count, z_number, closed_by)
           VALUES ('session', '2026-09-10', ?, ?, 5000, 4900, -100, 5000, 0, 5000, 1, 0, 901, 'u-c2')`,
        )
        .run(ts('2026-09-10T02:00:00Z'), ts('2026-09-10T11:00:00Z')).lastInsertRowid,
    );
    db.prepare('UPDATE cash_sessions SET closure_id = ? WHERE id = ?').run(closureId, c2Shift);

    let seq = 0;
    const bill = (creator: string, paidIso: string, lines: Record<string, unknown>[]) => {
      seq += 1;
      const at = ts(paidIso);
      const total = lines.reduce((s, l) => s + Number(l.amount), 0);
      const orderId = Number(
        db
          .prepare(
            `INSERT INTO orders (order_number, user_id, type, status, subtotal, discount_amount, tax_amount, total, created_at, updated_at, completed_at)
             VALUES (?, ?, 'dine_in', 'completed', ?, 0, 0, ?, ?, ?, ?)`,
          )
          .run(`ORD-M-${seq}`, creator, total, total, at, at, at).lastInsertRowid,
      );
      db.prepare(
        `INSERT INTO bills (bill_number, order_id, subtotal, discount_amount, tax_amount, total, paid_amount, balance, payment_status, payment_details, paid_at, created_at, updated_at)
         VALUES (?, ?, ?, 0, 0, ?, ?, 0, 'paid', ?, ?, ?, ?)`,
      ).run(`BILL-M-${seq}`, orderId, total, total, total, JSON.stringify(lines), at, at, at);
      return orderId;
    };
    // Server-created order paid by c1; a split across c1/c2; a legacy line with no collector.
    const orderA = bill('u-srv', '2026-09-10T05:00:00Z', [
      {
        method: 'cash',
        amount: 100,
        collected_by: 'u-c1',
        cash_session_id: c1Shift,
      },
    ]);
    bill('u-srv', '2026-09-10T06:00:00Z', [
      {
        method: 'cash',
        amount: 60,
        collected_by: 'u-c1',
        cash_session_id: c1Shift,
      },
      {
        method: 'card',
        amount: 40,
        collected_by: 'u-c2',
        cash_session_id: c2Shift,
      },
    ]);
    bill('u-srv', '2026-09-10T07:00:00Z', [
      { method: 'cash', amount: 25, cash_session_id: c1Shift },
    ]);
    // Cross-midnight (02:30 IST on Sep 11) still belongs to business date Sep 10.
    bill('u-srv', '2026-09-10T21:00:00Z', [{ method: 'cash', amount: 10, collected_by: 'u-c1' }]);
    db.prepare(
      `INSERT INTO refunds (bill_id, amount_cents, method, approved_by, created_by, created_at)
       VALUES ((SELECT id FROM bills WHERE order_id = ?), 1500, 'cash', 'owner-test-001', 'u-c1', ?)`,
    ).run(orderA, ts('2026-09-10T08:00:00Z'));
    db.prepare(
      `INSERT INTO order_audit_log (order_id, actor_user_id, action, details_json, created_at)
       VALUES (?, 'u-c1', 'order_discount_applied', '{}', ?), (?, 'u-c1', 'status_changed', '{"to":"cancelled"}', ?)`,
    ).run(orderA, ts('2026-09-10T05:30:00Z'), orderA, ts('2026-09-10T05:40:00Z'));

    const { reportRoutes } = require('../main/routes/reports');
    const { myReportsRoutes } = require('../main/routes/my-reports');
    const app = express();
    app.use(express.json());
    app.use(require('express-rate-limit').default({ windowMs: 60_000, limit: 100_000 }));
    app.use((req: any, res: any, next: any) => {
      const h = req.headers.authorization;
      if (!h?.startsWith('Bearer '))
        return res.status(401).json({ error: 'Authentication required' });
      req.user = jwt.verify(h.split(' ')[1], getJWTSecret());
      next();
    });
    app.use('/api/reports', reportRoutes);
    app.use('/api/my-reports', myReportsRoutes);
    const tok = (userId: string, role: string) =>
      jwt.sign({ userId, email: `${userId}@t.local`, role }, getJWTSecret(), {
        expiresIn: '1d',
      });
    const c1 = tok('u-c1', 'cashier');
    const c2 = tok('u-c2', 'cashier');
    const srv = tok('u-srv', 'server');
    const mgr = tok('u-mgr', 'manager');
    const get = (url: string, token: string) =>
      request(app).get(url).set('Authorization', `Bearer ${token}`);

    // ── My summary ────────────────────────────────────────────────────────
    const day = 'from=2026-09-10&to=2026-09-10';
    const mine = await get(`/api/my-reports/summary?${day}`, c1);
    assertEqualOrThrow(mine.status, 200, 'cashier reads own summary');
    assertEqualOrThrow(mine.body.staff.id, 'u-c1', 'summary is for the caller');
    assertEqualOrThrow(
      mine.body.collected_cents,
      19500,
      'c1 collected: 100+60+10 recorded, 25 via shift opener',
    );
    assertEqualOrThrow(mine.body.refunded_cents, 1500, 'refund credited to its creator');
    assertEqualOrThrow(mine.body.net_cents, 18000, 'net cents');
    assertEqualOrThrow(mine.body.bill_count, 4, 'bill count incl. cross-midnight bill');
    assertEqualOrThrow(
      mine.body.orders_taken,
      0,
      'orders taken credit the order creator, not the collector',
    );
    assertEqualOrThrow(mine.body.estimated, true, 'legacy line marks the figures estimated');
    assertEqualOrThrow(mine.body.discounts_applied, 1, 'discount from the audit log');
    assertEqualOrThrow(mine.body.cancellations, 1, 'cancellation from the audit log');
    const cash = mine.body.payment_methods.find((m: any) => m.method === 'cash');
    assertEqualOrThrow(cash.total_cents, 19500, 'payment method breakdown');
    const c2Sum = await get(`/api/my-reports/summary?${day}`, c2);
    assertEqualOrThrow(
      c2Sum.body.collected_cents,
      4000,
      'split payment credits the second cashier',
    );
    assertEqualOrThrow(c2Sum.body.estimated, false, 'fully recorded collections are not estimated');
    const afterCutoff = await get('/api/my-reports/summary?from=2026-09-11&to=2026-09-11', c1);
    assertEqualOrThrow(
      afterCutoff.body.collected_cents,
      0,
      'nothing leaks into the next business day',
    );

    const shiftSum = await get(`/api/my-reports/summary?session_id=${c1Shift}`, c1);
    assertEqualOrThrow(shiftSum.status, 200, 'cashier reads own shift summary');
    assertOrThrow(shiftSum.body.session_id === c1Shift, 'shift summary names its shift');
    const otherShift = await get(`/api/my-reports/summary?session_id=${c2Shift}`, c1);
    assertEqualOrThrow(otherShift.status, 403, "another person's shift summary is forbidden");

    // ── Scope: other staff, roles ──────────────────────────────────────────
    const peek = await get(`/api/my-reports/summary?${day}&staff_id=u-c2`, c1);
    assertEqualOrThrow(peek.status, 403, 'cashier cannot pick another staff member');
    assertEqualOrThrow(peek.body.code, 'staff_report_forbidden', 'staff_report_forbidden code');
    const picked = await get(`/api/my-reports/summary?${day}&staff_id=u-c2`, mgr);
    assertEqualOrThrow(picked.status, 200, 'manager can pick a staff member');
    assertEqualOrThrow(picked.body.staff.id, 'u-c2', 'manager sees the picked staff member');
    assertEqualOrThrow(picked.body.collected_cents, 4000, 'picked staff figures');
    assertEqualOrThrow(
      (await get(`/api/my-reports/summary?${day}`, srv)).status,
      403,
      'server has no own-report access by default',
    );
    assertEqualOrThrow(
      (await get('/api/my-reports/summary?from=bad', c1)).status,
      400,
      'invalid dates rejected',
    );

    const roster = await get('/api/my-reports/staff', mgr);
    assertEqualOrThrow(roster.status, 200, 'manager lists staff for the picker');
    assertOrThrow(
      roster.body.staff.some((u: any) => u.id === 'u-c2'),
      'picker includes cashiers',
    );
    assertEqualOrThrow(
      (await get('/api/my-reports/staff', c1)).status,
      403,
      'cashier cannot list staff',
    );

    // ── Shifts ─────────────────────────────────────────────────────────────
    const shifts = await get('/api/my-reports/shifts', c2);
    assertEqualOrThrow(shifts.body.shifts.length, 1, 'only my own shifts');
    assertEqualOrThrow(shifts.body.shifts[0].z_number, 901, 'Z number shown');
    assertEqualOrThrow(shifts.body.shifts[0].variance_cents, -100, 'variance shown');
    assertEqualOrThrow(
      (await get('/api/my-reports/shifts?staff_id=u-c1', c2)).status,
      403,
      'no peeking at shifts',
    );

    // ── Shift reports on existing endpoints ───────────────────────────────
    const own = await get(`/api/reports/x-report?session_id=${c1Shift}`, c1);
    assertEqualOrThrow(own.status, 200, 'cashier reads own shift X report');
    assertEqualOrThrow(
      (await get(`/api/reports/x-report?session_id=${c2Shift}`, c1)).status,
      403,
      "other cashier's shift X report is 403",
    );
    const noSession = await get('/api/reports/x-report', c1);
    assertEqualOrThrow(noSession.status, 403, 'no session_id means no store-wide X report');
    assertEqualOrThrow(noSession.body.code, 'staff_report_forbidden', 'no session_id code');
    assertEqualOrThrow(
      (await get(`/api/reports/x-report/export?format=csv&session_id=${c1Shift}`, c1)).status,
      200,
      'cashier exports own shift',
    );
    assertEqualOrThrow(
      (await get('/api/reports/x-report/export?format=csv', c1)).status,
      403,
      'export without session_id is 403',
    );
    assertEqualOrThrow(
      (await get(`/api/reports/x-report/export?format=csv&session_id=${c2Shift}`, c1)).status,
      403,
      "export of another's shift is 403",
    );
    const printNoSession = await request(app)
      .post('/api/reports/x-report/print')
      .set('Authorization', `Bearer ${c1}`);
    assertEqualOrThrow(printNoSession.status, 403, 'print without session_id is 403');
    const printOther = await request(app)
      .post(`/api/reports/x-report/print?session_id=${c2Shift}`)
      .set('Authorization', `Bearer ${c1}`);
    assertEqualOrThrow(printOther.status, 403, "print of another's shift is 403");
    assertEqualOrThrow(
      (await get(`/api/reports/x-report?session_id=${c1Shift}`, srv)).status,
      403,
      'server without the permission is 403',
    );

    // Owner/manager behaviour is unchanged.
    assertEqualOrThrow(
      (await get('/api/reports/x-report?date=2026-09-10', mgr)).status,
      200,
      'manager store-wide X report unchanged',
    );
    assertEqualOrThrow(
      (await get(`/api/reports/x-report?session_id=${c2Shift}`, mgr)).status,
      200,
      'manager can open any shift',
    );
    const mgrShift = await get(`/api/my-reports/summary?session_id=${c2Shift}`, mgr);
    assertEqualOrThrow(mgrShift.status, 200, 'manager summarises another shift');
    assertEqualOrThrow(
      mgrShift.body.staff.id,
      'u-c2',
      "the shift summary reports the opener's row",
    );
    const overrideSql = `INSERT INTO user_permission_overrides (user_id, permission_id, effect, updated_by, updated_at)
      VALUES ('u-mgr', ?, ?, 'u-mgr', datetime('now'))`;
    db.prepare(overrideSql).run('reports.view', 'deny');
    db.prepare(overrideSql).run('reports.own.view', 'allow');
    assertEqualOrThrow(
      (await get(`/api/reports/x-report?session_id=${c2Shift}`, mgr)).status,
      403,
      'a manager whose reports.view was revoked cannot open another shift',
    );
    db.prepare("DELETE FROM user_permission_overrides WHERE user_id = 'u-mgr'").run();

    // ── Not widened ────────────────────────────────────────────────────────
    for (const url of [
      `/api/reports/summary?${day}`,
      '/api/reports/daily-stats',
      '/api/reports/sales?start_date=2026-09-10&end_date=2026-09-10',
      '/api/reports/topProducts?start_date=2026-09-10&end_date=2026-09-10',
      '/api/reports/recentOrders',
      '/api/reports/insights',
      '/api/reports/financial-summary?start_date=2026-09-10&end_date=2026-09-10',
      '/api/reports/daily-sales/export?date=2026-09-10&format=csv',
      '/api/reports/z-report/export?date=2026-09-10&format=csv',
      '/api/reports/z-report?date=2026-09-10',
    ]) {
      assertEqualOrThrow(
        (await get(url, c1)).status,
        403,
        `cashier stays 403 on ${url.split('?')[0]}`,
      );
    }

    console.log('All my-reports tests passed!');
  } finally {
    closeDatabase();
    fs.rmSync(testDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('\nTEST FAILED:', err);
  process.exit(1);
});
