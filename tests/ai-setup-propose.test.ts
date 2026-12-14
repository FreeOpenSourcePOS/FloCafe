/** Run: node tests/run-electron-node-test.cjs tests/ai-setup-propose.test.ts */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-ai-writes-'));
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

function statusOf(fn: () => unknown): number {
  try {
    fn();
    return 200;
  } catch (err: any) {
    return err.statusCode ?? 500;
  }
}

async function main(): Promise<void> {
  initTestDb();
  const { getDatabase, upsertSettings } = require('../main/db');
  const db = getDatabase();
  const owner = seedOwnerUser(db);
  db.prepare(
    "INSERT INTO users (id, name, email, password, role, is_active, created_at, updated_at) VALUES ('cashier-s', 'cashier-s', 'cs@x.local', 'x', 'cashier', 1, datetime('now'), datetime('now'))",
  ).run();
  db.prepare(
    "INSERT INTO user_permission_overrides (user_id, permission_id, effect, updated_by, updated_at) VALUES ('cashier-s', 'ai.use', 'allow', ?, datetime('now'))",
  ).run(owner.userId);

  const registry = require('../main/services/ai/tools/registry');
  const executor = require('../main/services/ai/tools/executor');
  const toolSettings = require('../main/services/ai/tools/settings');
  const aiTools = require('../main/services/ai-tools');
  const proposals = require('../main/services/ai-proposals');
  const { getChargeDefinitions } = require('../main/services/charges');

  const run = (userId: string, args: unknown) =>
    executor.executeToolSync(
      { userId, modelId: 'm', runId: 'r', contextKind: 'general' },
      'setup.propose',
      args,
    );
  const stage = (args: unknown) => {
    const result = run(owner.userId, args);
    assertOrThrow(result.ok, `setup.propose stages (${JSON.stringify(result)})`);
    return result.proposalId as string;
  };
  const charges = () => getChargeDefinitions();
  const footer = () =>
    db.prepare("SELECT value FROM settings WHERE key = 'bill_footer_message'").get()?.value ?? null;
  const taxKeys = () =>
    JSON.stringify(
      db.prepare("SELECT key, value FROM settings WHERE key LIKE '%tax%' ORDER BY key").all(),
    );

  // Registry: a chat-only, owner-switchable proposal tool that local MCP never sees.
  const tool = registry.findAiTool('setup.propose');
  assertOrThrow(
    tool && tool.tier === 1 && tool.chatOnly && tool.switchable,
    'tier 1 chat-only switchable',
  );
  assertOrThrow(
    !aiTools.getPermittedReadOnlyAiTools(owner.userId).some((t: any) => t.name === 'setup_propose'),
    'not offered to local MCP',
  );
  assertEqualOrThrow(
    run('cashier-s', { receipt_footer: 'Thanks' }).error?.code,
    'permission_denied',
    'needs settings.manage',
  );

  // Tax and printers cannot be passed at all.
  for (const bad of [
    { tax_enabled: true },
    { printers: [] },
    {
      new_charges: [
        { name: 'x', type: 'fixed', value: 1, order_types: ['dine_in'], tax_category_id: 't' },
      ],
    },
  ]) {
    assertEqualOrThrow(run(owner.userId, bad).ok, false, `rejects ${JSON.stringify(bad)}`);
  }
  assertEqualOrThrow(run(owner.userId, {}).ok, false, 'needs at least one change');
  assertEqualOrThrow(
    run(owner.userId, {
      new_charges: [{ name: 'Big', type: 'percentage', value: 150, order_types: ['dine_in'] }],
    }).ok,
    false,
    'percentage above 100 is refused by the Charges validation',
  );

  const taxBefore = taxKeys();
  const before = charges().length;

  // New charge: staged without writing, applied as one audited batch, undone.
  const created = run(owner.userId, {
    new_charges: [
      { name: 'Service charge', type: 'percentage', value: 10, order_types: ['dine_in'] },
    ],
  });
  assertOrThrow(created.ok && created.data.requiresHumanApproval, 'charge staged for review');
  assertOrThrow(created.data.prepareOnly.tax.openPage === 'settings_tax', 'tax stays prepare-only');
  assertEqualOrThrow(charges().length, before, 'staging writes nothing');
  const batch = proposals.applyProposal(owner.userId, created.proposalId);
  const added = charges().find((c: any) => c.id === 'service-charge');
  assertOrThrow(added && added.value === 10 && added.type === 'percentage', 'charge applied');
  assertOrThrow(
    added.tax_category_id === null && added.calculation_basis === 'net',
    'no tax category is set',
  );
  const auditRow = db
    .prepare("SELECT source FROM audit_log WHERE action = 'charges.updated' ORDER BY rowid DESC")
    .get();
  assertEqualOrThrow(auditRow?.source, 'ai', 'audited with source ai');
  proposals.undoBatch(owner.userId, batch);
  assertEqualOrThrow(charges().length, before, 'undo removes the created charge');

  // Two new charges with the same name are refused when staged, not when applied.
  const twin = run(owner.userId, {
    new_charges: [
      { name: 'Twin fee', type: 'fixed', value: 1, order_types: ['dine_in'] },
      { name: 'Twin fee', type: 'fixed', value: 2, order_types: ['dine_in'] },
    ],
  });
  assertOrThrow(
    !twin.ok && /both named "Twin fee"/.test(String(twin.error?.message)),
    `duplicate new charge names are refused at stage time: ${JSON.stringify(twin)}`,
  );

  // Edit an existing charge and keep its tax category.
  upsertSettings({
    custom_charges: JSON.stringify([
      {
        id: 'packaging',
        name: 'Packaging',
        type: 'fixed',
        value: 1,
        calculation_basis: 'net',
        order_types: ['takeaway'],
        is_optional: true,
        is_default_active: true,
        tax_category_id: 'tc1',
        is_active: true,
      },
    ]),
  });
  const edit = stage({
    charge_changes: [
      { charge_id: 'packaging', field: 'value', value: 2 },
      { charge_id: 'packaging', field: 'is_active', value: 0 },
    ],
  });
  const editBatch = proposals.applyProposal(owner.userId, edit);
  const edited = charges()[0];
  assertOrThrow(edited.value === 2 && edited.is_active === false, 'edits applied');
  assertOrThrow(
    edited.tax_category_id === 'tc1' && edited.is_optional === true,
    'tax category and optional flag preserved',
  );
  proposals.undoBatch(owner.userId, editBatch);
  assertOrThrow(charges()[0].value === 1 && charges()[0].is_active === true, 'edit undone');

  // Conflicts: a change made after staging blocks the apply.
  const stale = stage({
    charge_changes: [{ charge_id: 'packaging', field: 'name', value: 'Boxes' }],
  });
  upsertSettings({
    custom_charges: JSON.stringify(charges().map((c: any) => ({ ...c, value: 3 }))),
  });
  db.prepare(
    "UPDATE settings SET updated_at = '2999-01-01T00:00:00.000Z' WHERE key = 'custom_charges'",
  ).run();
  assertEqualOrThrow(
    statusOf(() => proposals.applyProposal(owner.userId, stale)),
    409,
    'stale edit conflicts',
  );
  assertEqualOrThrow(
    run(owner.userId, { charge_changes: [{ charge_id: 'nope', field: 'value', value: 1 }] }).ok,
    false,
    'unknown charge',
  );
  assertEqualOrThrow(
    run(owner.userId, {
      charge_changes: [{ charge_id: 'packaging', field: 'order_types', value: 'x' }],
    }).ok,
    false,
    'only name, value and is_active are editable',
  );

  // Receipt footer through the existing setting adapter and its claim check.
  const footerId = stage({ receipt_footer: 'Thank you for visiting!' });
  const footerBatch = proposals.applyProposal(owner.userId, footerId);
  assertEqualOrThrow(footer(), 'Thank you for visiting!', 'footer applied');
  proposals.undoBatch(owner.userId, footerBatch);
  assertOrThrow(!footer(), 'footer undone');
  assertEqualOrThrow(
    run(owner.userId, { receipt_footer: 'Every dish is vegan and halal' }).ok,
    false,
    'unsupported claims refused',
  );

  assertEqualOrThrow(taxKeys(), taxBefore, 'no tax setting was touched');

  // The owner can switch the tool off, and the kill switch stops it too.
  toolSettings.saveAiToolSettings({ disabledReadTools: ['setup.propose'] });
  assertEqualOrThrow(
    run(owner.userId, { receipt_footer: 'x' }).error?.code,
    'disabled',
    'owner switch',
  );
  toolSettings.saveAiToolSettings({ disabledReadTools: [] });

  console.log('✓ AI setup proposals');
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
