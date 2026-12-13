/** Run: node tests/run-electron-node-test.cjs tests/ai-prepared-actions.test.ts */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-ai-prepared-'));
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
  const { getDatabase } = require('../main/db');
  const db = getDatabase();
  const owner = seedOwnerUser(db);
  db.prepare(
    "INSERT INTO users (id, name, email, password, role, is_active, created_at, updated_at) VALUES ('cashier-p', 'cashier-p', 'cp@x.local', 'x', 'cashier', 1, datetime('now'), datetime('now'))",
  ).run();
  db.prepare(
    "INSERT INTO user_permission_overrides (user_id, permission_id, effect, updated_by, updated_at) VALUES ('cashier-p', 'ai.use', 'allow', ?, datetime('now'))",
  ).run(owner.userId);

  seedCategory(db, 'cat-p', 'Drinks');
  seedProduct(db, 'prod-p', 'cat-p', 'Latte', 4.5);
  seedCustomer(db, 'cust-p', 'Priya Customer', '+919000000001');
  db.prepare(
    "INSERT INTO orders (id, order_number, type, status, subtotal, total, customer_id, created_at, updated_at) VALUES (501, 'ORD-501', 'takeaway', 'pending', 9, 9, 'cust-p', datetime('now'), datetime('now'))",
  ).run();
  db.prepare(
    "INSERT INTO order_items (id, order_id, product_id, product_name, unit_price, quantity, subtotal, total, status, created_at, updated_at) VALUES (901, 501, 'prod-p', 'Latte', 4.5, 2, 9, 9, 'pending', datetime('now'), datetime('now'))",
  ).run();

  const registry = require('../main/services/ai/tools/registry');
  const executor = require('../main/services/ai/tools/executor');
  const settings = require('../main/services/ai/tools/settings');
  const aiTools = require('../main/services/ai-tools');
  const service = require('../main/services/ai/confirmations/service');
  const store = require('../main/services/ai/confirmations/store');
  const { AI_DENIED_TOOL_FAMILIES } = require('../shared/ai');
  const { AI_PREPARED_ACTIONS } = require('../shared/ai-confirmations');
  const { hasPermission } = require('../main/services/authorization');

  // Registry: chat only, switchable, never offered to MCP or run synchronously.
  const tool = registry.findAiTool('actions.prepare');
  assertOrThrow(
    tool && tool.tier === 3 && tool.chatOnly && tool.switchable,
    'actions.prepare is a chat-only tier 3 tool',
  );
  assertOrThrow(
    !aiTools
      .getPermittedReadOnlyAiTools(owner.userId)
      .some((t: any) => t.name === 'actions_prepare'),
    'not offered to local MCP',
  );
  const sync = executor.executeToolSync({ userId: owner.userId, runId: 'r0' }, 'actions.prepare', {
    action: 'refund',
    order_id: 501,
  });
  assertOrThrow(!sync.ok && sync.error.code === 'unknown_tool', 'cannot run synchronously');
  assertOrThrow(
    aiTools
      .getPermittedAiToolDefinitions(owner.userId)
      .some((t: any) => t.function.name === 'actions_prepare'),
    'offered to the chat loop',
  );
  assertOrThrow(
    registry
      .listAiTools()
      .every((t: any) => !(AI_DENIED_TOOL_FAMILIES as string[]).includes(t.family)),
    'no tool belongs to a denied family',
  );
  for (const family of ['refund', 'void', 'discount', 'price_override', 'delete', 'pin']) {
    assertOrThrow(AI_DENIED_TOOL_FAMILIES.includes(family), `${family} stays denied for execution`);
  }

  const watched = [
    'orders',
    'order_items',
    'bills',
    'refunds',
    'products',
    'categories',
    'customers',
    'payments',
    'cash_sessions',
    'settings',
    'inventory_movements',
  ];
  const snapshot = () =>
    JSON.stringify(
      watched.map((table) => {
        try {
          return db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all();
        } catch {
          return [];
        }
      }),
    );
  const auditCount = () => Number(db.prepare('SELECT COUNT(*) AS n FROM audit_log').get().n);
  const frozen = snapshot();
  const auditBefore = auditCount();

  let runCounter = 0;
  db.prepare(
    "INSERT INTO ai_conversations (id,user_id,title,created_at,updated_at) VALUES ('conv-p',?,'t',datetime('now'),datetime('now'))",
  ).run(owner.userId);
  const prepare = async (userId: string, args: Record<string, unknown>) => {
    const runId = `run-${(runCounter += 1)}`;
    // Per-minute limits have their own test; here every case is a fresh minute.
    db.prepare('DELETE FROM ai_tool_calls WHERE user_id = ?').run(userId);
    const result = await executor.executeTool(
      { userId, modelId: 'm', runId },
      'actions.prepare',
      args,
    );
    if (result.ok) store.bindRunToConversation(runId, 'conv-p', `msg-${runCounter}`);
    return result;
  };
  const rowOf = (id: string) => db.prepare('SELECT * FROM ai_confirmations WHERE id = ?').get(id);

  const cases: [string, Record<string, unknown>, (p: any) => boolean][] = [
    [
      'refund',
      { action: 'refund', order_id: 501, reason: 'Cold' },
      (p) => p.amount === 9 && p.screen === 'orders',
    ],
    ['cancel_order', { action: 'cancel_order', order_id: '501' }, (p) => p.subject === 'ORD-501'],
    [
      'cancel_item',
      { action: 'cancel_item', order_id: 501, item_id: 901 },
      (p) => p.item === 'Latte' && p.amount === 9,
    ],
    ['void_item', { action: 'void_item', order_id: 501, item_id: 901 }, (p) => p.item === 'Latte'],
    [
      'discount',
      { action: 'discount', order_id: 501, value: 10, discount_type: 'percent' },
      (p) => p.requested === 10 && p.requestedUnit === 'percent',
    ],
    [
      'price_change',
      { action: 'price_change', product_id: 'prod-p', value: 5 },
      (p) => p.amount === 4.5 && p.requested === 5 && p.screen === 'products',
    ],
    [
      'delete_product',
      { action: 'delete_product', product_id: 'prod-p' },
      (p) => p.subject === 'Latte',
    ],
    [
      'delete_category',
      { action: 'delete_category', category_id: 'cat-p' },
      (p) => p.screen === 'categories',
    ],
    [
      'delete_customer',
      { action: 'delete_customer', customer_id: 'cust-p' },
      (p) => p.subject === 'Priya Customer' && p.screen === 'customers',
    ],
  ];
  assertEqualOrThrow(cases.length, AI_PREPARED_ACTIONS.length, 'every action is covered');
  const ids: string[] = [];
  for (const [name, args, check] of cases) {
    const result = await prepare(owner.userId, args);
    assertOrThrow(result.ok, `${name} prepares (${JSON.stringify(result)})`);
    const row = rowOf(result.confirmationId);
    const preview = JSON.parse(row.preview_json);
    assertOrThrow(
      preview.kind === 'action.prepared' && preview.action === name,
      `${name} preview kind`,
    );
    assertOrThrow(check(preview), `${name} server summary (${row.preview_json})`);
    const modelSees = JSON.stringify(result.data);
    assertOrThrow(
      !modelSees.includes('Latte') &&
        !modelSees.includes('Priya') &&
        !modelSees.includes('ORD-501'),
      `${name}: the model learns only that a card is waiting`,
    );
    ids.push(result.confirmationId);
  }
  assertEqualOrThrow(snapshot(), frozen, 'preparing writes nothing to business tables');
  assertEqualOrThrow(
    auditCount(),
    auditBefore,
    'preparing writes no audit rows of business changes',
  );

  // No PIN and no unknown fields are accepted; bad targets are refused.
  for (const bad of [
    { action: 'refund', order_id: 501, pin: '1234' },
    { action: 'refund', order_id: 501, approval_pin: '1234' },
    { action: 'wipe', order_id: 501 },
  ]) {
    const refused = await prepare(owner.userId, bad);
    assertOrThrow(
      !refused.ok && refused.error.code === 'invalid_arguments',
      'extra fields are rejected',
    );
  }
  const missing = await prepare(owner.userId, { action: 'refund', order_id: 99999 });
  assertOrThrow(!missing.ok, 'an unknown order is refused');
  const lineElsewhere = await prepare(owner.userId, {
    action: 'void_item',
    order_id: 501,
    item_id: 12345,
  });
  assertOrThrow(!lineElsewhere.ok, 'a line that is not on the order is refused');
  const noValue = await prepare(owner.userId, { action: 'discount', order_id: 501 });
  assertOrThrow(!noValue.ok, 'a discount needs a value');

  // The same permission as the screen.
  assertOrThrow(
    !hasPermission('cashier-p', 'catalog.manage'),
    'precondition: cashier cannot manage the catalog',
  );
  const denied = await prepare('cashier-p', { action: 'delete_product', product_id: 'prod-p' });
  assertOrThrow(
    !denied.ok && /permission/i.test(denied.error.message),
    'permission is checked per action',
  );

  // Confirming a prepared card is refused and never executes anything.
  for (const id of ids) {
    const refused = await rejection(service.confirmConfirmation(owner.userId, id));
    assertOrThrow(refused.status === 403 && refused.code === 'prepare_only', 'confirm is refused');
    assertEqualOrThrow(rowOf(id).status, 'pending', 'the card stays pending, unclaimed');
  }
  const views = service.listConfirmations(owner.userId, { conversationId: 'conv-p' });
  assertOrThrow(
    views.length === ids.length && views.every((v: any) => v.prepareOnly),
    'cards are prepare-only',
  );
  assertEqualOrThrow(snapshot(), frozen, 'confirming a prepared card writes nothing');
  assertEqualOrThrow(auditCount(), auditBefore, 'no business audit rows after confirm attempts');
  const cancelled = service.cancelConfirmation(owner.userId, ids[0]);
  assertEqualOrThrow(cancelled.status, 'cancelled', 'a card can be dismissed');

  // The tool never imports a write path.
  const source = fs.readFileSync(
    path.join(__dirname, '../main/services/ai/confirmations/prepared.ts'),
    'utf8',
  );
  assertOrThrow(
    !/callStaffRoute|invokeRoute|dispatch/.test(source),
    'prepared.ts has no route access',
  );

  // Owner switch and customer erasure.
  settings.saveAiToolSettings({ disabledReadTools: ['actions.prepare'] });
  const off = await prepare(owner.userId, { action: 'refund', order_id: 501 });
  assertOrThrow(!off.ok && off.error.code === 'disabled', 'the owner can switch it off');
  settings.saveAiToolSettings({ disabledReadTools: [] });
  require('../main/services/ai/confirmations/erase').eraseCustomerFromConfirmations(db, 'cust-p');
  assertOrThrow(
    db
      .prepare(
        "SELECT preview_json FROM ai_confirmations WHERE tool_id = 'actions.prepare' AND customer_id IS NULL AND preview_json = 'null'",
      )
      .all().length >= 2,
    'customer erasure clears prepared cards',
  );
  console.log('ai prepared actions tests passed');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
