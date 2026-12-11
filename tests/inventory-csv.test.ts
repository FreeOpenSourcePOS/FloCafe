/**
 * Supplies and recipes CSV: Harbor & Bean example imports end to end with linked recipes, opening
 * stock is a `count` movement, units are checked, re-import never doubles, replace is explicit,
 * the review token gates commits, stock deducts on an order, and a batch can be undone.
 *
 * Usage: node tests/run-electron-node-test.cjs tests/inventory-csv.test.ts
 */
const Module = require('module');
const expressRateLimit = require('express-rate-limit');
const originalLoad = Module._load;
const fs = require('fs');
const os = require('os');
const path = require('path');
const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-inventory-csv-'));
Module._load = function (request: string, parent: unknown, isMain: boolean) {
  if (request === 'electron')
    return { app: { isPackaged: true, getPath: () => testDir, getVersion: () => 'test' } };
  return originalLoad.apply(this, arguments as any);
};
process.env.JWT_SECRET = 'test-secret-inventory-csv';

const express = require('express');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const request = require('supertest');
const { initDatabase, getDatabase, closeDatabase, now } = require('../main/db');
const { getJWTSecret } = require('../main/routes/auth');
const { inventoryCsvRoutes } = require('../main/routes/inventory-csv');
const { buildRecipeSnapshot, applyRecipeSnapshot } = require('../main/services/recipes');
const { assertOrThrow, assertEqualOrThrow } = require('./helpers/test-setup');

