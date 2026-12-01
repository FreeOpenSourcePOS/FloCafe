/**
 * Focused regressions for catalog removal, add-on group selection bounds,
 * variant barcode restoration, cross-category inventory links, customer CSV
 * import batch bulk removal, and menu CSV import events/group matching.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/catalog-removal-regressions.test.ts
 */
const Module = require('module');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-catalog-removal-reg-'));
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron') {
    return {
      app: { isPackaged: true, getPath: () => testDir, getVersion: () => 'test' },
      safeStorage: {
        isEncryptionAvailable: () => true,
        encryptString: (value: string) => Buffer.from(value, 'utf8'),
        decryptString: (value: Buffer) => value.toString('utf8'),
      },
    };
  }
  return originalLoad.apply(this, arguments as any);
};
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'catalog-removal-regressions-secret';
process.env.FLO_CUSTOMER_WRITE_RATE_LIMIT_MAX = '1000';
process.env.FLO_ADDON_GROUP_WRITE_RATE_LIMIT_MAX = '1000';

const request = require('supertest');
const express = require('express');
const {
  initTestDb,
  seedOwnerUser,
  assertOrThrow,
  assertEqualOrThrow,
  closeDatabase,
  now,
} = require('./helpers/test-setup');
const { requireAuth } = require('../main/server');
const { registerRoutes } = require('../main/routes');
const { changeContextMiddleware } = require('../main/services/change-context');

let db: any;

