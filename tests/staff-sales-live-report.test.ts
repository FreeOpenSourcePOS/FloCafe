/**
 * Staff-wise live report (`staff` view): collector attribution, fallbacks, refunds,
 * orders taken and business-day boundaries.
 */
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const Module = require('module');
const originalLoad = Module._load;
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-staff-sales-'));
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

const {
  initTestDb,
  closeDatabase,
  now,
  seedOwnerUser,
  assertOrThrow,
  assertEqualOrThrow,
} = require('./helpers/test-setup');
const { staffReport, runLiveReport, LIVE_REPORT_VIEWS } = require('../main/services/live-reports');

const ts = (iso: string) => new Date(iso).toISOString().replace('T', ' ').replace(/\..*$/, '');

async function main() {
  console.log('Staff-wise live report tests');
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

    for (const [id, name] of [
      ['u-waiter', 'Wanda Waiter'],
      ['u-c1', 'Cara Cashier'],
      ['u-c2', 'Cole Cashier'],
    ]) {
      db.prepare(
        `INSERT INTO users (id, name, email, password, role, is_active, created_at, updated_at)
         VALUES (?, ?, ?, 'x', 'cashier', 1, ?, ?)`,
      ).run(id, name, `${id}@t.local`, now(), now());
    }
    const sessionId = Number(
      db
        .prepare(
          `INSERT INTO cash_sessions (opened_by, opened_by_name, opened_at, opening_float_cents, status)
           VALUES ('u-c2', 'Cole Cashier', ?, 0, 'closed')`,
        )
        .run(ts('2026-09-10T03:00:00Z')).lastInsertRowid,
    );

    let seq = 0;
    const bill = (creator: string, paidAtIso: string, lines: Record<string, unknown>[]) => {
      seq += 1;
      const at = ts(paidAtIso);
      const total = lines.reduce((s, l) => s + Number(l.amount), 0);
      const orderId = Number(
        db
          .prepare(
            `INSERT INTO orders (order_number, user_id, type, status, subtotal, discount_amount, tax_amount, total, created_at, updated_at, completed_at)
             VALUES (?, ?, 'dine_in', 'completed', ?, 0, 0, ?, ?, ?, ?)`,
          )
          .run(`ORD-S-${seq}`, creator, total, total, at, at, at).lastInsertRowid,
      );
      return Number(
        db
          .prepare(
            `INSERT INTO bills (bill_number, order_id, subtotal, discount_amount, tax_amount, total, paid_amount, balance, payment_status, payment_details, paid_at, created_at, updated_at)
             VALUES (?, ?, ?, 0, 0, ?, ?, 0, 'paid', ?, ?, ?, ?)`,
          )
          .run(`BILL-S-${seq}`, orderId, total, total, total, JSON.stringify(lines), at, at, at)
          .lastInsertRowid,
      );
    };

    // Server-created order, paid by cashier 1 (recorded collector).
    const billA = bill('u-waiter', '2026-09-10T08:00:00Z', [
      { method: 'cash', amount: 100, collected_by: 'u-c1' },
    ]);
    // One bill split across two staff.
    bill('u-waiter', '2026-09-10T09:00:00Z', [
      { method: 'cash', amount: 60, collected_by: 'u-c1' },
      { method: 'card', amount: 40, collected_by: 'u-c2' },
    ]);
    // Legacy line: no collector, shift opened by cashier 2.
    bill('u-waiter', '2026-09-10T10:00:00Z', [
      { method: 'cash', amount: 50, cash_session_id: sessionId },
    ]);
    // Legacy line: no collector and no shift, falls back to the order creator.
    bill('u-waiter', '2026-09-10T11:00:00Z', [{ method: 'card', amount: 30 }]);
    // Cross-midnight but before the 04:00 cutoff (02:30 IST on Sep 11): still business date Sep 10.
    bill('u-waiter', '2026-09-10T21:00:00Z', [
      { method: 'cash', amount: 20, collected_by: 'u-c1' },
    ]);
    // After the cutoff (04:30 IST Sep 11): next business day.
    bill('u-waiter', '2026-09-10T23:00:00Z', [
      { method: 'cash', amount: 999, collected_by: 'u-c1' },
    ]);
    db.prepare(
      `INSERT INTO refunds (bill_id, amount_cents, method, approved_by, created_by, created_at)
       VALUES (?, 2500, 'cash', 'owner-test-001', 'u-c1', ?)`,
    ).run(billA, ts('2026-09-10T12:00:00Z'));

    const nowInstant = new Date('2026-09-12T06:00:00Z');
    const report = staffReport({ view: 'staff', from: '2026-09-10', to: '2026-09-10' }, nowInstant);
    const by = (id: string) => report.staff.find((s: any) => s.staff_id === id);

    assertEqualOrThrow(report.meta.view, 'staff', 'meta.view');
    assertEqualOrThrow(by('u-c1').collected, 180, 'c1 collected (100+60+20), 04:30 bill excluded');
    assertEqualOrThrow(by('u-c1').refunded, 25, 'refund credited to creator');
    assertEqualOrThrow(by('u-c1').net, 155, 'c1 net');
    assertEqualOrThrow(by('u-c1').bill_count, 3, 'c1 bills');
    assertEqualOrThrow(by('u-c1').estimated, false, 'c1 fully recorded');
    assertEqualOrThrow(by('u-c2').collected, 90, 'c2: split card 40 + shift-opener fallback 50');
    assertEqualOrThrow(by('u-c2').estimated, true, 'c2 flagged estimated');
    assertEqualOrThrow(by('u-waiter').collected, 30, 'order-creator fallback');
    assertEqualOrThrow(by('u-waiter').orders_taken, 5, 'orders taken credited to creator');
    assertEqualOrThrow(by('u-c1').orders_taken, 0, 'cashier took no orders');
    assertEqualOrThrow(by('u-c1').name, 'Cara Cashier', 'name resolved');
    assertEqualOrThrow(report.totals.collected, 300, 'totals collected');
    assertEqualOrThrow(report.totals.net, 275, 'totals net');
    assertEqualOrThrow(report.totals.bill_count, 5, 'totals bill count');
    const sum = report.staff.reduce((s: number, r: any) => s + r.collected, 0);
    assertEqualOrThrow(sum, report.totals.collected, 'rows add up to totals');
    assertEqualOrThrow(
      by('u-c1').payment_breakdown.find((m: any) => m.method === 'cash').amount,
      180,
      'payment breakdown per person',
    );
    assertEqualOrThrow(by('u-c1').avg_ticket, 60, 'avg ticket');

    const next = staffReport({ view: 'staff', from: '2026-09-11', to: '2026-09-11' }, nowInstant);
    assertEqualOrThrow(next.totals.collected, 999, 'late bill lands on the next business day');

    assertOrThrow(LIVE_REPORT_VIEWS.includes('staff'), 'staff is an allowed view');
    assertEqualOrThrow(
      runLiveReport({ view: 'staff', range: 'last7' }, nowInstant).meta.view,
      'staff',
      'runLiveReport routes staff',
    );
    let threw = false;
    try {
      staffReport({ view: 'staff', limit: 5 }, nowInstant);
    } catch {
      threw = true;
    }
    assertOrThrow(threw, 'limit rejected on staff view');

    console.log('All staff-wise live report tests passed!');
  } finally {
    closeDatabase();
    fs.rmSync(testDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error('\nTEST FAILED:', err);
  process.exit(1);
});