async function main() {
  initDatabase();
  const db = getDatabase();
  const ts = now();
  db.prepare(
    `INSERT INTO users (id, name, email, password, role, is_active, created_at, updated_at)
     VALUES ('owner-i', 'Owner', 'owner-i@test.local', ?, 'owner', 1, ?, ?)`,
  ).run(bcrypt.hashSync('pw', 10), ts, ts);
  db.prepare(
    `INSERT INTO categories (id, name, sort_order) VALUES ('c-bev', 'Beverages', 1), ('c-food', 'Food', 2)`,
  ).run();
  const addProduct = (id: string, name: string, cat: string) =>
    db
      .prepare(
        `INSERT INTO products (id, category_id, name, price, tax_type, is_active, sort_order, created_at, updated_at)
         VALUES (?, ?, ?, 100, 'none', 1, 1, ?, ?)`,
      )
      .run(id, cat, name, ts, ts);
  addProduct('p-cap', 'Cappuccino', 'c-bev');
  addProduct('p-burger', 'Classic Burger', 'c-food');
  addProduct('p-dup-1', 'Special', 'c-bev');
  addProduct('p-dup-2', 'Special', 'c-food');
  addProduct('p-nomap', 'Water', 'c-bev');

  const app = express();
  app.use(expressRateLimit({ windowMs: 60 * 1000, limit: 1000 }));
  app.use(express.json({ limit: '1mb' }));
  app.use((req: any, _res: any, next: any) => {
    req.user = jwt.verify(String(req.headers.authorization).split(' ')[1], getJWTSecret());
    next();
  });
  app.use('/api/inventory-csv', inventoryCsvRoutes);
  const token = jwt.sign(
    { userId: 'owner-i', email: 'owner-i@test.local', role: 'owner' },
    getJWTSecret(),
    { expiresIn: '1h' },
  );
  const auth = { Authorization: `Bearer ${token}` };
  const post = (url: string, body: any) =>
    request(app).post(`/api/inventory-csv${url}`).set(auth).send(body);
  const stockOf = (name: string) =>
    Number(
      db.prepare('SELECT stock_quantity FROM supplies WHERE name = ?').get(name).stock_quantity,
    );

  const suppliesCsv = [
    'name,base_unit,opening_stock,low_stock_threshold,is_active',
    'Espresso Beans,kg,5,1,yes',
    'Whole Milk,l,20,5,yes',
    'Burger Buns,each,40,10,yes',
    'Bad Unit,pounds,1,,yes',
    'Espresso Beans,kg,1,,yes',
  ].join('\n');

  try {
    console.log('Templates and exports');
    const tpl = await request(app).get('/api/inventory-csv/template/supplies').set(auth);
    assertEqualOrThrow(tpl.status, 200, 'supplies template downloads');
    assertOrThrow(tpl.text.startsWith('name,base_unit'), 'template has the import header');
    assertEqualOrThrow(
      (await request(app).get('/api/inventory-csv/template/nope').set(auth)).status,
      404,
      'unknown template is 404',
    );

    console.log('Supplies import');
    const dry = await post('/import/supplies', { csv: suppliesCsv, dryRun: true });
    assertEqualOrThrow(dry.status, 200, 'dry run responds');
    assertEqualOrThrow(dry.body.toCreate.length, 3, 'three valid supplies planned');
    assertEqualOrThrow(dry.body.errors.length, 2, 'bad unit and in-file duplicate are row errors');
    assertEqualOrThrow(
      Number(db.prepare('SELECT COUNT(*) c FROM supplies').get().c),
      0,
      'dry run writes nothing',
    );
    assertEqualOrThrow(
      (await post('/import/supplies', { csv: suppliesCsv })).status,
      409,
      'commit without a review token is refused',
    );
    assertEqualOrThrow(
      (await post('/import/supplies', { csv: suppliesCsv, reviewToken: 'wrong' })).status,
      409,
      'a wrong token is refused',
    );

    const commit = await post('/import/supplies', {
      csv: suppliesCsv,
      reviewToken: dry.body.reviewToken,
    });
    assertEqualOrThrow(commit.status, 201, 'commit succeeds');
    assertEqualOrThrow(commit.body.created, 3, 'three supplies created');
    assertEqualOrThrow(stockOf('Espresso Beans'), 5, 'opening stock applied');
    const mv = db
      .prepare(
        `SELECT movement_type, reason, actor_user_id, reference_type FROM supply_movements WHERE supply_id = (SELECT id FROM supplies WHERE name = 'Whole Milk')`,
      )
      .all();
    assertEqualOrThrow(mv.length, 1, 'opening stock is one movement');
    assertEqualOrThrow(mv[0].movement_type, 'count', 'as a count movement');
    assertEqualOrThrow(mv[0].reason, 'csv_import', 'with reason csv_import');
    assertEqualOrThrow(mv[0].actor_user_id, 'owner-i', 'attributed to the acting user');

    const again = await post('/import/supplies', {
      csv: suppliesCsv,
      reviewToken: dry.body.reviewToken,
    });
    assertEqualOrThrow(again.body.created, 0, 're-import creates nothing');
    assertEqualOrThrow(stockOf('Espresso Beans'), 5, 're-import never double-counts stock');

    console.log('Recipes import');
    const recipesCsv = [
      'product,category,category_parent,yield,supply,quantity,unit',
      'Cappuccino,Beverages,,1,Espresso Beans,18,g',
      'Cappuccino,Beverages,,1,Whole Milk,150,ml',
      'Classic Burger,Food,,1,Burger Buns,1,each',
      'Classic Burger,Food,,1,Cheese Slice,1,each',
      'Special,,,1,Whole Milk,10,ml',
      'Ghost Dish,,,1,Whole Milk,10,ml',
      'Water,,,1,Whole Milk,5,kg',
    ].join('\n');
    const rDry = await post('/import/recipes', { csv: recipesCsv, dryRun: true });
    assertEqualOrThrow(rDry.status, 200, 'recipe dry run responds');
    const errorText = JSON.stringify(rDry.body.errors);
    assertOrThrow(errorText.includes('ambiguous'), 'a product on two categories is ambiguous');
    assertOrThrow(errorText.includes('Ghost Dish'), 'a missing product is a row error');
    assertOrThrow(
      errorText.includes('cannot be converted'),
      'incompatible units are rejected, not reinterpreted',
    );
    assertOrThrow(errorText.includes('Cheese Slice'), 'a missing supply is an error by default');
    assertEqualOrThrow(rDry.body.toSave.length, 1, 'only the clean recipe is saved (Cappuccino)');
    assertOrThrow(
      rDry.body.unlinked.productsWithoutRecipe.includes('Water'),
      'review lists products with no recipe',
    );
    assertOrThrow(
      rDry.body.unlinked.suppliesUsedByNoRecipe.includes('Burger Buns'),
      'review lists supplies used by no recipe',
    );

    const withCreate = await post('/import/recipes', {
      csv: recipesCsv,
      dryRun: true,
      createMissingSupplies: true,
    });
    assertEqualOrThrow(
      withCreate.body.suppliesToCreate.length,
      1,
      'auto-create plans the missing supply',
    );
    assertEqualOrThrow(withCreate.body.toSave.length, 2, 'so the burger recipe becomes valid');
    assertEqualOrThrow(
      (await post('/import/recipes', { csv: recipesCsv, createMissingSupplies: true })).status,
      409,
      'recipe commit needs the review token',
    );

    const rCommit = await post('/import/recipes', {
      csv: recipesCsv,
      createMissingSupplies: true,
      reviewToken: withCreate.body.reviewToken,
    });
    assertEqualOrThrow(rCommit.status, 201, 'recipe commit succeeds');
    assertEqualOrThrow(rCommit.body.created, 2, 'two recipes created');
    assertEqualOrThrow(rCommit.body.suppliesCreated, 1, 'one supply auto-created');
    assertEqualOrThrow(
      Number(db.prepare('SELECT COUNT(*) c FROM recipe_items').get().c),
      4,
      'four recipe lines saved',
    );
    const recipeBatch = rCommit.body.batchId;

    const rSkip = await post('/import/recipes', {
      csv: recipesCsv,
      createMissingSupplies: true,
      reviewToken: withCreate.body.reviewToken,
    });
    assertEqualOrThrow(rSkip.body.created, 0, 're-import skips existing recipes');
    assertEqualOrThrow(
      Number(db.prepare('SELECT COUNT(*) c FROM recipes').get().c),
      2,
      'no duplicate recipes',
    );
    assertEqualOrThrow(
      (await post('/import/recipes', { csv: recipesCsv, mode: 'bogus', dryRun: true })).status,
      400,
      'an unknown mode is rejected',
    );

    console.log('Replace mode');
    const changed = recipesCsv.replace('Espresso Beans,18,g', 'Espresso Beans,20,g');
    const replaceDry = await post('/import/recipes', {
      csv: changed,
      mode: 'replace',
      createMissingSupplies: true,
      dryRun: true,
    });
    assertOrThrow(
      replaceDry.body.toSave.some((r: any) => r.product === 'Cappuccino' && r.replacesExisting),
      'replace names the recipe it overwrites',
    );
    const replaced = await post('/import/recipes', {
      csv: changed,
      mode: 'replace',
      createMissingSupplies: true,
      reviewToken: replaceDry.body.reviewToken,
    });
    assertEqualOrThrow(replaced.body.replaced, 2, 'both recipes replaced');
    const qty = db
      .prepare(
        `SELECT ri.quantity FROM recipe_items ri JOIN supplies s ON s.id = ri.supply_id WHERE s.name = 'Espresso Beans'`,
      )
      .get();
    assertEqualOrThrow(Number(qty.quantity), 20, 'replacement lines are applied');

    console.log('Stock deducts on an order');
    const snapshot = buildRecipeSnapshot(db, 'p-cap', 2);
    applyRecipeSnapshot(db, snapshot, {
      direction: 'deplete',
      actorUserId: 'owner-i',
      referenceId: 'order-item-1',
    });
    assertEqualOrThrow(
      Math.round(stockOf('Espresso Beans') * 1000) / 1000,
      4.96,
      'two cappuccinos use 40 g of beans (kg base)',
    );
    assertEqualOrThrow(
      Math.round(stockOf('Whole Milk') * 1000) / 1000,
      19.7,
      'and 300 ml of milk (l base)',
    );

    console.log('Exports round trip');
    const sExport = await request(app).get('/api/inventory-csv/export/supplies').set(auth);
    assertOrThrow(
      sExport.text.includes('Espresso Beans') && sExport.text.includes('flo_csv_encoding'),
      'supplies export lists stock with the encoding marker',
    );
    const rExport = await request(app).get('/api/inventory-csv/export/recipes').set(auth);
    assertOrThrow(
      rExport.text.includes('Cappuccino') && rExport.text.includes('Cheese Slice'),
      'recipes export lists lines',
    );
    const reDry = await post('/import/recipes', { csv: rExport.text, dryRun: true });
    assertEqualOrThrow(reDry.body.errors.length, 0, 'an export imports back without errors');
    assertEqualOrThrow(reDry.body.toSave.length, 0, 'and changes nothing in skip mode');

    console.log('Undo');
    const undoRecipes = await post(`/batches/${recipeBatch}/undo`, {});
    assertEqualOrThrow(
      undoRecipes.status,
      409,
      'an older import is refused while a newer one changed the same recipes',
    );
    const undoReplace = await post(`/batches/${replaced.body.batchId}/undo`, {});
    assertEqualOrThrow(undoReplace.status, 200, 'the replace batch undoes');
    const restored = db
      .prepare(
        `SELECT ri.quantity FROM recipe_items ri JOIN supplies s ON s.id = ri.supply_id WHERE s.name = 'Espresso Beans'`,
      )
      .get();
    assertEqualOrThrow(Number(restored.quantity), 18, 'replace undo restores the previous lines');
    assertEqualOrThrow(
      (await post(`/batches/${replaced.body.batchId}/undo`, {})).status,
      409,
      'a batch undoes only once',
    );
    const undoCreate = await post(`/batches/${recipeBatch}/undo`, {});
    assertEqualOrThrow(undoCreate.status, 200, 'then the original recipe import undoes');
    assertEqualOrThrow(
      Number(db.prepare('SELECT COUNT(*) c FROM recipes').get().c),
      0,
      'its recipes are gone',
    );
    assertEqualOrThrow(
      Number(
        db
          .prepare(
            `SELECT COUNT(*) c FROM supplies WHERE name = 'Cheese Slice' AND deleted_at IS NULL`,
          )
          .get().c,
      ),
      0,
      'and the auto-created supply is removed',
    );

    const undoSupplies = await post(`/batches/${commit.body.batchId}/undo`, {});
    assertEqualOrThrow(
      undoSupplies.status,
      409,
      'supplies with later stock movements are not undone',
    );
    assertOrThrow(
      JSON.stringify(undoSupplies.body.conflicts).includes('Espresso Beans'),
      'and the conflict names them',
    );

    console.log('Limits and permission');
    assertEqualOrThrow(
      (
        await post('/import/supplies', {
          csv: 'name,base_unit\n' + 'x,kg\n'.repeat(5),
          dryRun: true,
        })
      ).status,
      200,
      'a small file parses',
    );
    assertEqualOrThrow(
      (await post('/import/supplies', { csv: 'x'.repeat(100_001), dryRun: true })).status,
      400,
      'the 100,000-byte limit applies',
    );
    assertEqualOrThrow(
      (await post('/import/supplies', { csv: 'name\nfoo', dryRun: true })).status,
      400,
      'a missing required column is a 400',
    );

    console.log('\nall inventory csv checks passed');
  } finally {
    closeDatabase();
    fs.rmSync(testDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
