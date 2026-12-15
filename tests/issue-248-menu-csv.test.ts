/** Behavioral coverage for issue #248: strict catalog CSV imports. */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-menu-csv-248-'));

Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron') {
    return { app: { isPackaged: true, getPath: () => testDir, getVersion: () => 'test' } };
  }
  return originalLoad.apply(this, arguments as any);
};

const {
  initTestDb,
  createApp,
  startServer,
  seedOwnerUser,
  seedCategory,
  api,
  assert,
  assertOrThrow,
  assertEqual,
  assertEqualOrThrow,
  assertIncludesOrThrow,
  getResults,
  closeDatabase,
  now,
} = require('./helpers/test-setup');
const { menuCsvRoutes } = require('../main/routes/menu-csv');
const { validateInventoryLedgerDatabase } = require('../main/db');

const PRODUCT_HEADER =
  'id,sku,name,category,price,description,cost,tax_category,tax_behavior,cashback_percent,tags,is_active';
const ADDON_HEADER = 'group_name,addon_name,price,group_required,group_min_select,group_max_select';

function productCsv(...rows: string[]): string {
  return [PRODUCT_HEADER, ...rows].join('\n');
}

function addonCsv(...rows: string[]): string {
  return [ADDON_HEADER, ...rows].join('\n');
}

function addonCsvWithHeader(header: string, ...rows: string[]): string {
  return [header, ...rows].join('\n');
}

async function fetchText(
  baseUrl: string,
  urlPath: string,
  headers: Record<string, string>,
): Promise<string> {
  const response = await (globalThis as any).fetch(baseUrl + urlPath, { headers });
  return await response.text();
}

/** Finds the exported CSV record for a group/add-on pair and returns its cells. */
function exportedRecord(csv: string, groupName: string, addonName: string): string[] | null {
  const prefix = `${groupName},${addonName},`;
  const line = csv.split('\n').find((candidate: string) => candidate.startsWith(prefix));
  return line === undefined ? null : line.split(',');
}

