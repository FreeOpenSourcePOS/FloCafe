/** Run: node tests/run-electron-node-test.cjs tests/ai-context-reads.test.ts */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-ai-context-'));
Module._load = function (requestName: string, _parent: unknown, _isMain: boolean) {
  if (requestName === 'electron') {
    return {
      app: { isPackaged: true, getPath: () => testDir, getVersion: () => '1.0.0' },
      safeStorage: {
        isEncryptionAvailable: () => true,
        getSelectedStorageBackend: () => 'gnome_libsecret',
        encryptString: (value: string) => Buffer.from(value, 'utf8').reverse(),
        decryptString: (value: Buffer) => Buffer.from(value).reverse().toString('utf8'),
      },
    };
  }
  return originalLoad.apply(this, arguments as any);
};
process.env.NODE_ENV = 'test';

const {
  initTestDb,
  assertOrThrow,
  assertEqualOrThrow,
  seedOwnerUser,
} = require('./helpers/test-setup');

async function main(): Promise<void> {
  initTestDb();
  const { getDatabase, now } = require('../main/db');
  const db = getDatabase();
  const owner = seedOwnerUser(db);
  const addUser = (id: string, role: string, allow: string[] = []) => {
    db.prepare(
      "INSERT INTO users (id, name, email, password, role, is_active, created_at, updated_at) VALUES (?, ?, ?, 'x', ?, 1, datetime('now'), datetime('now'))",
    ).run(id, `Name ${id}`, `${id}@x.local`, role);
    for (const permission of allow) {
      db.prepare(
        "INSERT INTO user_permission_overrides (user_id, permission_id, effect, updated_by, updated_at) VALUES (?, ?, 'allow', ?, datetime('now'))",
      ).run(id, permission, owner.userId);
    }
  };
  addUser('srv-a', 'server', ['ai.use']);
  addUser('srv-b', 'server', ['ai.use']);
  addUser('cashier-i', 'cashier', ['ai.use']);

  const startedAt = Date.now();
  const stamp = (minutesAgo: number) =>
    new Date(startedAt - minutesAgo * 60_000).toISOString().replace('T', ' ').slice(0, 19);
  const insertOrder = (id: number, number: string, total = 20) =>
    db
      .prepare(
        "INSERT INTO orders (id, order_number, type, status, subtotal, total, created_at, updated_at) VALUES (?, ?, 'takeaway', 'completed', ?, ?, ?, ?)",
      )
      .run(id, number, total, total, stamp(50), stamp(50));
  [701, 702, 703, 704].forEach((id) => insertOrder(id, `ORD-${id}`));

  // An open shift with a float, a pay-in, a pay-out, a safe drop, a cash sale and a cash refund.
  const session = db
    .prepare(
      "INSERT INTO cash_sessions (opened_by, opened_by_name, opened_at, opening_float_cents, status) VALUES (?, 'Owner', ?, 5000, 'open')",
    )
    .run(owner.userId, stamp(120));
  const sessionId = Number(session.lastInsertRowid);
  const { businessDateForInstant } = require('../shared/business-date');
  const today = businessDateForInstant({
    instant: new Date(),
    timezone: 'Asia/Kolkata', // test setup pins the store timezone
    startTime: '00:00',
  });
  for (const [type, cents, minutes] of [
    ['pay_in', 1000, 90],
    ['pay_out', 300, 80],
    ['safe_drop', 500, 70],
  ] as const) {
    db.prepare(
      'INSERT INTO cash_drawer_movements (business_date, movement_type, amount_cents, reason, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(today, type, cents, 'test', owner.userId, stamp(minutes));
  }
  db.prepare(
    `INSERT INTO bills (id, bill_number, order_id, subtotal, total, paid_amount, balance, payment_status, payment_details, paid_at, created_at, updated_at)
     VALUES (1, 'B-1', 701, 20, 20, 20, 0, 'paid', ?, ?, ?, ?)`,
  ).run(
    JSON.stringify([
      { method: 'cash', amount: 12.5, cash_session_id: sessionId, timestamp: stamp(60) },
      { method: 'card', amount: 7.5, cash_session_id: sessionId, timestamp: stamp(60) },
    ]),
    stamp(60),
    stamp(60),
    stamp(60),
  );
  db.prepare(
    "INSERT INTO refunds (bill_id, amount_cents, method, reason, cash_session_id, approved_by, created_by, created_at) VALUES (1, 200, 'cash', 'Cold', ?, ?, 'srv-b', ?)",
  ).run(sessionId, owner.userId, stamp(40));

  const executor = require('../main/services/ai/tools/executor');
  const registry = require('../main/services/ai/tools/registry');
  const aiTools = require('../main/services/ai-tools');
  const run = (userId: string, tool: string, args: Record<string, unknown> = {}) =>
    executor.executeTool({ userId, modelId: 'm', runId: `r-${Math.random()}` }, tool, args);

  const NEW = [
    'shifts.cash_status',
    'reports.anomalies',
    'ops.drive_through_speed',
    'partners.costs',
  ];
  for (const id of NEW) {
    const tool = registry.findAiTool(id);
    assertOrThrow(tool && tool.tier === 0 && tool.chatOnly, `${id} is a chat-only read tool`);
    assertOrThrow(
      !aiTools
        .getPermittedReadOnlyAiTools(owner.userId)
        .some((t: any) => t.name === id.replace('.', '_')),
      `${id} is not offered to local MCP`,
    );
  }

  // Cash status equals the X report for the same shift, and the parts add up.
  const express = require('express');
  const request = require('supertest');
  const { reportRoutes } = require('../main/routes/reports');
  const app = express();
  app.use(express.json());
  app.use((req: any, _res: unknown, next: () => void) => {
    req.user = { userId: owner.userId, role: 'owner' };
    next();
  });
  app.use('/api/reports', reportRoutes);
  const xr = await request(app).get(`/api/reports/x-report?session_id=${sessionId}`);
  assertEqualOrThrow(xr.status, 200, 'x report answers');
  const cash = await run(owner.userId, 'shifts.cash_status');
  assertOrThrow(cash.ok, `cash status runs (${JSON.stringify(cash)})`);
  const shift = cash.data.shifts[0];
  assertEqualOrThrow(cash.data.openShiftCount, 1, 'one open shift');
  assertEqualOrThrow(
    Math.round(shift.expectedCash * 100),
    xr.body.xReport.session.expected_cash_cents,
    'expected cash matches the X report',
  );
  assertEqualOrThrow(shift.breakdown.openingFloat, 50, 'float');
  assertEqualOrThrow(shift.breakdown.payIn, 10, 'pay-in');
  assertEqualOrThrow(shift.breakdown.payOut, -3, 'pay-out');
  assertEqualOrThrow(shift.breakdown.safeDrop, -5, 'safe drop');
  assertEqualOrThrow(shift.breakdown.cashSales, 12.5, 'cash sales');
  assertEqualOrThrow(shift.breakdown.cashRefunds, -2, 'cash refunds');
  assertEqualOrThrow(shift.breakdown.otherAdjustments, 0, 'the parts explain the total');
  assertEqualOrThrow(shift.expectedCash, 62.5, 'expected cash is the sum of the parts');
  assertOrThrow(
    typeof cash.data.howToRead === 'string',
    'the explanation survives the privacy scrub',
  );
  assertOrThrow(!JSON.stringify(cash.data).includes('Owner'), 'no staff names in cash status');
  const other = await run('cashier-i', 'shifts.cash_status');
  assertOrThrow(
    !other.ok || other.data.openShiftCount === 0,
    "another person's shift is not shown to a cashier",
  );

  // Anomalies: counts per person and a flag from the fixed rule.
  const audit = (actor: string, action: string, orderId = 701) =>
    db
      .prepare(
        'INSERT INTO order_audit_log (order_id, actor_user_id, action, created_at) VALUES (?, ?, ?, ?)',
      )
      .run(orderId, actor, action, stamp(30));
  for (let i = 0; i < 5; i += 1) audit('srv-a', 'item_voided');
  audit('srv-b', 'item_voided');
  audit('srv-b', 'order_discount_applied', 702);
  const anomalies = await run(owner.userId, 'reports.anomalies');
  assertOrThrow(anomalies.ok, `anomalies run (${JSON.stringify(anomalies)})`);
  const voids = anomalies.data.categories.find((c: any) => c.category === 'voidedItems');
  assertEqualOrThrow(voids.total, 6, 'void count');
  assertOrThrow(
    anomalies.data.flags.some(
      (f: any) =>
        f.category === 'voidedItems' && f.kind === 'staff' && f.staffName === 'Name srv-a',
    ),
    'the heavy voider is flagged',
  );
  assertOrThrow(
    !anomalies.data.flags.some(
      (f: any) =>
        f.kind === 'staff' && f.staffName === 'Name srv-b' && f.category === 'voidedItems',
    ),
    'the light voider is not',
  );
  const refunds = anomalies.data.categories.find((c: any) => c.category === 'refunds');
  assertEqualOrThrow(refunds.total, 1, 'refund count');
  assertEqualOrThrow(refunds.amount, 2, 'refund amount');
  assertOrThrow(!JSON.stringify(anomalies.data).includes('Cold'), 'no refund reasons');
  const noAudit = await run('srv-a', 'reports.anomalies');
  assertOrThrow(!noAudit.ok && noAudit.error.code === 'permission_denied', 'needs audit.view');

  // Drive-through speed from the same stats function as the route.
  db.prepare(
    "INSERT INTO order_drive_through (order_id, lane, arrived_at, handed_off_at, created_at) VALUES (702, 'A', ?, ?, ?)",
  ).run(stamp(49), stamp(48), stamp(50));
  const speed = await run(owner.userId, 'ops.drive_through_speed');
  assertOrThrow(speed.ok, `speed runs (${JSON.stringify(speed)})`);
  const lane = speed.data.lanes.find((l: any) => l.lane === 'A');
  assertOrThrow(lane && lane.orders === 1 && lane.handedOff === 1, 'lane counts');
  assertOrThrow(Math.abs(lane.averageSecondsToHandoff - 120) <= 2, 'two minutes to hand-off');
  const speedDenied = await run('srv-b', 'ops.drive_through_speed');
  assertOrThrow(
    speedDenied.ok || speedDenied.error.code === 'execution_error',
    'handled for a server',
  );

  // Delivery-partner costs come from the recorded partner money, nothing else.
  db.prepare(
    `INSERT INTO channel_orders (id, gateway_order_id, source, order_type, display_number, payload_json, status, order_id, received_at, expires_at)
     VALUES ('co-1', 'g-1', 'partner:acme', 'delivery', 'P1', '{}', 'accepted', 703, ?, ?)`,
  ).run(stamp(50), stamp(0));
  db.prepare(
    "INSERT INTO partner_order_money (channel_order_id, commission_minor, delivery_cost_minor, rider_cash_returned_minor, payout_expected_minor, source, updated_at) VALUES ('co-1', 1500, 2000, 0, NULL, 'owner', ?)",
  ).run(now());
  const { getCurrencyMinorUnitFactor } = require('../main/countries');
  const { getTenantCurrency } = require('../main/services/refund');
  const factor = getCurrencyMinorUnitFactor(getTenantCurrency());
  const partners = await run(owner.userId, 'partners.costs');
  assertOrThrow(partners.ok, `partner costs run (${JSON.stringify(partners)})`);
  const row = partners.data.channels.find((c: any) => c.channel === 'partner:acme');
  assertEqualOrThrow(row.commission, 1500 / factor, 'commission');
  assertEqualOrThrow(row.deliveryCost, 2000 / factor, 'delivery cost');
  assertEqualOrThrow(row.orders, 1, 'order count');
  const noReports = await run('srv-b', 'partners.costs');
  assertOrThrow(
    !noReports.ok && noReports.error.code === 'permission_denied',
    'needs reports.view',
  );
  const leaked = JSON.stringify([cash.data, anomalies.data, speed.data, partners.data]);
  assertOrThrow(!/@|\+\d{6,}|customer_phone/.test(leaked), 'no contact data in any result');
  console.log('ai context reads tests passed');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
