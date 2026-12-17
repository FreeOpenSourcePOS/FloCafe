/** Run: node tests/run-electron-node-test.cjs tests/ai-daily-summary.test.ts */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-ai-daily-summary-'));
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
  seedCategory,
  seedProduct,
  seedCustomer,
} = require('./helpers/test-setup');

async function main(): Promise<void> {
  initTestDb();
  const { getDatabase, getSettingValue, now, upsertSettings } = require('../main/db');
  const db = getDatabase();
  const owner = seedOwnerUser(db);
  upsertSettings({
    timezone: 'UTC',
    country: 'US',
    currency: 'USD',
    business_day_start_time: '00:00',
  });
  seedCategory(db, 'cat-s', 'Drinks');
  seedProduct(db, 'p-latte', 'cat-s', 'Latte', 4.5);
  seedCustomer(db, 'c-s', 'Dana Diner', '9876501234');
  const stamp = now();
  for (const [id, number] of [
    [1, 'ORD-S1'],
    [2, 'ORD-S2'],
  ] as const) {
    db.prepare(
      `INSERT INTO orders (id, order_number, customer_id, user_id, type, status, subtotal, total, created_at, updated_at)
       VALUES (?, ?, 'c-s', ?, 'takeaway', 'completed', 9, 9, ?, ?)`,
    ).run(id, number, owner.userId, stamp, stamp);
    db.prepare(
      `INSERT INTO order_items (order_id, product_id, product_name, unit_price, quantity, subtotal, total, status, created_at, updated_at)
       VALUES (?, 'p-latte', 'Latte', 4.5, 2, 9, 9, 'served', ?, ?)`,
    ).run(id, stamp, stamp);
    db.prepare(
      `INSERT INTO bills (id, bill_number, order_id, customer_id, subtotal, total, paid_amount, balance,
         payment_status, payment_details, paid_at, created_at, updated_at)
       VALUES (?, ?, ?, 'c-s', 9, 9, 9, 0, 'paid', ?, ?, ?, ?)`,
    ).run(
      id,
      `B-S${id}`,
      id,
      JSON.stringify([
        { method: 'card', amount: 9, timestamp: stamp, transaction_id: 'TXN-SECRET-1' },
      ]),
      stamp,
      stamp,
      stamp,
    );
  }

  const registry = require('../main/services/ai/tools/registry');
  const executor = require('../main/services/ai/tools/executor');
  const aiTools = require('../main/services/ai-tools');
  const summary = require('../main/services/ai/daily-summary');

  // The tool is chat only, tier 0, permissioned like the reports screen.
  const tool = registry.findAiTool('reports.daily_summary');
  assertOrThrow(tool && tool.tier === 0 && tool.chatOnly, 'daily summary is a chat-only read tool');
  assertOrThrow(tool.permissions.includes('reports.view'), 'needs reports.view');
  assertOrThrow(
    !aiTools
      .getPermittedReadOnlyAiTools(owner.userId)
      .some((t: any) => t.name === 'reports_daily_summary'),
    'not offered to local MCP',
  );

  const run = (userId: string, args: Record<string, unknown> = {}) =>
    executor.executeTool(
      { userId, modelId: 'm', runId: `r-${Math.random()}` },
      'reports.daily_summary',
      args,
    );
  const out = await run(owner.userId);
  assertOrThrow(out.ok, `runs (${JSON.stringify(out)})`);
  assertEqualOrThrow(out.data.orderCount, 2, 'order count comes from the store');
  assertEqualOrThrow(out.data.paidBillCount, 2, 'paid bill count');
  assertEqualOrThrow(out.data.netCollected, 18, 'net collected is summed in code');
  assertEqualOrThrow(out.data.averagePaidTicket, 9, 'average ticket is computed in code');
  assertEqualOrThrow(out.data.topItems[0].name, 'Latte', 'top item');
  const text = JSON.stringify(out);
  for (const leak of ['TXN-SECRET-1', '9876501234', 'Dana', owner.userId]) {
    assertOrThrow(!text.includes(leak), `result never carries ${leak}`);
  }
  assertEqualOrThrow((await run(owner.userId, { date: 'nope' })).ok, false, 'bad date is refused');
  assertEqualOrThrow((await run(owner.userId, { extra: 1 })).ok, false, 'unknown field is refused');

  // A role without reports.view cannot read it.
  db.prepare(
    "INSERT INTO users (id, name, email, password, role, is_active, created_at, updated_at) VALUES ('srv-s', 'srv', 'srv@x.local', 'x', 'server', 1, datetime('now'), datetime('now'))",
  ).run();
  db.prepare(
    "INSERT INTO user_permission_overrides (user_id, permission_id, effect, updated_by, updated_at) VALUES ('srv-s', 'ai.use', 'allow', ?, datetime('now'))",
  ).run(owner.userId);
  assertEqualOrThrow((await run('srv-s')).ok, false, 'needs the reports permission');

  // Opt-in defaults: everything off, tick does nothing.
  const defaults = summary.getDailySummaryConfig();
  assertEqualOrThrow(defaults.enabled, false, 'schedule is off by default');
  assertEqualOrThrow(defaults.deliver, false, 'delivery is off by default');
  assertEqualOrThrow(await summary.runDailySummaryTick(), 'disabled', 'disabled tick is a no-op');
  assertEqualOrThrow(getSettingValue('ai_daily_summary_state'), null, 'nothing was stored');

  // Validation.
  const refuses = (input: unknown) => {
    try {
      summary.saveDailySummaryConfig(input);
      return false;
    } catch {
      return true;
    }
  };
  assertOrThrow(refuses({ deliver: true }), 'delivery needs a recipient');
  assertOrThrow(refuses({ time: '25:00' }), 'bad time refused');
  assertOrThrow(refuses({ surprise: true }), 'unknown field refused');
  assertOrThrow(refuses({ enabled: 'yes' }), 'non-boolean refused');
  assertOrThrow(refuses({ recipientPhone: 'abc' }), 'bad phone refused');

  // Schedule on, delivery off: generates without sending anything.
  summary.saveDailySummaryConfig({ enabled: true, time: '00:00' });
  let sends = 0;
  const send = async () => {
    sends += 1;
    return { ok: true };
  };
  assertEqualOrThrow(
    await summary.runDailySummaryTick(new Date(), { send }),
    'generated',
    'generated',
  );
  assertEqualOrThrow(sends, 0, 'no delivery without its own opt-in');
  const state = summary.getDailySummaryState();
  assertOrThrow(state.body && state.body.includes('18') && state.generatedFor, 'summary stored');
  assertEqualOrThrow(
    await summary.runDailySummaryTick(new Date(), { send }),
    'idle',
    'once per day',
  );

  // Not due before the configured time.
  upsertSettings({ ai_daily_summary_state: '' });
  summary.saveDailySummaryConfig({ time: '23:59' });
  const early = new Date();
  early.setUTCHours(1, 0, 0, 0);
  assertEqualOrThrow(await summary.runDailySummaryTick(early, { send }), 'idle', 'not due early');
  assertEqualOrThrow(summary.getDailySummaryState().body, null, 'nothing generated early');

  // Delivery: quiet hours and offline hold it back, then it sends once.
  summary.saveDailySummaryConfig({ time: '00:00', deliver: true, recipientPhone: '+14155550123' });
  assertEqualOrThrow(
    await summary.runDailySummaryTick(new Date(), { send, isQuiet: () => true }),
    'quiet_hours',
    'quiet hours hold delivery',
  );
  assertEqualOrThrow(sends, 0, 'nothing sent in quiet hours');
  assertEqualOrThrow(
    await summary.runDailySummaryTick(new Date(), {
      send: async () => ({ ok: false, reason: 'send_failed' }),
      isQuiet: () => false,
    }),
    'send_failed',
    'a failure is reported quietly',
  );
  assertEqualOrThrow(summary.getDailySummaryState().attempts, 1, 'failure counted');
  assertEqualOrThrow(
    await summary.runDailySummaryTick(new Date(), { send, isQuiet: () => false }),
    'delivered',
    'delivered when allowed',
  );
  assertEqualOrThrow(sends, 1, 'sent once');
  assertEqualOrThrow(
    await summary.runDailySummaryTick(new Date(), { send, isQuiet: () => false }),
    'idle',
    'not sent twice',
  );
  assertEqualOrThrow(sends, 1, 'the daily cap holds');

  // A throwing sender never escapes the tick.
  upsertSettings({ ai_daily_summary_state: '' });
  const failed = await summary.runDailySummaryTick(new Date(), {
    send: async () => {
      throw new Error('boom');
    },
    isQuiet: () => false,
  });
  assertEqualOrThrow(failed, 'error', 'errors are swallowed');

  // Overlapping ticks never send twice, and the attempt is stored before the send starts.
  upsertSettings({ ai_daily_summary_state: '' });
  let slowSends = 0;
  let seenBeforeSend: unknown = null;
  let release: () => void = () => {};
  const slow = async () => {
    slowSends += 1;
    seenBeforeSend = summary.getDailySummaryState().sendingAt;
    await new Promise<void>((resolve) => (release = resolve));
    return { ok: true };
  };
  const slowTick = summary.runDailySummaryTick(new Date(), { send: slow, isQuiet: () => false });
  await new Promise((resolve) => setTimeout(resolve, 50));
  assertEqualOrThrow(
    await summary.runDailySummaryTick(new Date(), { send: slow, isQuiet: () => false }),
    'busy',
    'an overlapping tick is skipped',
  );
  release();
  assertEqualOrThrow(await slowTick, 'delivered', 'the slow send finishes');
  assertEqualOrThrow(slowSends, 1, 'one send for overlapping ticks');
  assertOrThrow(seenBeforeSend, 'the attempt is recorded before the send');
  assertEqualOrThrow(summary.getDailySummaryState().sendingAt, null, 'marker cleared on success');

  // A crash after the send leaves the marker: the next tick does not resend.
  upsertSettings({ ai_daily_summary_state: '' });
  await summary.runDailySummaryTick(new Date(), {
    send: async () => ({ ok: false, reason: 'not_connected' }),
    isQuiet: () => false,
  });
  const crashed = summary.getDailySummaryState();
  upsertSettings({
    ai_daily_summary_state: JSON.stringify({ ...crashed, sendingAt: new Date().toISOString() }),
  });
  let afterCrash = 0;
  assertEqualOrThrow(
    await summary.runDailySummaryTick(new Date(), {
      send: async () => {
        afterCrash += 1;
        return { ok: true };
      },
      isQuiet: () => false,
    }),
    'gave_up',
    'an unresolved send is not repeated',
  );
  assertEqualOrThrow(afterCrash, 0, 'no resend after a crash');

  console.log('ai-daily-summary tests passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
