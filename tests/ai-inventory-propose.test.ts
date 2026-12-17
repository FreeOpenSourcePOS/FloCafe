/** Run: node tests/run-electron-node-test.cjs tests/ai-inventory-propose.test.ts */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-ai-invprop-'));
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
  addUser('mgr-p', 'manager');
  addUser('cashier-p', 'cashier', ['ai.use'], ['catalog.import-export']);

  seedCategory(db, 'cat-a', 'Drinks');
  seedProduct(db, 'prod-a', 'cat-a', 'Latte', 4.5);
  seedProduct(db, 'prod-b', 'cat-a', 'Mocha', 5);
  seedProduct(db, 'prod-c', 'cat-a', 'Tea', 3);
  db.prepare(
    "INSERT INTO supplies (id, name, base_unit, stock_quantity, is_active, created_at, updated_at) VALUES ('sup-1', 'Oat milk', 'l', 10, 1, datetime('now'), datetime('now'))",
  ).run();

  const registry = require('../main/services/ai/tools/registry');
  const executor = require('../main/services/ai/tools/executor');
  const settings = require('../main/services/ai/tools/settings');
  const aiTools = require('../main/services/ai-tools');
  const service = require('../main/services/ai/confirmations/service');
  const store = require('../main/services/ai/confirmations/store');

  const convs = new Set<string>();
  let counter = 0;
  const prepare = async (userId: string, args: unknown) => {
    const runId = `run-${(counter += 1)}`;
    db.prepare('DELETE FROM ai_tool_calls WHERE user_id = ?').run(userId);
    const result = await executor.executeTool(
      { userId, modelId: 'm', runId },
      'inventory.propose',
      args,
    );
    if (result.ok) {
      const conv = `conv-${userId}`;
      if (!convs.has(conv)) {
        db.prepare(
          "INSERT INTO ai_conversations (id,user_id,title,created_at,updated_at) VALUES (?,?,'t',datetime('now'),datetime('now'))",
        ).run(conv, userId);
        convs.add(conv);
      }
      store.bindRunToConversation(runId, conv, `msg-${counter}`);
    }
    return { result, id: result.ok ? (result.confirmationId as string) : '' };
  };
  const count = (table: string) => Number(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n);
  const preview = (id: string) =>
    JSON.parse(
      db.prepare('SELECT preview_json FROM ai_confirmations WHERE id = ?').get(id).preview_json,
    );

  // Registry: chat only, switchable, tier 2, never local MCP.
  const tool = registry.findAiTool('inventory.propose');
  assertOrThrow(
    tool && tool.tier === 2 && tool.chatOnly && tool.switchable,
    'tier 2 chat-only tool',
  );
  assertOrThrow(
    !aiTools
      .getPermittedReadOnlyAiTools(owner.userId)
      .some((t: any) => t.name === 'inventory_propose'),
    'not offered to local MCP',
  );
  assertOrThrow(
    !aiTools.executeReadOnlyAiTool(
      { userId: owner.userId, modelId: 'm', runId: 'r' },
      'inventory.propose',
      {},
    ).ok,
    'cannot run through the MCP path',
  );
  assertOrThrow(
    aiTools
      .getPermittedAiToolDefinitions(owner.userId)
      .some((t: any) => t.function.name === 'inventory_propose'),
    'offered to chat',
  );

  const args = {
    supplies: [
      { name: '=SUM(1)', base_unit: 'each', low_stock_threshold: 20 },
      { name: 'Oat milk', base_unit: 'l' },
    ],
    recipes: [
      {
        product: 'Latte',
        lines: [
          { supply: 'Oat milk', unit: 'ml', quantity: 200, quantity_source: 'suggested' },
          { supply: 'Espresso beans', unit: 'g' },
          { supply: 'Cups', unit: 'each', quantity: 1, quantity_source: 'user' },
        ],
      },
    ],
  };
  const first = await prepare('mgr-p', args);
  assertOrThrow(first.result.ok, `prepare works: ${JSON.stringify(first.result)}`);
  assertEqualOrThrow(count('recipes'), 0, 'prepare writes no recipe');
  assertEqualOrThrow(count('supplies'), 1, 'prepare writes no supply');
  const p = preview(first.id);
  assertEqualOrThrow(p.kind, 'inventory.propose', 'preview kind');
  assertEqualOrThrow(
    JSON.stringify(p.supplies.map((s: any) => s.name)),
    JSON.stringify(['=SUM(1)']),
    'existing supply is not re-created',
  );
  assertEqualOrThrow(p.supplies[0].lowStockThreshold, 20, 'threshold shown');
  assertEqualOrThrow(
    JSON.stringify(p.skippedExisting),
    JSON.stringify(['Oat milk']),
    'existing supply is reported as skipped',
  );
  const [oat, beans, cups] = p.recipes[0].lines;
  assertOrThrow(
    oat.suggested && oat.quantity === 200 && !oat.newSupply,
    'oat quantity is a suggestion',
  );
  assertOrThrow(beans.quantity === null && !beans.suggested, 'unknown quantity left blank');
  assertOrThrow(!cups.suggested && cups.newSupply, 'user quantity not marked; new supply flagged');
  assertOrThrow(
    !JSON.stringify(first.result)
      .replace(/[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}/gi, '')
      .replace(/\d{4}-\d{2}-\d{2}(T[\d:.]+Z)?/g, '')
      .includes('200'),
    'the model is told nothing about figures',
  );

  // Confirm runs the import pipeline once.
  const done = await service.confirmConfirmation('mgr-p', first.id);
  assertEqualOrThrow(done.status, 'executed', `confirm executes: ${JSON.stringify(done.error)}`);
  assertEqualOrThrow(count('recipes'), 1, 'recipe saved');
  const items = db
    .prepare(
      'SELECT s.name, ri.quantity, ri.unit FROM recipe_items ri JOIN supplies s ON s.id = ri.supply_id ORDER BY s.name',
    )
    .all();
  assertEqualOrThrow(items.length, 2, 'the unknown-quantity line is not imported');
  assertOrThrow(
    db.prepare("SELECT 1 FROM supplies WHERE name = '=SUM(1)'").get(),
    'formula-like names are stored exactly',
  );
  assertOrThrow(
    db.prepare("SELECT 1 FROM supplies WHERE name = 'Cups'").get(),
    'recipe supply created',
  );
  assertEqualOrThrow(
    Number(
      db.prepare("SELECT stock_quantity FROM supplies WHERE name = 'Cups'").get().stock_quantity,
    ),
    0,
    'stock is never set',
  );
  assertEqualOrThrow(count('inventory_csv_batches'), 2, 'imports are batched and undoable');
  assertOrThrow(
    (await rejection(service.confirmConfirmation('mgr-p', first.id))).status === 409,
    'single use',
  );

  // An existing recipe is skipped, and nothing new is refused.
  const again = await prepare('mgr-p', {
    recipes: [{ product: 'Latte', lines: [{ supply: 'Oat milk', unit: 'ml', quantity: 100 }] }],
  });
  assertOrThrow(
    !again.result.ok && /nothing new/i.test(again.result.error.message),
    'nothing new is refused',
  );

  // Validation reuses the import rules.
  const bad = await prepare('mgr-p', {
    recipes: [{ product: 'Flat white', lines: [{ supply: 'Oat milk', unit: 'ml', quantity: 1 }] }],
  });
  assertOrThrow(
    !bad.result.ok && /not found/.test(bad.result.error.message),
    'unknown product refused',
  );
  const unit = await prepare('mgr-p', {
    recipes: [{ product: 'Mocha', lines: [{ supply: 'Oat milk', unit: 'g', quantity: 1 }] }],
  });
  assertOrThrow(
    !unit.result.ok && /cannot be converted/.test(unit.result.error.message),
    'unit mismatch refused',
  );
  const tooMany = await prepare('mgr-p', {
    supplies: Array.from({ length: 26 }, (_, i) => ({ name: `S${i}`, base_unit: 'g' })),
  });
  assertOrThrow(!tooMany.result.ok, 'more than 25 supplies refused');
  const stray = await prepare('mgr-p', {
    supplies: [{ name: 'X', base_unit: 'g', opening_stock: 5 }],
  });
  assertOrThrow(!stray.result.ok, 'stock cannot be proposed');
  const empty = await prepare('mgr-p', {});
  assertOrThrow(!empty.result.ok, 'an empty proposal is refused');

  // Cancel writes nothing; drift between prepare and confirm is refused.
  const cancel = await prepare('mgr-p', { supplies: [{ name: 'Sugar', base_unit: 'kg' }] });
  service.cancelConfirmation('mgr-p', cancel.id);
  assertOrThrow(
    !db.prepare("SELECT 1 FROM supplies WHERE name = 'Sugar'").get(),
    'cancel writes nothing',
  );
  const drift = await prepare('mgr-p', { supplies: [{ name: 'Salt', base_unit: 'kg' }] });
  db.prepare(
    "INSERT INTO supplies (id, name, base_unit, stock_quantity, is_active, created_at, updated_at) VALUES ('sup-salt', 'Salt', 'kg', 0, 1, datetime('now'), datetime('now'))",
  ).run();
  assertEqualOrThrow(
    (await rejection(service.confirmConfirmation('mgr-p', drift.id))).code,
    'stale',
    'drift refused',
  );

  // A refused recipes import after supplies were committed reports the partial result.
  const dispatch = require('../main/services/ai/confirmations/dispatch');
  const originalCall = dispatch.callStaffRoute;
  const partial = await prepare('mgr-p', {
    supplies: [{ name: 'Honey', base_unit: 'kg' }],
    recipes: [{ product: 'Tea', lines: [{ supply: 'Honey', unit: 'g', quantity: 5 }] }],
  });
  assertOrThrow(partial.result.ok, `partial prepare works: ${JSON.stringify(partial.result)}`);
  dispatch.callStaffRoute = (call: any) => {
    if (call.path === '/import/recipes') {
      const { AiError } = require('../main/services/ai-error');
      return Promise.reject(new AiError(400, 'Recipes refused'));
    }
    return originalCall(call);
  };
  const partialDone = await service.confirmConfirmation('mgr-p', partial.id);
  dispatch.callStaffRoute = originalCall;
  assertEqualOrThrow(partialDone.status, 'executed', 'supplies were committed, so not a failure');
  assertEqualOrThrow(partialDone.result.suppliesCreated, 1, 'created supplies are reported');
  assertEqualOrThrow(partialDone.result.recipesSaved, 0, 'no recipe saved');
  assertEqualOrThrow(partialDone.result.recipesRefused, true, 'the refused recipes are flagged');
  assertOrThrow(db.prepare("SELECT 1 FROM supplies WHERE name = 'Honey'").get(), 'supply exists');

  // Permission and owner switch.
  const denied = await prepare('cashier-p', args);
  assertOrThrow(
    !denied.result.ok && denied.result.error.code === 'permission_denied',
    'needs catalog.import-export',
  );
  const pending = await prepare('mgr-p', { supplies: [{ name: 'Flour', base_unit: 'kg' }] });
  settings.saveAiToolSettings({ disabledReadTools: ['inventory.propose'] });
  assertEqualOrThrow(
    (await rejection(service.confirmConfirmation('mgr-p', pending.id))).code,
    'disabled',
    'owner switch stops a pending card',
  );
  settings.saveAiToolSettings({ disabledReadTools: [] });
  assertOrThrow(
    !db.prepare("SELECT 1 FROM supplies WHERE name = 'Flour'").get(),
    'switched-off card wrote nothing',
  );

  // Privacy: audit holds counts only.
  const audit = JSON.stringify(db.prepare('SELECT * FROM ai_tool_calls').all());
  assertOrThrow(
    !audit.includes('Espresso') && !audit.includes('Oat milk'),
    'audit rows hold no names',
  );

  console.log('ai-inventory-propose: ok');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
