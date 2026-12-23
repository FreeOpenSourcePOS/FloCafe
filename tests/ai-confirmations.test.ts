/** Run: node tests/run-electron-node-test.cjs tests/ai-confirmations.test.ts */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-ai-confirm-'));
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
  seedTable,
} = require('./helpers/test-setup');

async function rejection(promise: Promise<unknown>): Promise<{ status: number; code?: string }> {
  try {
    await promise;
  } catch (err: any) {
    return { status: err.statusCode ?? 500, code: err.code };
  }
  throw new Error('Expected the call to be refused');
}

async function main(): Promise<void> {
  initTestDb();
  const { getDatabase, clearAiPrivateDataForBackup } = require('../main/db');
  const db = getDatabase();
  const owner = seedOwnerUser(db);
  const addUser = (id: string, role: string, allow: string[] = [], deny: string[] = []) => {
    db.prepare(
      "INSERT INTO users (id, name, email, password, role, is_active, created_at, updated_at) VALUES (?, ?, ?, 'x', ?, 1, datetime('now'), datetime('now'))",
    ).run(id, id, `${id}@x.local`, role);
    for (const [effect, ids] of [
      ['allow', allow],
      ['deny', deny],
    ] as const) {
      for (const permission of ids) {
        db.prepare(
          "INSERT INTO user_permission_overrides (user_id, permission_id, effect, updated_by, updated_at) VALUES (?, ?, ?, ?, datetime('now'))",
        ).run(id, permission, effect, owner.userId);
      }
    }
  };
  addUser('mgr-c', 'manager');
  addUser('mgr-other', 'manager');
  addUser('cashier-c', 'cashier', ['ai.use']);
  addUser('server-c', 'server', ['ai.use']);
  addUser('chef-c', 'chef', ['ai.use']);

  seedCategory(db, 'cat-a', 'Drinks');
  seedProduct(db, 'prod-a', 'cat-a', 'Latte', 4.5, { track_inventory: true, stock_quantity: 20 });
  seedProduct(db, 'prod-b', 'cat-a', 'Mocha', 5);
  seedTable(db, 'tbl-1', 1);
  seedCustomer(db, 'cust-1', 'Priya Customer', '+919000000001');
  db.prepare('UPDATE customers SET email = ?, address = ? WHERE id = ?').run(
    'priya.secret@example.test',
    '9 Hidden Street',
    'cust-1',
  );
  db.prepare(
    "INSERT INTO supplies (id, name, base_unit, stock_quantity, is_active, created_at, updated_at) VALUES ('sup-1', 'Oat milk', 'l', 10, 1, datetime('now'), datetime('now'))",
  ).run();

  const registry = require('../main/services/ai/tools/registry');
  const executor = require('../main/services/ai/tools/executor');
  const settings = require('../main/services/ai/tools/settings');
  const aiTools = require('../main/services/ai-tools');
  const service = require('../main/services/ai/confirmations/service');
  const store = require('../main/services/ai/confirmations/store');
  const extra = require('../main/db-extra-migrations');
  const { eraseCustomerFromConfirmations } = require('../main/services/ai/confirmations/erase');
  const { AI_CONFIRMED_TOOL_IDS, AI_CONFIRMATION_TTL_MS } = require('../shared/ai-confirmations');
  const { hasPermission } = require('../main/services/authorization');

  const T2 = [
    'inventory.adjust',
    'orders.create',
    'orders.set_status',
    'receipts.print',
    'invoices.export',
  ];
  let runCounter = 0;
  const convFor = new Set<string>();
  const ensureConversation = (userId: string) => {
    const id = `conv-${userId}`;
    if (!convFor.has(id)) {
      db.prepare(
        "INSERT INTO ai_conversations (id,user_id,title,created_at,updated_at) VALUES (?,?,'t',datetime('now'),datetime('now'))",
      ).run(id, userId);
      convFor.add(id);
    }
    return id;
  };
  /** Prepares a confirmation the way a chat turn does and binds it to the stored reply. */
  const prepare = async (userId: string, tool: string, args: unknown, bind = true) => {
    const runId = `run-${(runCounter += 1)}`;
    // These scenarios prepare many cards in a second; per-minute limits have their own test.
    db.prepare('DELETE FROM ai_tool_calls WHERE user_id = ?').run(userId);
    const result = await executor.executeTool({ userId, modelId: 'm', runId }, tool, args);
    if (bind && result.ok) {
      store.bindRunToConversation(runId, ensureConversation(userId), `msg-${runCounter}`);
    }
    return { result, runId, id: result.ok ? (result.confirmationId as string) : '' };
  };
  const rowOf = (id: string) => db.prepare('SELECT * FROM ai_confirmations WHERE id = ?').get(id);
  const stock = (id: string) =>
    Number(db.prepare('SELECT stock_quantity FROM products WHERE id = ?').get(id).stock_quantity);
  const movements = () =>
    Number(
      db
        .prepare("SELECT COUNT(*) AS n FROM inventory_movements WHERE movement_type = 'adjustment'")
        .get().n,
    );
  const orders = () => Number(db.prepare('SELECT COUNT(*) AS n FROM orders').get().n);

  // Registry, tiers and MCP.
  for (const id of T2) {
    const tool = registry.findAiTool(id);
    assertOrThrow(
      tool && tool.tier === 2 && tool.chatOnly && tool.switchable,
      `${id} is a chat-only tier 2 tool`,
    );
    assertOrThrow(AI_CONFIRMED_TOOL_IDS.includes(id), `${id} is a confirmed tool id`);
    const mcp = aiTools.getPermittedReadOnlyAiTools(owner.userId).map((t: any) => t.name);
    assertOrThrow(!mcp.includes(id.replace('.', '_')), `${id} is not offered to local MCP`);
    const refused = aiTools.executeReadOnlyAiTool(
      { userId: owner.userId, modelId: 'm', runId: 'r' },
      id,
      {},
    );
    assertOrThrow(!refused.ok, `${id} cannot run through the MCP path`);
    const sync = executor.executeToolSync({ userId: owner.userId, modelId: 'm', runId: 'r' }, id, {
      order_id: 1,
    });
    assertOrThrow(!sync.ok && sync.error.code === 'unknown_tool', `${id} cannot run synchronously`);
    assertOrThrow(
      aiTools
        .getPermittedAiToolDefinitions(owner.userId)
        .some((t: any) => t.function.name === id.replace('.', '_')),
      `${id} is offered to the chat loop`,
    );
  }
  assertOrThrow(
    settings.listSwitchableAiTools().filter((t: any) => t.tier === 2).length === 10,
    'owner switches list all ten tier 2 tools',
  );

  // Lifecycle: prepare does nothing, confirm runs the real route once.
  const adjust = {
    item_type: 'product',
    item_id: 'prod-a',
    mode: 'increase',
    quantity: 5,
    reason: 'Delivery',
  };
  const first = await prepare('mgr-c', 'inventory.adjust', adjust);
  assertOrThrow(first.result.ok, `prepare works (${JSON.stringify(first.result)})`);
  assertOrThrow(
    !JSON.stringify(first.result.data).includes('Latte'),
    'the model only learns a confirmation is pending',
  );
  assertEqualOrThrow(stock('prod-a'), 20, 'prepare does not change stock');
  const pendingRow = rowOf(first.id);
  assertOrThrow(
    pendingRow.status === 'pending' && pendingRow.user_id === 'mgr-c',
    'bound to the actor',
  );
  const preview = JSON.parse(pendingRow.preview_json);
  assertOrThrow(
    preview.before === 20 && preview.after === 25 && preview.itemName === 'Latte',
    'server preview from real data',
  );
  assertOrThrow(
    Math.abs(
      new Date(`${pendingRow.expires_at}Z`).getTime() -
        new Date(`${pendingRow.created_at}Z`).getTime() -
        AI_CONFIRMATION_TTL_MS,
    ) < 2000,
    'expiry is the short ttl',
  );
  const listed = service.listConfirmations('mgr-c', {
    conversationId: 'conv-mgr-c',
    pendingOnly: true,
  });
  assertOrThrow(
    listed.length === 1 && listed[0].id === first.id && listed[0].available,
    'pending list restores the card',
  );
  assertEqualOrThrow(
    service.listConfirmations('mgr-other', {}).length,
    0,
    'another user sees none',
  );

  const before = movements();
  const view = await service.confirmConfirmation('mgr-c', first.id);
  assertOrThrow(
    view.status === 'executed' && view.result.stockAfter === 25,
    `executed (${JSON.stringify(view)})`,
  );
  assertEqualOrThrow(stock('prod-a'), 25, 'stock moved once');
  assertEqualOrThrow(movements(), before + 1, 'one ledger movement');
  const auditRow = db
    .prepare(
      "SELECT source, actor_id FROM audit_log WHERE action = 'product.stock_adjusted' ORDER BY id DESC LIMIT 1",
    )
    .get();
  assertOrThrow(
    auditRow.source === 'ai' && auditRow.actor_id === 'mgr-c',
    `audit source ai (${JSON.stringify(auditRow)})`,
  );
  const call = db
    .prepare(
      "SELECT * FROM ai_tool_calls WHERE confirmation_id = ? AND status = 'ok' ORDER BY rowid DESC",
    )
    .get(first.id);
  assertOrThrow(
    call && call.tool_id === 'inventory.adjust',
    'ai_tool_calls records the confirmation id',
  );
  const again = await rejection(service.confirmConfirmation('mgr-c', first.id));
  assertOrThrow(again.status === 409 && again.code === 'executed', 'single use');
  assertEqualOrThrow(stock('prod-a'), 25, 'repeat confirm does not move stock');
  assertEqualOrThrow(movements(), before + 1, 'no duplicate movement');

  // Concurrent confirms execute once.
  const racing = await prepare('mgr-c', 'inventory.adjust', { ...adjust, quantity: 1 });
  const settled = await Promise.allSettled([
    service.confirmConfirmation('mgr-c', racing.id),
    service.confirmConfirmation('mgr-c', racing.id),
  ]);
  assertEqualOrThrow(
    settled.filter((s) => s.status === 'fulfilled').length,
    1,
    'exactly one confirm wins',
  );
  assertEqualOrThrow(stock('prod-a'), 26, 'concurrent confirms moved stock once');

  // Expiry.
  const expiring = await prepare('mgr-c', 'inventory.adjust', adjust);
  db.prepare("UPDATE ai_confirmations SET expires_at = '2000-01-01 00:00:00' WHERE id = ?").run(
    expiring.id,
  );
  assertEqualOrThrow(
    (await rejection(service.confirmConfirmation('mgr-c', expiring.id))).code,
    'expired',
    'expired',
  );
  assertEqualOrThrow(stock('prod-a'), 26, 'expired confirmation did nothing');

  // Argument hash.
  const tampered = await prepare('mgr-c', 'inventory.adjust', adjust);
  db.prepare('UPDATE ai_confirmations SET args_json = ? WHERE id = ?').run(
    JSON.stringify({ ...adjust, quantity: 500 }),
    tampered.id,
  );
  assertEqualOrThrow(
    (await rejection(service.confirmConfirmation('mgr-c', tampered.id))).code,
    'invalid',
    'argument hash mismatch',
  );
  assertEqualOrThrow(stock('prod-a'), 26, 'tampered arguments never ran');

  // Wrong user.
  const mine = await prepare('mgr-c', 'inventory.adjust', adjust);
  assertEqualOrThrow(
    (await rejection(service.confirmConfirmation('mgr-other', mine.id))).status,
    404,
    'wrong user confirm',
  );
  assertEqualOrThrow(
    (
      await rejection(
        Promise.resolve().then(() => service.cancelConfirmation('mgr-other', mine.id)),
      )
    ).status,
    404,
    'wrong user cancel',
  );
  assertEqualOrThrow(rowOf(mine.id).status, 'pending', 'still pending');

  // Permission removed after prepare.
  db.prepare(
    "INSERT INTO user_permission_overrides (user_id, permission_id, effect, updated_by, updated_at) VALUES ('mgr-c', 'inventory.manage', 'deny', ?, datetime('now'))",
  ).run(owner.userId);
  assertEqualOrThrow(
    (await rejection(service.confirmConfirmation('mgr-c', mine.id))).status,
    403,
    'permission removed',
  );
  assertEqualOrThrow(stock('prod-a'), 26, 'no stock change without permission');
  assertOrThrow(
    !service.listConfirmations('mgr-c', { pendingOnly: true }).find((v: any) => v.id === mine.id)
      .available,
    'card shows unavailable',
  );
  db.prepare("DELETE FROM user_permission_overrides WHERE user_id = 'mgr-c'").run();

  // Tool disabled after prepare.
  settings.saveAiToolSettings({ disabledReadTools: ['inventory.adjust'] });
  assertEqualOrThrow(
    (await rejection(service.confirmConfirmation('mgr-c', mine.id))).code,
    'disabled',
    'tool turned off',
  );
  assertEqualOrThrow(stock('prod-a'), 26, 'disabled tool did nothing');
  const offResult = await executor.executeTool(
    { userId: 'mgr-c', modelId: 'm', runId: 'x' },
    'inventory.adjust',
    adjust,
  );
  assertOrThrow(
    !offResult.ok && offResult.error.code === 'disabled',
    'disabled tool cannot be prepared',
  );
  settings.saveAiToolSettings({ disabledReadTools: [] });
  const toCancel = await prepare('mgr-c', 'inventory.adjust', adjust);
  assertOrThrow(
    store.cancelPendingForTools(['inventory.adjust']) >= 1,
    'owner switch cancels pending ones',
  );
  assertEqualOrThrow(rowOf(toCancel.id).status, 'cancelled', 'pending confirmation cancelled');

  // Stale data.
  const stale = await prepare('mgr-c', 'inventory.adjust', adjust);
  db.prepare('UPDATE products SET stock_quantity = 3 WHERE id = ?').run('prod-a');
  assertEqualOrThrow(
    (await rejection(service.confirmConfirmation('mgr-c', stale.id))).code,
    'stale',
    'stale data',
  );
  assertEqualOrThrow(stock('prod-a'), 3, 'stale confirmation did nothing');
  db.prepare('UPDATE products SET stock_quantity = 26 WHERE id = ?').run('prod-a');

  // Cancel, retry supersede, run de-duplication.
  const cancelled = await prepare('mgr-c', 'inventory.adjust', adjust);
  assertEqualOrThrow(
    service.cancelConfirmation('mgr-c', cancelled.id).status,
    'cancelled',
    'cancel',
  );
  assertEqualOrThrow(
    (await rejection(service.confirmConfirmation('mgr-c', cancelled.id))).code,
    'cancelled',
    'cancelled cannot run',
  );
  const dup1 = await executor.executeTool(
    { userId: 'mgr-c', modelId: 'm', runId: 'dup' },
    'inventory.adjust',
    adjust,
  );
  const dup2 = await executor.executeTool(
    { userId: 'mgr-c', modelId: 'm', runId: 'dup' },
    'inventory.adjust',
    adjust,
  );
  assertEqualOrThrow(
    dup1.confirmationId,
    dup2.confirmationId,
    'same call in one turn reuses its confirmation',
  );
  const oldReply = await prepare('mgr-c', 'inventory.adjust', adjust);
  const msg = rowOf(oldReply.id).message_id;
  const retryRun = await executor.executeTool(
    { userId: 'mgr-c', modelId: 'm', runId: 'retry' },
    'inventory.adjust',
    adjust,
  );
  store.bindRunToConversation('retry', 'conv-mgr-c', 'msg-new', msg);
  assertEqualOrThrow(
    rowOf(oldReply.id).status,
    'cancelled',
    "retry ends the replaced reply's pending card",
  );
  assertEqualOrThrow(rowOf(retryRun.confirmationId).status, 'pending', 'retry needs its own click');
  assertEqualOrThrow(stock('prod-a'), 26, 'retry never ran an action');
  const note = service.confirmationHistoryNote('mgr-c', 'conv-mgr-c');
  assertOrThrow(
    note && /inventory\.adjust confirmed and done/.test(note) && !/Latte|prod-a/.test(note),
    'history note has outcomes only',
  );

  // Supply path and below-zero refusal.
  const supply = await prepare('mgr-c', 'inventory.adjust', {
    item_type: 'supply',
    item_id: 'sup-1',
    mode: 'decrease',
    quantity: 2,
    reason: 'Spill',
  });
  assertOrThrow(supply.result.ok, 'supply adjustment prepares');
  assertEqualOrThrow(
    (await service.confirmConfirmation('mgr-c', supply.id)).status,
    'executed',
    'supply adjusted',
  );
  assertEqualOrThrow(
    Number(
      db.prepare("SELECT stock_quantity FROM supplies WHERE id = 'sup-1'").get().stock_quantity,
    ),
    8,
    'supply stock',
  );
  const below = await prepare('mgr-c', 'inventory.adjust', {
    ...adjust,
    mode: 'decrease',
    quantity: 999,
  });
  assertOrThrow(!below.result.ok, 'cannot prepare a change below zero');
  assertOrThrow(
    !(await prepare('mgr-c', 'inventory.adjust', { ...adjust, price: 1 })).result.ok,
    'unknown fields rejected',
  );

  // Orders: server-priced, never model-priced, once only.
  const orderArgs = {
    type: 'dine_in',
    table_id: 'tbl-1',
    customer_id: 'cust-1',
    items: [
      { product_id: 'prod-a', quantity: 2 },
      { product_id: 'prod-b', quantity: 1 },
    ],
  };
  const priced = await prepare('mgr-c', 'orders.create', {
    ...orderArgs,
    items: [{ product_id: 'prod-a', quantity: 1, price: 0.01 }],
  });
  assertOrThrow(
    !priced.result.ok && priced.result.error.code === 'invalid_arguments',
    'the model cannot supply prices',
  );
  const ordersBefore = orders();
  const created = await prepare('mgr-c', 'orders.create', orderArgs);
  assertOrThrow(created.result.ok, `order prepared (${JSON.stringify(created.result)})`);
  assertEqualOrThrow(orders(), ordersBefore, 'preparing an order creates none');
  const orderPreview = JSON.parse(rowOf(created.id).preview_json);
  assertEqualOrThrow(orderPreview.total, 14, 'server quote: 2 x 4.5 + 5');
  assertEqualOrThrow(orderPreview.customerName, 'Priya Customer', 'customer shown to the person');
  const orderView = await service.confirmConfirmation('mgr-c', created.id);
  assertOrThrow(orderView.status === 'executed', `order created (${JSON.stringify(orderView)})`);
  assertOrThrow(
    orderView.result.matchedQuote === true && orderView.result.total === 14,
    'real total equals the quote',
  );
  assertEqualOrThrow(orders(), ordersBefore + 1, 'one order');
  await rejection(service.confirmConfirmation('mgr-c', created.id));
  assertEqualOrThrow(orders(), ordersBefore + 1, 'repeat confirm creates no second order');
  const orderAudit = db
    .prepare("SELECT source FROM audit_log WHERE action LIKE 'order.%' ORDER BY id DESC LIMIT 1")
    .get();
  assertOrThrow(
    !orderAudit || orderAudit.source === 'ai',
    `order audit source ai (${JSON.stringify(orderAudit)})`,
  );
  const orderId = Number(orderView.result.orderId);

  // Status: only existing transitions; cancel and void are refused.
  for (const status of ['cancelled', 'voided', 'refunded']) {
    const refused = await prepare('mgr-c', 'orders.set_status', { order_id: orderId, status });
    assertOrThrow(
      !refused.result.ok && refused.result.error.code === 'invalid_arguments',
      `${status} is not available`,
    );
  }
  const preparing = await prepare('mgr-c', 'orders.set_status', {
    order_id: orderId,
    status: 'preparing',
  });
  assertEqualOrThrow(
    (await service.confirmConfirmation('mgr-c', preparing.id)).status,
    'executed',
    'status moved',
  );
  assertEqualOrThrow(
    db.prepare('SELECT status FROM orders WHERE id = ?').get(orderId).status,
    'preparing',
    'order status',
  );
  assertOrThrow(
    !(await prepare('mgr-c', 'orders.set_status', { order_id: orderId, status: 'preparing' }))
      .result.ok,
    'same status refused',
  );
  // The route's own rule (payment before completing) is honoured and a failure is recorded, never replayed.
  const completing = await prepare('mgr-c', 'orders.set_status', {
    order_id: orderId,
    status: 'completed',
  });
  const failed = await service.confirmConfirmation('mgr-c', completing.id);
  assertOrThrow(
    failed.status === 'failed' && failed.error?.message,
    `route refusal recorded (${JSON.stringify(failed)})`,
  );
  assertEqualOrThrow(
    db.prepare('SELECT status FROM orders WHERE id = ?').get(orderId).status,
    'preparing',
    'failed action changed nothing',
  );
  assertEqualOrThrow(
    (await rejection(service.confirmConfirmation('mgr-c', completing.id))).code,
    'failed',
    'failed cannot replay',
  );
  assertOrThrow(
    db
      .prepare("SELECT 1 FROM ai_tool_calls WHERE confirmation_id = ? AND status = 'error'")
      .get(completing.id),
    'failure audited',
  );

  // Printing: a missing printer is reported plainly at prepare time.
  const noPrinter = await prepare('mgr-c', 'receipts.print', { order_id: orderId });
  assertOrThrow(
    !noPrinter.result.ok && /printer/i.test(noPrinter.result.error.message),
    'no printer reported plainly',
  );

  // Roles: each tool refuses a user without its permission.
  const needs: Record<string, [string, unknown]> = {
    'inventory.adjust': ['inventory.manage', adjust],
    'orders.create': ['orders.create', orderArgs],
    'orders.set_status': ['orders.status.update', { order_id: orderId, status: 'ready' }],
    'receipts.print': ['printing.execute', { order_id: orderId }],
  };
  for (const [tool, [permission, args]] of Object.entries(needs)) {
    const roleLacks = ['server-c', 'cashier-c', 'chef-c'].find(
      (id) => !hasPermission(id, permission),
    );
    // Roles that hold the permission by default are also checked with it denied for the user.
    const user = roleLacks ?? `no-${permission}`;
    if (!roleLacks) addUser(user, 'manager', ['ai.use'], [permission]);
    const denied = await executor.executeTool(
      { userId: user, modelId: 'm', runId: 'role' },
      tool,
      args,
    );
    assertOrThrow(
      !denied.ok && denied.error.code === 'permission_denied',
      `${tool} refused for ${user}`,
    );
  }

  // Privacy: no contact data in stored confirmations or what the model sees.
  const stored =
    JSON.stringify(db.prepare('SELECT * FROM ai_confirmations').all()) +
    JSON.stringify(db.prepare('SELECT * FROM ai_tool_calls').all());
  for (const secret of ['+919000000001', 'priya.secret', 'Hidden Street']) {
    assertOrThrow(
      !stored.includes(secret),
      `${secret} is not stored in confirmations or tool calls`,
    );
  }

  // Erasure: a removed customer's details leave stored confirmations.
  const forCustomer = await prepare('mgr-c', 'orders.create', {
    ...orderArgs,
    items: [{ product_id: 'prod-b', quantity: 1 }],
  });
  assertOrThrow(
    rowOf(forCustomer.id).preview_json.includes('Priya'),
    'preview holds the name before erasure',
  );
  eraseCustomerFromConfirmations(db, 'cust-1');
  const erased = rowOf(forCustomer.id);
  assertOrThrow(
    !erased.preview_json.includes('Priya') &&
      !erased.args_json.includes('cust-1') &&
      erased.status === 'cancelled',
    'customer erased from confirmations',
  );
  assertOrThrow(
    !JSON.stringify(db.prepare('SELECT * FROM ai_confirmations').all()).includes('Priya'),
    'no stored confirmation names the customer',
  );

  // A slow action still running in this process is not swept to failed, and keeps its outcome.
  const slow = await prepare('mgr-c', 'inventory.adjust', adjust);
  assertOrThrow(store.claimConfirmation(slow.id, 'mgr-c'), 'slow action claimed');
  db.prepare("UPDATE ai_confirmations SET decided_at = '2000-01-01 00:00:00' WHERE id = ?").run(
    slow.id,
  );
  store.sweepConfirmations('mgr-c');
  assertEqualOrThrow(rowOf(slow.id).status, 'executing', 'running action survives the sweep');
  store.finishConfirmation(slow.id, { ok: true, result: { done: true } });
  assertEqualOrThrow(rowOf(slow.id).status, 'executed', 'slow action keeps its real outcome');
  // An abandoned execution (no longer running here) is still swept.
  const lost = await prepare('mgr-c', 'inventory.adjust', adjust);
  store.claimConfirmation(lost.id, 'mgr-c');
  store.finishConfirmation(lost.id, { ok: true, result: {} });
  db.prepare(
    "UPDATE ai_confirmations SET status = 'executing', decided_at = '2000-01-01 00:00:00' WHERE id = ?",
  ).run(lost.id);
  store.sweepConfirmations('mgr-c');
  assertEqualOrThrow(rowOf(lost.id).status, 'failed', 'abandoned execution is swept');

  // Erasing a customer mid-run keeps the running action's outcome but clears personal data.
  const running = await prepare('mgr-c', 'orders.create', {
    ...orderArgs,
    items: [{ product_id: 'prod-b', quantity: 1 }],
  });
  assertOrThrow(store.claimConfirmation(running.id, 'mgr-c'), 'order action claimed');
  eraseCustomerFromConfirmations(db, 'cust-1');
  const mid = rowOf(running.id);
  assertEqualOrThrow(mid.status, 'executing', 'erasure leaves an executing action running');
  assertOrThrow(
    !mid.preview_json.includes('Priya') && !mid.args_json.includes('cust-1') && !mid.customer_id,
    'executing action loses personal data',
  );
  store.finishConfirmation(running.id, { ok: true, result: { order_number: 7 } });
  assertEqualOrThrow(rowOf(running.id).status, 'executed', 'outcome stored after erasure');

  // The chat loop emits confirmation.required and keeps the preview from the model.
  const { runAiChatToolLoop } = require('../main/services/ai-chat-loop');
  const loopRun = 'loop-run';
  let round = 0;
  const seenByModel: string[] = [];
  const provider = {
    async chat(input: any) {
      seenByModel.push(JSON.stringify(input.messages));
      round += 1;
      if (round === 1) {
        return {
          text: '',
          model: 'm',
          usage: { inputTokens: 1, outputTokens: 1, costMicros: 0 },
          toolCalls: [
            { id: 'call-1', name: 'orders_create', arguments: JSON.stringify(orderArgs) },
          ],
        };
      }
      return {
        text: 'Prepared.',
        model: 'm',
        usage: { inputTokens: 1, outputTokens: 1, costMicros: 0 },
      };
    },
    async transcribe() {
      return '';
    },
  };
  const emitted: any[] = [];
  const loop = await runAiChatToolLoop({
    actorId: 'mgr-c',
    provider,
    providerKind: 'openrouter',
    model: 'm',
    prompt: 'Make an order',
    priorMessages: [],
    attachments: [],
    signal: new AbortController().signal,
    requestCap: 0,
    monthlyCap: 0,
    runId: loopRun,
    stagedProposals: [],
    usageState: {
      anyRoundCompleted: false,
      lastModel: 'm',
      totalUsage: { inputTokens: 0, outputTokens: 0, costMicros: 0 },
    },
    checkMonthlyOverage: async () => false,
    reserveNextRoundMonthly: async () => true,
    events: { onConfirmation: (view: any) => emitted.push(view) },
  });
  assertEqualOrThrow(loop.confirmationIds.length, 1, 'the loop collected the confirmation');
  assertOrThrow(
    emitted.length === 1 && emitted[0].preview.total === 14 && emitted[0].status === 'pending',
    'confirmation.required carries the server preview',
  );
  const secondRound = seenByModel[1] ?? '';
  assertOrThrow(
    secondRound.includes('awaiting_confirmation') &&
      !secondRound.includes('Priya') &&
      !secondRound.includes('Latte'),
    'the model only sees that a confirmation is pending',
  );

  // HTTP routes: owner-scoped, permission gated.
  const express = require('express');
  const request = require('supertest');
  const { aiConfirmationRoutes } = require('../main/routes/ai-confirmations');
  let actor = 'mgr-c';
  const app = express();
  app.use(express.json());
  app.use((req: any, _res: unknown, next: () => void) => {
    req.user = { userId: actor };
    next();
  });
  app.use('/api/ai', aiConfirmationRoutes);
  store.bindRunToConversation(loopRun, ensureConversation('mgr-c'), 'msg-loop');
  const httpList = await request(app).get(
    '/api/ai/confirmations?pending=true&conversationId=conv-mgr-c',
  );
  assertOrThrow(
    httpList.status === 200 &&
      httpList.body.confirmations.some((c: any) => c.id === loop.confirmationIds[0]),
    'GET lists pending cards',
  );
  actor = 'mgr-other';
  assertEqualOrThrow(
    (await request(app).post(`/api/ai/confirmations/${loop.confirmationIds[0]}/confirm`)).status,
    404,
    'HTTP confirm is owner scoped',
  );
  actor = 'no-user-without-ai';
  addUser(actor, 'server', [], ['ai.use']);
  assertEqualOrThrow(
    (await request(app).get('/api/ai/confirmations')).status,
    403,
    'ai.use is required',
  );
  actor = 'mgr-c';
  const httpCancel = await request(app).post(
    `/api/ai/confirmations/${loop.confirmationIds[0]}/cancel`,
  );
  assertOrThrow(
    httpCancel.status === 200 && httpCancel.body.confirmation.status === 'cancelled',
    'POST cancel works',
  );
  assertEqualOrThrow(
    (await request(app).post(`/api/ai/confirmations/${loop.confirmationIds[0]}/confirm`)).status,
    409,
    'HTTP confirm after cancel is refused',
  );

  // Invoice export: the person confirms, the panel then fetches the existing export.
  const paidInstant = new Date();
  const paidAt = paidInstant.toISOString().replace('T', ' ').slice(0, 19);
  db.prepare(
    "INSERT INTO orders (id, order_number, type, status, subtotal, total, created_at, updated_at) VALUES (9001, 'ORD-9001', 'takeaway', 'completed', 10, 10, ?, ?)",
  ).run(paidAt, paidAt);
  db.prepare(
    `INSERT INTO bills (id, bill_number, order_id, subtotal, total, paid_amount, balance, payment_status, payment_details, paid_at, created_at, updated_at)
     VALUES (9001, 'INV-9001', 9001, 10, 10, 10, 0, 'paid', '[{"method":"cash","amount":10}]', ?, ?, ?)`,
  ).run(paidAt, paidAt, paidAt);
  // Test setup pins the store timezone to Asia/Kolkata; the business date is not the UTC date.
  const { businessDateForInstant } = require('../shared/business-date');
  const today = businessDateForInstant({
    instant: paidInstant,
    timezone: 'Asia/Kolkata',
    startTime: '00:00',
  });
  const invoiceArgs = { start_date: today };
  const badRange = await prepare(owner.userId, 'invoices.export', {
    start_date: '2020-01-01',
    end_date: '2022-01-01',
  });
  assertOrThrow(!badRange.result.ok, 'a range over 366 days is refused');
  const noInvoices = await prepare(owner.userId, 'invoices.export', { start_date: '2001-01-01' });
  assertOrThrow(!noInvoices.result.ok, 'an empty range is refused');
  const deniedExport = await prepare('cashier-c', 'invoices.export', invoiceArgs);
  assertOrThrow(
    !deniedExport.result.ok && deniedExport.result.error.code === 'permission_denied',
    'needs the reports export permission',
  );
  const exportCard = await prepare(owner.userId, 'invoices.export', invoiceArgs);
  assertOrThrow(exportCard.result.ok, `export prepares (${JSON.stringify(exportCard.result)})`);
  const exportPreview = JSON.parse(rowOf(exportCard.id).preview_json);
  const { buildDailyInvoicesExportDataset } = require('../main/services/daily-invoices-export');
  assertEqualOrThrow(
    exportPreview.invoiceCount,
    buildDailyInvoicesExportDataset({ from: today, to: today }).total_invoices_count,
    'the preview counts the same invoices as the export dataset',
  );
  assertOrThrow(
    !JSON.stringify(exportCard.result.data).includes('INV-9001'),
    'the model never sees invoice contents',
  );
  const exported = await service.confirmConfirmation(owner.userId, exportCard.id);
  assertOrThrow(
    exported.status === 'executed' &&
      exported.result.fromDate === today &&
      exported.result.invoiceCount === exportPreview.invoiceCount,
    `export confirmed (${JSON.stringify(exported)})`,
  );
  assertOrThrow(
    (await rejection(service.confirmConfirmation(owner.userId, exportCard.id))).status === 409,
    'an export confirmation is single use',
  );

  // Migration, erase lists and backups.
  const cols = db
    .prepare('PRAGMA table_info(ai_confirmations)')
    .all()
    .map((c: any) => c.name);
  for (const name of [
    'user_id',
    'conversation_id',
    'tool_id',
    'args_hash',
    'state_hash',
    'expires_at',
    'status',
    'customer_id',
  ]) {
    assertOrThrow(cols.includes(name), `ai_confirmations.${name} exists`);
  }
  assertOrThrow(extra.AI_ERASE_TABLES.includes('ai_confirmations'), 'erase-listed');
  assertOrThrow(
    require('../main/db').MIGRATIONS.some((m: any) => m.version === 154),
    'migration 154 registered',
  );
  const Database = require('better-sqlite3');
  const old = new Database(':memory:');
  old.exec('CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT)');
  for (let run = 0; run < 2; run += 1) {
    extra.aiConfirmations(old);
    extra.mcpTokens(old);
  }
  assertOrThrow(
    old.prepare('PRAGMA table_info(ai_confirmations)').all().length === cols.length,
    'migration is idempotent',
  );
  old.close();
  const backup = new Database(':memory:');
  extra.aiConfirmations(backup);
  backup
    .prepare(
      "INSERT INTO ai_confirmations (id,user_id,tool_id,args_json,args_hash,preview_json,state_hash,created_at,expires_at) VALUES ('c','u','orders.create','{}','h','{}','s','t','t')",
    )
    .run();
  clearAiPrivateDataForBackup(backup);
  assertEqualOrThrow(
    backup.prepare('SELECT COUNT(*) AS n FROM ai_confirmations').get().n,
    0,
    'backups erase confirmations',
  );
  backup.close();

  console.log('ai-confirmations: ok');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