async function main() {
  console.log('Integration Test: Issue #248 strict catalog CSV imports');
  console.log('='.repeat(58));

  const db = initTestDb();
  const { authHeader, userId } = seedOwnerUser(db);
  seedCategory(db, 'cat-csv-248', 'CSV Category');

  const app = createApp({ '/api/menu/csv': menuCsvRoutes });
  const { baseUrl, server } = await startServer(app);

  try {
    console.log('\n─── Valid quoted CSV ───');
    const quoted = await api(baseUrl, '/api/menu/csv/import/products', {
      method: 'POST',
      body: {
        csv: productCsv(
          ',,"Quoted, Coffee","CSV Category",12.50,"He said ""hot"",\nthen served",3.25,,,2.5,"coffee,featured",yes',
          ',,"CR Product","CSV Category",12,"line1\rline2",1,,,,,yes',
          ',,"CRLF Product","CSV Category",12,"line1\r\nline2",1,,,,,yes',
        ),
      },
      headers: authHeader,
    });
    assertEqual(quoted.status, 200, 'valid quoted product CSV is accepted');
    assertEqual(quoted.data.created, 3, 'quoted products are created');
    assertEqual(quoted.data.failed, 0, 'valid quoted row is not failed');
    const quotedProduct = db
      .prepare('SELECT price, cost, description, tags FROM products WHERE name = ?')
      .get('Quoted, Coffee') as any;
    assertEqual(quotedProduct.price, 12.5, 'quoted product price is parsed completely');
    assertEqual(quotedProduct.cost, 3.25, 'quoted product cost is parsed completely');
    assertEqual(
      quotedProduct.description,
      'He said "hot",\nthen served',
      'quoted commas, quotes, and newlines are preserved',
    );
    assertEqual(
      quotedProduct.tags,
      JSON.stringify(['coffee', 'featured']),
      'quoted comma-separated tags are preserved',
    );
    const carriageReturnProduct = db
      .prepare('SELECT description FROM products WHERE name = ?')
      .get('CR Product') as any;
    assertEqual(
      carriageReturnProduct.description,
      'line1\rline2',
      'quoted carriage returns are preserved',
    );
    const carriageReturnLineFeedProduct = db
      .prepare('SELECT description FROM products WHERE name = ?')
      .get('CRLF Product') as any;
    assertEqual(
      carriageReturnLineFeedProduct.description,
      'line1\r\nline2',
      'quoted CRLF sequences are preserved exactly',
    );

    const malformedPostQuote = await api(baseUrl, '/api/menu/csv/import/products', {
      method: 'POST',
      body: {
        csv: productCsv(',,"Malformed" ,"CSV Category",10,Description,1,,,,,yes'),
      },
      headers: authHeader,
    });
    assertEqual(malformedPostQuote.status, 400, 'spaces after a closing CSV quote are rejected');
    assert(
      malformedPostQuote.data.error.includes('after closing quote'),
      'post-quote whitespace error identifies the malformed record',
    );
    assertEqual(
      db.prepare('SELECT id FROM products WHERE name = ?').get('Malformed'),
      undefined,
      'malformed post-quote row is not persisted',
    );

    console.log('\n─── Unterminated quoted row rolls back the import ───');
    const beforeMalformedCount = (db.prepare('SELECT COUNT(*) AS count FROM products').get() as any)
      .count;
    const malformed = await api(baseUrl, '/api/menu/csv/import/products', {
      method: 'POST',
      body: {
        csv: productCsv(
          ',,Should Roll Back,CSV Category,10,Description,1,,,,,yes',
          ',,Unterminated,CSV Category,11,"description never closes,1,,,,yes',
        ),
      },
      headers: authHeader,
    });
    assertEqual(malformed.status, 400, 'unterminated quoted CSV is rejected');
    assert(
      malformed.data.error.includes('unterminated'),
      'unterminated CSV error explains the malformed quote',
    );
    const afterMalformedCount = (db.prepare('SELECT COUNT(*) AS count FROM products').get() as any)
      .count;
    assertEqual(
      afterMalformedCount,
      beforeMalformedCount,
      'malformed CSV does not partially import earlier rows',
    );
    const rolledBackProduct = db
      .prepare('SELECT id FROM products WHERE name = ?')
      .get('Should Roll Back');
    assertEqual(rolledBackProduct, undefined, 'malformed CSV leaves no inserted product behind');

    console.log('\n─── Partial numeric tokens and rejected rows ───');
    const partialNumbers = await api(baseUrl, '/api/menu/csv/import/products', {
      method: 'POST',
      body: {
        csv: productCsv(
          ',,Partial Price,CSV Category,12abc,Description,1,,,,,yes',
          ',,Partial Cost,CSV Category,12,Description,5xyz,,,,,yes',
        ),
      },
      headers: authHeader,
    });
    assertEqual(
      partialNumbers.status,
      200,
      'partial numeric rows return row-level validation results',
    );
    assertEqual(partialNumbers.data.created, 0, 'partial numeric rows are not created');
    assertEqual(partialNumbers.data.failed, 2, 'each partial numeric row is counted as failed');
    assert(
      partialNumbers.data.errors.some((error: string) => error.includes('invalid price "12abc"')),
      'partial price token is rejected',
    );
    assert(
      partialNumbers.data.errors.some((error: string) => error.includes('invalid cost "5xyz"')),
      'partial cost token is rejected',
    );

    const mixedRows = await api(baseUrl, '/api/menu/csv/import/products', {
      method: 'POST',
      body: {
        csv: productCsv(
          ',,Valid Beside Failure,CSV Category,13,Description,2,,,,,yes',
          ',,Rejected Beside Valid,CSV Category,14abc,Description,2,,,,,yes',
        ),
      },
      headers: authHeader,
    });
    assertEqual(mixedRows.data.created, 1, 'a valid row still imports beside a rejected row');
    assertEqual(mixedRows.data.failed, 1, 'the rejected row is counted separately');
    assert(
      db.prepare('SELECT id FROM products WHERE name = ?').get('Valid Beside Failure'),
      'valid row persisted beside the failed row',
    );
    assertEqual(
      db.prepare('SELECT id FROM products WHERE name = ?').get('Rejected Beside Valid'),
      undefined,
      'rejected row did not persist',
    );

    console.log('\n─── Invalid monetary values ───');
    const invalidMoney = await api(baseUrl, '/api/menu/csv/import/products', {
      method: 'POST',
      body: {
        csv: productCsv(
          ',,Negative Price,CSV Category,-1,Description,1,,,,,yes',
          ',,NaN Price,CSV Category,NaN,Description,1,,,,,yes',
          ',,Infinity Price,CSV Category,Infinity,Description,1,,,,,yes',
          ',,Empty Price,CSV Category,,Description,1,,,,,yes',
          ',,Negative Cost,CSV Category,15,Description,-1,,,,,yes',
        ),
      },
      headers: authHeader,
    });
    assertEqual(invalidMoney.data.created, 0, 'invalid monetary rows are not created');
    assertEqual(
      invalidMoney.data.failed,
      5,
      'negative, non-finite, and empty money values are counted as failures',
    );
    assert(
      invalidMoney.data.errors.some((error: string) => error.includes('invalid price "-1"')),
      'negative product price is rejected',
    );
    assert(
      invalidMoney.data.errors.some((error: string) => error.includes('invalid price "NaN"')),
      'NaN product price is rejected',
    );
    assert(
      invalidMoney.data.errors.some((error: string) => error.includes('invalid price "Infinity"')),
      'Infinity product price is rejected',
    );
    assert(
      invalidMoney.data.errors.some((error: string) => error.includes('invalid price ""')),
      'empty product price is rejected',
    );
    assert(
      invalidMoney.data.errors.some((error: string) => error.includes('invalid cost "-1"')),
      'negative product cost is rejected',
    );

    const invalidAddonMoney = await api(baseUrl, '/api/menu/csv/import/addons', {
      method: 'POST',
      body: {
        csv: addonCsv(
          'Invalid Money,Negative,-1,no,0,1',
          'Invalid Money,NaN,NaN,no,0,1',
          'Invalid Money,Infinity,Infinity,no,0,1',
          'Invalid Money,Empty,,no,0,1',
        ),
      },
      headers: authHeader,
    });
    assertEqual(
      invalidAddonMoney.data.addons_created,
      0,
      'invalid addon monetary rows are not created',
    );
    assertEqual(
      invalidAddonMoney.data.failed,
      4,
      'invalid addon monetary rows are counted as failures',
    );
    assert(
      invalidAddonMoney.data.errors.some((error: string) => error.includes('invalid price "-1"')),
      'negative addon price is rejected',
    );
    assert(
      invalidAddonMoney.data.errors.some((error: string) => error.includes('invalid price "NaN"')),
      'NaN addon price is rejected',
    );
    assert(
      invalidAddonMoney.data.errors.some((error: string) =>
        error.includes('invalid price "Infinity"'),
      ),
      'Infinity addon price is rejected',
    );
    assert(
      invalidAddonMoney.data.errors.some((error: string) => error.includes('invalid price ""')),
      'empty addon price is rejected',
    );

    console.log('\n─── Reactivation counters ───');
    db.prepare(
      `INSERT INTO addon_groups (id, name, is_required, min_selection, max_selection, is_active, sort_order, created_at, updated_at)
       VALUES (?, ?, 0, 0, 1, 0, 0, ?, ?)`,
    ).run('group-csv-248-reactivate', 'CSV Reactivation Group', now(), now());
    db.prepare(
      `INSERT INTO addons (id, addon_group_id, name, price, is_active, sort_order, created_at, updated_at)
       VALUES (?, ?, ?, ?, 0, 0, ?, ?)`,
    ).run(
      'addon-csv-248-reactivate',
      'group-csv-248-reactivate',
      'CSV Reactivation Addon',
      3,
      now(),
      now(),
    );

    const reactivated = await api(baseUrl, '/api/menu/csv/import/addons', {
      method: 'POST',
      body: { csv: addonCsv('CSV Reactivation Group,CSV Reactivation Addon,7.5,no,0,1') },
      headers: authHeader,
    });
    assertEqual(reactivated.status, 200, 'inactive addon records can be reactivated');
    assertEqual(reactivated.data.groups_created, 0, 'reactivated group is not counted as created');
    assertEqual(reactivated.data.addons_created, 0, 'reactivated addon is not counted as created');
    assertEqual(reactivated.data.groups_reactivated, 1, 'reactivated group has its own counter');
    assertEqual(reactivated.data.addons_reactivated, 1, 'reactivated addon has its own counter');
    assertEqual(
      reactivated.data.reactivated,
      2,
      'aggregate reactivation counter reports both entities',
    );
    assertEqual(reactivated.data.failed, 0, 'reactivation import has no failures');
    const activeGroup = db
      .prepare('SELECT is_active FROM addon_groups WHERE id = ?')
      .get('group-csv-248-reactivate') as any;
    const activeAddon = db
      .prepare('SELECT is_active, price FROM addons WHERE id = ?')
      .get('addon-csv-248-reactivate') as any;
    assertEqual(activeGroup.is_active, 1, 'reactivated group is active');
    assertEqual(activeAddon.is_active, 1, 'reactivated addon is active');
    assertEqual(activeAddon.price, 7.5, 'reactivated addon price is updated');

    const updatedGroup = await api(baseUrl, '/api/menu/csv/import/addons', {
      method: 'POST',
      body: { csv: addonCsv('CSV Reactivation Group,Updated Addon,8,yes,0,2') },
      headers: authHeader,
    });
    assertEqual(
      updatedGroup.data.groups_updated,
      1,
      'existing group settings are reported as updated',
    );
    const updatedGroupRow = db
      .prepare('SELECT is_required, max_selection FROM addon_groups WHERE id = ?')
      .get('group-csv-248-reactivate') as any;
    assertEqual(updatedGroupRow.is_required, 1, 'existing group required setting is updated');
    assertEqual(updatedGroupRow.max_selection, 2, 'existing group maximum selection is updated');

    db.prepare(
      `INSERT INTO addon_groups (id, name, is_required, min_selection, max_selection, is_active, sort_order, created_at, updated_at)
       VALUES (?, ?, 0, 0, 3, 1, 0, ?, ?)`,
    ).run('group-csv-248-partial', 'CSV Partial Bounds Group', now(), now());
    db.prepare(
      `INSERT INTO addons (id, addon_group_id, name, price, is_active, sort_order, created_at, updated_at)
       VALUES (?, ?, ?, ?, 1, 0, ?, ?)`,
    ).run(
      'addon-csv-248-partial-existing',
      'group-csv-248-partial',
      'Existing Partial Addon',
      2,
      now(),
      now(),
    );
    const partialBounds = await api(baseUrl, '/api/menu/csv/import/addons', {
      method: 'POST',
      body: {
        csv: addonCsvWithHeader(
          'group_name,addon_name,price,group_min_select',
          'CSV Partial Bounds Group,New Partial Addon,4,2',
        ),
      },
      headers: authHeader,
    });
    assertEqual(partialBounds.status, 200, 'partial group settings use the existing maximum');
    assertEqual(
      partialBounds.data.addons_created,
      1,
      'partial group settings allow the valid new addon',
    );
    assertEqual(
      partialBounds.data.failed,
      0,
      'partial group settings are not rejected by parser defaults',
    );
    const partialBoundsRow = db
      .prepare('SELECT min_selection, max_selection FROM addon_groups WHERE id = ?')
      .get('group-csv-248-partial') as any;
    assertEqual(partialBoundsRow.min_selection, 2, 'partial group minimum is updated');
    assertEqual(partialBoundsRow.max_selection, 3, 'omitted group maximum is preserved');

    db.prepare(
      `INSERT INTO addon_groups (id, name, is_required, min_selection, max_selection, is_active, sort_order, created_at, updated_at)
       VALUES (?, ?, 0, 0, 1, 1, 0, ?, ?)`,
    ).run('group-csv-248-existing-invalid', 'CSV Existing Invalid Bounds', now(), now());
    db.prepare(
      `INSERT INTO addons (id, addon_group_id, name, price, is_active, sort_order, created_at, updated_at)
       VALUES (?, ?, ?, ?, 1, 0, ?, ?)`,
    ).run(
      'addon-csv-248-existing-invalid',
      'group-csv-248-existing-invalid',
      'Only Existing Addon',
      2,
      now(),
      now(),
    );
    const existingInvalidBounds = await api(baseUrl, '/api/menu/csv/import/addons', {
      method: 'POST',
      body: { csv: addonCsv('CSV Existing Invalid Bounds,Only Existing Addon,5,no,2,2') },
      headers: authHeader,
    });
    assertEqual(
      existingInvalidBounds.data.failed,
      1,
      'existing groups reject impossible final selection bounds',
    );
    assert(
      existingInvalidBounds.data.errors[0].includes('final number of active add-ons'),
      'final-count bound error identifies the effective active count',
    );
    const unchangedInvalidGroup = db
      .prepare('SELECT min_selection, max_selection FROM addon_groups WHERE id = ?')
      .get('group-csv-248-existing-invalid') as any;
    assertEqual(
      unchangedInvalidGroup.min_selection,
      0,
      'existing invalid group settings are not mutated',
    );
    assertEqual(
      unchangedInvalidGroup.max_selection,
      1,
      'existing invalid group maximum is not mutated',
    );

    const invalidBounds = await api(baseUrl, '/api/menu/csv/import/addons', {
      method: 'POST',
      body: { csv: addonCsv('Invalid Bounds,Impossible,1,no,2,1') },
      headers: authHeader,
    });
    assertEqual(invalidBounds.data.failed, 1, 'invalid group selection bounds are rejected');
    assert(
      invalidBounds.data.errors[0].includes('must not exceed'),
      'selection-bound error identifies the invalid relationship',
    );
    assertEqual(
      db.prepare('SELECT COUNT(*) AS count FROM addon_groups WHERE name = ?').get('Invalid Bounds')
        .count,
      0,
      'invalid group bounds do not create a group',
    );

    const skippedActive = await api(baseUrl, '/api/menu/csv/import/addons', {
      method: 'POST',
      body: { csv: addonCsv('CSV Reactivation Group,CSV Reactivation Addon,8,no,0,1') },
      headers: authHeader,
    });
    assertEqual(
      skippedActive.data.groups_reactivated,
      0,
      'active group is not reported as reactivated',
    );
    assertEqual(
      skippedActive.data.addons_reactivated,
      0,
      'active addon is not reported as reactivated',
    );
    assertEqual(skippedActive.data.skipped, 0, 'active addon with a changed price is not skipped');
    assertEqual(skippedActive.data.addons_updated, 1, 'active addon price is updated in place');
    assertEqual(
      db.prepare('SELECT price FROM addons WHERE name = ?').get('CSV Reactivation Addon').price,
      8,
      'active addon price is persisted',
    );
    const unchangedActive = await api(baseUrl, '/api/menu/csv/import/addons', {
      method: 'POST',
      body: { csv: addonCsv('CSV Reactivation Group,CSV Reactivation Addon,8,no,0,1') },
      headers: authHeader,
    });
    assertEqual(unchangedActive.data.skipped, 1, 'an unchanged active addon row is skipped');
    assertEqual(unchangedActive.data.addons_updated, 0, 'an unchanged row is not reported updated');

    console.log('\n─── Add-on CSV round trip: threshold and stock update in place ───');
    const upsertSeed = await api(baseUrl, '/api/menu/csv/import/addons', {
      method: 'POST',
      body: {
        csv: addonCsvWithHeader(
          `${ADDON_HEADER},track_inventory,stock_quantity,low_stock_threshold`,
          'Upsert Group,Upsert Addon,5,no,0,1,yes,20,2',
        ),
      },
      headers: authHeader,
    });
    assertEqualOrThrow(upsertSeed.data.addons_created, 1, 'round-trip add-on is created');
    const upsertEdit = await api(baseUrl, '/api/menu/csv/import/addons', {
      method: 'POST',
      body: {
        csv: addonCsvWithHeader(
          `${ADDON_HEADER},track_inventory,stock_quantity,low_stock_threshold`,
          'Upsert Group,Upsert Addon,6,no,0,1,yes,35,7',
        ),
      },
      headers: authHeader,
    });
    assertEqualOrThrow(upsertEdit.data.addons_updated, 1, 'edited active add-on is updated');
    const upsertRow = db
      .prepare('SELECT id, price, stock_quantity, low_stock_threshold FROM addons WHERE name = ?')
      .get('Upsert Addon') as any;
    assertEqualOrThrow(upsertRow.price, 6, 'price is updated');
    assertEqualOrThrow(upsertRow.low_stock_threshold, 7, 'threshold is updated');
    assertEqualOrThrow(upsertRow.stock_quantity, 35, 'stock is updated');
    const adjustment = db
      .prepare(
        `SELECT quantity_delta, reference_type FROM inventory_movements
         WHERE addon_id = ? ORDER BY rowid DESC LIMIT 1`,
      )
      .get(upsertRow.id) as any;
    assertEqualOrThrow(
      adjustment.quantity_delta,
      15,
      'stock change is recorded as a ledger movement',
    );
    assertEqualOrThrow(
      adjustment.reference_type,
      'manual_adjustment',
      'stock change is a manual adjustment',
    );

    console.log('\n─── Add-on inventory columns: legacy sheets stay importable ───');
    // A spreadsheet exported before add-on stock existed must still import, and
    // must land untracked: a file that never mentioned stock must not invent a
    // stock pool a merchant never counted.
    const legacyImport = await api(baseUrl, '/api/menu/csv/import/addons', {
      method: 'POST',
      body: { csv: addonCsv('Legacy Sheet Group,Legacy Sheet Addon,9,no,0,1') },
      headers: authHeader,
    });
    assertEqualOrThrow(legacyImport.status, 200, 'a pre-inventory add-on CSV still imports');
    assertEqualOrThrow(legacyImport.data.addons_created, 1, 'the legacy add-on row is created');
    assertEqualOrThrow(
      legacyImport.data.failed,
      0,
      'the legacy add-on row is not reported as failed',
    );
    const legacyRow = db
      .prepare('SELECT track_inventory, stock_quantity FROM addons WHERE name = ?')
      .get('Legacy Sheet Addon') as any;
    assertEqualOrThrow(
      legacyRow.track_inventory,
      0,
      'a CSV without the inventory columns defaults to untracked',
    );
    assertEqualOrThrow(
      legacyRow.stock_quantity,
      0,
      'a CSV without the inventory columns defaults to zero stock',
    );

    console.log('\n─── Add-on inventory columns: stock lands as a ledger movement ───');
    const trackedImport = await api(baseUrl, '/api/menu/csv/import/addons', {
      method: 'POST',
      body: {
        csv: addonCsvWithHeader(
          `${ADDON_HEADER},track_inventory,stock_quantity`,
          'Stock Group,Tracked Addon,12,no,0,1,yes,50',
        ),
      },
      headers: authHeader,
    });
    assertEqualOrThrow(trackedImport.status, 200, 'an add-on CSV carrying stock columns imports');
    assertEqualOrThrow(trackedImport.data.addons_created, 1, 'the tracked add-on row is created');
    assertEqualOrThrow(
      trackedImport.data.failed,
      0,
      'the tracked add-on row is not reported as failed',
    );
    const trackedRow = db
      .prepare('SELECT id, track_inventory, stock_quantity FROM addons WHERE name = ?')
      .get('Tracked Addon') as any;
    assertEqualOrThrow(trackedRow.track_inventory, 1, 'track_inventory imports as tracked');
    assertEqualOrThrow(trackedRow.stock_quantity, 50, 'stock_quantity imports onto the new add-on');

    // The decisive assertion for a catalog write: stock must not land as a bare
    // column update. It has to arrive as a movement the restore validator can
    // reconcile, attributed to the operator who ran the import.
    const openingMovement = db
      .prepare(
        `SELECT quantity_delta, movement_type, reference_type, actor_user_id, stock_after, product_id
       FROM inventory_movements WHERE addon_id = ?`,
      )
      .get(trackedRow.id) as any;
    assertEqualOrThrow(
      openingMovement.quantity_delta,
      50,
      'the imported stock is recorded as a movement delta',
    );
    assertEqualOrThrow(
      openingMovement.movement_type,
      'adjustment',
      'the imported stock is an adjustment movement',
    );
    assertEqualOrThrow(
      openingMovement.reference_type,
      'opening_balance',
      'a newly created add-on opens its balance',
    );
    assertEqualOrThrow(
      openingMovement.stock_after,
      50,
      'the movement records the imported stock level',
    );
    assertEqualOrThrow(
      openingMovement.actor_user_id,
      userId,
      'the movement is attributed to the importing operator',
    );
    assertEqualOrThrow(openingMovement.product_id, null, 'an add-on movement names no product');
    assertEqualOrThrow(
      validateInventoryLedgerDatabase(db),
      null,
      'imported add-on stock reconciles with its movement history',
    );

    const invalidStock = await api(baseUrl, '/api/menu/csv/import/addons', {
      method: 'POST',
      body: {
        csv: addonCsvWithHeader(
          `${ADDON_HEADER},track_inventory,stock_quantity`,
          'Stock Group,Negative Stock,5,no,0,1,yes,-3',
          'Stock Group,Text Stock,5,no,0,1,yes,lots',
        ),
      },
      headers: authHeader,
    });
    assertEqualOrThrow(
      invalidStock.data.failed,
      2,
      'negative and non-numeric stock are counted as failures',
    );
    assert(
      invalidStock.data.errors.some((error: string) =>
        error.includes('invalid stock_quantity "-3"'),
      ),
      'negative add-on stock is rejected',
    );
    assert(
      invalidStock.data.errors.some((error: string) =>
        error.includes('invalid stock_quantity "lots"'),
      ),
      'non-numeric add-on stock is rejected',
    );
    assertEqualOrThrow(
      db.prepare('SELECT id FROM addons WHERE name = ?').get('Negative Stock'),
      undefined,
      'a row rejected for stock is not persisted',
    );

    console.log('\n─── Add-on inventory columns: a legacy sheet never strips a stock pool ───');
    db.prepare('UPDATE addons SET is_active = 0 WHERE id = ?').run(trackedRow.id);
    const legacyReactivate = await api(baseUrl, '/api/menu/csv/import/addons', {
      method: 'POST',
      body: { csv: addonCsv('Stock Group,Tracked Addon,12,no,0,1') },
      headers: authHeader,
    });
    assertEqualOrThrow(
      legacyReactivate.data.addons_reactivated,
      1,
      'the deactivated tracked add-on reactivates',
    );
    const reactivatedRow = db
      .prepare('SELECT track_inventory, stock_quantity FROM addons WHERE id = ?')
      .get(trackedRow.id) as any;
    assertEqualOrThrow(
      reactivatedRow.track_inventory,
      1,
      'a legacy reactivation preserves existing tracking',
    );
    assertEqualOrThrow(
      reactivatedRow.stock_quantity,
      50,
      'a legacy reactivation preserves existing stock',
    );
    assertEqualOrThrow(
      validateInventoryLedgerDatabase(db),
      null,
      'a legacy reactivation leaves the add-on ledger reconcilable',
    );

    console.log('\n─── Add-on inventory columns: export and round trip ───');
    const exported = await fetchText(baseUrl, '/api/menu/csv/export/addons', authHeader);
    const exportHeader = exported.split('\n')[0];
    assertIncludesOrThrow(
      exportHeader,
      'track_inventory',
      'the add-on export carries a track_inventory column',
    );
    assertIncludesOrThrow(
      exportHeader,
      'stock_quantity',
      'the add-on export carries a stock_quantity column',
    );
    assertIncludesOrThrow(
      exportHeader,
      'low_stock_threshold',
      'the add-on export carries a low_stock_threshold column',
    );
    const exportedTracked = exportedRecord(exported, 'Stock Group', 'Tracked Addon');
    assertEqualOrThrow(
      exportedTracked === null ? null : exportedTracked[6],
      'yes',
      'the export marks a tracked add-on as tracked',
    );
    assertEqualOrThrow(
      exportedTracked === null ? null : exportedTracked[7],
      '50',
      'the export carries the add-on stock level',
    );
    assertEqualOrThrow(
      exportedTracked === null ? null : exportedTracked[8],
      '0',
      'the export carries the default low stock threshold',
    );
    const exportedLegacy = exportedRecord(exported, 'Legacy Sheet Group', 'Legacy Sheet Addon');
    assertEqualOrThrow(
      exportedLegacy === null ? null : exportedLegacy[6],
      'no',
      'the export marks an untracked add-on as untracked',
    );
    assertEqualOrThrow(
      exportedLegacy === null ? null : exportedLegacy[7],
      '0',
      'the export carries zero stock for an untracked add-on',
    );
    assertEqualOrThrow(
      exportedLegacy === null ? null : exportedLegacy[8],
      '0',
      'the export carries zero threshold for an untracked add-on',
    );

    // Round trip: the exported header is the new format, so re-importing it must
    // rebuild the same stock pool on a fresh add-on rather than losing it.
    const roundTrip = await api(baseUrl, '/api/menu/csv/import/addons', {
      method: 'POST',
      body: {
        csv: [exportHeader, 'Round Trip Group,Round Trip Addon,12,no,0,1,yes,50,5'].join('\n'),
      },
      headers: authHeader,
    });
    assertEqualOrThrow(
      roundTrip.data.addons_created,
      1,
      'an exported-format row re-imports as a new add-on',
    );
    const roundTripRow = db
      .prepare(
        'SELECT id, track_inventory, stock_quantity, low_stock_threshold FROM addons WHERE name = ?',
      )
      .get('Round Trip Addon') as any;
    assertEqualOrThrow(roundTripRow.track_inventory, 1, 'the round trip preserves tracking');
    assertEqualOrThrow(roundTripRow.stock_quantity, 50, 'the round trip preserves stock');
    assertEqualOrThrow(
      roundTripRow.low_stock_threshold,
      5,
      'the round trip preserves low stock threshold',
    );
    assertEqualOrThrow(
      validateInventoryLedgerDatabase(db),
      null,
      'a round-tripped add-on reconciles with its movement history',
    );

    console.log('\n─── Unrecognized product ID fallback and round trip ───');
    const existingProdId = 'prod-exist-1';
    db.prepare(
      `INSERT INTO products (id, name, category_id, price, description, cost, tax_type, tax_rate,
       cb_percent, tags, is_active, sku, sort_order, created_at, updated_at)
       VALUES (?, 'Existing Coffee', 'cat-csv-248', 10, 'Existing desc', 4, 'none', 0, NULL, NULL, 1, 'SKU-EXIST', 0, ?, ?)`,
    ).run(existingProdId, now(), now());

    const importWithIds = await api(baseUrl, '/api/menu/csv/import/products', {
      method: 'POST',
      body: {
        csv: productCsv(
          `${existingProdId},SKU-EXIST,Existing Coffee,CSV Category,15,Updated desc,5,,,,,yes`,
          'unrecognized-external-id,SKU-NEW,New Fallback Product,CSV Category,20,Fallback desc,8,,,,,yes',
        ),
      },
      headers: authHeader,
    });
    assertEqualOrThrow(
      importWithIds.status,
      200,
      'import with existing and unrecognized IDs succeeds',
    );
    assertEqualOrThrow(importWithIds.data.updated, 1, 'existing ID updates the product');
    assertEqualOrThrow(
      importWithIds.data.created,
      1,
      'unrecognized ID falls through to create the product',
    );
    assertEqualOrThrow(importWithIds.data.failed, 0, 'unrecognized ID is not failed');

    const updatedRow = db
      .prepare('SELECT price, description, cost FROM products WHERE id = ?')
      .get(existingProdId) as any;
    assertEqualOrThrow(updatedRow.price, 15, 'existing product price is updated');
    assertEqualOrThrow(
      updatedRow.description,
      'Updated desc',
      'existing product description is updated',
    );

    const createdRow = db
      .prepare('SELECT id, name, price, sku FROM products WHERE name = ?')
      .get('New Fallback Product') as any;
    assertEqualOrThrow(
      createdRow !== undefined,
      true,
      'fallback product is inserted into database',
    );
    assertEqualOrThrow(createdRow.sku, 'SKU-NEW', 'fallback product preserves sku');
    assertEqualOrThrow(
      createdRow.id !== 'unrecognized-external-id',
      true,
      'fallback product receives a generated short id',
    );

    const duplicateImport = await api(baseUrl, '/api/menu/csv/import/products', {
      method: 'POST',
      body: {
        csv: productCsv(
          'unrecognized-external-id,SKU-NEW,New Fallback Product,CSV Category,20,Fallback desc,8,,,,,yes',
        ),
      },
      headers: authHeader,
    });
    assertEqualOrThrow(duplicateImport.status, 200, 'duplicate re-import succeeds');
    assertEqualOrThrow(
      duplicateImport.data.skipped,
      1,
      'duplicate product by name and category is skipped',
    );
    assertEqualOrThrow(duplicateImport.data.created, 0, 'no duplicate product is created');

    console.log('\n─── CSV resource bounds ───');
    const tooManyCells = await api(baseUrl, '/api/menu/csv/import/products', {
      method: 'POST',
      body: { csv: 'name,' + Array.from({ length: 64 }, () => 'extra').join(',') + '\nBounded' },
      headers: authHeader,
    });
    assertEqual(tooManyCells.status, 400, 'rows over the cell bound are rejected');
    assert(
      tooManyCells.data.error.includes('cell'),
      'cell-bound error identifies the resource limit',
    );

    const tooLongCell = await api(baseUrl, '/api/menu/csv/import/products', {
      method: 'POST',
      body: { csv: 'name\n' + 'x'.repeat(10_001) },
      headers: authHeader,
    });
    assertEqual(tooLongCell.status, 400, 'cells over the value bound are rejected');
    assert(
      tooLongCell.data.error.includes('length'),
      'value-bound error identifies the resource limit',
    );

    console.log('\n─── Multi-cycle quote-v1 export/import round trips ───');
    const roundTripCategories = [
      {
        id: 'cat-rt-eq',
        name: '=Equals Category',
        desc: '-Minus description',
        color: 'blue',
        icon: '☕',
        sort: 10,
      },
      {
        id: 'cat-rt-plus',
        name: '+Plus, Category',
        desc: '@At description,\nwith newline',
        color: 'green',
        icon: '🍔',
        sort: 11,
      },
      {
        id: 'cat-rt-minus',
        name: '-Minus Category',
        desc: '=Formula desc',
        color: 'pink',
        icon: '🍰',
        sort: 12,
      },
      {
        id: 'cat-rt-at',
        name: '@At Category',
        desc: '+Plus desc',
        color: 'amber',
        icon: '🎁',
        sort: 13,
      },
      {
        id: 'cat-rt-ws',
        name: ' =Space Formula Category',
        desc: '\t+Tab Formula Desc',
        color: 'blue',
        icon: '☕',
        sort: 14,
      },
      {
        id: 'cat-rt-quote',
        name: "'Chef's Category",
        desc: '\'Genuine quote, "quoted"\r\ndesc',
        color: 'green',
        icon: '🍔',
        sort: 15,
      },
      {
        id: 'cat-rt-qformula',
        name: "'+Quoted Formula Category",
        desc: "''Double Quoted Desc",
        color: 'pink',
        icon: '🍰',
        sort: 16,
      },
    ];
    for (const c of roundTripCategories) {
      db.prepare(
        `INSERT INTO categories (id, name, slug, description, color, icon, sort_order, is_active, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      ).run(c.id, c.name, c.id, c.desc, c.color, c.icon, c.sort, now(), now());
    }

    const roundTripProducts = [
      {
        id: 'prod-rt-eq',
        catId: 'cat-rt-eq',
        sku: '=SKU-EQ',
        name: '=Combo Deal',
        price: 11,
        desc: '+Rich, "bold"\nflavor',
        cost: 4,
        tags: ['=tag-eq', 'featured'],
      },
      {
        id: 'prod-rt-plus',
        catId: 'cat-rt-plus',
        sku: '+SKU-PLUS',
        name: '+Special Curry, Large',
        price: 14.5,
        desc: '-Spiced\r\ncurry',
        cost: 5,
        tags: ['+tag-plus'],
      },
      {
        id: 'prod-rt-minus',
        catId: 'cat-rt-minus',
        sku: '-SKU-MINUS',
        name: '-Discount Tea',
        price: 6,
        desc: '@Tea note',
        cost: 2,
        tags: ['-tag-minus'],
      },
      {
        id: 'prod-rt-at',
        catId: 'cat-rt-at',
        sku: '@SKU-AT',
        name: '@House Special',
        price: 18,
        desc: '=House note',
        cost: 7,
        tags: ['@tag-at'],
      },
      {
        id: 'prod-rt-ws-space',
        catId: 'cat-rt-ws',
        sku: ' +SKU-SPACE',
        name: ' =Space Formula Roast',
        price: 9,
        desc: ' -Space desc',
        cost: 3,
        tags: ['veg'],
      },
      {
        id: 'prod-rt-ws-tab',
        catId: 'cat-rt-ws',
        sku: '\t@SKU-TAB',
        name: '\t+Tab Formula Espresso',
        price: 9.5,
        desc: '\n=Newline Formula Desc',
        cost: 3,
        tags: ['veg'],
      },
      {
        id: 'prod-rt-quote',
        catId: 'cat-rt-quote',
        sku: "'SKU-QUOTE",
        name: '\'Chef\'s Signature, "Hot"\nBurger',
        price: 21,
        desc: "'Authentic recipe",
        cost: 8,
        tags: ["'chef-tag"],
      },
      {
        id: 'prod-rt-qformula',
        catId: 'cat-rt-qformula',
        sku: "'+SKU-QF",
        name: "'+Literal Escaped Plus",
        price: 16,
        desc: "''Double Apostrophe Note",
        cost: 6,
        tags: ["'+literal-tag"],
      },
      {
        id: 'prod-rt-qws',
        catId: 'cat-rt-qformula',
        sku: "' =SKU-QWS",
        name: "' =Literal Space Formula",
        price: 17,
        desc: "''@Double Quote At",
        cost: 6,
        tags: ['veg'],
      },
    ];
    for (const p of roundTripProducts) {
      db.prepare(
        `INSERT INTO products (id, name, category_id, price, description, cost, tax_type, tax_rate,
         cb_percent, tags, is_active, sku, sort_order, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'none', 0, NULL, ?, 1, ?, 0, ?, ?)`,
      ).run(
        p.id,
        p.name,
        p.catId,
        p.price,
        p.desc,
        p.cost,
        JSON.stringify(p.tags),
        p.sku,
        now(),
        now(),
      );
    }

    const roundTripAddons = [
      {
        groupId: 'ag-rt-eq',
        groupName: '=Formula Group',
        addonId: 'ad-rt-plus',
        addonName: '+Extra Spice, Hot',
        price: 2,
      },
      {
        groupId: 'ag-rt-minus',
        groupName: '-Minus Group',
        addonId: 'ad-rt-at',
        addonName: '@House Drizzle',
        price: 3,
      },
      {
        groupId: 'ag-rt-ws',
        groupName: ' =Space Group',
        addonId: 'ad-rt-ws',
        addonName: '\t+Tab Addon',
        price: 1.5,
      },
      {
        groupId: 'ag-rt-quote',
        groupName: "'Chef's Addons",
        addonId: 'ad-rt-quote',
        addonName: "'Artisan Cheese",
        price: 4,
      },
      {
        groupId: 'ag-rt-qf',
        groupName: "'+Quoted Formula Group",
        addonId: 'ad-rt-qf',
        addonName: "''Double Apostrophe Addon",
        price: 2.5,
      },
    ];
    for (const a of roundTripAddons) {
      db.prepare(
        `INSERT INTO addon_groups (id, name, is_required, min_selection, max_selection, is_active, sort_order, created_at, updated_at)
         VALUES (?, ?, 0, 0, 1, 1, 0, ?, ?)`,
      ).run(a.groupId, a.groupName, now(), now());
      db.prepare(
        `INSERT INTO addons (id, addon_group_id, name, price, is_active, sort_order, created_at, updated_at)
         VALUES (?, ?, ?, ?, 1, 0, ?, ?)`,
      ).run(a.addonId, a.groupId, a.addonName, a.price, now(), now());
    }
    db.prepare(
      `INSERT INTO addon_group_product (product_id, addon_group_id) VALUES (?, ?), (?, ?)`,
    ).run('prod-rt-plus', 'ag-rt-eq', 'prod-rt-quote', 'ag-rt-quote');

    const initialCatCount = (
      db.prepare('SELECT COUNT(*) AS count FROM categories WHERE deleted_at IS NULL').get() as any
    ).count;
    const initialProdCount = (
      db.prepare('SELECT COUNT(*) AS count FROM products WHERE deleted_at IS NULL').get() as any
    ).count;
    const initialGroupCount = (
      db.prepare('SELECT COUNT(*) AS count FROM addon_groups').get() as any
    ).count;
    const initialAddonCount = (db.prepare('SELECT COUNT(*) AS count FROM addons').get() as any)
      .count;

    for (let cycle = 1; cycle <= 3; cycle++) {
      const catExportCsv = await fetchText(baseUrl, '/api/menu/csv/export/categories', authHeader);
      const prodExportCsv = await fetchText(baseUrl, '/api/menu/csv/export/products', authHeader);
      const addonExportCsv = await fetchText(baseUrl, '/api/menu/csv/export/addons', authHeader);

      assertIncludesOrThrow(
        catExportCsv.split('\n')[0],
        'flo_csv_encoding',
        `cycle ${cycle}: categories export header includes flo_csv_encoding`,
      );
      assertIncludesOrThrow(
        prodExportCsv.split('\n')[0],
        'flo_csv_encoding',
        `cycle ${cycle}: products export header includes flo_csv_encoding`,
      );
      assertIncludesOrThrow(
        addonExportCsv.split('\n')[0],
        'flo_csv_encoding',
        `cycle ${cycle}: addons export header includes flo_csv_encoding`,
      );

      const catImportRes = await api(baseUrl, '/api/menu/csv/import/categories', {
        method: 'POST',
        body: { csv: catExportCsv },
        headers: authHeader,
      });
      assertEqualOrThrow(catImportRes.status, 200, `cycle ${cycle}: categories re-import succeeds`);
      assertEqualOrThrow(
        catImportRes.data.created,
        0,
        `cycle ${cycle}: categories re-import creates no duplicates`,
      );
      assertEqualOrThrow(
        catImportRes.data.failed,
        0,
        `cycle ${cycle}: categories re-import has no failures`,
      );

      const prodImportRes = await api(baseUrl, '/api/menu/csv/import/products', {
        method: 'POST',
        body: { csv: prodExportCsv },
        headers: authHeader,
      });
      assertEqualOrThrow(prodImportRes.status, 200, `cycle ${cycle}: products re-import succeeds`);
      assertEqualOrThrow(
        prodImportRes.data.created,
        0,
        `cycle ${cycle}: products re-import creates no duplicates`,
      );
      assertEqualOrThrow(
        prodImportRes.data.failed,
        0,
        `cycle ${cycle}: products re-import has no failures`,
      );

      const addonImportRes = await api(baseUrl, '/api/menu/csv/import/addons', {
        method: 'POST',
        body: { csv: addonExportCsv },
        headers: authHeader,
      });
      assertEqualOrThrow(addonImportRes.status, 200, `cycle ${cycle}: addons re-import succeeds`);
      assertEqualOrThrow(
        addonImportRes.data.groups_created,
        0,
        `cycle ${cycle}: addons re-import creates no duplicate groups`,
      );
      assertEqualOrThrow(
        addonImportRes.data.addons_created,
        0,
        `cycle ${cycle}: addons re-import creates no duplicate addons`,
      );
      assertEqualOrThrow(
        addonImportRes.data.failed,
        0,
        `cycle ${cycle}: addons re-import has no failures`,
      );
    }

    assertEqualOrThrow(
      (db.prepare('SELECT COUNT(*) AS count FROM categories WHERE deleted_at IS NULL').get() as any)
        .count,
      initialCatCount,
      'category count is unchanged after 3 export/import cycles',
    );
    assertEqualOrThrow(
      (db.prepare('SELECT COUNT(*) AS count FROM products WHERE deleted_at IS NULL').get() as any)
        .count,
      initialProdCount,
      'product count is unchanged after 3 export/import cycles',
    );
    assertEqualOrThrow(
      (db.prepare('SELECT COUNT(*) AS count FROM addon_groups').get() as any).count,
      initialGroupCount,
      'addon_group count is unchanged after 3 export/import cycles',
    );
    assertEqualOrThrow(
      (db.prepare('SELECT COUNT(*) AS count FROM addons').get() as any).count,
      initialAddonCount,
      'addon count is unchanged after 3 export/import cycles',
    );

    for (const c of roundTripCategories) {
      const row = db
        .prepare('SELECT name, description FROM categories WHERE id = ?')
        .get(c.id) as any;
      assertEqualOrThrow(row.name, c.name, `category ${c.id} name is preserved across round trips`);
      assertEqualOrThrow(
        row.description,
        c.desc,
        `category ${c.id} description is preserved across round trips`,
      );
    }

    for (const p of roundTripProducts) {
      const row = db
        .prepare('SELECT name, sku, description, category_id, tags FROM products WHERE id = ?')
        .get(p.id) as any;
      assertEqualOrThrow(row.name, p.name, `product ${p.id} name is preserved across round trips`);
      assertEqualOrThrow(row.sku, p.sku, `product ${p.id} sku is preserved across round trips`);
      assertEqualOrThrow(
        row.description,
        p.desc,
        `product ${p.id} description is preserved across round trips`,
      );
      assertEqualOrThrow(
        row.category_id,
        p.catId,
        `product ${p.id} category_id association is preserved`,
      );
      assertEqualOrThrow(
        row.tags,
        JSON.stringify(p.tags),
        `product ${p.id} tags are preserved across round trips`,
      );
    }

    for (const a of roundTripAddons) {
      const groupRow = db
        .prepare('SELECT name FROM addon_groups WHERE id = ?')
        .get(a.groupId) as any;
      const addonRow = db
        .prepare('SELECT name, addon_group_id FROM addons WHERE id = ?')
        .get(a.addonId) as any;
      assertEqualOrThrow(groupRow.name, a.groupName, `addon group ${a.groupId} name is preserved`);
      assertEqualOrThrow(addonRow.name, a.addonName, `addon ${a.addonId} name is preserved`);
      assertEqualOrThrow(
        addonRow.addon_group_id,
        a.groupId,
        `addon ${a.addonId} group association is preserved`,
      );
    }

    const preservedLinks = db
      .prepare(
        'SELECT COUNT(*) AS count FROM addon_group_product WHERE (product_id = ? AND addon_group_id = ?) OR (product_id = ? AND addon_group_id = ?)',
      )
      .get('prod-rt-plus', 'ag-rt-eq', 'prod-rt-quote', 'ag-rt-quote') as any;
    assertEqualOrThrow(
      preservedLinks.count,
      2,
      'product-to-addon-group associations remain stable',
    );

    console.log('\n─── Unmarked legacy imports: decode only when proven by stable ID ───');
    // 1. Existing product with formula-leading fields: unmarked legacy import with matching ID decodes proven fields.
    const legacyProvenProductImport = await api(baseUrl, '/api/menu/csv/import/products', {
      method: 'POST',
      body: {
        csv: productCsv(
          `prod-rt-plus,'+SKU-PLUS,"'+Special Curry, Large","'+Plus, Category",19,"'-Spiced\r\ncurry",5,,,,'+tag-plus,yes`,
          `prod-rt-ws-space,' +SKU-SPACE,' =Space Formula Roast,' =Space Formula Category,11,' -Space desc,3,,,,veg,yes`,
        ),
      },
      headers: authHeader,
    });
    assertEqualOrThrow(
      legacyProvenProductImport.status,
      200,
      'unmarked legacy product import with proven IDs succeeds',
    );
    assertEqualOrThrow(
      legacyProvenProductImport.data.updated,
      2,
      'proven legacy product rows update existing records',
    );
    assertEqualOrThrow(
      legacyProvenProductImport.data.failed,
      0,
      'proven legacy product rows do not fail',
    );
    const provenPlusProd = db
      .prepare('SELECT name, sku, description, price, category_id, tags FROM products WHERE id = ?')
      .get('prod-rt-plus') as any;
    assertEqualOrThrow(
      provenPlusProd.name,
      '+Special Curry, Large',
      'proven legacy product name is decoded',
    );
    assertEqualOrThrow(provenPlusProd.sku, '+SKU-PLUS', 'proven legacy product sku is decoded');
    assertEqualOrThrow(
      provenPlusProd.description,
      '-Spiced\r\ncurry',
      'proven legacy product description is decoded',
    );
    assertEqualOrThrow(provenPlusProd.price, 19, 'proven legacy product price is updated');
    assertEqualOrThrow(
      provenPlusProd.category_id,
      'cat-rt-plus',
      'proven legacy product category association is preserved',
    );
    assertEqualOrThrow(
      provenPlusProd.tags,
      JSON.stringify(['+tag-plus']),
      'proven legacy product tags are decoded',
    );

    const provenSpaceProd = db
      .prepare('SELECT name, sku, description FROM products WHERE id = ?')
      .get('prod-rt-ws-space') as any;
    assertEqualOrThrow(
      provenSpaceProd.name,
      ' =Space Formula Roast',
      'proven legacy whitespace-formula product name is decoded',
    );
    assertEqualOrThrow(
      provenSpaceProd.sku,
      ' +SKU-SPACE',
      'proven legacy whitespace-formula product sku is decoded',
    );
    assertEqualOrThrow(
      provenSpaceProd.description,
      ' -Space desc',
      'proven legacy whitespace-formula product description is decoded',
    );

    // 2. Existing product whose stored name already begins with an apostrophe (ambiguous record): must NOT be renamed!
    const legacyAmbiguousExistingProd = await api(baseUrl, '/api/menu/csv/import/products', {
      method: 'POST',
      body: {
        csv: productCsv(
          `prod-rt-qformula,'+SKU-QF,'+Literal Escaped Plus,'+Quoted Formula Category,22,''Double Apostrophe Note,6,,,,'+literal-tag,yes`,
        ),
      },
      headers: authHeader,
    });
    assertEqualOrThrow(
      legacyAmbiguousExistingProd.status,
      200,
      'unmarked import of existing ambiguous product succeeds',
    );
    assertEqualOrThrow(
      legacyAmbiguousExistingProd.data.updated,
      1,
      'existing ambiguous product is updated',
    );
    const ambiguousProdRow = db
      .prepare('SELECT name, sku, price FROM products WHERE id = ?')
      .get('prod-rt-qformula') as any;
    assertEqualOrThrow(
      ambiguousProdRow.name,
      "'+Literal Escaped Plus",
      'existing ambiguous product name is not stripped or renamed',
    );
    assertEqualOrThrow(
      ambiguousProdRow.sku,
      "'+SKU-QF",
      'existing ambiguous product sku is not stripped',
    );
    assertEqualOrThrow(
      ambiguousProdRow.price,
      22,
      'existing ambiguous product price updates normally',
    );

    // 3. Unmarked product rows without ID or with unrecognized ID: preserve ambiguous leading apostrophes.
    const legacyUnprovenProd = await api(baseUrl, '/api/menu/csv/import/products', {
      method: 'POST',
      body: {
        csv: productCsv(
          `,,'+Ambiguous Unmarked New,CSV Category,10,'-Ambiguous Desc,2,,,,,yes`,
          `unknown-legacy-id,,'+Ambiguous Unmarked Fallback,CSV Category,12,'=Ambiguous Desc 2,3,,,,,yes`,
        ),
      },
      headers: authHeader,
    });
    assertEqualOrThrow(legacyUnprovenProd.status, 200, 'unmarked unproven product rows import');
    assertEqualOrThrow(
      legacyUnprovenProd.data.created,
      2,
      'unmarked unproven products are created',
    );
    assert(
      db.prepare('SELECT id FROM products WHERE name = ?').get("'+Ambiguous Unmarked New") !==
        undefined,
      'unmarked product without ID preserves its leading apostrophe',
    );
    assert(
      db.prepare('SELECT id FROM products WHERE name = ?').get("'+Ambiguous Unmarked Fallback") !==
        undefined,
      'unmarked product with unrecognized ID preserves its leading apostrophe',
    );

    // 4. Unmarked category import: category-only rows have no proof of identity, so ambiguous names are preserved.
    const legacyCatImport = await api(baseUrl, '/api/menu/csv/import/categories', {
      method: 'POST',
      body: {
        csv: [
          'name,description,color,icon,sort_order',
          "'=Equals Category,'-Minus description,blue,☕,20",
        ].join('\n'),
      },
      headers: authHeader,
    });
    assertEqualOrThrow(legacyCatImport.status, 200, 'unmarked legacy category import succeeds');
    assertEqualOrThrow(
      legacyCatImport.data.created,
      1,
      'unmarked category row without proof of identity preserves its literal leading apostrophe',
    );
    assert(
      db
        .prepare('SELECT id FROM categories WHERE name = ? AND deleted_at IS NULL')
        .get("'=Equals Category") !== undefined,
      'ambiguous unmarked category name is preserved as-is',
    );
    assert(
      db.prepare('SELECT id FROM categories WHERE id = ?').get('cat-rt-eq') !== undefined,
      'original category record remains intact',
    );

    // 5. Unmarked add-on import: proven when stable ID matches existing add-on, preserved when unproven or ambiguous.
    const legacyProvenAddonImport = await api(baseUrl, '/api/menu/csv/import/addons', {
      method: 'POST',
      body: {
        csv: addonCsvWithHeader(
          'id,group_name,addon_name,price,group_required,group_min_select,group_max_select',
          "ad-rt-at,'-Minus Group,'@House Drizzle,3,yes,0,1",
          ",'+Unproven Legacy Group,'@Unproven Legacy Addon,4,no,0,1",
        ),
      },
      headers: authHeader,
    });
    assertEqualOrThrow(
      legacyProvenAddonImport.status,
      200,
      'unmarked add-on import with mixed proven/unproven rows succeeds',
    );
    assertEqualOrThrow(
      legacyProvenAddonImport.data.groups_updated,
      1,
      'ID-proven legacy add-on row updates its existing group',
    );
    assertEqualOrThrow(
      legacyProvenAddonImport.data.skipped,
      1,
      'ID-proven legacy add-on row matches existing active add-on',
    );
    assertEqualOrThrow(
      legacyProvenAddonImport.data.groups_created,
      1,
      'unproven legacy add-on row creates its literal group',
    );
    assertEqualOrThrow(
      legacyProvenAddonImport.data.addons_created,
      1,
      'unproven legacy add-on row creates its literal add-on',
    );
    assert(
      db.prepare('SELECT id FROM addon_groups WHERE name = ?').get("'+Unproven Legacy Group") !==
        undefined,
      'unproven legacy add-on group preserves its leading apostrophe',
    );
    assert(
      db.prepare('SELECT id FROM addons WHERE name = ?').get("'@Unproven Legacy Addon") !==
        undefined,
      'unproven legacy add-on preserves its leading apostrophe',
    );

    console.log('\n─── Unsupported non-empty flo_csv_encoding markers are rejected ───');
    const badCatEncoding = await api(baseUrl, '/api/menu/csv/import/categories', {
      method: 'POST',
      body: {
        csv: [
          'name,description,color,icon,sort_order,flo_csv_encoding',
          'Rejected Encoding Category,Desc,blue,☕,1,quote-v2',
          'Blank Marker Category,Desc,green,🍔,2,',
        ].join('\n'),
      },
      headers: authHeader,
    });
    assertEqualOrThrow(
      badCatEncoding.status,
      200,
      'category import with unsupported encoding returns row validation results',
    );
    assertEqualOrThrow(
      badCatEncoding.data.failed,
      1,
      'unsupported category encoding marker fails validation',
    );
    assertEqualOrThrow(
      badCatEncoding.data.created,
      1,
      'row with empty flo_csv_encoding beside unsupported row still imports',
    );
    assert(
      badCatEncoding.data.errors.some((e: string) =>
        e.includes('unsupported flo_csv_encoding "quote-v2"'),
      ),
      'category validation error reports unsupported flo_csv_encoding',
    );
    assertEqualOrThrow(
      db.prepare('SELECT id FROM categories WHERE name = ?').get('Rejected Encoding Category'),
      undefined,
      'category row with unsupported encoding marker is not persisted',
    );

    const badProdEncoding = await api(baseUrl, '/api/menu/csv/import/products', {
      method: 'POST',
      body: {
        csv: [
          `${PRODUCT_HEADER},flo_csv_encoding`,
          ',,Rejected Encoding Product,CSV Category,10,Desc,2,,,,,yes,unsupported-v9',
        ].join('\n'),
      },
      headers: authHeader,
    });
    assertEqualOrThrow(
      badProdEncoding.status,
      200,
      'product import with unsupported encoding returns row validation results',
    );
    assertEqualOrThrow(
      badProdEncoding.data.failed,
      1,
      'unsupported product encoding marker fails validation',
    );
    assertEqualOrThrow(
      badProdEncoding.data.created,
      0,
      'unsupported product encoding marker creates no product',
    );
    assert(
      badProdEncoding.data.errors.some((e: string) =>
        e.includes('unsupported flo_csv_encoding "unsupported-v9"'),
      ),
      'product validation error reports unsupported flo_csv_encoding',
    );

    const badAddonEncoding = await api(baseUrl, '/api/menu/csv/import/addons', {
      method: 'POST',
      body: {
        csv: addonCsvWithHeader(
          `${ADDON_HEADER},flo_csv_encoding`,
          'Rejected Encoding Group,Rejected Encoding Addon,5,no,0,1,legacy-v0',
        ),
      },
      headers: authHeader,
    });
    assertEqualOrThrow(
      badAddonEncoding.status,
      200,
      'addon import with unsupported encoding returns row validation results',
    );
    assertEqualOrThrow(
      badAddonEncoding.data.failed,
      1,
      'unsupported addon encoding marker fails validation',
    );
    assertEqualOrThrow(
      badAddonEncoding.data.addons_created,
      0,
      'unsupported addon encoding marker creates no addon',
    );
    assert(
      badAddonEncoding.data.errors.some((e: string) =>
        e.includes('unsupported flo_csv_encoding "legacy-v0"'),
      ),
      'addon validation error reports unsupported flo_csv_encoding',
    );

    console.log('\n─── Two-level category hierarchy CSV import/export ───');
    const catTemplateRes = await fetch(`${baseUrl}/api/menu/csv/template/categories`, {
      headers: authHeader,
    });
    const catTemplateText = await catTemplateRes.text();
    assert(
      catTemplateText.split('\n')[0].includes(',parent,'),
      'categories CSV template header includes parent column',
    );

    const prodTemplateRes = await fetch(`${baseUrl}/api/menu/csv/template/products`, {
      headers: authHeader,
    });
    const prodTemplateText = await prodTemplateRes.text();
    assert(
      prodTemplateText.split('\n')[0].includes(',category_parent,'),
      'products CSV template header includes category_parent column',
    );

    // Import categories with child rows appearing BEFORE their root parent rows, and repeated child names under different parents.
    const catHierarchyImport = await api(baseUrl, '/api/menu/csv/import/categories', {
      method: 'POST',
      body: {
        csv: [
          'name,parent,description,color,icon,sort_order',
          'Hot,CSV Drinks,Hot beverages,red,☕,1',
          'Cold,CSV Drinks,Cold beverages,blue,🧊,2',
          'Hot,CSV Food,Hot meals,orange,🍲,1',
          'CSV Drinks,,Beverages root,teal,🥤,10',
          'CSV Food,,Food root,green,🍽️,20',
        ].join('\n'),
      },
      headers: authHeader,
    });
    assertEqualOrThrow(catHierarchyImport.status, 200, 'hierarchical category CSV import succeeds');
    assertEqualOrThrow(
      catHierarchyImport.data.created,
      5,
      'all 5 hierarchical categories are created regardless of row order',
    );
    assertEqualOrThrow(
      catHierarchyImport.data.failed,
      0,
      'no valid hierarchical category row fails',
    );

    const csvDrinksRoot = db
      .prepare(
        'SELECT id FROM categories WHERE name = ? AND parent_id IS NULL AND deleted_at IS NULL',
      )
      .get('CSV Drinks') as { id: string } | undefined;
    const csvFoodRoot = db
      .prepare(
        'SELECT id FROM categories WHERE name = ? AND parent_id IS NULL AND deleted_at IS NULL',
      )
      .get('CSV Food') as { id: string } | undefined;
    assert(
      Boolean(csvDrinksRoot?.id && csvFoodRoot?.id),
      'root categories are created with parent_id NULL',
    );

    const hotDrinksChild = db
      .prepare('SELECT id FROM categories WHERE name = ? AND parent_id = ? AND deleted_at IS NULL')
      .get('Hot', csvDrinksRoot!.id) as { id: string } | undefined;
    const hotFoodChild = db
      .prepare('SELECT id FROM categories WHERE name = ? AND parent_id = ? AND deleted_at IS NULL')
      .get('Hot', csvFoodRoot!.id) as { id: string } | undefined;
    assert(
      Boolean(hotDrinksChild?.id && hotFoodChild?.id && hotDrinksChild!.id !== hotFoodChild!.id),
      'identical child category names under different parents are created as distinct subcategories',
    );

    const catInvalidHierarchy = await api(baseUrl, '/api/menu/csv/import/categories', {
      method: 'POST',
      body: {
        csv: [
          'name,parent,description,color,icon,sort_order',
          'CycleCat,CycleCat,Self parent,,,1',
          'Grandchild,Hot,Grandchild of subcategory,,,1',
          'csv drinks,,Case-differing duplicate root,,,10',
          'hot,CSV Drinks,Case-differing duplicate child,,,2',
        ].join('\n'),
      },
      headers: authHeader,
    });
    assertEqualOrThrow(
      catInvalidHierarchy.status,
      200,
      'invalid hierarchy rows return validation errors',
    );
    assertEqualOrThrow(
      catInvalidHierarchy.data.failed,
      4,
      'cycle, grandchild, and duplicate sibling rows fail',
    );
    assert(
      catInvalidHierarchy.data.errors.some((e: string) => e.includes('cannot be its own parent')),
      'self-cycle row error is reported',
    );
    assert(
      catInvalidHierarchy.data.errors.some((e: string) =>
        e.includes('is a subcategory (maximum 2 levels supported)'),
      ),
      'grandchild parent row error is reported',
    );
    assertEqualOrThrow(
      catInvalidHierarchy.data.errors.filter((e: string) =>
        e.includes('duplicate sibling category name'),
      ).length,
      2,
      'duplicate root and child sibling errors are reported',
    );

    const catAdditiveSkip = await api(baseUrl, '/api/menu/csv/import/categories', {
      method: 'POST',
      body: {
        csv: [
          'name,parent,sort_order,is_active,deleted,action',
          'Cold,CSV Drinks,2,no,yes,delete',
          'CSV Drinks,,10,no,yes,delete',
        ].join('\n'),
      },
      headers: authHeader,
    });
    assertEqualOrThrow(
      catAdditiveSkip.data.skipped,
      2,
      'existing categories are skipped additively',
    );
    assertEqualOrThrow(catAdditiveSkip.data.updated, 0, 'category CSV import does not mutate rows');
    const coldAfterSkip = db
      .prepare('SELECT is_active, deleted_at FROM categories WHERE name = ? AND parent_id = ?')
      .get('Cold', csvDrinksRoot!.id) as { is_active: number; deleted_at: string | null };
    assert(
      coldAfterSkip.is_active === 1 && coldAfterSkip.deleted_at === null,
      'extra deleted/action/is_active columns do not delete or deactivate categories',
    );

    // Also test explicit grandchild rejection when parent is an unambiguous subcategory ('Cold' under 'CSV Drinks').
    const catGrandchildExplicit = await api(baseUrl, '/api/menu/csv/import/categories', {
      method: 'POST',
      body: {
        csv: [
          'name,parent,description,color,icon,sort_order',
          'Iced Tea,Cold,Grandchild under unambiguous subcategory,,,1',
        ].join('\n'),
      },
      headers: authHeader,
    });
    assertEqualOrThrow(
      catGrandchildExplicit.data.failed,
      1,
      'grandchild under unambiguous subcategory fails',
    );
    assert(
      catGrandchildExplicit.data.errors.some((e: string) =>
        e.includes('is a subcategory (maximum 2 levels supported)'),
      ),
      'explicit grandchild error mentions maximum 2 levels supported',
    );

    // Product CSV import with category_parent disambiguates repeated child names; flat CSV without category_parent rejects ambiguous names and accepts unambiguous names.
    const prodHierarchyImport = await api(baseUrl, '/api/menu/csv/import/products', {
      method: 'POST',
      body: {
        csv: [
          'sku,barcode,name,category,category_parent,price,description,cost,track_inventory,stock_qty,low_stock_alert,is_active',
          ',,Hierarchy Espresso,Hot,CSV Drinks,4.5,Hot drink,1,no,0,5,yes',
          ',,Hierarchy Soup,Hot,CSV Food,7.5,Hot food,2,no,0,5,yes',
          ',,Unambiguous Cold Brew,Cold,,5.0,Unambiguous child without category_parent,1,no,0,5,yes',
          ',,Ambiguous Hot Item,Hot,,6.0,Missing category_parent for repeated child name,1,no,0,5,yes',
        ].join('\n'),
      },
      headers: authHeader,
    });
    assertEqualOrThrow(
      prodHierarchyImport.status,
      200,
      'product hierarchy CSV import returns results',
    );
    assertEqualOrThrow(
      prodHierarchyImport.data.created,
      3,
      'disambiguated and unambiguous products are created',
    );
    assertEqualOrThrow(
      prodHierarchyImport.data.failed,
      1,
      'ambiguous product row without category_parent is rejected',
    );
    assert(
      prodHierarchyImport.data.errors.some((e: string) =>
        e.includes('category "Hot" is ambiguous'),
      ),
      'ambiguous category error instructs user to specify category_parent',
    );

    const espressoProd = db
      .prepare('SELECT category_id FROM products WHERE name = ? AND deleted_at IS NULL')
      .get('Hierarchy Espresso') as { category_id: string } | undefined;
    const soupProd = db
      .prepare('SELECT category_id FROM products WHERE name = ? AND deleted_at IS NULL')
      .get('Hierarchy Soup') as { category_id: string } | undefined;
    assertEqualOrThrow(
      espressoProd?.category_id,
      hotDrinksChild!.id,
      'Hierarchy Espresso is linked to Hot under CSV Drinks',
    );
    assertEqualOrThrow(
      soupProd?.category_id,
      hotFoodChild!.id,
      'Hierarchy Soup is linked to Hot under CSV Food',
    );

    // Export categories and products and verify round-trip re-import
    const exportedCatsRes = await fetch(`${baseUrl}/api/menu/csv/export/categories`, {
      headers: authHeader,
    });
    const exportedCatsCsv = await exportedCatsRes.text();
    assert(
      exportedCatsCsv.split('\n')[0].includes(',parent,'),
      'exported categories CSV header includes parent column',
    );
    const reimportCats = await api(baseUrl, '/api/menu/csv/import/categories', {
      method: 'POST',
      body: { csv: exportedCatsCsv },
      headers: authHeader,
    });
    assertEqualOrThrow(
      reimportCats.data.failed,
      0,
      'exported categories CSV round-trips without errors',
    );

    const exportedProdsRes = await fetch(`${baseUrl}/api/menu/csv/export/products`, {
      headers: authHeader,
    });
    const exportedProdsCsv = await exportedProdsRes.text();
    assert(
      exportedProdsCsv.split('\n')[0].includes(',category_parent,'),
      'exported products CSV header includes category_parent column',
    );
    const reimportProds = await api(baseUrl, '/api/menu/csv/import/products', {
      method: 'POST',
      body: { csv: exportedProdsCsv },
      headers: authHeader,
    });
    assertEqualOrThrow(
      reimportProds.data.failed,
      0,
      'exported products CSV round-trips without errors',
    );

    const crossNamespaceCats = await api(baseUrl, '/api/menu/csv/import/categories', {
      method: 'POST',
      body: {
        csv: [
          'name,parent,description,color,icon,sort_order',
          'Specials,,Root specials,,,30',
          'Specials,CSV Drinks,Drinks specials child,,,3',
          'CSV Drinks,Specials,Child sharing name with root that has subcategories,,,1',
          'CSV Drinks,CSV Drinks,Child sharing name with its own root parent,,,4',
        ].join('\n'),
      },
      headers: authHeader,
    });
    assertEqualOrThrow(
      crossNamespaceCats.data.failed,
      0,
      'cross-named roots and subcategories import without false cycle or root-reparenting errors',
    );
    assertEqualOrThrow(
      crossNamespaceCats.data.created,
      4,
      'all 4 cross-namespace root/subcategory rows are created',
    );

    const mutualCycleCats = await api(baseUrl, '/api/menu/csv/import/categories', {
      method: 'POST',
      body: {
        csv: [
          'name,parent,description,color,icon,sort_order',
          'CycleAlpha,CycleBeta,Mutual cycle A,,,1',
          'CycleBeta,CycleAlpha,Mutual cycle B,,,2',
        ].join('\n'),
      },
      headers: authHeader,
    });
    assertEqualOrThrow(
      mutualCycleCats.data.failed,
      2,
      'mutual non-root parent cycle rows are rejected',
    );
    assert(
      mutualCycleCats.data.errors.every((e: string) => e.includes('creates a cycle')),
      'mutual cycle rows report cycle error',
    );

    const blankCatName = await api(baseUrl, '/api/menu/csv/import/categories', {
      method: 'POST',
      body: {
        csv: ['name,parent,sort_order', '"   ",,1'].join('\n'),
      },
      headers: authHeader,
    });
    assertEqualOrThrow(blankCatName.data.failed, 1, 'whitespace-only category name is rejected');
    assert(
      blankCatName.data.errors.some((e: string) => e.includes('missing name')),
      'whitespace-only category name reports missing name',
    );

    const specialsRoot = db
      .prepare(
        'SELECT id FROM categories WHERE name = ? AND parent_id IS NULL AND deleted_at IS NULL',
      )
      .get('Specials') as { id: string } | undefined;
    const specialsUnderDrinks = db
      .prepare('SELECT id FROM categories WHERE name = ? AND parent_id = ? AND deleted_at IS NULL')
      .get('Specials', csvDrinksRoot!.id) as { id: string } | undefined;
    assert(
      Boolean(specialsRoot?.id && specialsUnderDrinks?.id),
      'both root Specials and CSV Drinks > Specials exist',
    );

    const rootSpecialsProdImport = await api(baseUrl, '/api/menu/csv/import/products', {
      method: 'POST',
      body: {
        csv: [
          'sku,name,category,category_parent,price,cost,is_active',
          ',Chef Platter,Specials,,15.0,5,yes',
          ',Drink Flight,Specials,CSV Drinks,12.0,4,yes',
        ].join('\n'),
      },
      headers: authHeader,
    });
    assertEqualOrThrow(
      rootSpecialsProdImport.data.failed,
      0,
      'blank category_parent resolves to root Specials even when CSV Drinks > Specials exists',
    );
    const chefPlatter = db
      .prepare('SELECT category_id FROM products WHERE name = ? AND deleted_at IS NULL')
      .get('Chef Platter') as { category_id: string } | undefined;
    assertEqualOrThrow(
      chefPlatter?.category_id,
      specialsRoot!.id,
      'Chef Platter attaches to root Specials',
    );

    const flatAmbiguousSpecials = await api(baseUrl, '/api/menu/csv/import/products', {
      method: 'POST',
      body: {
        csv: ['sku,name,category,price,cost,is_active', ',Flat Ambiguous,Specials,11.0,3,yes'].join(
          '\n',
        ),
      },
      headers: authHeader,
    });
    assertEqualOrThrow(
      flatAmbiguousSpecials.data.failed,
      1,
      'flat CSV without category_parent rejects Specials when both root and child Specials exist',
    );

    db.prepare(
      `INSERT INTO categories (id, name, slug, parent_id, sort_order, is_active, created_at, updated_at)
       VALUES ('legacy-inactive-root', 'Legacy Seasonal', 'legacy-seasonal', NULL, 50, 0, ?, ?),
              ('legacy-inactive-child', 'Winter Specials', 'winter-specials', 'legacy-inactive-root', 1, 1, ?, ?)`,
    ).run(now(), now(), now(), now());

    const newChildUnderInactive = await api(baseUrl, '/api/menu/csv/import/categories', {
      method: 'POST',
      body: {
        csv: ['name,parent,sort_order', 'Spring Specials,Legacy Seasonal,2'].join('\n'),
      },
      headers: authHeader,
    });
    assertEqualOrThrow(
      newChildUnderInactive.data.failed,
      1,
      'creating a new subcategory under an inactive parent via CSV is rejected',
    );

    const exportedCatsRound2 = await (
      await fetch(`${baseUrl}/api/menu/csv/export/categories`, { headers: authHeader })
    ).text();
    const reimportCatsRound2 = await api(baseUrl, '/api/menu/csv/import/categories', {
      method: 'POST',
      body: { csv: exportedCatsRound2 },
      headers: authHeader,
    });
    assertEqualOrThrow(
      reimportCatsRound2.data.failed,
      0,
      'categories export with cross-named categories and legacy inactive parent round-trips with 0 errors',
    );

    const exportedProdsRound2 = await (
      await fetch(`${baseUrl}/api/menu/csv/export/products`, { headers: authHeader })
    ).text();
    const reimportProdsRound2 = await api(baseUrl, '/api/menu/csv/import/products', {
      method: 'POST',
      body: { csv: exportedProdsRound2 },
      headers: authHeader,
    });
    assertEqualOrThrow(
      reimportProdsRound2.data.failed,
      0,
      'products export with root Specials and CSV Drinks > Specials round-trips with 0 errors',
    );

    // F1: Orphan category (parent_id pointing to soft-deleted parent) export/re-import round-trip
    db.prepare(
      `INSERT INTO categories (id, name, slug, parent_id, sort_order, is_active, deleted_at, created_at, updated_at)
       VALUES
         ('deleted-parent-f1', 'Deleted Parent', 'deleted-parent', NULL, 60, 1, ?, ?, ?),
         ('orphan-child-f1', 'Orphan Child', 'orphan-child', 'deleted-parent-f1', 61, 1, NULL, ?, ?),
         ('live-sub-orphan-name', 'Orphan Child', 'orphan-child-sub', ?, 5, 1, NULL, ?, ?)`,
    ).run(now(), now(), now(), now(), now(), csvDrinksRoot!.id, now(), now());
    db.prepare(
      `INSERT INTO products (id, name, category_id, price, cost, tax_type, tax_rate, tax_behavior, is_active, sort_order, created_at, updated_at)
       VALUES ('orphan-product-f1', 'Orphan Product', 'orphan-child-f1', 12, 0, 'none', 0, 'country_default', 1, 0, ?, ?)`,
    ).run(now(), now());

    const orphanCatsExport = await (
      await fetch(`${baseUrl}/api/menu/csv/export/categories`, { headers: authHeader })
    ).text();
    const orphanProdsExport = await (
      await fetch(`${baseUrl}/api/menu/csv/export/products`, { headers: authHeader })
    ).text();

    const orphanCatsReimport = await api(baseUrl, '/api/menu/csv/import/categories', {
      method: 'POST',
      body: { csv: orphanCatsExport },
      headers: authHeader,
    });
    assertEqual(
      orphanCatsReimport.data.failed,
      0,
      'F1: unchanged category CSV export with orphan category imports without errors',
    );
    const duplicateOrphanRootCount = (
      db
        .prepare(
          'SELECT COUNT(*) AS count FROM categories WHERE name = ? AND parent_id IS NULL AND deleted_at IS NULL',
        )
        .get('Orphan Child') as { count: number }
    ).count;
    assertEqual(
      duplicateOrphanRootCount,
      0,
      'F1: category CSV import skips existing orphan category instead of inserting a duplicate root',
    );
    assertEqual(
      (
        db.prepare('SELECT parent_id FROM categories WHERE id = ?').get('orphan-child-f1') as {
          parent_id: string | null;
        }
      ).parent_id,
      'deleted-parent-f1',
      'F1: orphan category stored parent_id is preserved without silent flattening',
    );

    const orphanProdsReimport = await api(baseUrl, '/api/menu/csv/import/products', {
      method: 'POST',
      body: { csv: orphanProdsExport },
      headers: authHeader,
    });
    assertEqual(
      orphanProdsReimport.data.failed,
      0,
      'F1: unchanged product CSV export with orphan product imports without errors',
    );
    assertEqual(
      (
        db.prepare('SELECT category_id FROM products WHERE id = ?').get('orphan-product-f1') as {
          category_id: string | null;
        }
      ).category_id,
      'orphan-child-f1',
      'F1: orphan product retains its original orphan-child category_id across CSV round-trip',
    );

    db.prepare(
      `INSERT INTO categories (id, name, slug, parent_id, sort_order, is_active, created_at, updated_at)
       VALUES ('real-root-orphan-dup', 'Orphan Child', 'orphan-child-root', NULL, 62, 1, ?, ?)`,
    ).run(now(), now());
    const ambiguousOrphanCatImport = await api(baseUrl, '/api/menu/csv/import/categories', {
      method: 'POST',
      body: { csv: ['name,parent,sort_order', 'Orphan Child,,62'].join('\n') },
      headers: authHeader,
    });
    assertEqual(
      ambiguousOrphanCatImport.data.failed,
      1,
      'F1: multiple effective-root categories with same name fail category CSV import as ambiguous',
    );
    assert(
      ambiguousOrphanCatImport.data.errors.some((e: string) => e.includes('ambiguous')),
      'F1: category CSV reports ambiguity when both true root and orphan root match',
    );
    const ambiguousOrphanProdImport = await api(baseUrl, '/api/menu/csv/import/products', {
      method: 'POST',
      body: {
        csv: [
          'sku,name,category,category_parent,price,cost,is_active',
          ',Ambig Orphan Item,Orphan Child,,9,0,yes',
        ].join('\n'),
      },
      headers: authHeader,
    });
    assertEqual(
      ambiguousOrphanProdImport.data.failed,
      1,
      'F1: multiple effective-root categories with same name fail product CSV import as ambiguous',
    );
    db.prepare('UPDATE categories SET deleted_at = ? WHERE id = ?').run(
      now(),
      'real-root-orphan-dup',
    );

    // F5: Legacy depth-3 product CSV export/re-import preservation and ambiguous non-root rejection
    db.prepare(
      `INSERT INTO categories (id, name, slug, parent_id, sort_order, is_active, created_at, updated_at)
       VALUES
         ('deep-root-f5', 'Deep Root', 'deep-root', NULL, 70, 1, ?, ?),
         ('deep-mid-f5', 'Deep Mid', 'deep-mid', 'deep-root-f5', 1, 1, ?, ?),
         ('deep-leaf-f5', 'Deep Leaf', 'deep-leaf', 'deep-mid-f5', 1, 1, ?, ?),
         ('ambig-root-1-f5', 'Ambig Root 1', 'ambig-root-1', NULL, 71, 1, ?, ?),
         ('ambig-mid-1-f5', 'Shared Mid', 'shared-mid-1', 'ambig-root-1-f5', 1, 1, ?, ?),
         ('ambig-leaf-1-f5', 'Shared Leaf', 'shared-leaf-1', 'ambig-mid-1-f5', 1, 1, ?, ?),
         ('ambig-root-2-f5', 'Ambig Root 2', 'ambig-root-2', NULL, 72, 1, ?, ?),
         ('ambig-mid-2-f5', 'Shared Mid', 'shared-mid-2', 'ambig-root-2-f5', 1, 1, ?, ?),
         ('ambig-leaf-2-f5', 'Shared Leaf', 'shared-leaf-2', 'ambig-mid-2-f5', 1, 1, ?, ?)`,
    ).run(
      now(),
      now(),
      now(),
      now(),
      now(),
      now(),
      now(),
      now(),
      now(),
      now(),
      now(),
      now(),
      now(),
      now(),
      now(),
      now(),
      now(),
      now(),
    );
    db.prepare(
      `INSERT INTO products (id, name, category_id, price, cost, tax_type, tax_rate, tax_behavior, is_active, sort_order, created_at, updated_at)
       VALUES ('deep-product-f5', 'Deep Product', 'deep-leaf-f5', 20, 0, 'none', 0, 'country_default', 1, 0, ?, ?)`,
    ).run(now(), now());

    const deepProdsExport = await (
      await fetch(`${baseUrl}/api/menu/csv/export/products`, { headers: authHeader })
    ).text();
    assert(
      deepProdsExport.includes('deep-product-f5,,Deep Product,Deep Leaf,Deep Mid,'),
      'F5: exported depth-3 product includes immediate parent in category_parent',
    );
    const deepProdsReimport = await api(baseUrl, '/api/menu/csv/import/products', {
      method: 'POST',
      body: {
        csv: deepProdsExport.replace(
          'deep-product-f5,,Deep Product,Deep Leaf,Deep Mid,20',
          'deep-product-f5,,Deep Product,Deep Leaf,Deep Mid,22',
        ),
      },
      headers: authHeader,
    });
    assertEqual(
      deepProdsReimport.data.failed,
      0,
      'F5: exported legacy depth-3 product re-imports cleanly without flattening hierarchy',
    );
    const reloadedDeepProd = db
      .prepare('SELECT id, category_id, price FROM products WHERE id = ?')
      .get('deep-product-f5') as { id: string; category_id: string; price: number };
    assertEqual(reloadedDeepProd.id, 'deep-product-f5', 'F5: depth-3 product ID is preserved');
    assertEqual(
      reloadedDeepProd.category_id,
      'deep-leaf-f5',
      'F5: depth-3 product category_id is preserved',
    );
    assertEqual(reloadedDeepProd.price, 22, 'F5: depth-3 product price update persisted');

    const ambigLegacyPairImport = await api(baseUrl, '/api/menu/csv/import/products', {
      method: 'POST',
      body: {
        csv: [
          'sku,name,category,category_parent,price,cost,is_active',
          ',Ambig Deep Product,Shared Leaf,Shared Mid,15,0,yes',
        ].join('\n'),
      },
      headers: authHeader,
    });
    assertEqual(
      ambigLegacyPairImport.data.failed,
      1,
      'F5: ambiguous non-root parent/child pair is rejected',
    );
    assert(
      ambigLegacyPairImport.data.errors.some((e: string) => e.includes('ambiguous')),
      'F5: ambiguous non-root parent/child pair reports ambiguity',
    );

    // F6: CSV product creates and category-changing updates enforce active category & ancestor chain
    db.prepare(
      `INSERT INTO products (id, name, category_id, price, cost, tax_type, tax_rate, tax_behavior, is_active, sort_order, created_at, updated_at)
       VALUES
         ('retained-inactive-anc-f6', 'Retained Winter Cider', 'legacy-inactive-child', 8, 0, 'none', 0, 'country_default', 1, 0, ?, ?),
         ('active-reassign-probe-f6', 'Active Reassign Probe', ?, 9, 0, 'none', 0, 'country_default', 1, 0, ?, ?)`,
    ).run(now(), now(), specialsRoot!.id, now(), now());

    const newProdInactiveAncestorCsv = await api(baseUrl, '/api/menu/csv/import/products', {
      method: 'POST',
      body: {
        csv: [
          'sku,name,category,category_parent,price',
          'ina-1,Blocked Winter Mulled Wine,Winter Specials,Legacy Seasonal,10',
          'ina-2,Blocked Seasonal Soup,Legacy Seasonal,,10',
        ].join('\n'),
      },
      headers: authHeader,
    });
    assertEqual(
      newProdInactiveAncestorCsv.data.created,
      0,
      'F6: CSV refuses creating new products in an inactive category or under an inactive ancestor',
    );
    assertEqual(
      newProdInactiveAncestorCsv.data.failed,
      2,
      'F6: both inactive-ancestor and inactive-category new product rows fail',
    );

    const flatNewProdInactiveAncestorCsv = await api(baseUrl, '/api/menu/csv/import/products', {
      method: 'POST',
      body: {
        csv: [
          'sku,name,category,price',
          'ina-flat,Blocked Flat Winter Tea,Winter Specials,10',
        ].join('\n'),
      },
      headers: authHeader,
    });
    assertEqual(
      flatNewProdInactiveAncestorCsv.data.failed,
      1,
      'F6: flat CSV also refuses creating a new product under an inactive ancestor',
    );

    const reassignToInactiveAncestorCsv = await api(baseUrl, '/api/menu/csv/import/products', {
      method: 'POST',
      body: {
        csv: [
          'id,sku,name,category,category_parent,price',
          'active-reassign-probe-f6,,Active Reassign Probe,Winter Specials,Legacy Seasonal,9',
        ].join('\n'),
      },
      headers: authHeader,
    });
    assertEqual(
      reassignToInactiveAncestorCsv.data.failed,
      1,
      'F6: CSV refuses moving an existing product into a subcategory under an inactive ancestor',
    );
    assertEqual(
      (
        db
          .prepare('SELECT category_id FROM products WHERE id = ?')
          .get('active-reassign-probe-f6') as { category_id: string }
      ).category_id,
      specialsRoot!.id,
      'F6: rejected CSV category reassignment leaves existing product category_id untouched',
    );

    const retainInactiveAncestorCsv = await api(baseUrl, '/api/menu/csv/import/products', {
      method: 'POST',
      body: {
        csv: [
          'id,sku,name,category,category_parent,price',
          'retained-inactive-anc-f6,,Retained Winter Cider,Winter Specials,Legacy Seasonal,9.5',
        ].join('\n'),
      },
      headers: authHeader,
    });
    assertEqual(
      retainInactiveAncestorCsv.data.failed,
      0,
      'F6: CSV allows updating an existing product that retains its unchanged category under an inactive ancestor',
    );
    const retainedAfterUpdate = db
      .prepare('SELECT category_id, price FROM products WHERE id = ?')
      .get('retained-inactive-anc-f6') as { category_id: string; price: number };
    assertEqual(
      retainedAfterUpdate.category_id,
      'legacy-inactive-child',
      'F6: retained product preserves its category_id',
    );
    assertEqual(
      retainedAfterUpdate.price,
      9.5,
      'F6: retained product price update commits cleanly',
    );

    console.log(
      '\n─── Issue #1602: Excel/Sheets CSV hardening (BOM, formatted prices, booleans) ───',
    );
    // 1. UTF-8 BOM (\uFEFF) across categories, products (unquoted + quoted headers), addons, and BOM-only input
    const bomCatImport = await api(baseUrl, '/api/menu/csv/import/categories', {
      method: 'POST',
      body: {
        csv: '\uFEFFname,parent,sort_order\nBOM Category,,10',
      },
      headers: authHeader,
    });
    assertEqualOrThrow(bomCatImport.status, 200, 'BOM category CSV returns 200');
    assertEqualOrThrow(bomCatImport.data.created, 1, 'BOM category CSV creates category');
    assertEqualOrThrow(bomCatImport.data.failed, 0, 'BOM category CSV has zero failures');
    assertOrThrow(
      db.prepare('SELECT id FROM categories WHERE name = ?').get('BOM Category') !== undefined,
      'BOM category header parses cleanly as "name"',
    );

    const bomProdUnquoted = await api(baseUrl, '/api/menu/csv/import/products', {
      method: 'POST',
      body: {
        csv: '\uFEFFname,category,price,is_active\nBOM Unquoted Latte,BOM Category,15,TRUE',
      },
      headers: authHeader,
    });
    assertEqualOrThrow(bomProdUnquoted.status, 200, 'unquoted BOM product CSV returns 200');
    assertEqualOrThrow(bomProdUnquoted.data.created, 1, 'unquoted BOM product is created');
    assertEqualOrThrow(bomProdUnquoted.data.failed, 0, 'unquoted BOM product has zero failures');

    const bomProdQuoted = await api(baseUrl, '/api/menu/csv/import/products', {
      method: 'POST',
      body: {
        csv: '\uFEFF"id","name","category","price","is_active"\n,"BOM Quoted Mocha","BOM Category","18.50","Yes"',
      },
      headers: authHeader,
    });
    assertEqualOrThrow(bomProdQuoted.status, 200, 'quoted BOM product CSV returns 200');
    assertEqualOrThrow(bomProdQuoted.data.created, 1, 'quoted BOM product is created');
    assertEqualOrThrow(bomProdQuoted.data.failed, 0, 'quoted BOM product has zero failures');
    const bomQuotedRow = db
      .prepare('SELECT price, is_active FROM products WHERE name = ?')
      .get('BOM Quoted Mocha') as { price: number; is_active: number } | undefined;
    assertEqualOrThrow(bomQuotedRow?.price, 18.5, 'quoted BOM product price is parsed');
    assertEqualOrThrow(bomQuotedRow?.is_active, 1, 'quoted BOM product boolean is parsed');

    const bomAddonQuoted = await api(baseUrl, '/api/menu/csv/import/addons', {
      method: 'POST',
      body: {
        csv: '\uFEFF"group_name","addon_name","price","group_required","track_inventory"\n"BOM Group","BOM Addon","5.00","TRUE","Yes"',
      },
      headers: authHeader,
    });
    assertEqualOrThrow(bomAddonQuoted.status, 200, 'quoted BOM addon CSV returns 200');
    assertEqualOrThrow(bomAddonQuoted.data.addons_created, 1, 'quoted BOM addon is created');
    assertEqualOrThrow(bomAddonQuoted.data.failed, 0, 'quoted BOM addon has zero failures');
    const bomAddonRow = db
      .prepare(
        `SELECT a.price, a.track_inventory, g.is_required
         FROM addons a JOIN addon_groups g ON g.id = a.addon_group_id
         WHERE a.name = ?`,
      )
      .get('BOM Addon') as
      | { price: number; track_inventory: number; is_required: number }
      | undefined;
    assertEqualOrThrow(bomAddonRow?.price, 5, 'quoted BOM addon price is parsed');
    assertEqualOrThrow(bomAddonRow?.track_inventory, 1, 'quoted BOM addon track_inventory is 1');
    assertEqualOrThrow(bomAddonRow?.is_required, 1, 'quoted BOM addon group_required is 1');

    const bomOnly = await api(baseUrl, '/api/menu/csv/import/products', {
      method: 'POST',
      body: { csv: '\uFEFF' },
      headers: authHeader,
    });
    assertEqualOrThrow(bomOnly.status, 400, 'BOM-only CSV is rejected with 400');

    // 2. Unambiguous formatted Excel/Sheets prices
    const formattedPrices = await api(baseUrl, '/api/menu/csv/import/products', {
      method: 'POST',
      body: {
        csv: productCsv(
          ',,Dollar Price,BOM Category,$12.50,desc,$2.25,,,,,TRUE',
          ',,ISO Prefix Price,BOM Category,USD 12.50,desc,USD 1.50,,,,,Yes',
          ',,Grouped Price,BOM Category,"1,250.00",desc,"250.00",,,,,1',
          ',,Grouped Integer Price,BOM Category,"1,250",desc,,,,,,TRUE',
          ',,Large Western Grouped Price,BOM Category,"12,345,678.00",desc,,,,,,TRUE',
          ',,Rupee Grouped Price,BOM Category,"₹ 1,499.50",desc,,,,,,TRUE',
          ',,Euro NBSP Suffix Price,BOM Category,"12.50\u00a0€",desc,,,,,,TRUE',
          ',,Bidi NBSP Rupee Price,BOM Category,"\u200e₹\u00a01,499.50\u200f",desc,,,,,,TRUE',
          ',,ISO Suffix Price,BOM Category,12.50 USD,desc,,,,,,TRUE',
          ',,Dollar ISO Symbol Price,BOM Category,USD$12.50,desc,,,,,,TRUE',
          ',,Peso ISO Spaced Symbol Price,BOM Category,MXN $12.50,desc,,,,,,TRUE',
          ',,Dirham Prefix Price,BOM Category,"د.إ\u00a045.00",desc,,,,,,TRUE',
          ',,Supplemental Leone ISO Price,BOM Category,SLE 12.50,desc,,,,,,TRUE',
          ',,Supplemental Caribbean Guilder ISO Price,BOM Category,XCG 12.50,desc,,,,,,TRUE',
        ),
      },
      headers: authHeader,
    });
    assertEqualOrThrow(formattedPrices.status, 200, 'formatted prices import returns 200');
    assertEqualOrThrow(formattedPrices.data.failed, 0, 'all valid formatted prices succeed');
    assertEqualOrThrow(formattedPrices.data.created, 14, 'all 14 formatted price products created');
    const checkPrice = (name: string, expectedPrice: number, expectedCost?: number) => {
      const row = db.prepare('SELECT price, cost FROM products WHERE name = ?').get(name) as
        | { price: number; cost: number }
        | undefined;
      assertEqualOrThrow(row?.price, expectedPrice, `${name} price equals ${expectedPrice}`);
      if (expectedCost !== undefined) {
        assertEqualOrThrow(row?.cost, expectedCost, `${name} cost equals ${expectedCost}`);
      }
    };
    checkPrice('Dollar Price', 12.5, 2.25);
    checkPrice('ISO Prefix Price', 12.5, 1.5);
    checkPrice('Grouped Price', 1250, 250);
    checkPrice('Grouped Integer Price', 1250);
    checkPrice('Large Western Grouped Price', 12345678);
    checkPrice('Rupee Grouped Price', 1499.5);
    checkPrice('Euro NBSP Suffix Price', 12.5);
    checkPrice('Bidi NBSP Rupee Price', 1499.5);
    checkPrice('ISO Suffix Price', 12.5);
    checkPrice('Dollar ISO Symbol Price', 12.5);
    checkPrice('Peso ISO Spaced Symbol Price', 12.5);
    checkPrice('Dirham Prefix Price', 45);
    checkPrice('Supplemental Leone ISO Price', 12.5);
    checkPrice('Supplemental Caribbean Guilder ISO Price', 12.5);

    const formattedAddonPrices = await api(baseUrl, '/api/menu/csv/import/addons', {
      method: 'POST',
      body: {
        csv: addonCsv(
          'Formatted Addons,Dollar Addon,$2.50,FALSE,0,1',
          'Formatted Addons,Grouped Addon,"1,250.00",No,0,1',
          'Formatted Addons,Euro NBSP Addon,"12.50\u00a0€",0,0,1',
        ),
      },
      headers: authHeader,
    });
    assertEqualOrThrow(formattedAddonPrices.status, 200, 'formatted addon prices return 200');
    assertEqualOrThrow(formattedAddonPrices.data.failed, 0, 'formatted addon prices have 0 errors');
    assertEqualOrThrow(formattedAddonPrices.data.addons_created, 3, 'formatted addons created');
    assertEqualOrThrow(
      (db.prepare('SELECT price FROM addons WHERE name = ?').get('Grouped Addon') as any)?.price,
      1250,
      'grouped addon price equals 1250',
    );
    assertEqualOrThrow(
      (db.prepare('SELECT price FROM addons WHERE name = ?').get('Euro NBSP Addon') as any)?.price,
      12.5,
      'NBSP Euro addon price equals 12.5',
    );

    // 3. Fail-closed rejection of ambiguous comma-decimals, garbage, double/invalid currency, and negatives
    const rejectedPrices = await api(baseUrl, '/api/menu/csv/import/products', {
      method: 'POST',
      body: {
        csv: productCsv(
          ',,Ambiguous Comma Decimal,BOM Category,"12,50",desc,,,,,,TRUE',
          ',,Garbage Currency,BOM Category,$abc,desc,,,,,,TRUE',
          ',,Invalid ISO Code,BOM Category,ABC 12.50,desc,,,,,,TRUE',
          ',,Reserved XXX ISO Code,BOM Category,XXX 12.50,desc,,,,,,TRUE',
          ',,Reserved XTS ISO Code,BOM Category,XTS 12.50,desc,,,,,,TRUE',
          ',,Double Currency Symbol,BOM Category,$$12.50,desc,,,,,,TRUE',
          ',,Conflicting Currency Symbols,BOM Category,$12.50 €,desc,,,,,,TRUE',
          ',,Conflicting Euro Dollar Prefix,BOM Category,EUR $12.50,desc,,,,,,TRUE',
          ',,Conflicting Pound Dollar Prefix,BOM Category,GBP $12.50,desc,,,,,,TRUE',
          ',,Negative Dollar,BOM Category,-$12.50,desc,,,,,,TRUE',
          ',,Dollar Negative,BOM Category,$-12.50,desc,,,,,,TRUE',
          ',,Negative Euro NBSP,BOM Category,"-12.50\u00a0€",desc,,,,,,TRUE',
          ",,Formula In Price,BOM Category,=CMD('calc'),desc,,,,,,TRUE",
        ),
      },
      headers: authHeader,
    });
    assertEqualOrThrow(rejectedPrices.status, 200, 'rejected prices return row validation results');
    assertEqualOrThrow(rejectedPrices.data.created, 0, 'no invalid price row is persisted');
    assertEqualOrThrow(rejectedPrices.data.failed, 13, 'all 13 invalid/ambiguous price rows fail');
    assertEqualOrThrow(
      db.prepare('SELECT id FROM products WHERE name = ?').get('Ambiguous Comma Decimal'),
      undefined,
      'ambiguous comma-decimal "12,50" is never persisted (never 100x scaled to 1250)',
    );
    assertOrThrow(
      rejectedPrices.data.errors.some((e: string) => e.includes('invalid price "12,50"')),
      'ambiguous comma-decimal "12,50" reports clear row error',
    );
    assertOrThrow(
      rejectedPrices.data.errors.some((e: string) => e.includes('invalid price "$abc"')),
      'garbage "$abc" reports clear row error',
    );

    // 4. Spreadsheet boolean tokens and fail-closed invalid boolean rejection
    const booleanProducts = await api(baseUrl, '/api/menu/csv/import/products', {
      method: 'POST',
      body: {
        csv: productCsv(
          ',,Bool TRUE,BOM Category,10,desc,,,,,,TRUE',
          ',,Bool FALSE,BOM Category,10,desc,,,,,,FALSE',
          ',,Bool Yes,BOM Category,10,desc,,,,,,Yes',
          ',,Bool No,BOM Category,10,desc,,,,,,No',
          ',,Bool One,BOM Category,10,desc,,,,,,1',
          ',,Bool Zero,BOM Category,10,desc,,,,,,0',
          ',,Bool Empty Default,BOM Category,10,desc,,,,,,',
          ',,Bool Invalid Maybe,BOM Category,10,desc,,,,,,maybe',
          ',,Bool Formula,BOM Category,10,desc,,,,,,=TRUE()',
        ),
      },
      headers: authHeader,
    });
    assertEqualOrThrow(booleanProducts.status, 200, 'boolean product import returns 200');
    assertEqualOrThrow(booleanProducts.data.created, 7, 'valid boolean rows are created');
    assertEqualOrThrow(booleanProducts.data.failed, 2, 'invalid boolean rows fail validation');
    const checkActive = (name: string, expected: number) => {
      const row = db.prepare('SELECT is_active FROM products WHERE name = ?').get(name) as
        | { is_active: number }
        | undefined;
      assertEqualOrThrow(row?.is_active, expected, `${name} has is_active=${expected}`);
    };
    checkActive('Bool TRUE', 1);
    checkActive('Bool FALSE', 0);
    checkActive('Bool Yes', 1);
    checkActive('Bool No', 0);
    checkActive('Bool One', 1);
    checkActive('Bool Zero', 0);
    checkActive('Bool Empty Default', 1);
    assertEqualOrThrow(
      db.prepare('SELECT id FROM products WHERE name = ?').get('Bool Invalid Maybe'),
      undefined,
      'invalid boolean "maybe" is not persisted',
    );
    assertOrThrow(
      booleanProducts.data.errors.some((e: string) => e.includes('invalid is_active "maybe"')),
      'invalid boolean "maybe" reports clear row error',
    );

    const booleanAddons = await api(baseUrl, '/api/menu/csv/import/addons', {
      method: 'POST',
      body: {
        csv: addonCsvWithHeader(
          `${ADDON_HEADER},track_inventory`,
          'Bool Group,Valid Bool Addon,3,TRUE,0,1,FALSE',
          'Bool Group,Invalid Track Addon,3,No,0,1,maybe',
          'Bool Invalid Group,Invalid Req Addon,3,sometimes,0,1,Yes',
        ),
      },
      headers: authHeader,
    });
    assertEqualOrThrow(booleanAddons.status, 200, 'boolean addon import returns 200');
    assertEqualOrThrow(booleanAddons.data.addons_created, 1, 'valid boolean addon is created');
    assertEqualOrThrow(booleanAddons.data.failed, 2, 'invalid boolean addon rows fail validation');
    assertEqualOrThrow(
      db.prepare('SELECT id FROM addons WHERE name = ?').get('Invalid Track Addon'),
      undefined,
      'invalid track_inventory addon is not persisted',
    );
    assertEqualOrThrow(
      db.prepare('SELECT id FROM addon_groups WHERE name = ?').get('Bool Invalid Group'),
      undefined,
      'invalid group_required does not create addon group',
    );

    // 5. Formula injection protection & size bounds preserved with BOM
    const bomFormulaImport = await api(baseUrl, '/api/menu/csv/import/products', {
      method: 'POST',
      body: {
        csv: '\uFEFFname,category,price,is_active\n"=CMD(\'calc\')",BOM Category,$10.00,TRUE',
      },
      headers: authHeader,
    });
    assertEqualOrThrow(bomFormulaImport.data.created, 1, 'BOM formula text product imports');
    const bomExported = await fetchText(baseUrl, '/api/menu/csv/export/products', authHeader);
    assertIncludesOrThrow(
      bomExported,
      "'=CMD('calc')",
      'exported CSV neutralizes =CMD(...) formula cell with leading single quote',
    );
    assertOrThrow(
      !/,=CMD\(/.test(bomExported),
      'no bare unneutralized =CMD(...) cell exists in exported CSV',
    );

    const oversizedBomCsv = await api(baseUrl, '/api/menu/csv/import/products', {
      method: 'POST',
      body: { csv: '\uFEFFname,price\n' + 'a'.repeat(100_000) + ',10' },
      headers: authHeader,
    });
    assertEqualOrThrow(
      oversizedBomCsv.status,
      400,
      'MAX_CSV_BYTES bound still rejects oversized CSV even with leading BOM',
    );

    console.log('\n─── Reviewed menu import ───');
    seedCategory(db, 'cat-inactive-review', 'Inactive Review Category');
    db.prepare('UPDATE categories SET is_active = 0 WHERE id = ?').run('cat-inactive-review');
    const menu = [
      'name,category,category_parent,price,is_active',
      'Review Pizza One,Review Pizza,,10,yes',
      'Review Pizza Two,review pizza ,,11,yes',
      'Review Pizza Two,REVIEW PIZZA,,11,yes',
      'Review Coffee,Review Coffee,Review Drinks,9,yes',
      'Review Tea,Review Tea,review drinks,8,yes',
      'Review Existing,csV CATEGORy,,8,yes',
      'Review Map,Review Typo,,8,yes',
      'Review Invalid,Review Empty,,5,maybe',
      'Review Block One,Inactive Review Category,,5,yes',
      'Review Block Two,INACTIVE REVIEW CATEGORY,,5,yes',
      'Review Self,Review Self,Review Self,3,yes',
    ].join('\n');
    const menuRequest = (body: Record<string, unknown>) =>
      api(baseUrl, '/api/menu/csv/import/products', {
        method: 'POST',
        body: { csv: menu, ...body },
        headers: authHeader,
      });

    const review = await menuRequest({ mode: 'preview' });
    assertEqualOrThrow(review.status, 200, 'preview succeeds');
    assertEqualOrThrow(review.data.created, 6, 'six valid products would be created');
    assertEqualOrThrow(review.data.skipped, 1, 'duplicate item is skipped in the preview');
    assertEqualOrThrow(
      JSON.stringify(review.data.skippedRows),
      JSON.stringify([{ row: 4, item: 'Review Pizza Two' }]),
      'preview names a row that repeats an earlier row of the file',
    );
    assertEqualOrThrow(review.data.failed, 4, 'invalid and blocked rows are counted');
    assertEqualOrThrow(review.data.categoriesCreated, 5, 'preview counts shared parent once');
    assertEqualOrThrow(
      review.data.categoryIssues[0].rows.length,
      2,
      'inactive category errors are grouped',
    );
    assertEqualOrThrow(
      review.data.categories.find(
        (category: { sourceName: string }) => category.sourceName === 'Review Pizza',
      )?.count,
      2,
      'case variants share the same category proposal',
    );
    assertEqualOrThrow(
      db.prepare('SELECT count(*) AS count FROM products WHERE name LIKE ?').get('Review %').count,
      0,
      'review does not save products',
    );
    assertEqualOrThrow(
      db.prepare('SELECT count(*) AS count FROM categories WHERE name LIKE ?').get('Review %')
        .count,
      0,
      'review does not save categories',
    );

    const categoryChanges = [
      { key: '["","review pizza"]', name: 'Review Pizzas', parent: '', categoryId: '' },
      { key: '["","review typo"]', name: 'Review Typo', parent: '', categoryId: 'cat-csv-248' },
    ];
    const edited = await menuRequest({ mode: 'preview', categoryChanges });
    assertEqualOrThrow(edited.status, 200, 'edited review succeeds');
    assertEqualOrThrow(edited.data.categoriesCreated, 4, 'mapping removes a category proposal');
    seedCategory(db, 'cat-concurrent-review', 'Review Pizzas');

    const stale = await menuRequest({
      mode: 'confirm',
      categoryChanges,
      reviewToken: edited.data.reviewToken,
    });
    assertEqualOrThrow(stale.status, 409, 'catalog changes require another review');
    assertEqualOrThrow(
      stale.data.review.categoriesCreated,
      3,
      'the updated review reuses new catalog data',
    );
    assertEqualOrThrow(
      db.prepare('SELECT count(*) AS count FROM products WHERE name LIKE ?').get('Review %').count,
      0,
      'stale confirmation rolls back products',
    );
    assertEqualOrThrow(
      db.prepare('SELECT count(*) AS count FROM categories WHERE name LIKE ?').get('Review %')
        .count,
      1,
      'stale confirmation rolls back newly planned categories',
    );

    const committed = await menuRequest({
      mode: 'confirm',
      categoryChanges,
      reviewToken: stale.data.review.reviewToken,
    });
    assertEqualOrThrow(committed.status, 200, 'confirmation saves the import');
    assertEqualOrThrow(
      committed.data.categoriesCreated,
      3,
      'confirmation creates two children and one parent',
    );
    const productCategory = db.prepare('SELECT category_id FROM products WHERE name = ?');
    assertEqualOrThrow(
      productCategory.get('Review Pizza One').category_id,
      'cat-concurrent-review',
      'renamed target is used',
    );
    assertEqualOrThrow(
      productCategory.get('Review Pizza Two').category_id,
      'cat-concurrent-review',
      'case variant uses renamed target',
    );
    assertEqualOrThrow(
      productCategory.get('Review Map').category_id,
      'cat-csv-248',
      'explicitly mapped category is used',
    );
    assertEqualOrThrow(
      productCategory.get('Review Existing').category_id,
      'cat-csv-248',
      'existing categories match without regard to case',
    );
    const categoryParent = db.prepare('SELECT parent_id FROM categories WHERE id = ?');
    const drinks = db.prepare('SELECT id FROM categories WHERE name = ?').get('Review Drinks');
    assertEqualOrThrow(
      categoryParent.get(productCategory.get('Review Coffee').category_id).parent_id,
      drinks.id,
      'first child uses the new parent',
    );
    assertEqualOrThrow(
      categoryParent.get(productCategory.get('Review Tea').category_id).parent_id,
      drinks.id,
      'second child uses the same parent',
    );
    assertEqualOrThrow(
      db
        .prepare(
          "SELECT count(*) AS count FROM categories WHERE name IN ('Review Empty', 'Review Self', 'Review Typo', 'Review Pizza')",
        )
        .get().count,
      0,
      'superseded and rejected proposals create no categories',
    );
    const repeat = await menuRequest({ mode: 'preview', categoryChanges });
    assertEqualOrThrow(
      repeat.data.created,
      0,
      'reopening the same import creates no duplicate items',
    );
    assertEqualOrThrow(
      repeat.data.skippedRows.map((skippedRow: { item: string }) => skippedRow.item).join('|'),
      'Review Pizza One|Review Pizza Two|Review Pizza Two|Review Coffee|Review Tea|Review Existing|Review Map',
      'a repeated import lists every row that already exists',
    );
    assertEqualOrThrow(
      repeat.data.categoriesCreated,
      0,
      'reopening the same import creates no duplicate categories',
    );

    const importedId = db
      .prepare('SELECT id FROM products WHERE name = ?')
      .get('Review Pizza One').id;
    const duplicateIdCsv = [
      'id,name,category,price',
      `${importedId},Review Pizza One,Review First Update,5`,
      `${importedId},Review Pizza One,Review Second Update,5`,
    ].join('\n');
    const duplicateIdReview = await menuRequest({ csv: duplicateIdCsv, mode: 'preview' });
    assertEqualOrThrow(
      duplicateIdReview.data.updated,
      1,
      'a product ID is updated once per reviewed import',
    );
    assertEqualOrThrow(
      duplicateIdReview.data.failed,
      1,
      'a second valid update of the same product is rejected',
    );
    assertEqualOrThrow(
      duplicateIdReview.data.categoriesCreated,
      1,
      'the rejected second update does not create a category',
    );
  } finally {
    server.close();
    closeDatabase();
    try {
      fs.rmSync(testDir, { recursive: true, force: true });
    } catch {}
  }

  const { passed, failed, total } = getResults();
  console.log('\n' + '='.repeat(58));
  console.log(`${passed}/${total} passed, ${failed} failed`);
  process.exit(failed === 0 ? 0 : 1);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
