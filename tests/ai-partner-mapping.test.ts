/** Run: node tests/run-electron-node-test.cjs tests/ai-partner-mapping.test.ts */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-ai-partnermap-'));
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

async function main(): Promise<void> {
  initTestDb();
  const { getDatabase } = require('../main/db');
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
  addUser('mgr-m', 'manager');
  addUser('reader-m', 'manager', [], ['orders.status.update']);

  seedCategory(db, 'cat-a', 'Drinks');
  seedProduct(db, 'prod-latte', 'cat-a', 'Latte', 4.5);
  seedProduct(db, 'prod-croissant', 'cat-a', 'Croissant', 3);
  seedProduct(db, 'prod-tea', 'cat-a', 'Masala Chai', 2);
  for (const [id, name] of [
    ['var-small', 'Small'],
    ['var-large', 'Large'],
  ]) {
    db.prepare(
      'INSERT INTO product_variants (id, product_id, name, price) VALUES (?, ?, ?, 4.5)',
    ).run(id, 'prod-latte', name);
  }

  const hub = require('../main/services/partners/connections');
  const inbound = require('../main/services/partners/inbound');
  const suggestions = require('../main/services/partners/mapping-suggestions');
  const registry = require('../main/services/ai/tools/registry');
  const executor = require('../main/services/ai/tools/executor');
  const settings = require('../main/services/ai/tools/settings');
  const aiTools = require('../main/services/ai-tools');
  const service = require('../main/services/ai/confirmations/service');
  const store = require('../main/services/ai/confirmations/store');

  await hub.connectPartner(db, 'mock', {
    credentials: { store_id: 's1', api_key: 'KEY-NEVER-SHOWN' },
    store_ref: 's1',
  });
  hub.setPartnerCapabilities(db, 'mock', { inboundOrders: true });
  const held = await inbound.ingestPartnerOrder('mock', {
    external_order_id: 'EXT-1',
    order_type: 'delivery',
    customer: { name: 'Hidden Customer', phone: '+14155550177' },
    note: 'Ring the bell',
    payment: 'prepaid',
    fulfilled_by: 'platform',
    pickup_code: '4321',
    items: [
      { external_id: 'x1', name: 'Iced Latte Large', quantity: 1 },
      { external_id: 'x2', name: 'Croissants', quantity: 2 },
      { external_id: 'x3', name: 'Zzyzx', quantity: 1 },
    ],
  });
  assertEqualOrThrow(held.state, 'needs_mapping', 'the order is held');

  // Ranking only reads: nothing is mapped.
  const ranked = suggestions.suggestItemMappings(db);
  const byId = (id: string) => ranked.suggestions.find((s: any) => s.external_id === id);
  assertEqualOrThrow(byId('x1').candidates[0].product_id, 'prod-latte', 'latte ranks first');
  assertEqualOrThrow(byId('x1').candidates[0].variant_id, 'var-large', 'variant named in the item');
  assertEqualOrThrow(byId('x2').candidates[0].product_id, 'prod-croissant', 'plural still matches');
  assertEqualOrThrow(byId('x3').candidates.length, 0, 'no guess without any overlap');
  const mappings = () => Number(db.prepare('SELECT COUNT(*) n FROM partner_menu_mappings').get().n);
  assertEqualOrThrow(mappings(), 0, 'suggesting writes nothing');

  // Registry: chat only, switchable, never offered to MCP.
  const read = registry.findAiTool('partners.mapping_candidates');
  const write = registry.findAiTool('partners.map_item');
  assertOrThrow(read.tier === 0 && read.chatOnly, 'candidates is a chat-only read');
  assertOrThrow(
    write.tier === 2 && write.chatOnly && write.switchable,
    'map_item is a chat-only tier 2 tool',
  );
  const mcp = aiTools.getPermittedReadOnlyAiTools(owner.userId).map((t: any) => t.name);
  assertOrThrow(
    !mcp.includes('partners_mapping_candidates') && !mcp.includes('partners_map_item'),
    'neither tool reaches local MCP',
  );
  assertOrThrow(
    settings.listSwitchableAiTools().some((t: any) => t.id === 'partners.map_item'),
    'the owner can switch map_item off',
  );

  let runCounter = 0;
  const ctx = (userId: string) => ({ userId, modelId: 'm', runId: `run-${(runCounter += 1)}` });
  const lookup = await executor.executeTool(ctx('mgr-m'), 'partners.mapping_candidates', {});
  assertOrThrow(lookup.ok, `lookup works (${JSON.stringify(lookup)})`);
  const dump = JSON.stringify(lookup.data);
  assertOrThrow(
    !/Hidden Customer|4155550177|Ring the bell|4321|KEY-NEVER/.test(dump),
    'no customer, note, pickup code or credential reaches the model',
  );
  assertOrThrow(dump.includes('prod-latte'), 'candidates carry product ids');

  // Permission mirrors the screen: reading is orders.read, mapping is orders.status.update.
  const readerRead = await executor.executeTool(ctx('reader-m'), 'partners.mapping_candidates', {});
  assertOrThrow(readerRead.ok, 'a reader can see candidates');
  const denied = await executor.executeTool(ctx('reader-m'), 'partners.map_item', {
    pending_id: held.pending_id,
    external_id: 'x1',
    product_id: 'prod-latte',
  });
  assertOrThrow(!denied.ok && denied.error.code === 'permission_denied', 'mapping is denied');

  // Prepare validates against real data and writes nothing.
  const badProduct = await executor.executeTool(ctx('mgr-m'), 'partners.map_item', {
    pending_id: held.pending_id,
    external_id: 'x1',
    product_id: 'missing',
  });
  assertOrThrow(!badProduct.ok, 'an unknown product is refused');
  const badItem = await executor.executeTool(ctx('mgr-m'), 'partners.map_item', {
    pending_id: held.pending_id,
    external_id: 'nope',
    product_id: 'prod-latte',
  });
  assertOrThrow(!badItem.ok, 'an item that is not waiting is refused');
  const badVariant = await executor.executeTool(ctx('mgr-m'), 'partners.map_item', {
    pending_id: held.pending_id,
    external_id: 'x2',
    product_id: 'prod-croissant',
    variant_id: 'var-large',
  });
  assertOrThrow(!badVariant.ok, 'a variant of another product is refused');
  const noVariant = await executor.executeTool(ctx('mgr-m'), 'partners.map_item', {
    pending_id: held.pending_id,
    external_id: 'x1',
    product_id: 'prod-latte',
  });
  assertOrThrow(!noVariant.ok, 'a product with variants needs one before approval');
  // A switched-off size is neither suggested nor offered for approval.
  db.prepare("UPDATE product_variants SET is_active = 0 WHERE id = 'var-large'").run();
  const without = suggestions.suggestItemMappings(db);
  assertEqualOrThrow(
    without.suggestions.find((s: any) => s.external_id === 'x1').candidates[0].variant_id,
    null,
    'a switched-off size is not suggested',
  );
  const offSize = await executor.executeTool(ctx('mgr-m'), 'partners.map_item', {
    pending_id: held.pending_id,
    external_id: 'x1',
    product_id: 'prod-latte',
    variant_id: 'var-large',
  });
  assertOrThrow(!offSize.ok, 'a switched-off size is refused before approval');
  db.prepare("UPDATE product_variants SET is_active = 1 WHERE id = 'var-large'").run();
  assertEqualOrThrow(mappings(), 0, 'refusals wrote nothing');

  const convFor = new Set<string>();
  const prepare = async (args: Record<string, unknown>) => {
    const c = ctx('mgr-m');
    db.prepare('DELETE FROM ai_tool_calls WHERE user_id = ?').run('mgr-m');
    const result = await executor.executeTool(c, 'partners.map_item', args);
    assertOrThrow(result.ok, `prepare works (${JSON.stringify(result)})`);
    if (!convFor.has('conv-m')) {
      db.prepare(
        "INSERT INTO ai_conversations (id,user_id,title,created_at,updated_at) VALUES ('conv-m','mgr-m','t',datetime('now'),datetime('now'))",
      ).run();
      convFor.add('conv-m');
    }
    store.bindRunToConversation(c.runId, 'conv-m', `msg-${runCounter}`);
    return result.confirmationId as string;
  };

  const first = await prepare({
    pending_id: held.pending_id,
    external_id: 'x1',
    product_id: 'prod-latte',
    variant_id: 'var-large',
  });
  assertEqualOrThrow(mappings(), 0, 'prepare maps nothing');
  const preview = JSON.parse(
    db.prepare('SELECT preview_json FROM ai_confirmations WHERE id = ?').get(first).preview_json,
  );
  assertOrThrow(
    preview.partnerItem === 'Iced Latte Large' &&
      preview.productName === 'Latte' &&
      preview.variantName === 'Large' &&
      preview.otherUnmapped === 2,
    `server-built preview (${JSON.stringify(preview)})`,
  );
  const view = await service.confirmConfirmation('mgr-m', first);
  assertOrThrow(view.status === 'executed' && view.result.orderReleased === false, 'confirmed');
  const row = db.prepare("SELECT * FROM partner_menu_mappings WHERE external_id = 'x1'").get();
  assertOrThrow(
    row.product_id === 'prod-latte' && row.variant_id === 'var-large',
    'the existing mapping table holds the match',
  );
  assertEqualOrThrow(
    db.prepare('SELECT COUNT(*) n FROM channel_orders').get().n,
    0,
    'the order stays held while items remain',
  );

  // A card that went stale (the item was mapped elsewhere) is refused, not applied twice.
  const stale = await prepare({
    pending_id: held.pending_id,
    external_id: 'x2',
    product_id: 'prod-croissant',
  });
  await inbound.resolvePendingOrder(held.pending_id, [
    { kind: 'item', external_id: 'x2', product_id: 'prod-tea' },
  ]);
  let staleRefused = false;
  try {
    await service.confirmConfirmation('mgr-m', stale);
  } catch (e: any) {
    staleRefused = e.statusCode === 409;
  }
  assertOrThrow(staleRefused, 'a stale card is refused');
  assertEqualOrThrow(
    db.prepare("SELECT product_id FROM partner_menu_mappings WHERE external_id = 'x2'").get()
      .product_id,
    'prod-tea',
    'the stale card changed nothing',
  );

  // The last match releases the order, as it does on the screen.
  const last = await prepare({
    pending_id: held.pending_id,
    external_id: 'x3',
    product_id: 'prod-croissant',
  });
  const lastPreview = JSON.parse(
    db.prepare('SELECT preview_json FROM ai_confirmations WHERE id = ?').get(last).preview_json,
  );
  assertEqualOrThrow(lastPreview.otherUnmapped, 0, 'the card says it releases the order');
  const done = await service.confirmConfirmation('mgr-m', last);
  assertOrThrow(done.status === 'executed' && done.result.orderReleased === true, 'released');
  assertEqualOrThrow(
    db.prepare('SELECT COUNT(*) n FROM channel_orders').get().n,
    1,
    'in the inbox',
  );

  // The owner's switch turns the tool off.
  settings.saveAiToolSettings({ disabledReadTools: ['partners.map_item'] });
  const off = await executor.executeTool(ctx('mgr-m'), 'partners.map_item', {
    pending_id: held.pending_id,
    external_id: 'x1',
    product_id: 'prod-latte',
  });
  assertOrThrow(!off.ok && off.error.code === 'disabled', 'a switched-off tool does not run');
  settings.saveAiToolSettings({ disabledReadTools: [] });

  console.log('ai-partner-mapping: ok');
}

main().then(
  () => process.exit(0),
  (error) => {
    console.error(error);
    process.exit(1);
  },
);
