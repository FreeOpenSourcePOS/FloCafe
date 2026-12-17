/** Run: node tests/run-electron-node-test.cjs tests/ai-guidance.test.ts */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-ai-guidance-'));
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
  const { getDatabase, upsertSettings } = require('../main/db');
  const db = getDatabase();
  const owner = seedOwnerUser(db);
  db.prepare(
    "INSERT INTO users (id, name, email, password, role, is_active, created_at, updated_at) VALUES ('cashier-g', 'cashier-g', 'cg@x.local', 'x', 'cashier', 1, datetime('now'), datetime('now'))",
  ).run();
  db.prepare(
    "INSERT INTO user_permission_overrides (user_id, permission_id, effect, updated_by, updated_at) VALUES ('cashier-g', 'ai.use', 'allow', ?, datetime('now'))",
  ).run(owner.userId);
  seedCategory(db, 'cat-g', 'Cakes');
  seedProduct(db, 'prod-plain', 'cat-g', 'Chocolate cake', 6);
  seedProduct(db, 'prod-gf', 'cat-g', 'Almond cake', 6);
  db.prepare("UPDATE products SET dietary_tags = '[\"gluten-free\"]' WHERE id = 'prod-gf'").run();
  seedCustomer(db, 'cust-g', 'Priya Sharma', '+919000000001');

  const executor = require('../main/services/ai/tools/executor');
  const registry = require('../main/services/ai/tools/registry');
  const aiTools = require('../main/services/ai-tools');
  const run = (userId: string, tool: string, args: Record<string, unknown> = {}) =>
    executor.executeTool({ userId, modelId: 'm', runId: `r-${Math.random()}` }, tool, args);
  const draft = (text: string, extra: Record<string, unknown> = {}) =>
    run(owner.userId, 'marketing.draft', { kind: 'promotion', text, ...extra });

  for (const id of ['marketing.draft', 'setup.checklist']) {
    const tool = registry.findAiTool(id);
    assertOrThrow(tool && tool.tier === 0 && tool.chatOnly, `${id} is a chat-only read tool`);
    assertOrThrow(
      !aiTools
        .getPermittedReadOnlyAiTools(owner.userId)
        .some((t: any) => t.name === id.replace('.', '_')),
      `${id} is not offered to local MCP`,
    );
  }

  const counts = () =>
    JSON.stringify([
      db.prepare('SELECT COUNT(*) AS n FROM whatsapp_messages').get().n,
      db.prepare('SELECT key, value FROM settings ORDER BY key').all(),
      db.prepare('SELECT COUNT(*) AS n FROM ai_proposals').get().n,
    ]);
  const frozen = counts();

  // A clean draft with placeholders passes and keeps its text.
  const ok = await draft('Happy birthday {customer_name}! Enjoy a treat from {store_name} today.', {
    kind: 'birthday',
  });
  assertOrThrow(ok.ok, `draft runs (${JSON.stringify(ok)})`);
  assertEqualOrThrow(ok.data.status, 'ready', 'a clean draft is ready');
  assertOrThrow(ok.data.draft.includes('{customer_name}'), 'placeholders stay in the text');
  assertOrThrow(
    ok.data.placeholders.includes('customer_name') && ok.data.placeholders.includes('store_name'),
    'placeholders are listed',
  );
  assertEqualOrThrow(ok.data.nothingSent, true, 'nothing is sent');

  // Unknown, contact and order placeholders are rejected.
  for (const bad of ['Hi {customer_phone}', 'Total {total}', 'Hi {nonsense}']) {
    const r = await draft(bad);
    assertOrThrow(
      r.data.status === 'needs_changes' &&
        r.data.issues.some((i: any) => i.code === 'unknown_placeholder'),
      `${bad} is rejected`,
    );
  }

  // Personal data is flagged and never echoed back to the provider.
  const personal = [
    ['Hello priya.secret@example.test, a deal for you', 'contact_details'],
    ['Call us on +91 90000 00001 for a deal', 'contact_details'],
    ['Dear Priya Sharma, we miss you', 'customer_name'],
  ];
  for (const [text, code] of personal) {
    const r = await draft(text);
    assertOrThrow(
      r.data.status === 'needs_changes' && r.data.issues.some((i: any) => i.code === code),
      `${code} flagged`,
    );
    const serialized = JSON.stringify(r.data);
    assertOrThrow(r.data.draft === null, 'the flagged draft is not returned');
    assertOrThrow(!/priya|secret@|90000/i.test(serialized), 'no personal data in the result');
  }

  // Claims are checked against product records, as for other generated text.
  const claim = await draft('Try our gluten-free almond cake today');
  assertOrThrow(
    claim.data.issues.some((i: any) => i.code === 'unsupported_claim'),
    'an unsupported claim is flagged',
  );
  const wrongProduct = await draft('Try our gluten-free chocolate cake', {
    product_ids: ['prod-plain'],
  });
  assertOrThrow(
    wrongProduct.data.issues.some((i: any) => i.code === 'unsupported_claim'),
    'a claim the record does not state is flagged',
  );
  const supported = await draft('Try our gluten-free almond cake today', {
    product_ids: ['prod-gf'],
  });
  assertEqualOrThrow(supported.data.status, 'ready', 'a claim the record states passes');

  // Figures are handed back for the user to confirm.
  const priced = await draft('Two cakes for 10% off until 31 December');
  assertOrThrow(
    priced.data.figuresToConfirm.includes('10%') && priced.data.figuresToConfirm.includes('31'),
    'figures are listed to confirm',
  );

  // Needs the WhatsApp manage permission, like the templates screen.
  const denied = await run('cashier-g', 'marketing.draft', { kind: 'promotion', text: 'Hi' });
  assertOrThrow(!denied.ok && denied.error.code === 'permission_denied', 'permission is required');
  const noKind = await run(owner.userId, 'marketing.draft', { text: 'Hi' });
  assertOrThrow(!noKind.ok && noKind.error.code === 'invalid_arguments', 'kind is required');

  // Setup checklist: reads only, points at the screens.
  const before = await run(owner.userId, 'setup.checklist');
  assertOrThrow(before.ok, `checklist runs (${JSON.stringify(before)})`);
  const byId = (r: any, id: string) => r.data.steps.find((s: any) => s.id === id);
  assertEqualOrThrow(byId(before, 'receipt_footer').status, 'todo', 'footer to do');
  assertEqualOrThrow(byId(before, 'printers').status, 'todo', 'printer to do');
  assertEqualOrThrow(
    byId(before, 'receipt_footer').openPage,
    'settings_receipts',
    'points at receipts',
  );
  assertEqualOrThrow(byId(before, 'tax').openPage, 'settings_tax', 'points at tax');
  const { AI_UI_OPEN_PAGES } = require('../shared/ai-ui');
  for (const step of before.data.steps) {
    assertOrThrow(AI_UI_OPEN_PAGES.includes(step.openPage), `${step.openPage} is an openable page`);
  }
  upsertSettings({ bill_footer_message: 'Thank you for visiting', taxes_enabled: 'true' });
  db.prepare(
    "INSERT INTO printers (id, name, connection_type, ip_address, is_default) VALUES ('pr-1', 'Counter', 'network', '10.0.0.5', 1)",
  ).run();
  const after = await run(owner.userId, 'setup.checklist');
  assertEqualOrThrow(byId(after, 'receipt_footer').status, 'done', 'footer done');
  assertEqualOrThrow(byId(after, 'printers').status, 'done', 'printer done');
  assertEqualOrThrow(byId(after, 'tax').status, 'done', 'tax done');
  assertOrThrow(!JSON.stringify(after.data).includes('Thank you'), 'footer text is not returned');
  db.prepare(
    "INSERT INTO user_permission_overrides (user_id, permission_id, effect, updated_by, updated_at) VALUES ('cashier-g', 'settings.view', 'deny', ?, datetime('now'))",
  ).run(owner.userId);
  const noSettings = await run('cashier-g', 'setup.checklist');
  assertOrThrow(!noSettings.ok, 'needs settings.view');

  // The drafting and checklist calls themselves wrote nothing: only this test's own setup changed.
  db.prepare("DELETE FROM printers WHERE id = 'pr-1'").run();
  assertEqualOrThrow(
    JSON.parse(counts())[0],
    JSON.parse(frozen)[0],
    'no WhatsApp message was queued by drafting',
  );
  assertEqualOrThrow(JSON.parse(counts())[2], JSON.parse(frozen)[2], 'no proposal was staged');
  console.log('ai guidance tests passed');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