function insert(table: string, row: Record<string, unknown>): number {
  const columns = Object.keys(row);
  return Number(
    db
      .prepare(
        `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
      )
      .run(...columns.map((column) => row[column])).lastInsertRowid,
  );
}

function one(sql: string, ...params: unknown[]): any {
  return db.prepare(sql).get(...params);
}

function count(table: string, where = '1', ...params: unknown[]): number {
  return one(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`, ...params).n;
}

async function main() {
  console.log('Catalog & Removal Regressions Test');
  console.log('='.repeat(50));
  db = initTestDb();
  const owner = seedOwnerUser(db);

  const app = express();
  app.use(express.json({ limit: '10mb' }));
  app.use(requireAuth);
  app.use(changeContextMiddleware('pos'));
  registerRoutes(app);

  const call = (method: string, url: string) =>
    (request(app) as any)[method](url).set(owner.authHeader);
  const blockerKeys = (body: any, action: string) =>
    (body?.impact?.blockers ?? body?.blockers ?? [])
      .filter((entry: any) => entry.actions.includes(action))
      .map((entry: any) => entry.key);

  try {
    // ── 1. S3: Required add-on group effective minimum selection ─────────────
    console.log('\n─── S3: Required add-on group effective minimum ───');
    let res = await call('post', '/api/addon-groups').send({
      name: 'Req Empty',
      is_required: true,
      min_selection: 0,
      max_selection: 1,
      addons: [],
    });
    assertEqualOrThrow(res.status, 400, 'required group with 0 active add-ons is rejected');
    assertOrThrow(
      Boolean(res.body?.errors?.min_selection),
      'required group with 0 active add-ons reports min_selection error',
    );

    res = await call('post', '/api/addon-groups').send({
      name: 'Req Max Zero',
      is_required: true,
      min_selection: 0,
      max_selection: 0,
      addons: [{ name: 'Only Option', price: 1 }],
    });
    assertEqualOrThrow(res.status, 400, 'required group with max_selection=0 is rejected');
    assertOrThrow(
      Boolean(res.body?.errors?.min_selection),
      'required group with max_selection=0 reports min_selection error',
    );

    res = await call('post', '/api/addon-groups').send({
      name: 'Req Sole Option',
      is_required: true,
      min_selection: 0,
      max_selection: 1,
      addons: [{ name: 'Sole Option', price: 1 }],
    });
    assertEqualOrThrow(res.status, 201, 'required group with 1 active add-on succeeds');
    const reqGroupId = res.body.addon_group.id;
    const soleAddonId = res.body.addon_group.addons[0].id;

    // Removal assessment and action must block archiving/deleting the sole add-on.
    res = await call('get', `/api/removal/addon/${soleAddonId}`);
    assertEqualOrThrow(res.status, 200, 'assess sole addon of required group');
    assertOrThrow(
      blockerKeys(res.body, 'archive').includes('min_selection'),
      'removal assess reports min_selection blocker on sole add-on of required group',
    );
    res = await call('post', `/api/removal/addon/${soleAddonId}`).send({ action: 'archive' });
    assertEqualOrThrow(res.status, 409, 'removal archive of sole add-on in required group blocked');
    assertOrThrow(
      blockerKeys(res.body, 'archive').includes('min_selection'),
      'removal archive refusal includes min_selection blocker',
    );

    // Legacy addon routes must also block deactivating/deleting the sole add-on.
    res = await call('delete', `/api/addon-groups/${reqGroupId}/addons/${soleAddonId}`);
    assertEqualOrThrow(res.status, 400, 'legacy delete of sole add-on in required group blocked');
    res = await call('put', `/api/addon-groups/${reqGroupId}/addons/${soleAddonId}`).send({
      is_active: false,
    });
    assertEqualOrThrow(
      res.status,
      400,
      'legacy deactivate of sole add-on in required group blocked',
    );

    // PUT cannot reduce max_selection to 0 while group remains active and required.
    res = await call('put', `/api/addon-groups/${reqGroupId}`).send({ max_selection: 0 });
    assertEqualOrThrow(res.status, 400, 'PUT cannot set max_selection=0 on active required group');

    // Legacy broken required group in DB: operator can deactivate it or clear is_required.
    insert('addon_groups', {
      id: 'legacy-broken-deactivate',
      name: 'Legacy Broken Deactivate',
      is_required: 1,
      min_selection: 0,
      max_selection: 0,
      is_active: 1,
      created_at: now(),
      updated_at: now(),
    });
    res = await call('put', '/api/addon-groups/legacy-broken-deactivate').send({
      name: 'Still Broken Active',
    });
    assertEqualOrThrow(
      res.status,
      400,
      'PUT keeping legacy broken required group active is rejected',
    );
    res = await call('put', '/api/addon-groups/legacy-broken-deactivate').send({
      is_active: false,
    });
    assertEqualOrThrow(
      res.status,
      200,
      'PUT allows operator to deactivate legacy broken required group',
    );
    assertEqualOrThrow(
      one('SELECT is_active FROM addon_groups WHERE id = ?', 'legacy-broken-deactivate').is_active,
      0,
      'legacy broken group was deactivated',
    );
    res = await call('get', '/api/removal/addon_group/legacy-broken-deactivate');
    assertEqualOrThrow(res.status, 200, 'assess archived legacy broken required group');
    assertOrThrow(
      blockerKeys(res.body, 'restore').includes('min_selection'),
      'archived legacy broken required group reports min_selection blocker on restore',
    );
    res = await call('post', '/api/removal/addon_group/legacy-broken-deactivate').send({
      action: 'restore',
    });
    assertEqualOrThrow(
      res.status,
      409,
      'restore of archived legacy broken required group is blocked',
    );
    assertOrThrow(
      blockerKeys(res.body, 'restore').includes('min_selection'),
      'refused addon_group restore includes min_selection blocker',
    );
    assertEqualOrThrow(
      one('SELECT is_active FROM addon_groups WHERE id = ?', 'legacy-broken-deactivate').is_active,
      0,
      'refused restore leaves legacy broken group inactive',
    );

    // Archiving a required group, removing its sole add-on while inactive, then restoring must block.
    res = await call('post', `/api/removal/addon_group/${reqGroupId}`).send({ action: 'archive' });
    assertEqualOrThrow(res.status, 200, 'archive required group with sole add-on');
    res = await call('post', `/api/removal/addon/${soleAddonId}`).send({ action: 'archive' });
    assertEqualOrThrow(res.status, 200, 'archive sole add-on while parent group is inactive');
    res = await call('post', `/api/removal/addon_group/${reqGroupId}`).send({ action: 'restore' });
    assertEqualOrThrow(
      res.status,
      409,
      'restore of required group with zero active add-ons is blocked',
    );
    assertOrThrow(
      blockerKeys(res.body, 'restore').includes('min_selection'),
      'required group restore with zero active add-ons reports min_selection blocker',
    );
    res = await call('put', `/api/addon-groups/${reqGroupId}`).send({
      is_active: false,
      addons: [{ id: soleAddonId, name: 'Sole Option', price: 1, is_active: true }],
    });
    assertEqualOrThrow(res.status, 200, 're-enable sole add-on on inactive required group');
    res = await call('post', `/api/removal/addon_group/${reqGroupId}`).send({ action: 'restore' });
    assertEqualOrThrow(
      res.status,
      200,
      'restore of required group succeeds once an active add-on is present',
    );
    assertEqualOrThrow(
      one('SELECT is_active FROM addon_groups WHERE id = ?', reqGroupId).is_active,
      1,
      'restored required group is active',
    );

    // Non-required group with min_selection=2 cannot restore when only 1 active add-on remains.
    insert('addon_groups', {
      id: 'archived-opt-min2',
      name: 'Archived Optional Min 2',
      is_required: 0,
      min_selection: 2,
      max_selection: 3,
      is_active: 0,
      created_at: now(),
      updated_at: now(),
    });
    insert('addons', {
      id: 'archived-opt-a1',
      addon_group_id: 'archived-opt-min2',
      name: 'Only Remaining',
      price: 1,
      is_active: 1,
      created_at: now(),
      updated_at: now(),
    });
    res = await call('post', '/api/removal/addon_group/archived-opt-min2').send({
      action: 'restore',
    });
    assertEqualOrThrow(
      res.status,
      409,
      'restore of optional group below min_selection is blocked',
    );
    assertOrThrow(
      blockerKeys(res.body, 'restore').includes('min_selection'),
      'optional group restore below min_selection reports min_selection blocker',
    );

    insert('addon_groups', {
      id: 'legacy-broken-unrequire',
      name: 'Legacy Broken Unrequire',
      is_required: 1,
      min_selection: 0,
      max_selection: 0,
      is_active: 1,
      created_at: now(),
      updated_at: now(),
    });
    res = await call('put', '/api/addon-groups/legacy-broken-unrequire').send({
      is_required: false,
    });
    assertEqualOrThrow(
      res.status,
      200,
      'PUT allows operator to clear is_required on legacy broken group',
    );
    assertEqualOrThrow(
      one('SELECT is_required FROM addon_groups WHERE id = ?', 'legacy-broken-unrequire')
        .is_required,
      0,
      'legacy broken group is no longer required',
    );

    // /api/menu-csv/import/addons enforces effectiveMinSelection for is_required groups.
    res = await call('post', '/api/menu-csv/import/addons').send({
      csv: [
        'group_name,addon_name,price,group_required,group_min_select,group_max_select',
        'CSV Req Broken,Bad Option,1,yes,0,0',
      ].join('\n'),
    });
    assertEqualOrThrow(res.status, 200, 'CSV required max=0 returns row validation summary');
    assertEqualOrThrow(res.body.failed, 1, 'CSV required group with max=0 fails validation');
    assertEqualOrThrow(
      count('addon_groups', 'name = ?', 'CSV Req Broken'),
      0,
      'CSV required group with max=0 is not created',
    );

    insert('addon_groups', {
      id: 'legacy-csv-broken',
      name: 'Legacy CSV Broken',
      is_required: 1,
      min_selection: 0,
      max_selection: 0,
      is_active: 1,
      created_at: now(),
      updated_at: now(),
    });
    res = await call('post', '/api/menu-csv/import/addons').send({
      csv: ['group_name,addon_name,price', 'Legacy CSV Broken,Option A,2'].join('\n'),
    });
    assertEqualOrThrow(
      res.body.failed,
      1,
      'CSV import omitting bounds against legacy broken required group fails validation',
    );

    res = await call('post', '/api/menu-csv/import/addons').send({
      csv: [
        'group_name,addon_name,price,group_required,group_min_select,group_max_select',
        'CSV Req Valid,Good Option,1,yes,0,1',
      ].join('\n'),
    });
    assertEqualOrThrow(
      res.body.failed,
      0,
      'CSV required group with min=0 max=1 and 1 addon passes',
    );
    assertEqualOrThrow(res.body.groups_created, 1, 'valid required CSV group created');

    // ── 2. N6 / S4: Variant restore barcode collision ──────────────────────
    console.log('\n─── N6/S4: Variant restore barcode collision ───');
    insert('products', { id: 'p-bc', name: 'Barcode Parent', price: 10, barcode: null });
    insert('product_variants', {
      id: 'v-bc-1',
      product_id: 'p-bc',
      name: 'Small',
      price: 8,
      barcode: 'BC-100',
      is_active: 1,
    });
    insert('product_variants', {
      id: 'v-bc-2',
      product_id: 'p-bc',
      name: 'Large',
      price: 12,
      barcode: 'BC-200',
      is_active: 1,
    });
    res = await call('post', '/api/removal/product_variant/v-bc-1').send({ action: 'archive' });
    assertEqualOrThrow(res.status, 200, 'archive variant v-bc-1');

    // Collision with parent product barcode.
    db.prepare('UPDATE products SET barcode = ? WHERE id = ?').run('BC-100', 'p-bc');
    res = await call('post', '/api/removal/product_variant/v-bc-1').send({ action: 'restore' });
    assertEqualOrThrow(res.status, 409, 'variant restore blocked when parent holds barcode');
    assertOrThrow(
      blockerKeys(res.body, 'restore').includes('barcode_in_use'),
      'parent collision reports barcode_in_use',
    );

    // Collision with active sibling variant barcode (including whitespace trimming).
    db.prepare('UPDATE products SET barcode = NULL WHERE id = ?').run('p-bc');
    db.prepare('UPDATE product_variants SET barcode = ? WHERE id = ?').run(' BC-100 ', 'v-bc-2');
    res = await call('post', '/api/removal/product_variant/v-bc-1').send({ action: 'restore' });
    assertEqualOrThrow(
      res.status,
      409,
      'variant restore blocked when active sibling holds barcode (trimmed)',
    );
    assertOrThrow(
      blockerKeys(res.body, 'restore').includes('barcode_in_use'),
      'sibling collision reports barcode_in_use',
    );

    // Archiving the colliding sibling frees the barcode for v-bc-1 restore.
    res = await call('post', '/api/removal/product_variant/v-bc-2').send({ action: 'archive' });
    assertEqualOrThrow(res.status, 200, 'archive sibling variant v-bc-2');
    res = await call('post', '/api/removal/product_variant/v-bc-1').send({ action: 'restore' });
    assertEqualOrThrow(
      res.status,
      200,
      'variant restore succeeds once colliding sibling is inactive',
    );

    // ── 3. N7: Cross-category inventory_link & product restore revalidation ─
    console.log('\n─── N7: Category archive & product restore inventory links ───');
    // Internal dependents within the same category are allowed to archive together.
    insert('categories', { id: 'cat-internal', name: 'Internal Cat' });
    insert('products', {
      id: 'p-int-target',
      name: 'Internal Stock Target',
      price: 5,
      category_id: 'cat-internal',
      track_inventory: 0,
    });
    insert('products', {
      id: 'p-int-child',
      name: 'Internal Linked Product',
      price: 10,
      category_id: 'cat-internal',
      inventory_product_id: 'p-int-target',
    });
    insert('products', {
      id: 'p-int-var-owner',
      name: 'Internal Variant Owner',
      price: 12,
      category_id: 'cat-internal',
    });
    insert('product_variants', {
      id: 'v-int-child',
      product_id: 'p-int-var-owner',
      name: 'Cup',
      price: 12,
      inventory_product_id: 'p-int-target',
      is_active: 1,
    });
    res = await call('post', '/api/removal/category/cat-internal').send({
      action: 'archive',
      resolve: ['archive_products'],
    });
    assertEqualOrThrow(
      res.status,
      200,
      `category with strictly internal inventory links archives cleanly: ${JSON.stringify(res.body)}`,
    );

    // External product dependent blocks category archive with archive_products, but allows reassign.
    insert('categories', { id: 'cat-ext-prod', name: 'External Prod Target Cat' });
    insert('categories', { id: 'cat-other', name: 'Other Cat' });
    insert('products', {
      id: 'p-ext-base',
      name: 'Base Ingredient',
      price: 4,
      category_id: 'cat-ext-prod',
    });
    insert('products', {
      id: 'p-ext-dep',
      name: 'Outside Dish',
      price: 15,
      category_id: 'cat-other',
      inventory_product_id: 'p-ext-base',
    });
    res = await call('get', '/api/removal/category/cat-ext-prod');
    assertEqualOrThrow(res.status, 200, 'assess category with external product inventory link');
    const extProdArchiveBlockers = (res.body?.blockers ?? []).filter((entry: any) =>
      entry.actions.includes('archive'),
    );
    const extProdProductsBlocker = extProdArchiveBlockers.find(
      (entry: any) => entry.key === 'products',
    );
    assertEqualOrThrow(
      JSON.stringify(extProdProductsBlocker?.resolutions),
      JSON.stringify(['reassign']),
      'category assess omits archive_products when external product inventory links exist',
    );
    assertOrThrow(
      extProdArchiveBlockers.every((entry: any) => entry.resolutions.length > 0),
      'category assess leaves archive resolvable via reassign when external product links exist',
    );
    res = await call('post', '/api/removal/category/cat-ext-prod').send({
      action: 'archive',
      resolve: ['archive_products'],
    });
    assertEqualOrThrow(
      res.status,
      409,
      'category archive_products blocked when external product links to its product',
    );
    const extProdConflictArchiveBlockers = (res.body?.impact?.blockers ?? []).filter((entry: any) =>
      entry.actions.includes('archive'),
    );
    assertEqualOrThrow(
      JSON.stringify(
        extProdConflictArchiveBlockers.find((entry: any) => entry.key === 'products')?.resolutions,
      ),
      JSON.stringify(['reassign']),
      '409 impact keeps only reassign selectable on products blocker',
    );
    assertOrThrow(
      extProdConflictArchiveBlockers.every((entry: any) => entry.resolutions.length > 0),
      '409 impact does not include an unresolvable archive blocker that locks reassign in dialog',
    );
    assertEqualOrThrow(
      one('SELECT deleted_at FROM products WHERE id = ?', 'p-ext-base').deleted_at,
      null,
      'blocked category archive leaves target product active',
    );
    res = await call('delete', '/api/categories/cat-ext-prod?action=delete_all');
    assertEqualOrThrow(
      res.status,
      409,
      'legacy DELETE /api/categories/:id?action=delete_all blocked when external product links to its product',
    );
    assertEqualOrThrow(
      one('SELECT deleted_at FROM products WHERE id = ?', 'p-ext-base').deleted_at,
      null,
      'blocked legacy category delete_all leaves target product active',
    );
    assertEqualOrThrow(
      one('SELECT deleted_at FROM categories WHERE id = ?', 'cat-ext-prod').deleted_at,
      null,
      'blocked legacy category delete_all leaves category active',
    );
    res = await call('post', '/api/removal/category/cat-ext-prod').send({
      action: 'archive',
      resolve: ['reassign'],
      target_id: 'cat-other',
    });
    assertEqualOrThrow(
      res.status,
      200,
      'category archive with reassign still succeeds despite external inventory link',
    );

    // External active variant dependent blocks category archive_products; inactive variant does not.
    insert('categories', { id: 'cat-ext-var', name: 'External Variant Target Cat' });
    insert('products', {
      id: 'p-ext-var-base',
      name: 'Milk Base',
      price: 3,
      category_id: 'cat-ext-var',
    });
    insert('products', {
      id: 'p-ext-var-owner',
      name: 'Outside Coffee',
      price: 6,
      category_id: 'cat-other',
    });
    insert('product_variants', {
      id: 'v-ext-dep',
      product_id: 'p-ext-var-owner',
      name: 'Large Latte',
      price: 7,
      inventory_product_id: 'p-ext-var-base',
      is_active: 1,
    });
    res = await call('get', '/api/removal/category/cat-ext-var');
    assertEqualOrThrow(res.status, 200, 'assess category with external active variant link');
    const extVarArchiveBlockers = (res.body?.blockers ?? []).filter((entry: any) =>
      entry.actions.includes('archive'),
    );
    assertEqualOrThrow(
      JSON.stringify(
        extVarArchiveBlockers.find((entry: any) => entry.key === 'products')?.resolutions,
      ),
      JSON.stringify(['reassign']),
      'category assess omits archive_products when external active variant links exist',
    );
    assertOrThrow(
      extVarArchiveBlockers.every((entry: any) => entry.resolutions.length > 0),
      'category assess leaves archive resolvable via reassign when external variant links exist',
    );
    res = await call('post', '/api/removal/category/cat-ext-var').send({
      action: 'archive',
      resolve: ['archive_products'],
    });
    assertEqualOrThrow(
      res.status,
      409,
      'category archive_products blocked when external active variant links to its product',
    );
    const extVarConflictArchiveBlockers = (res.body?.impact?.blockers ?? []).filter((entry: any) =>
      entry.actions.includes('archive'),
    );
    assertEqualOrThrow(
      JSON.stringify(
        extVarConflictArchiveBlockers.find((entry: any) => entry.key === 'products')?.resolutions,
      ),
      JSON.stringify(['reassign']),
      '409 impact for external variant link keeps only reassign selectable on products blocker',
    );
    assertOrThrow(
      extVarConflictArchiveBlockers.every((entry: any) => entry.resolutions.length > 0),
      '409 impact for external variant link does not lock out reassign in dialog',
    );
    res = await call('delete', '/api/categories/cat-ext-var?action=delete_all');
    assertEqualOrThrow(
      res.status,
      409,
      'legacy DELETE /api/categories/:id?action=delete_all blocked when external active variant links to its product',
    );
    assertEqualOrThrow(
      one('SELECT deleted_at FROM products WHERE id = ?', 'p-ext-var-base').deleted_at,
      null,
      'blocked legacy category delete_all leaves variant target product active',
    );
    assertEqualOrThrow(
      one('SELECT deleted_at FROM categories WHERE id = ?', 'cat-ext-var').deleted_at,
      null,
      'blocked legacy category delete_all leaves variant target category active',
    );
    db.prepare('UPDATE product_variants SET is_active = 0 WHERE id = ?').run('v-ext-dep');
    res = await call('get', '/api/removal/category/cat-ext-var');
    assertEqualOrThrow(res.status, 200, 'assess category after external variant is deactivated');
    assertEqualOrThrow(
      JSON.stringify(
        (res.body?.blockers ?? []).find(
          (entry: any) => entry.key === 'products' && entry.actions.includes('archive'),
        )?.resolutions,
      ),
      JSON.stringify(['reassign', 'archive_products']),
      'category assess offers archive_products again once external variant dependent is inactive',
    );
    res = await call('post', '/api/removal/category/cat-ext-var').send({
      action: 'archive',
      resolve: ['archive_products'],
    });
    assertEqualOrThrow(
      res.status,
      200,
      'category archive_products succeeds once external variant dependent is inactive',
    );

    insert('categories', { id: 'cat-legacy-int', name: 'Legacy Internal Cat' });
    insert('products', {
      id: 'p-leg-target',
      name: 'Legacy Internal Target',
      price: 5,
      category_id: 'cat-legacy-int',
    });
    insert('products', {
      id: 'p-leg-child',
      name: 'Legacy Internal Child',
      price: 10,
      category_id: 'cat-legacy-int',
      inventory_product_id: 'p-leg-target',
    });
    res = await call('delete', '/api/categories/cat-legacy-int?action=delete_all');
    assertEqualOrThrow(
      res.status,
      200,
      'legacy DELETE /api/categories/:id?action=delete_all succeeds with strictly internal links',
    );
    assertOrThrow(
      Boolean(one('SELECT deleted_at FROM categories WHERE id = ?', 'cat-legacy-int').deleted_at),
      'legacy delete_all soft-deleted category',
    );
    assertOrThrow(
      Boolean(one('SELECT deleted_at FROM products WHERE id = ?', 'p-leg-target').deleted_at),
      'legacy delete_all soft-deleted category products',
    );

    // Product restore revalidates inventory_product_id without silently clearing it.
    res = await call('post', '/api/removal/category/cat-internal').send({ action: 'restore' });
    assertEqualOrThrow(res.status, 200, 'restore cat-internal');
    // p-int-child points to p-int-target which is still archived.
    res = await call('post', '/api/removal/product/p-int-child').send({ action: 'restore' });
    assertEqualOrThrow(
      res.status,
      409,
      'product restore blocked when inventory_product_id target is archived',
    );
    assertOrThrow(
      blockerKeys(res.body, 'restore').includes('inventory_link'),
      'archived link target reports inventory_link blocker on restore',
    );
    assertEqualOrThrow(
      one('SELECT inventory_product_id FROM products WHERE id = ?', 'p-int-child')
        .inventory_product_id,
      'p-int-target',
      'refused restore does not silently clear inventory_product_id',
    );
    // Restore non-stock-tracked target, then restore child -> succeeds (no extra track_inventory check).
    res = await call('post', '/api/removal/product/p-int-target').send({ action: 'restore' });
    assertEqualOrThrow(res.status, 200, 'restore non-stock-tracked target');
    res = await call('post', '/api/removal/product/p-int-child').send({ action: 'restore' });
    assertEqualOrThrow(
      res.status,
      200,
      'product restore succeeds once non-stock-tracked target is active',
    );

    // Product restore 1:1 link collision.
    insert('products', { id: 'p-1to1-target', name: 'Shared Target', price: 5 });
    insert('products', {
      id: 'p-1to1-arch',
      name: 'Archived Linker',
      price: 10,
      inventory_product_id: 'p-1to1-target',
      deleted_at: now(),
    });
    insert('products', {
      id: 'p-1to1-live',
      name: 'Live Linker',
      price: 10,
      inventory_product_id: 'p-1to1-target',
    });
    res = await call('post', '/api/removal/product/p-1to1-arch').send({ action: 'restore' });
    assertEqualOrThrow(res.status, 409, 'product restore blocked on 1:1 inventory link collision');
    assertOrThrow(
      blockerKeys(res.body, 'restore').includes('inventory_link'),
      '1:1 collision reports inventory_link blocker on restore',
    );

    // Product restore 2-hop chain violation (target itself linked to another product).
    insert('products', { id: 'p-chain-root', name: 'Chain Root', price: 2 });
    insert('products', {
      id: 'p-chain-mid',
      name: 'Chain Mid',
      price: 4,
      inventory_product_id: 'p-chain-root',
    });
    insert('products', {
      id: 'p-chain-top',
      name: 'Chain Top',
      price: 8,
      inventory_product_id: 'p-chain-mid',
      deleted_at: now(),
    });
    res = await call('post', '/api/removal/product/p-chain-top').send({ action: 'restore' });
    assertEqualOrThrow(
      res.status,
      409,
      'product restore blocked when target is itself linked (2-hop chain)',
    );
    assertOrThrow(
      blockerKeys(res.body, 'restore').includes('inventory_link'),
      '2-hop outgoing chain reports inventory_link blocker on restore',
    );

    // Product restore 2-hop chain violation (archived product has an active incoming link).
    insert('products', { id: 'p-in-leaf', name: 'Incoming Leaf', price: 2 });
    insert('products', {
      id: 'p-in-mid',
      name: 'Incoming Mid',
      price: 4,
      inventory_product_id: 'p-in-leaf',
      deleted_at: now(),
    });
    insert('products', {
      id: 'p-in-head',
      name: 'Incoming Head',
      price: 8,
      inventory_product_id: 'p-in-mid',
    });
    res = await call('post', '/api/removal/product/p-in-mid').send({ action: 'restore' });
    assertEqualOrThrow(
      res.status,
      409,
      'product restore blocked when active product links into it (2-hop chain)',
    );
    assertOrThrow(
      blockerKeys(res.body, 'restore').includes('inventory_link'),
      '2-hop incoming chain reports inventory_link blocker on restore',
    );

    // Variant restore revalidates inventory_product_id (archived target, 2-hop chain, self-link).
    insert('products', { id: 'p-vlink-root', name: 'Variant Link Root', price: 2 });
    insert('products', { id: 'p-vlink-target', name: 'Variant Link Target', price: 4 });
    insert('products', { id: 'p-vlink-owner', name: 'Variant Link Owner', price: 8 });
    insert('product_variants', {
      id: 'v-vlink',
      product_id: 'p-vlink-owner',
      name: 'Linked Cup',
      price: 9,
      inventory_product_id: 'p-vlink-target',
      is_active: 1,
    });
    res = await call('post', '/api/removal/product_variant/v-vlink').send({ action: 'archive' });
    assertEqualOrThrow(res.status, 200, 'archive linked variant');
    res = await call('post', '/api/removal/product/p-vlink-target').send({ action: 'archive' });
    assertEqualOrThrow(res.status, 200, 'archive target product once variant is inactive');

    res = await call('get', '/api/removal/product_variant/v-vlink');
    assertEqualOrThrow(res.status, 200, 'assess archived variant with archived target');
    assertOrThrow(
      blockerKeys(res.body, 'restore').includes('inventory_link'),
      'variant assess reports inventory_link blocker when target is archived',
    );
    res = await call('post', '/api/removal/product_variant/v-vlink').send({ action: 'restore' });
    assertEqualOrThrow(
      res.status,
      409,
      'variant restore blocked when inventory_product_id target is archived',
    );
    assertOrThrow(
      blockerKeys(res.body, 'restore').includes('inventory_link'),
      'archived target reports inventory_link blocker on variant restore',
    );
    assertEqualOrThrow(
      one('SELECT is_active, inventory_product_id FROM product_variants WHERE id = ?', 'v-vlink')
        .inventory_product_id,
      'p-vlink-target',
      'refused variant restore keeps inventory_product_id intact',
    );

    res = await call('post', '/api/removal/product/p-vlink-target').send({ action: 'restore' });
    assertEqualOrThrow(res.status, 200, 'restore target product');
    res = await call('put', '/api/products/p-vlink-target').send({
      inventory_product_id: 'p-vlink-root',
    });
    assertEqualOrThrow(res.status, 200, 'link target product to root while variant is archived');
    res = await call('post', '/api/removal/product_variant/v-vlink').send({ action: 'restore' });
    assertEqualOrThrow(
      res.status,
      409,
      'variant restore blocked when target is itself linked (2-hop chain)',
    );
    assertOrThrow(
      blockerKeys(res.body, 'restore').includes('inventory_link'),
      '2-hop chain reports inventory_link blocker on variant restore',
    );

    res = await call('put', '/api/products/p-vlink-target').send({ inventory_product_id: null });
    assertEqualOrThrow(res.status, 200, 'unlink target product from root');
    res = await call('post', '/api/removal/product_variant/v-vlink').send({ action: 'restore' });
    assertEqualOrThrow(
      res.status,
      200,
      'variant restore succeeds once target is active and unlinked',
    );
    assertEqualOrThrow(
      one('SELECT is_active FROM product_variants WHERE id = ?', 'v-vlink').is_active,
      1,
      'restored variant is active',
    );

    insert('product_variants', {
      id: 'v-vlink-self',
      product_id: 'p-vlink-owner',
      name: 'Self Linked Variant',
      price: 9,
      inventory_product_id: 'p-vlink-owner',
      is_active: 0,
      archived_at: now(),
    });
    res = await call('post', '/api/removal/product_variant/v-vlink-self').send({
      action: 'restore',
    });
    assertEqualOrThrow(
      res.status,
      409,
      'variant restore blocked when inventory_product_id points to parent product',
    );
    assertOrThrow(
      blockerKeys(res.body, 'restore').includes('inventory_link'),
      'self-linked variant reports inventory_link blocker on restore',
    );

    // ── 4. N8 / S6: Customer import_batch_id bulk removal > 500 ────────────
    console.log('\n─── N8/S6: Customer import batch > 500 & trimmed confirmation ───');
    const csvLines = ['name,phone,email'];
    for (let i = 1; i <= 505; i++) {
      csvLines.push(`Batch Cust ${i},,batch${i}@example.com`);
    }
    res = await call('post', '/api/customers/import-csv').send({ csv: csvLines.join('\n') });
    assertEqualOrThrow(res.status, 200, `import 505 customers: ${JSON.stringify(res.body)}`);
    assertEqualOrThrow(res.body.created, 505, 'all 505 customers imported');

    res = await call('get', '/api/removal/customer/import-batches');
    assertEqualOrThrow(res.status, 200, 'list import batches');
    assertEqualOrThrow(res.body.batches.length, 1, 'one large import batch listed');
    assertEqualOrThrow(res.body.batches[0].total, 505, 'batch total matches 505 rows');
    assertEqualOrThrow(res.body.batches[0].remaining, 505, 'batch remaining matches 505 rows');
    const largeBatchId = res.body.batches[0].batch_id;

    // Trimmed confirmation removes all 505 records in one confirmed request.
    res = await call('post', '/api/removal/customer/bulk').send({
      action: 'auto',
      import_batch_id: largeBatchId,
      confirmation: '  505  ',
    });
    assertEqualOrThrow(
      res.status,
      200,
      `bulk remove 505-row import batch with trimmed confirmation: ${JSON.stringify(res.body)}`,
    );
    assertEqualOrThrow(res.body.results.length, 505, 'all 505 rows returned in results');
    assertOrThrow(
      res.body.results.every((entry: any) => entry.outcome === 'deleted'),
      'all 505 unused imported customers deleted',
    );
    assertEqualOrThrow(
      count('customers', 'import_batch_id = ?', largeBatchId),
      0,
      'zero customers remain in batch',
    );

    // Explicit client-supplied ids array remains capped at 500.
    const explicitIds = Array.from({ length: 501 }, (_, i) => `cust-cap-${i}`);
    res = await call('post', '/api/removal/customer/bulk').send({
      action: 'auto',
      ids: explicitIds,
      confirmation: '501',
    });
    assertEqualOrThrow(res.status, 400, 'explicit 501-id bulk request is still rejected');
    assertOrThrow(
      String(res.body.error || '').includes('500'),
      'explicit bulk limit error names the 500 cap',
    );

    // ── 5. N13: Direct product CSV events & /import/addons exact cache keys ─
    console.log('\n─── N13: Direct CSV product events & exact addon group cache keys ───');
    insert('categories', { id: 'cat-csv-n13', name: 'CSV N13' });
    insert('products', {
      id: 'prod-direct-n13',
      name: 'Direct CSV Coffee',
      category_id: 'cat-csv-n13',
      price: 5,
      is_active: 1,
    });
    const eventsBefore = count(
      'integration_events',
      `type = 'menu.product.updated' AND json_extract(data_json, '$.entity_id') = ?`,
      'prod-direct-n13',
    );
    res = await call('post', '/api/menu-csv/import/products').send({
      csv: [
        'id,sku,name,category,price,description,cost,tax_category,tax_behavior,cashback_percent,tags,is_active',
        'prod-direct-n13,,Direct CSV Coffee,CSV N13,7.50,Updated direct,2,,,,,yes',
      ].join('\n'),
    });
    assertEqualOrThrow(res.status, 200, `direct product CSV import: ${JSON.stringify(res.body)}`);
    assertEqualOrThrow(res.body.updated, 1, 'direct product CSV updated 1 product');
    const eventsAfter = count(
      'integration_events',
      `type = 'menu.product.updated' AND json_extract(data_json, '$.entity_id') = ?`,
      'prod-direct-n13',
    );
    assertEqualOrThrow(
      eventsAfter - eventsBefore,
      1,
      'direct product CSV update emits menu.product.updated event',
    );

    // /import/addons exact-name cache matching (no lowercase collision with existing 'Toppings').
    insert('addon_groups', {
      id: 'group-toppings-cap',
      name: 'Toppings',
      is_required: 0,
      min_selection: 0,
      max_selection: 3,
      is_active: 1,
      created_at: now(),
      updated_at: now(),
    });
    res = await call('post', '/api/menu-csv/import/addons').send({
      csv: [
        'group_name,addon_name,price,group_required,group_min_select,group_max_select',
        'toppings,Lowercase Sprinkles,1,no,0,2',
        'Toppings,Capital Syrup,2,no,0,3',
      ].join('\n'),
    });
    assertEqualOrThrow(res.status, 200, `addon CSV exact casing: ${JSON.stringify(res.body)}`);
    assertEqualOrThrow(res.body.failed, 0, 'both distinct-case rows succeed');
    const lowerGroup = one('SELECT id FROM addon_groups WHERE name = ?', 'toppings');
    assertOrThrow(Boolean(lowerGroup?.id), 'lowercase toppings group created separately');
    assertOrThrow(
      lowerGroup.id !== 'group-toppings-cap',
      'lowercase toppings group has distinct id from existing Toppings',
    );
    assertEqualOrThrow(
      count('addon_groups', 'name = ?', 'Toppings'),
      1,
      'no duplicate Toppings group created',
    );
    assertEqualOrThrow(
      one('SELECT addon_group_id FROM addons WHERE name = ?', 'Lowercase Sprinkles').addon_group_id,
      lowerGroup.id,
      'Row 1 addon attached to lowercase toppings group',
    );
    assertEqualOrThrow(
      one('SELECT addon_group_id FROM addons WHERE name = ?', 'Capital Syrup').addon_group_id,
      'group-toppings-cap',
      'Row 2 addon resolved to existing Toppings group rather than colliding in cache',
    );

    assertEqualOrThrow(db.prepare('PRAGMA foreign_key_check').all().length, 0, 'foreign keys hold');
    console.log('\nAll catalog & removal regression tests passed');
  } finally {
    closeDatabase();
    fs.rmSync(testDir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
