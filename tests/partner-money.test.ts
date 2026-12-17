/**
 * Partner money: per-order commission and fees, the by-channel report, the Z-report partner
 * breakdown. (fulfilled_by on acceptance is asserted in partner-hub.test.ts).
 *
 * Usage: node tests/run-electron-node-test.cjs tests/partner-money.test.ts
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-partner-money-'));
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron')
    return {
      app: {
        isPackaged: true,
        getPath: () => testDir,
        getVersion: () => 'test',
      },
    };
  return originalLoad.apply(this, arguments as any);
};
process.env.JWT_SECRET = 'test-secret-partner-money';

const { initDatabase, getDatabase, closeDatabase, now } = require('../main/db');
const { seedOwnerUser, assertOrThrow, assertEqualOrThrow } = require('./helpers/test-setup');
const money = require('../main/services/partners/money');
const { computeCashReportExtras, xExportExtras } = require('../main/services/cash-report-extras');
const exporter = require('../main/services/cash-close-export');
const { serializeXReportCsv, serializeXReportHtml } = exporter;
const { buildZReportDocument, zExtrasSnapshot } = require('../shared/print/z-report');

function throwsStatus(fn: () => unknown, status: number, label: string) {
  try {
    fn();
  } catch (e: any) {
    assertEqualOrThrow(e.statusCode, status, label);
    return;
  }
  throw new Error(`${label}: expected an error`);
}

function main() {
  initDatabase();
  const db = getDatabase();
  const upsert = db.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  );
  upsert.run('timezone', 'UTC', now());
  upsert.run('country', 'IN', now());
  upsert.run('currency', 'INR', now());
  const owner = seedOwnerUser(db);
  const factor = require('../main/countries').getCurrencyMinorUnitFactor(
    require('../main/services/refund').getTenantCurrency(db),
  );
  const ts = '2026-03-10T12:00:00.000Z';
  let n = 0;
  const addOrder = (source: string, total: number, status = 'completed') => {
    n += 1;
    const o = db
      .prepare(
        `INSERT INTO orders (order_number, user_id, type, status, subtotal, tax_amount, total, created_at, updated_at)
         VALUES (?, ?, 'delivery', ?, ?, 0, ?, ?, ?)`,
      )
      .run(`PM-${n}`, owner.userId, status, total, total, ts, ts);
    const orderId = Number(o.lastInsertRowid);
    db.prepare(
      `INSERT INTO channel_orders (id, gateway_order_id, source, order_type, display_number, payload_json,
         status, order_id, received_at, expires_at)
       VALUES (?, ?, ?, 'delivery', ?, '{}', 'accepted', ?, ?, ?)`,
    ).run(`co-${n}`, `g-${n}`, source, `D${n}`, orderId, ts, ts);
    db.prepare(
      `INSERT INTO bills (bill_number, order_id, subtotal, total, paid_amount, balance, payment_status, payment_details, paid_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 0, 'paid', '{}', ?, ?, ?)`,
    ).run(`B-${n}`, orderId, total, total, total, ts, ts, ts);
    return orderId;
  };

  const a = addOrder('partner:mock', 100);
  const b = addOrder('partner:mock', 50);
  const c = addOrder('partner:mock', 70, 'cancelled');
  const d = addOrder('gateway', 20);

  throwsStatus(
    () => money.setPartnerOrderMoney(db, d, { commission_minor: 1 }),
    404,
    'non-partner',
  );
  throwsStatus(() => money.setPartnerOrderMoney(db, a, { commission_minor: -1 }), 400, 'negative');
  throwsStatus(() => money.setPartnerOrderMoney(db, a, { commission_minor: 1.5 }), 400, 'fraction');
  assertEqualOrThrow(money.partnerOrderMoneyFor(db, a), null, 'no money before it is set');

  const saved = money.setPartnerOrderMoney(db, a, {
    commission_minor: 2000,
    delivery_cost_minor: 500,
    rider_cash_returned_minor: 300,
  });
  assertEqualOrThrow(saved.commission_minor, 2000, 'commission stored');
  assertEqualOrThrow(saved.payout_expected_minor, null, 'payout unset');
  const patched = money.setPartnerOrderMoney(db, a, {
    payout_expected_minor: 7000,
  });
  assertEqualOrThrow(patched.commission_minor, 2000, 'omitted field kept');
  assertEqualOrThrow(patched.payout_expected_minor, 7000, 'payout updated');
  money.setPartnerOrderMoney(db, c, { commission_minor: 999 });

  const rows = money.channelMoneyBreakdown(db, 'SELECT id FROM orders', []);
  const mock = rows.find((r: any) => r.provider === 'mock');
  const sales = Math.round(150 * factor);
  assertEqualOrThrow(mock.orders, 2, 'cancelled order excluded');
  assertEqualOrThrow(mock.sales_minor, sales, 'sales in minor units');
  assertEqualOrThrow(mock.commission_minor, 2000, 'commission summed');
  assertEqualOrThrow(mock.net_minor, sales - 2500, 'net = sales - commission - delivery');
  assertEqualOrThrow(
    mock.payout_expected_minor,
    7000 + Math.round(50 * factor),
    'unset payout falls back to net',
  );
  assertOrThrow(
    rows.some((r: any) => r.channel === 'gateway' && r.provider === null),
    'non-partner channel listed with no provider',
  );

  const extras = computeCashReportExtras(
    db,
    '2026-03-10T00:00:00.000Z',
    '2026-03-11T00:00:00.000Z',
  );
  assertEqualOrThrow(extras.partnerSales.length, 1, 'Z lists partner channels only');
  assertEqualOrThrow(extras.partnerSales[0].commission_minor, 2000, 'Z commission');

  const exported = xExportExtras(db, '2026-03-10T00:00:00.000Z', '2026-03-11T00:00:00.000Z');
  assertEqualOrThrow(exported.extras.partnerSales[0].partner, 'mock', 'export names the partner');
  assertEqualOrThrow(exported.extras.partnerSales[0].commission, 2000 / factor, 'major units');
  const report = {
    businessDate: '2026-03-10',
    paymentMethods: [],
    staffSales: [],
    ...exported,
  };
  assertOrThrow(
    serializeXReportCsv(report).includes(`partner,Commission,mock,,2,${2000 / factor}`),
    'CSV lists partner commission',
  );
  assertOrThrow(
    serializeXReportHtml(report, { currency: 'INR', locale: 'en-IN', timezone: 'UTC' }).includes(
      'data-partner="mock"',
    ),
    'HTML lists the partner',
  );

  const printed = buildZReportDocument(
    {
      paymentMethods: [],
      taxComponents: [],
      staffSales: [],
      extras: zExtrasSnapshot(extras),
      businessName: '',
      businessAddress: '',
      taxRegistrationNumber: '',
      closedByName: '',
      businessDate: '2026-03-10',
      periodStart: '',
      periodEnd: '',
    },
    { languages: ['en'], baseDirection: 'ltr', resolveLabel: (concept: string) => concept },
  ).extras.partners;
  assertEqualOrThrow(printed.rows[0].label.primary, 'mock', 'print names the partner');
  assertEqualOrThrow(printed.rows[0].count, 2, 'print order count');
  assertEqualOrThrow(printed.rows[1].cents, 2000, 'print commission');

  closeDatabase();
  fs.rmSync(testDir, { recursive: true, force: true });
  console.log('all partner money checks passed');
}

main();
