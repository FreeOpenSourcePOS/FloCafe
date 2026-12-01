/**
 * Integration Test: Issue #258 — bill history pagination
 *
 * Usage: node tests/run-electron-node-test.cjs tests/issue-258-bill-pagination.test.ts
 */

import strict from 'node:assert/strict';

const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-issue-258-'));
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron')
    return { app: { isPackaged: true, getPath: () => testDir, getVersion: () => 'test' } };
  return originalLoad.apply(this, arguments as any);
};

process.env.JWT_SECRET = 'test-secret-issue-258';

const {
  initTestDb,
  createApp,
  startServer,
  seedOwnerUser,
  seedManagerUser,
  api,
  assert,
  assertEqual,
  getResults,
  closeDatabase,
} = require('./helpers/test-setup');

const { billRoutes } = require('../main/routes/bills');
const { customerRoutes } = require('../main/routes/customers');
const { generateBillNumber } = require('../main/db');

function seedBill(db: any, index: number, status = 'unpaid') {
  const orderResult = db
    .prepare(`
    INSERT INTO orders (order_number, user_id, type, status, subtotal, total, created_at, updated_at)
    VALUES (?, 'owner-test-001', 'takeaway', 'completed', ?, ?, ?, ?)
  `)
    .run(
      `ORD-258-${String(index).padStart(3, '0')}`,
      index,
      index,
      `2026-01-01 10:${String(index).padStart(2, '0')}:00`,
      `2026-01-01 10:${String(index).padStart(2, '0')}:00`,
    );
  db.prepare(`
    INSERT INTO bills (bill_number, order_id, subtotal, total, balance, payment_status, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    `INV-258-${String(index).padStart(3, '0')}`,
    orderResult.lastInsertRowid,
    index,
    index,
    index,
    status,
    `2026-01-01 10:${String(index).padStart(2, '0')}:00`,
    `2026-01-01 10:${String(index).padStart(2, '0')}:00`,
  );
}

async function main() {
  console.log('Integration Test: Issue #258 — bill history pagination');
  console.log('='.repeat(60));

  const db = initTestDb();
  const { authHeader } = seedOwnerUser(db);
  for (let i = 1; i <= 7; i++) {
    seedBill(db, i, i % 2 === 0 ? 'paid' : 'unpaid');
  }

  const app = createApp({ '/api/bills': billRoutes, '/api/customers': customerRoutes });
  const { baseUrl, server } = await startServer(app);

  try {
    console.log('\n─── Scenario A: offset pagination traverses all bills ───');
    const first = await api(baseUrl, '/api/bills?per_page=3', { headers: authHeader });
    assertEqual(first.status, 200, 'A: first page succeeds');
    assertEqual(first.data.bills.length, 3, 'A: first page returns requested page size');
    assertEqual(first.data.pagination.total, 7, 'A: total count is returned');
    assertEqual(first.data.pagination.next_offset, 3, 'A: next offset advances by returned rows');
    assertEqual(first.data.pagination.has_more, true, 'A: first page reports more rows');
    assertEqual(
      first.data.bills.map((bill: any) => bill.bill_number).join(','),
      'INV-258-007,INV-258-006,INV-258-005',
      'A: first page uses stable newest-first order',
    );

    const second = await api(baseUrl, '/api/bills?per_page=3&offset=3', { headers: authHeader });
    assertEqual(second.status, 200, 'A: second page succeeds');
    assertEqual(
      second.data.bills.map((bill: any) => bill.bill_number).join(','),
      'INV-258-004,INV-258-003,INV-258-002',
      'A: second page continues without overlap',
    );
    assertEqual(second.data.pagination.next_offset, 6, 'A: second page next offset advances');

    const third = await api(baseUrl, '/api/bills?per_page=3&offset=6', { headers: authHeader });
    assertEqual(third.status, 200, 'A: final page succeeds');
    assertEqual(
      third.data.bills.map((bill: any) => bill.bill_number).join(','),
      'INV-258-001',
      'A: final page returns remaining row',
    );
    assertEqual(third.data.pagination.next_offset, null, 'A: final page has no next offset');
    assertEqual(third.data.pagination.has_more, false, 'A: final page reports no more rows');

    const traversed = [...first.data.bills, ...second.data.bills, ...third.data.bills].map(
      (bill: any) => bill.id,
    );
    assertEqual(new Set(traversed).size, 7, 'A: traversal has no duplicate bill IDs');

    console.log('\n─── Scenario B: filters are preserved across paginated responses ───');
    const paid = await api(baseUrl, '/api/bills?status=paid&limit=2&offset=1', {
      headers: authHeader,
    });
    assertEqual(paid.status, 200, 'B: filtered page succeeds');
    assertEqual(paid.data.pagination.limit, 2, 'B: limit alias sets page size');
    assertEqual(paid.data.pagination.total, 3, 'B: filtered total is returned');
    assertEqual(
      paid.data.bills.map((bill: any) => bill.bill_number).join(','),
      'INV-258-004,INV-258-002',
      'B: offset applies inside the status filter',
    );
    assert(
      paid.data.bills.every((bill: any) => bill.payment_status === 'paid'),
      'B: every returned bill matches the status filter',
    );

    console.log('\n─── Scenario C: malformed pagination values are rejected ───');
    const badLimit = await api(baseUrl, '/api/bills?per_page=0', { headers: authHeader });
    assertEqual(badLimit.status, 400, 'C: non-positive per_page is rejected');
    const badOffset = await api(baseUrl, '/api/bills?offset=-1', { headers: authHeader });
    assertEqual(badOffset.status, 400, 'C: negative offset is rejected');

    const paidBill = db.prepare("SELECT * FROM bills WHERE bill_number = 'INV-258-006'").get();
    const timestamp = '2026-01-01 10:00:00';
    db.prepare(
      "INSERT INTO customers (id, name) VALUES ('cust-retention', 'Invoice Customer')",
    ).run();
    db.prepare(
      "UPDATE bills SET customer_id = 'cust-retention', paid_amount = total WHERE id = ?",
    ).run(paidBill.id);
    db.prepare(
      'INSERT INTO loyalty_ledger (customer_id, bill_id, type, amount, description) VALUES ' +
        "('cust-retention', ?, 'credit', 5, ?)",
    ).run(paidBill.id, 'Cashback on bill INV-258-006');
    const paidRetention = '/api/bills/' + paidBill.id + '/retention';
    const check = (url: string) => api(baseUrl, url, { headers: authHeader });
    const mutate = (url: string, body: object) =>
      api(baseUrl, url, { method: 'POST', body, headers: authHeader });
    strict.equal((await api(baseUrl, paidRetention)).status, 401);
    strict.equal(
      (await api(baseUrl, paidRetention, { headers: seedManagerUser(db).authHeader })).status,
      403,
    );
    const impact = await check(paidRetention);
    strict.equal(impact.status, 200);
    strict.equal(impact.data.reversiblePoints, 5);
    strict.equal(impact.data.canDelete, false);
    strict.equal(
      (await mutate(paidRetention, { action: 'delete', confirmation: paidBill.bill_number }))
        .status,
      409,
    );
    strict.equal(
      (await mutate(paidRetention, { action: 'archive', deactivateCustomer: true })).status,
      409,
    );
    const archive = { action: 'archive', reversePoints: true, deactivateCustomer: true };
    strict.equal((await mutate(paidRetention, archive)).status, 200);
    strict.equal((await check('/api/bills?number=INV-258-006')).data.bills.length, 0);
    strict.equal((await check('/api/bills?archived=true&number=INV-258-006')).data.bills.length, 1);
    strict.equal(
      db.prepare('SELECT paid_amount FROM bills WHERE id = ?').get(paidBill.id).paid_amount,
      6,
    );
    strict.equal(
      db.prepare("SELECT is_active FROM customers WHERE id = 'cust-retention'").get().is_active,
      0,
    );
    strict.equal(
      db.prepare("SELECT amount FROM loyalty_ledger WHERE type = 'debit'").get().amount,
      5,
    );
    const wallet = await check('/api/customers/cust-retention/wallet');
    strict.equal(wallet.data.balance, 0);
    strict.equal(wallet.data.summary.totalPointsRedeemed, 0);
    strict.equal((await mutate(paidRetention, archive)).status, 409);
    strict.equal((await mutate(paidRetention, { action: 'restore' })).status, 200);
    strict.equal((await check(paidRetention)).data.reversiblePoints, 0);
    strict.equal((await check('/api/bills?number=INV-258-006')).data.bills.length, 1);

    const cancelled = db.prepare("SELECT * FROM bills WHERE bill_number = 'INV-258-007'").get();
    db.prepare("UPDATE orders SET status = 'cancelled' WHERE id = ?").run(cancelled.order_id);
    const reusedCandidate = generateBillNumber();
    db.prepare('UPDATE bills SET bill_number = ? WHERE id = ?').run(reusedCandidate, cancelled.id);
    const cancelledRetention = '/api/bills/' + cancelled.id + '/retention';
    strict.equal((await check(cancelledRetention)).data.canDelete, true);
    strict.equal(
      (await mutate(cancelledRetention, { action: 'delete', confirmation: 'wrong' })).status,
      409,
    );
    db.prepare('UPDATE bills SET printed_at = ? WHERE id = ?').run(timestamp, cancelled.id);
    strict.equal((await check(cancelledRetention)).data.canDelete, false);
    db.prepare('UPDATE bills SET printed_at = NULL WHERE id = ?').run(cancelled.id);
    strict.equal(
      (await mutate(cancelledRetention, { action: 'delete', confirmation: reusedCandidate }))
        .status,
      200,
    );
    strict.equal((await check(cancelledRetention)).status, 404);
    strict.equal(
      (await mutate('/api/bills/generate', { order_id: cancelled.order_id })).status,
      409,
    );
    strict.equal(
      db.prepare('SELECT status FROM orders WHERE id = ?').get(cancelled.order_id).status,
      'cancelled',
    );
    strict.equal(
      db.prepare('SELECT action FROM order_audit_log WHERE order_id = ?').get(cancelled.order_id)
        .action,
      'bill_delete',
    );
    db.prepare("UPDATE sequences SET current_value = 0 WHERE name = 'bills'").run();
    strict.notEqual(generateBillNumber(), reusedCandidate);

    console.log(
      '\n─── Scenario D: bill-retention loyalty balance checks use exact decimal summation ───',
    );
    const prevCurrencyRow = db
      .prepare("SELECT value FROM settings WHERE key = 'currency'")
      .get() as { value: string | null } | undefined;
    const prevCountryRow = db.prepare("SELECT value FROM settings WHERE key = 'country'").get() as
      | { value: string | null }
      | undefined;
    const setSetting = (key: string, value: string) =>
      db
        .prepare('INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES (?, ?, ?)')
        .run(key, value, timestamp);
    const setCurrency = (code: string) => setSetting('currency', code);
    const createRetentionFixture = (
      suffix: string,
      opts?: {
        phone?: string;
        amounts?: Array<{ type: 'credit' | 'debit'; amount: number; desc?: string }>;
      },
    ) => {
      const custId = `cust-n9-${suffix}`;
      db.prepare(`INSERT INTO customers (id, name, phone, is_active) VALUES (?, ?, ?, 1)`).run(
        custId,
        `Customer ${suffix}`,
        opts?.phone ?? null,
      );
      const orderRes = db
        .prepare(
          `INSERT INTO orders (order_number, user_id, customer_id, type, status, subtotal, total, created_at, updated_at)
           VALUES (?, 'owner-test-001', ?, 'takeaway', 'completed', 10, 10, ?, ?)`,
        )
        .run(`ORD-N9-${suffix}`, custId, timestamp, timestamp);
      const billNumber = `INV-N9-${suffix}`;
      const billRes = db
        .prepare(
          `INSERT INTO bills (bill_number, order_id, customer_id, subtotal, total, paid_amount, balance, payment_status, created_at, updated_at)
           VALUES (?, ?, ?, 10, 10, 10, 0, 'paid', ?, ?)`,
        )
        .run(billNumber, orderRes.lastInsertRowid, custId, timestamp, timestamp);
      for (const entry of opts?.amounts ?? []) {
        db.prepare(
          `INSERT INTO loyalty_ledger (customer_id, bill_id, type, amount, description)
           VALUES (?, ?, ?, ?, ?)`,
        ).run(
          custId,
          billRes.lastInsertRowid,
          entry.type,
          entry.amount,
          entry.desc ?? 'Adjustment',
        );
      }
      return { custId, billId: Number(billRes.lastInsertRowid), billNumber };
    };

    try {
      setCurrency('USD');
      // 1) IEEE-754 zero residue (0.1 + 0.2 - 0.3 = 2.7755575615628914e-17) allows deactivation + same-phone reactivation.
      const driftPhone = '+12025550188';
      const driftZero = createRetentionFixture('drift-zero', {
        phone: driftPhone,
        amounts: [
          { type: 'credit', amount: 0.1 },
          { type: 'credit', amount: 0.2 },
          { type: 'debit', amount: 0.3 },
        ],
      });
      const driftImpact = await check(`/api/bills/${driftZero.billId}/retention`);
      strict.equal(driftImpact.status, 200);
      strict.equal(driftImpact.data.customer?.canDeactivate, true);
      strict.equal(
        (
          await mutate(`/api/bills/${driftZero.billId}/retention`, {
            action: 'archive',
            deactivateCustomer: true,
          })
        ).status,
        200,
      );
      strict.equal(
        db.prepare('SELECT is_active FROM customers WHERE id = ?').get(driftZero.custId).is_active,
        0,
      );
      const reactivated = await mutate('/api/customers', {
        name: 'Customer drift-zero',
        phone: driftPhone,
      });
      strict.equal(reactivated.status, 201);
      strict.equal(reactivated.data?.customer?.id, driftZero.custId);
      strict.equal(reactivated.data?.customer?.is_active, 1);

      // 2) IEEE-754 non-zero residue (0.3 + 0.1 + 0.2 - 0.3 = 0.30000000000000004 vs reversiblePoints = 0.3).
      const driftRevMismatch = createRetentionFixture('drift-rev-mismatch', {
        amounts: [
          { type: 'credit', amount: 0.3, desc: 'Cashback on bill INV-N9-drift-rev-mismatch' },
          { type: 'credit', amount: 0.1, desc: 'Bonus' },
          { type: 'credit', amount: 0.2, desc: 'Bonus' },
          { type: 'debit', amount: 0.3, desc: 'Spend' },
        ],
      });
      const revMismatchImpact = await check(`/api/bills/${driftRevMismatch.billId}/retention`);
      strict.equal(revMismatchImpact.status, 200);
      strict.equal(revMismatchImpact.data.customer?.canDeactivateAfterReversal, true);
      strict.equal(
        (
          await mutate(`/api/bills/${driftRevMismatch.billId}/retention`, {
            action: 'archive',
            reversePoints: true,
            deactivateCustomer: true,
          })
        ).status,
        200,
      );

      // 3) Real sub-minor-unit balances (0.004, 0.006 vs 0.007) must NOT round to zero or allow negative reversal.
      const subMinorZero = createRetentionFixture('sub-minor-004', {
        amounts: [{ type: 'credit', amount: 0.004 }],
      });
      const subMinorZeroImpact = await check(`/api/bills/${subMinorZero.billId}/retention`);
      strict.equal(subMinorZeroImpact.status, 200);
      strict.equal(subMinorZeroImpact.data.customer?.canDeactivate, false);
      strict.equal(
        (
          await mutate(`/api/bills/${subMinorZero.billId}/retention`, {
            action: 'archive',
            deactivateCustomer: true,
          })
        ).status,
        409,
      );

      const subMinorMismatch = createRetentionFixture('sub-minor-006-007', {
        amounts: [
          { type: 'credit', amount: 0.007, desc: 'Cashback on bill INV-N9-sub-minor-006-007' },
          { type: 'debit', amount: 0.001, desc: 'Spend' },
        ],
      });
      const subMinorMismatchImpact = await check(`/api/bills/${subMinorMismatch.billId}/retention`);
      strict.equal(subMinorMismatchImpact.status, 200);
      strict.equal(subMinorMismatchImpact.data.reversiblePoints, 0);
      strict.equal(subMinorMismatchImpact.data.customer?.canDeactivateAfterReversal, false);
      strict.equal(
        (
          await mutate(`/api/bills/${subMinorMismatch.billId}/retention`, {
            action: 'archive',
            reversePoints: true,
            deactivateCustomer: true,
          })
        ).status,
        409,
      );

      // 4) 3-decimal currency (BHD): 0.001 is 1 fil (non-zero, must NOT deactivate);
      //    0.001 + 0.002 - 0.003 is 0 fils (must deactivate).
      setCurrency('BHD');
      const bhdOneFil = createRetentionFixture('bhd-1fil', {
        amounts: [{ type: 'credit', amount: 0.001 }],
      });
      const bhdOneFilImpact = await check(`/api/bills/${bhdOneFil.billId}/retention`);
      strict.equal(bhdOneFilImpact.status, 200);
      strict.equal(bhdOneFilImpact.data.customer?.canDeactivate, false);

      const bhdZeroDrift = createRetentionFixture('bhd-0fil', {
        amounts: [
          { type: 'credit', amount: 0.001 },
          { type: 'credit', amount: 0.002 },
          { type: 'debit', amount: 0.003 },
        ],
      });
      const bhdZeroImpact = await check(`/api/bills/${bhdZeroDrift.billId}/retention`);
      strict.equal(bhdZeroImpact.status, 200);
      strict.equal(bhdZeroImpact.data.customer?.canDeactivate, true);

      // 5) Large-balance exact-zero and exact-reversal cases where IEEE-754 float SUM drifts > 1e-12 / 1e-11.
      const largeBhdZero = createRetentionFixture('large-bhd-zero', {
        amounts: [
          { type: 'credit', amount: 10000.002 },
          { type: 'credit', amount: 0.002 },
          { type: 'credit', amount: 0.002 },
          { type: 'debit', amount: 10000.006 },
        ],
      });
      const largeBhdZeroImpact = await check(`/api/bills/${largeBhdZero.billId}/retention`);
      strict.equal(largeBhdZeroImpact.status, 200);
      strict.equal(largeBhdZeroImpact.data.customer?.canDeactivate, true);
      strict.equal(
        (
          await mutate(`/api/bills/${largeBhdZero.billId}/retention`, {
            action: 'archive',
            deactivateCustomer: true,
          })
        ).status,
        200,
      );
      strict.equal(
        db.prepare('SELECT is_active FROM customers WHERE id = ?').get(largeBhdZero.custId)
          .is_active,
        0,
      );

      setCurrency('USD');
      const largeUsdZero = createRetentionFixture('large-usd-zero', {
        amounts: [
          { type: 'credit', amount: 100000.01 },
          { type: 'credit', amount: 0.01 },
          { type: 'credit', amount: 0.01 },
          { type: 'debit', amount: 100000.03 },
        ],
      });
      const largeUsdZeroImpact = await check(`/api/bills/${largeUsdZero.billId}/retention`);
      strict.equal(largeUsdZeroImpact.status, 200);
      strict.equal(largeUsdZeroImpact.data.customer?.canDeactivate, true);
      strict.equal(
        (
          await mutate(`/api/bills/${largeUsdZero.billId}/retention`, {
            action: 'archive',
            deactivateCustomer: true,
          })
        ).status,
        200,
      );
      strict.equal(
        db.prepare('SELECT is_active FROM customers WHERE id = ?').get(largeUsdZero.custId)
          .is_active,
        0,
      );

      const largeExactReversal = createRetentionFixture('large-exact-rev', {
        amounts: [
          { type: 'credit', amount: 100000.01, desc: 'Bonus' },
          { type: 'credit', amount: 0.01, desc: 'Bonus' },
          { type: 'credit', amount: 0.01, desc: 'Bonus' },
          { type: 'debit', amount: 100000.03, desc: 'Spend' },
          {
            type: 'credit',
            amount: 100000.01,
            desc: 'Cashback on bill INV-N9-large-exact-rev',
          },
        ],
      });
      const largeRevImpact = await check(`/api/bills/${largeExactReversal.billId}/retention`);
      strict.equal(largeRevImpact.status, 200);
      strict.equal(largeRevImpact.data.reversiblePoints, 100000.01);
      strict.equal(largeRevImpact.data.customer?.canDeactivateAfterReversal, true);
      strict.equal(
        (
          await mutate(`/api/bills/${largeExactReversal.billId}/retention`, {
            action: 'archive',
            reversePoints: true,
            deactivateCustomer: true,
          })
        ).status,
        200,
      );
      strict.equal(
        db.prepare('SELECT is_active FROM customers WHERE id = ?').get(largeExactReversal.custId)
          .is_active,
        0,
      );

      // 6) Exact decimal summation does not depend on regional settings: both customer-linked and walk-in bills succeed.
      db.prepare("DELETE FROM settings WHERE key IN ('country', 'currency')").run();
      const unconfiguredNonZeroGet = await check(`/api/bills/${bhdOneFil.billId}/retention`);
      strict.equal(unconfiguredNonZeroGet.status, 200);
      strict.equal(unconfiguredNonZeroGet.data.customer?.canDeactivate, false);
      const unconfiguredNonZeroPost = await mutate(`/api/bills/${bhdOneFil.billId}/retention`, {
        action: 'archive',
        deactivateCustomer: true,
      });
      strict.equal(unconfiguredNonZeroPost.status, 409);
      strict.notEqual(unconfiguredNonZeroPost.data?.error, 'regional_not_configured');

      const unconfiguredZero = createRetentionFixture('unconfigured-zero', {
        amounts: [
          { type: 'credit', amount: 0.1 },
          { type: 'credit', amount: 0.2 },
          { type: 'debit', amount: 0.3 },
        ],
      });
      const unconfiguredZeroGet = await check(`/api/bills/${unconfiguredZero.billId}/retention`);
      strict.equal(unconfiguredZeroGet.status, 200);
      strict.equal(unconfiguredZeroGet.data.customer?.canDeactivate, true);
      const unconfiguredZeroPost = await mutate(`/api/bills/${unconfiguredZero.billId}/retention`, {
        action: 'archive',
        deactivateCustomer: true,
      });
      strict.equal(unconfiguredZeroPost.status, 200);
      strict.equal(
        db.prepare('SELECT is_active FROM customers WHERE id = ?').get(unconfiguredZero.custId)
          .is_active,
        0,
      );

      const walkInOrderRes = db
        .prepare(
          `INSERT INTO orders (order_number, user_id, customer_id, type, status, subtotal, total, created_at, updated_at)
           VALUES ('ORD-N9-walkin', 'owner-test-001', NULL, 'takeaway', 'completed', 10, 10, ?, ?)`,
        )
        .run(timestamp, timestamp);
      const walkInBillRes = db
        .prepare(
          `INSERT INTO bills (bill_number, order_id, customer_id, subtotal, total, paid_amount, balance, payment_status, created_at, updated_at)
           VALUES ('INV-N9-walkin', ?, NULL, 10, 10, 10, 0, 'paid', ?, ?)`,
        )
        .run(walkInOrderRes.lastInsertRowid, timestamp, timestamp);
      const walkInGet = await check(`/api/bills/${walkInBillRes.lastInsertRowid}/retention`);
      strict.equal(walkInGet.status, 200);
      strict.equal(walkInGet.data.canArchive, true);
      strict.equal(walkInGet.data.customer, null);
      const walkInArchive = await mutate(`/api/bills/${walkInBillRes.lastInsertRowid}/retention`, {
        action: 'archive',
      });
      strict.equal(walkInArchive.status, 200);
    } finally {
      if (prevCountryRow?.value !== undefined && prevCountryRow.value !== null) {
        setSetting('country', prevCountryRow.value);
      } else {
        db.prepare("DELETE FROM settings WHERE key = 'country'").run();
      }
      if (prevCurrencyRow?.value !== undefined && prevCurrencyRow.value !== null) {
        setCurrency(prevCurrencyRow.value);
      } else {
        db.prepare("DELETE FROM settings WHERE key = 'currency'").run();
      }
    }
  } finally {
    server.close();
    closeDatabase();
    fs.rmSync(testDir, { recursive: true, force: true });
  }

  const { passed, failed, total } = getResults();
  console.log(`\n${'='.repeat(60)}`);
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
  process.exit(1);
});
