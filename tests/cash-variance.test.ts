/**
 * Cash variance flags and review, the staff comparison report, the shift-close notice and the
 * staff section of the daily summary.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const Module = require('module');
const originalLoad = Module._load;
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-cash-variance-'));
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron') {
    return {
      app: { isPackaged: true, getPath: () => testDir, getVersion: () => 'test' },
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
process.env.JWT_SECRET = 'test-secret-cash-variance';
process.env.NODE_ENV = 'test';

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
const variance = require('../main/services/cash-variance');
const notice = require('../main/services/shift-close-notice');
const summary = require('../main/services/ai/daily-summary');

const ts = (iso: string) => new Date(iso).toISOString().replace('T', ' ').replace(/\..*$/, '');
let opSeq = 0;
const opId = () => `00000000-0000-4000-8000-${String(++opSeq).padStart(12, '0')}`;

async function main() {
  console.log('Cash variance, comparison and summaries tests');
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
    set('one_shift_per_staff', 'true');
    for (const [id, name, role] of [
      ['u-c1', 'Cara Cashier', 'cashier'],
      ['u-c2', 'Cole Cashier', 'cashier'],
      ['u-mgr', 'Mia Manager', 'manager'],
      ['u-srv', 'Sam Server', 'server'],
    ]) {
      db.prepare(
        `INSERT INTO users (id, name, email, password, role, is_active, created_at, updated_at)
         VALUES (?, ?, ?, 'x', ?, 1, ?, ?)`,
      ).run(id, name, `${id}@t.local`, role, now(), now());
    }

    // ── Pure flag rules ──────────────────────────────────────────────────
    assertEqualOrThrow(variance.varianceFlagFor(900, null), null, 'no tolerance means no flag');
    assertEqualOrThrow(
      variance.varianceFlagFor(500, 500),
      null,
      'equal to the tolerance does not flag',
    );
    assertEqualOrThrow(variance.varianceFlagFor(-500, 500), null, 'negative equal does not flag');
    assertEqualOrThrow(variance.varianceFlagFor(501, 500), 'over', 'just above flags over');
    assertEqualOrThrow(variance.varianceFlagFor(-501, 500), 'short', 'just below flags short');
    assertEqualOrThrow(variance.varianceFlagFor(1, 0), 'over', 'tolerance 0 flags any variance');
    assertEqualOrThrow(variance.varianceFlagFor(0, 0), null, 'tolerance 0 allows an exact count');
    const defaults = PERMISSION_DEFINITIONS.find((p: any) => p.id === 'cash.variance.review');
    assertEqualOrThrow(
      [...defaults.defaultRoles].sort().join(','),
      'manager,owner',
      'cash.variance.review ships to owner and manager',
    );

    const { cashSessionRoutes } = require('../main/routes/cash-sessions');
    const { cashVarianceRoutes } = require('../main/routes/cash-variances');
    const { staffReportRoutes } = require('../main/routes/staff-reports');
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
    app.use('/api/cash-sessions', cashSessionRoutes);
    app.use('/api/cash-closures', require('../main/routes/cash-closures').cashClosureRoutes);
    app.use('/api/cash-variances', cashVarianceRoutes);
    app.use('/api/staff-reports', staffReportRoutes);
    const tok = (userId: string, role: string) =>
      jwt.sign({ userId, email: `${userId}@t.local`, role }, getJWTSecret(), { expiresIn: '1d' });
    const owner = tok('owner-test-001', 'owner');
    const mgr = tok('u-mgr', 'manager');
    const c1 = tok('u-c1', 'cashier');
    const c2 = tok('u-c2', 'cashier');
    const srv = tok('u-srv', 'server');
    const api = (method: 'get' | 'post' | 'put', url: string, token: string, body?: object) => {
      const r = (request(app) as any)[method](url).set('Authorization', `Bearer ${token}`);
      return method === 'get' ? r : r.set('x-operation-id', opId()).send(body ?? {});
    };
    const openShift = async (token: string, floatCents: number) => {
      const res = await api('post', '/api/cash-sessions/open', token, {
        opening_float_cents: floatCents,
      });
      assertEqualOrThrow(
        res.status,
        200,
        `shift opens (${res.status} ${JSON.stringify(res.body)})`,
      );
      return Number(res.body.id ?? res.body.session?.id ?? res.body.session_id);
    };
    const closeShift = (token: string, id: number, counted: number, notes?: string) =>
      api('post', `/api/cash-sessions/${id}/close`, token, {
        counted_cash_cents: counted,
        ...(notes ? { notes } : {}),
      });

    // ── No tolerance: nothing flags, closing needs no note ───────────────
    const s1 = await openShift(c1, 100000);
    const closed1 = await closeShift(c1, s1, 40000);
    assertEqualOrThrow(closed1.status, 200, 'closing succeeds with no note and no tolerance');
    assertEqualOrThrow(closed1.body.variance_flag, null, 'no tolerance set: no flag');
    const row1 = db
      .prepare('SELECT * FROM cash_closures WHERE id = ?')
      .get(closed1.body.closure_id);
    assertEqualOrThrow(row1.variance_flag, null, 'stored flag is null');
    assertEqualOrThrow(row1.variance_tolerance_cents, null, 'no tolerance snapshot while unset');

    // ── Tolerance and boundaries ─────────────────────────────────────────
    assertEqualOrThrow(
      (await api('put', '/api/cash-variances/settings', mgr, { tolerance_cents: 500 })).status,
      403,
      'only the owner sets the tolerance',
    );
    assertEqualOrThrow(
      (await api('put', '/api/cash-variances/settings', c1, { tolerance_cents: 500 })).status,
      403,
      'a cashier cannot',
    );
    assertEqualOrThrow(
      (await api('put', '/api/cash-variances/settings', owner, { tolerance_cents: -1 })).status,
      400,
      'negative tolerance refused',
    );
    const saved = await api('put', '/api/cash-variances/settings', owner, { tolerance_cents: 500 });
    assertEqualOrThrow(saved.body.tolerance_cents, 500, 'owner sets the tolerance');
    const rejected = await api('put', '/api/cash-variances/settings', owner, {
      tolerance_cents: 900,
      shift_notice: { enabled: true, recipientPhone: 'not-a-phone' },
    });
    assertEqualOrThrow(rejected.status, 400, 'an invalid notice config is rejected');
    assertEqualOrThrow(
      (await api('get', '/api/cash-variances/policy', c1)).body.tolerance_cents,
      500,
      'a rejected request leaves the tolerance untouched',
    );
    assertOrThrow(
      require('../main/lib/audit-redaction').isPrivateSettingsKey('shift_close_notice_config'),
      'the owner phone setting is not readable through the generic settings routes',
    );
    assertEqualOrThrow(
      (await api('get', '/api/cash-variances/policy', c1)).body.tolerance_cents,
      500,
      'a cashier can read the tolerance to preview the flag',
    );

    const closeWith = async (token: string, userId: string, float: number, counted: number) => {
      const id = await openShift(token, float);
      const res = await closeShift(token, id, counted);
      assertEqualOrThrow(res.status, 200, 'close succeeds');
      return { id, closure: res.body.closure_id as number, flag: res.body.variance_flag };
    };
    const equal = await closeWith(c1, 'u-c1', 100000, 100500);
    assertEqualOrThrow(equal.flag, null, 'variance equal to the tolerance does not flag');
    const over = await closeWith(c1, 'u-c1', 100000, 100501);
    assertEqualOrThrow(over.flag, 'over', 'just above flags over');
    const short = await closeWith(c2, 'u-c2', 100000, 99000);
    assertEqualOrThrow(short.flag, 'short', 'a shortfall flags short');
    const stored = db.prepare('SELECT * FROM cash_closures WHERE id = ?').get(short.closure);
    assertEqualOrThrow(stored.variance_tolerance_cents, 500, 'tolerance in force is snapshotted');

    await api('put', '/api/cash-variances/settings', owner, { tolerance_cents: 100000 });
    assertEqualOrThrow(
      db
        .prepare('SELECT variance_flag, variance_tolerance_cents FROM cash_closures WHERE id = ?')
        .get(over.closure).variance_flag,
      'over',
      'changing the tolerance never rewrites an old closure',
    );
    assertEqualOrThrow(
      db
        .prepare('SELECT variance_tolerance_cents AS t FROM cash_closures WHERE id = ?')
        .get(over.closure).t,
      500,
      'old snapshot keeps the old tolerance',
    );
    await api('put', '/api/cash-variances/settings', owner, { tolerance_cents: 500 });

    // ── Stale auto-close: marked, never flagged, never in variance stats ─
    set('stale_session_days', '1');
    const stale = Number(
      db
        .prepare(
          `INSERT INTO cash_sessions (opened_by, opened_by_name, opened_at, opening_float_cents, status)
           VALUES ('u-c2', 'Cole Cashier', ?, 500000, 'open')`,
        )
        .run(ts(new Date(Date.now() - 3 * 86400000).toISOString())).lastInsertRowid,
    );
    // A stale shift only auto-closes when the store has had no activity since the cutoff.
    db.prepare('DELETE FROM cash_drawer_movements').run();
    const afterStale = await openShift(c1, 0);
    const staleRow = db
      .prepare(
        'SELECT c.* FROM cash_closures c JOIN cash_sessions s ON s.closure_id = c.id WHERE s.id = ?',
      )
      .get(stale);
    assertEqualOrThrow(staleRow.system_closed, 1, 'stale auto-close carries the system marker');
    assertEqualOrThrow(staleRow.variance_flag, null, 'a system close is never flagged');
    assertEqualOrThrow(staleRow.variance_cents, -500000, 'its large shortfall is still recorded');
    await closeShift(c1, afterStale, 0);

    // A manual close that types the auto-close sentence is not a system close.
    const legacyId = Number(
      db
        .prepare(
          `INSERT INTO cash_closures (scope, business_date, period_start, period_end, expected_cash_cents,
             counted_cash_cents, variance_cents, gross_collected_cents, refunded_cents, net_collected_cents,
             bill_count, refund_count, z_number, closed_by, notes)
           VALUES ('session', '2025-01-01', '2025-01-01 00:00:00', '2025-01-01 08:00:00', 9000, 0, -9000,
             0, 0, 0, 0, 0, 7001, 'u-c1', ?)`,
        )
        .run(variance.STALE_AUTO_CLOSE_NOTE).lastInsertRowid,
    );
    assertOrThrow(
      !variance.isSystemClosedClosure({
        system_closed: 0,
        notes: variance.STALE_AUTO_CLOSE_NOTE,
      }) && variance.isSystemClosedClosure({ system_closed: 1 }),
      'only the system marker counts, never the note text',
    );

    // ── Variance list and review ─────────────────────────────────────────
    for (const url of [
      '/api/cash-variances',
      '/api/cash-variances/count',
      '/api/cash-variances/settings',
      '/api/staff-reports/comparison',
    ]) {
      assertEqualOrThrow((await api('get', url, c1)).status, 403, `cashier is 403 on ${url}`);
      assertEqualOrThrow((await api('get', url, srv)).status, 403, `server is 403 on ${url}`);
    }
    assertEqualOrThrow(
      (await api('post', `/api/cash-variances/${over.closure}/review`, c1)).status,
      403,
      'review needs cash.variance.review',
    );
    assertEqualOrThrow(
      (await api('get', '/api/cash-variances/policy', srv)).status,
      403,
      'policy is closed to roles without shift or review access',
    );

    const list = await api('get', '/api/cash-variances', mgr);
    assertEqualOrThrow(list.status, 200, 'manager lists variances');
    const byId = new Map<number, any>(list.body.items.map((i: any) => [i.id, i]));
    assertEqualOrThrow(byId.get(over.closure)?.kind, 'flagged', 'flagged closure listed');
    assertEqualOrThrow(byId.get(short.closure)?.staff_id, 'u-c2', 'attributed to the shift opener');
    assertEqualOrThrow(byId.get(staleRow.id)?.kind, 'system_closed', 'stale close is its own kind');
    assertOrThrow(
      byId.get(legacyId)?.kind !== 'system_closed',
      'a typed auto-close sentence does not make a close system-closed',
    );
    assertOrThrow(
      !byId.has(equal.closure) && !byId.has(closed1.body.closure_id),
      'unflagged closures are not listed',
    );
    assertEqualOrThrow(list.body.unreviewed_count, 3, 'three items await review');
    const filtered = await api('get', '/api/cash-variances?staff_id=u-c2&reviewed=false', mgr);
    assertEqualOrThrow(
      filtered.body.items
        .map((i: any) => i.id)
        .sort()
        .join(),
      [short.closure, staleRow.id].sort((a, b) => a - b).join(),
      'filter by staff and review state',
    );

    assertEqualOrThrow(
      (await api('post', `/api/cash-variances/${equal.closure}/review`, mgr)).status,
      400,
      'an unflagged closure has nothing to review',
    );
    assertEqualOrThrow(
      (await api('post', '/api/cash-variances/99999/review', mgr)).status,
      404,
      'unknown closure',
    );
    const audits = () =>
      db
        .prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'cash_variance.reviewed'")
        .get().n;
    const r1 = await api('post', `/api/cash-variances/${over.closure}/review`, mgr, {
      note: 'Counted twice',
    });
    assertEqualOrThrow(r1.status, 200, 'manager reviews');
    assertEqualOrThrow(r1.body.already_reviewed, false, 'first review is new');
    const r2 = await api('post', `/api/cash-variances/${over.closure}/review`, owner, {
      note: 'other note',
    });
    assertEqualOrThrow(r2.body.already_reviewed, true, 're-review is idempotent');
    assertEqualOrThrow(r2.body.review.note, 'Counted twice', 'the first review stands');
    assertEqualOrThrow(audits(), 1, 'one audit entry, not two');
    assertEqualOrThrow(
      db.prepare('SELECT COUNT(*) AS n FROM cash_closure_reviews').get().n,
      1,
      'one review row',
    );
    assertEqualOrThrow(
      (await api('get', '/api/cash-variances/count', mgr)).body.unreviewed,
      2,
      'badge count drops',
    );
    assertEqualOrThrow(
      (await api('get', '/api/cash-variances?reviewed=true', mgr)).body.items.length,
      1,
      'reviewed filter',
    );

    // ── Day close flags the same way ─────────────────────────────────────
    const dayClose = await api('post', '/api/cash-closures', owner, {
      business_date: new Date().toISOString().slice(0, 10),
      opening_float_cents: 0,
      counted_cash_cents: 250000,
    });
    assertOrThrow(
      [200, 201].includes(dayClose.status),
      `day close succeeds (${dayClose.status} ${JSON.stringify(dayClose.body).slice(0, 200)})`,
    );
    const dayRow = db.prepare("SELECT * FROM cash_closures WHERE scope = 'day'").get();
    assertEqualOrThrow(dayRow.variance_flag, 'over', 'a day close flags too');
    assertEqualOrThrow(dayRow.variance_tolerance_cents, 500, 'and snapshots the tolerance');

    // ── Staff comparison ─────────────────────────────────────────────────
    const lineAt = (
      iso: string,
      by: string,
      amount: number,
      sessionId: number | null,
      creator = 'u-srv',
    ) => {
      const at = ts(iso);
      const orderId = Number(
        db
          .prepare(
            `INSERT INTO orders (order_number, user_id, type, status, subtotal, discount_amount, tax_amount, total, created_at, updated_at, completed_at)
             VALUES (?, ?, 'dine_in', 'completed', ?, 0, 0, ?, ?, ?, ?)`,
          )
          .run(`ORD-V-${amount}-${by}`, creator, amount, amount, at, at, at).lastInsertRowid,
      );
      db.prepare(
        `INSERT INTO bills (bill_number, order_id, subtotal, discount_amount, tax_amount, total, paid_amount, balance, payment_status, payment_details, paid_at, created_at, updated_at)
         VALUES (?, ?, ?, 0, 0, ?, ?, 0, 'paid', ?, ?, ?, ?)`,
      ).run(
        `BILL-V-${amount}-${by}`,
        orderId,
        amount,
        amount,
        amount,
        JSON.stringify([{ method: 'cash', amount, collected_by: by, cash_session_id: sessionId }]),
        at,
        at,
        at,
      );
      return orderId;
    };
    const today = new Date();
    // Seed at this instant: an earlier time can fall on the previous store business day.
    const seededAt = today.toISOString();
    const orderX = lineAt(seededAt, 'u-c1', 200, null);
    lineAt(seededAt, 'u-c2', 50, null);
    db.prepare(
      `INSERT INTO order_audit_log (order_id, actor_user_id, action, details_json, created_at) VALUES (?, 'u-c1', 'item_voided', '{}', ?), (?, 'u-c1', 'item_discount_applied', '{}', ?)`,
    ).run(orderX, ts(seededAt), orderX, ts(seededAt));

    const yesterday = new Date(today.getTime() - 5 * 86400000).toISOString().slice(0, 10);
    const tomorrow = new Date(today.getTime() + 86400000).toISOString().slice(0, 10);
    const range = `from=${yesterday}&to=${tomorrow}`;
    const full = await api('get', `/api/staff-reports/comparison?${range}`, owner);
    assertEqualOrThrow(full.status, 200, 'owner reads the comparison');
    assertEqualOrThrow(full.body.money_masked, false, 'owner sees money');
    const rowOf = (body: any, id: string) => body.staff.find((r: any) => r.staff_id === id);
    assertEqualOrThrow(
      rowOf(full.body, 'u-c1').collected_cents,
      20000,
      'collector attribution: c1 collected 200.00',
    );
    assertEqualOrThrow(rowOf(full.body, 'u-c1').voids, 1, 'voids performed');
    assertEqualOrThrow(rowOf(full.body, 'u-c1').discounts_applied, 1, 'discounts performed');
    assertEqualOrThrow(
      rowOf(full.body, 'u-srv').orders_taken,
      2,
      'orders taken credit the creator',
    );
    assertEqualOrThrow(rowOf(full.body, 'u-c1').shifts_worked, 4, 'shifts worked in range');
    assertEqualOrThrow(
      rowOf(full.body, 'u-c1').variance_cents,
      -60000 + 500 + 501 + 0,
      'variance sums real closes only',
    );
    assertEqualOrThrow(rowOf(full.body, 'u-c1').flagged_shifts, 1, 'flag marker data');
    assertEqualOrThrow(
      rowOf(full.body, 'u-c2').system_closed_shifts,
      1,
      'stale close counted apart',
    );
    assertEqualOrThrow(
      rowOf(full.body, 'u-c2').variance_cents,
      -1000,
      'a stale close never enters variance totals',
    );
    const masked = await api('get', `/api/staff-reports/comparison?${range}`, mgr);
    assertEqualOrThrow(masked.status, 200, 'manager reads the comparison');
    assertEqualOrThrow(masked.body.money_masked, true, 'reports.view alone masks money');
    const m1 = rowOf(masked.body, 'u-c1');
    assertOrThrow(
      m1.collected_cents === null &&
        m1.refunded_cents === null &&
        m1.variance_cents === null &&
        m1.avg_ticket_cents === null &&
        m1.refund_rate === null,
      'money columns are null, never a misleading zero',
    );
    assertEqualOrThrow(m1.bill_count, 1, 'counts remain visible');
    assertEqualOrThrow(
      (await api('get', '/api/staff-reports/comparison?from=2026-02-30&to=2026-03-01', owner))
        .status,
      400,
      'invalid dates refused',
    );

    // ── Shift-close notice ───────────────────────────────────────────────
    const sent: Array<{ phoneE164: string; body: string }> = [];
    const send = async (req: { phoneE164: string; body: string }) => {
      sent.push(req);
      return { ok: true };
    };
    const live = { send, featureOn: () => true, isQuiet: () => false };
    assertEqualOrThrow(
      (await notice.dispatchShiftCloseNotice(over.closure, live)).reason,
      'rule_disabled',
      'off until the owner enables it',
    );
    assertEqualOrThrow(
      (
        await api('put', '/api/cash-variances/settings', owner, {
          shift_notice: { enabled: true, recipientPhone: '' },
        })
      ).status,
      400,
      'a recipient is required',
    );
    assertEqualOrThrow(
      (
        await api('put', '/api/cash-variances/settings', mgr, {
          shift_notice: { enabled: true, recipientPhone: '+919876543210' },
        })
      ).status,
      403,
      'a manager cannot set the recipient',
    );
    await api('put', '/api/cash-variances/settings', owner, {
      shift_notice: { enabled: true, onlyFlagged: true, recipientPhone: '+919876543210' },
    });
    assertEqualOrThrow(
      (await notice.dispatchShiftCloseNotice(equal.closure, live)).reason,
      'not_flagged',
      'only flagged closes send when so configured',
    );
    assertEqualOrThrow(
      (await notice.dispatchShiftCloseNotice(staleRow.id, live)).reason,
      'system_closed',
      'system closes never notify',
    );
    assertEqualOrThrow(
      (await notice.dispatchShiftCloseNotice(over.closure, { ...live, featureOn: () => false }))
        .reason,
      'feature_off',
      'skipped while WhatsApp is off',
    );
    assertEqualOrThrow(
      (await notice.dispatchShiftCloseNotice(over.closure, { ...live, isQuiet: () => true }))
        .reason,
      'quiet_hours',
      'skipped in quiet hours',
    );
    assertEqualOrThrow(
      db
        .prepare(
          "SELECT COUNT(*) AS n FROM whatsapp_messages WHERE created_by_user_id = 'rule:shift_close_notice'",
        )
        .get().n,
      0,
      'skips queue nothing',
    );
    set('offline_mode', 'true');
    assertEqualOrThrow(
      (await notice.dispatchShiftCloseNotice(over.closure, live)).reason,
      'offline_mode',
      'skipped offline',
    );
    set('offline_mode', 'false');
    const first = await notice.dispatchShiftCloseNotice(over.closure, live);
    assertEqualOrThrow(first.sent, true, 'a flagged close notifies the owner');
    assertEqualOrThrow(
      (await notice.dispatchShiftCloseNotice(over.closure, live)).reason,
      'duplicate_closure',
      'claimed once per closure',
    );
    assertEqualOrThrow(sent.length, 1, 'one message only');
    const boom = await notice.dispatchShiftCloseNotice(short.closure, {
      ...live,
      send: async () => {
        throw new Error('socket closed');
      },
    });
    assertEqualOrThrow(boom.reason, 'send_failed', 'a throwing sender reports send_failed');
    assertEqualOrThrow(
      db
        .prepare(
          "SELECT status FROM whatsapp_messages WHERE cash_closure_id = ? AND created_by_user_id = 'rule:shift_close_notice'",
        )
        .get(short.closure).status,
      'failed',
      'the claimed row is marked failed, not left queued',
    );
    assertOrThrow(
      sent[0].body.includes('Cara Cashier') &&
        sent[0].body.includes('OVER') &&
        !sent[0].body.includes('Cole') &&
        !sent[0].body.includes('Sam'),
      'the message names who closed and the flag, nothing about other staff',
    );
    await api('put', '/api/cash-variances/settings', owner, {
      shift_notice: { onlyFlagged: false },
    });
    assertEqualOrThrow(
      (await notice.dispatchShiftCloseNotice(equal.closure, live)).sent,
      true,
      'every close sends when so configured',
    );

    // ── Daily summary staff section ──────────────────────────────────────
    const businessDate = summary.buildDailySummaryData({}).data.businessDate;
    assertOrThrow(
      !summary.buildDailySummaryText(businessDate).body.includes('Staff\n'),
      'staff section is off by default',
    );
    summary.saveDailySummaryConfig({
      enabled: true,
      time: '00:00',
      deliver: true,
      recipientPhone: '+919876543210',
      includeStaff: true,
    });
    const text = summary.buildDailySummaryText(businessDate).body;
    assertOrThrow(
      text.includes('Staff\n') && text.includes('Cara Cashier'),
      'staff section lists per-staff collected',
    );
    assertOrThrow(
      text.includes('Cash variance:'),
      'flagged and unreviewed closures for the day are summarised',
    );
    const summarySent: string[] = [];
    const deliver = async (req: { body: string }) => {
      summarySent.push(req.body);
      return { ok: true };
    };
    assertEqualOrThrow(
      await summary.runDailySummaryTick(new Date(), { send: deliver, isQuiet: () => true }),
      'quiet_hours',
      'daily summary skips quiet hours',
    );
    set('offline_mode', 'true');
    assertEqualOrThrow(
      await summary.runDailySummaryTick(new Date(), { send: deliver, isQuiet: () => false }),
      'offline_mode',
      'daily summary skips offline mode',
    );
    set('offline_mode', 'false');
    assertEqualOrThrow(
      await summary.runDailySummaryTick(new Date(), { send: deliver, isQuiet: () => false }),
      'delivered',
      'delivered once',
    );
    assertEqualOrThrow(
      await summary.runDailySummaryTick(new Date(), { send: deliver, isQuiet: () => false }),
      'idle',
      'not sent twice in one business day',
    );
    assertEqualOrThrow(summarySent.length, 1, 'at most one summary per business day');
    assertOrThrow(summarySent[0].includes('Staff\n'), 'the sent copy carries the staff section');
    assertOrThrow(
      summary.getDailySummaryState().body?.includes('Staff\n'),
      'the in-app copy is stored with it',
    );

    console.log('All cash variance tests passed!');
  } finally {
    closeDatabase();
    fs.rmSync(testDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('\nTEST FAILED:', err);
  process.exit(1);
});
