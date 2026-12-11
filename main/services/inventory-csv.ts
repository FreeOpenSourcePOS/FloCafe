import { createHash, randomUUID } from 'node:crypto';
import { getDatabase, now, withTxn } from '../db';
import {
  CsvImportError,
  FLO_CSV_ENCODING_COLUMN,
  FLO_CSV_ENCODING_QUOTE_V1,
  decodeQuoteV1Field,
  parseCSV,
  toQuoteV1CsvRow,
} from '../lib/csv';
import { SUPPLY_UNITS, convertQuantity, isSupplyUnit, type SupplyUnit } from './units';
import { applySupplyStockChange, createSupply } from './supplies';
import { deleteRecipe, saveRecipe } from './recipes';
import { recordAudit } from './audit-log';

type Db = ReturnType<typeof getDatabase>;

export type CsvKind = 'supplies' | 'recipes';
export type RecipeMode = 'skip' | 'replace';

export interface RowIssue {
  row: number;
  error: string;
}

export const SUPPLIES_HEADER = 'name,base_unit,opening_stock,low_stock_threshold,is_active';
export const RECIPES_HEADER = 'product,category,category_parent,yield,supply,quantity,unit';

export const TEMPLATES: Record<CsvKind, string> = {
  supplies: [
    SUPPLIES_HEADER,
    'Espresso Beans,kg,5,1,yes',
    'Whole Milk,l,20,5,yes',
    'Oat Milk,l,8,2,yes',
    'Burger Buns,each,40,10,yes',
  ].join('\n'),
  recipes: [
    RECIPES_HEADER,
    'Cappuccino,Beverages,,1,Espresso Beans,18,g',
    'Cappuccino,Beverages,,1,Whole Milk,150,ml',
    'Classic Burger,Food,,1,Burger Buns,1,each',
  ].join('\n'),
};

const TRUE_TOKENS = new Set(['true', 'yes', '1']);
const FALSE_TOKENS = new Set(['false', 'no', '0']);
const TEXT_FIELDS = new Set(['name', 'product', 'category', 'category_parent', 'supply']);

function key(value: string): string {
  return value.trim().toLowerCase();
}

/** Reads CSV text into header-keyed rows; quote-v1 text cells are decoded. */
export function readRows(csv: unknown, requiredHeaders: string[]): Record<string, string>[] {
  if (typeof csv !== 'string' || !csv) throw new CsvImportError('No CSV data provided');
  const table = parseCSV(csv);
  const headers = (table[0] ?? []).map((h) => h.trim().toLowerCase());
  for (const required of requiredHeaders) {
    if (!headers.includes(required))
      throw new CsvImportError(`CSV is missing the "${required}" column`);
  }
  if (table.length < 2) throw new CsvImportError('CSV has no data rows');
  return table.slice(1).map((cells, index) => {
    if (cells.length > headers.length) {
      throw new CsvImportError(
        `CSV row ${index + 2} has ${cells.length} cells; expected at most ${headers.length}`,
      );
    }
    const quoteV1 =
      (cells[headers.indexOf(FLO_CSV_ENCODING_COLUMN)] ?? '').trim() === FLO_CSV_ENCODING_QUOTE_V1;
    const row: Record<string, string> = {};
    headers.forEach((header, i) => {
      const cell = (cells[i] ?? '').trim();
      row[header] = quoteV1 && TEXT_FIELDS.has(header) ? decodeQuoteV1Field(cell) : cell;
    });
    return row;
  });
}

function parseNonNegative(value: string, field: string): number | string {
  if (value === '') return 0;
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return `${field} must be a non-negative number`;
  return n;
}

export function reviewTokenFor(parts: unknown[]): string {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 32);
}

// ── Supplies ────────────────────────────────────────────────────────────────

interface SupplyPlanRow {
  row: number;
  name: string;
  baseUnit: SupplyUnit;
  openingStock: number;
  lowStockThreshold: number | null;
  isActive: boolean;
}

export interface SuppliesPlan {
  create: SupplyPlanRow[];
  skippedExisting: string[];
  errors: RowIssue[];
}

export function planSuppliesImport(db: Db, rows: Record<string, string>[]): SuppliesPlan {
  const existing = new Set(
    (
      db.prepare('SELECT name FROM supplies WHERE deleted_at IS NULL').all() as { name: string }[]
    ).map((r) => key(r.name)),
  );
  const seen = new Set<string>();
  const plan: SuppliesPlan = { create: [], skippedExisting: [], errors: [] };
  rows.forEach((row, index) => {
    const line = index + 2;
    const fail = (error: string) => plan.errors.push({ row: line, error });
    const name = row.name ?? '';
    if (!name) return fail('name is required');
    if (name.length > 200) return fail('name is too long');
    if (seen.has(key(name))) return fail(`duplicate supply "${name}" in this file`);
    seen.add(key(name));
    const unit = key(row.base_unit ?? '');
    if (!isSupplyUnit(unit)) return fail(`base_unit must be one of ${SUPPLY_UNITS.join(', ')}`);
    const opening = parseNonNegative(row.opening_stock ?? '', 'opening_stock');
    if (typeof opening === 'string') return fail(opening);
    const rawThreshold = row.low_stock_threshold ?? '';
    const threshold =
      rawThreshold === '' ? null : parseNonNegative(rawThreshold, 'low_stock_threshold');
    if (typeof threshold === 'string') return fail(threshold);
    const activeToken = key(row.is_active ?? '');
    if (activeToken && !TRUE_TOKENS.has(activeToken) && !FALSE_TOKENS.has(activeToken)) {
      return fail('is_active must be yes or no');
    }
    if (existing.has(key(name))) {
      plan.skippedExisting.push(name);
      return;
    }
    plan.create.push({
      row: line,
      name,
      baseUnit: unit,
      openingStock: opening,
      lowStockThreshold: threshold,
      isActive: !FALSE_TOKENS.has(activeToken),
    });
  });
  return plan;
}

function recordBatch(db: Db, kind: CsvKind, actorId: string, payload: unknown): string {
  const id = randomUUID();
  db.prepare(
    'INSERT INTO inventory_csv_batches (id, kind, created_by, created_at, payload) VALUES (?, ?, ?, ?, ?)',
  ).run(id, kind, actorId, now(), JSON.stringify(payload));
  return id;
}

export function applySuppliesImport(
  db: Db,
  plan: SuppliesPlan,
  actorId: string,
): { batchId: string | null; created: number } {
  if (plan.create.length === 0) return { batchId: null, created: 0 };
  return withTxn(() => {
    const batchId = randomUUID();
    const supplyIds: string[] = [];
    for (const item of plan.create) {
      const supply = createSupply(db, {
        name: item.name,
        baseUnit: item.baseUnit,
        lowStockThreshold: item.lowStockThreshold,
        isActive: item.isActive,
      });
      supplyIds.push(supply.id);
      if (item.openingStock > 0) {
        applySupplyStockChange(db, {
          supplyId: supply.id,
          quantityDelta: item.openingStock,
          movementType: 'count',
          reason: 'csv_import',
          actorUserId: actorId,
          referenceType: 'csv_import',
          referenceId: batchId,
        });
      }
    }
    db.prepare(
      'INSERT INTO inventory_csv_batches (id, kind, created_by, created_at, payload) VALUES (?, ?, ?, ?, ?)',
    ).run(batchId, 'supplies', actorId, now(), JSON.stringify({ supplyIds }));
    recordAudit({
      action: 'supply.imported',
      entityId: batchId,
      details: { created: supplyIds.length },
    });
    return { batchId, created: supplyIds.length };
  });
}

// ── Recipes ─────────────────────────────────────────────────────────────────

interface RecipeLine {
  row: number;
  supplyName: string;
  quantity: number;
  unit: SupplyUnit;
}

interface RecipePlanEntry {
  productId: string;
  productName: string;
  yieldQuantity: number;
  lines: RecipeLine[];
  existing: boolean;
}

export interface RecipesPlan {
  mode: RecipeMode;
  recipes: RecipePlanEntry[];
  skippedExisting: string[];
  supplyIdsByName: Record<string, string>;
  suppliesToCreate: { name: string; baseUnit: SupplyUnit }[];
  errors: RowIssue[];
  unlinked: {
    productsWithoutRecipe: string[];
    suppliesUsedByNoRecipe: string[];
  };
}

interface ProductRow {
  id: string;
  name: string;
  category_name: string | null;
  category_parent_name: string | null;
}

export function planRecipesImport(
  db: Db,
  rows: Record<string, string>[],
  options: { mode: RecipeMode; createMissingSupplies: boolean },
): RecipesPlan {
  const products = db
    .prepare(
      `SELECT p.id, p.name, c.name AS category_name, cp.name AS category_parent_name
       FROM products p
       LEFT JOIN categories c ON p.category_id = c.id
       LEFT JOIN categories cp ON c.parent_id = cp.id
       WHERE p.deleted_at IS NULL`,
    )
    .all() as ProductRow[];
  const supplies = db
    .prepare('SELECT id, name, base_unit FROM supplies WHERE deleted_at IS NULL')
    .all() as { id: string; name: string; base_unit: SupplyUnit }[];
  const supplyByName = new Map(supplies.map((s) => [key(s.name), s]));
  const existingRecipes = new Set(
    (db.prepare('SELECT product_id FROM recipes').all() as { product_id: string }[]).map(
      (r) => r.product_id,
    ),
  );

  const plan: RecipesPlan = {
    mode: options.mode,
    recipes: [],
    skippedExisting: [],
    supplyIdsByName: Object.fromEntries(supplies.map((s) => [key(s.name), s.id])),
    suppliesToCreate: [],
    errors: [],
    unlinked: { productsWithoutRecipe: [], suppliesUsedByNoRecipe: [] },
  };

  type Group = {
    product: ProductRow;
    yields: Set<number>;
    lines: RecipeLine[];
    rows: number[];
    bad: boolean;
  };
  const groups = new Map<string, Group>();
  const newSupplies = new Map<string, SupplyUnit>();

  rows.forEach((row, index) => {
    const line = index + 2;
    const fail = (error: string, group?: Group) => {
      plan.errors.push({ row: line, error });
      if (group) group.bad = true;
    };
    const productName = row.product ?? '';
    if (!productName) return fail('product is required');
    const matches = products.filter(
      (p) =>
        key(p.name) === key(productName) &&
        (!row.category || key(p.category_name ?? '') === key(row.category)) &&
        (!row.category_parent || key(p.category_parent_name ?? '') === key(row.category_parent)),
    );
    if (matches.length === 0) return fail(`product "${productName}" was not found`);
    if (matches.length > 1)
      return fail(`product "${productName}" is ambiguous; add category or category_parent`);
    const product = matches[0];
    let group = groups.get(product.id);
    if (!group) {
      group = { product, yields: new Set(), lines: [], rows: [], bad: false };
      groups.set(product.id, group);
    }
    group.rows.push(line);

    const yieldValue = row.yield === undefined || row.yield === '' ? 1 : Number(row.yield);
    if (!Number.isFinite(yieldValue) || yieldValue <= 0)
      return fail('yield must be greater than zero', group);
    group.yields.add(yieldValue);

    const supplyName = row.supply ?? '';
    if (!supplyName) return fail('supply is required', group);
    const unit = key(row.unit ?? '');
    if (!isSupplyUnit(unit)) return fail(`unit must be one of ${SUPPLY_UNITS.join(', ')}`, group);
    const quantity = Number(row.quantity);
    if (!Number.isFinite(quantity) || quantity <= 0)
      return fail('quantity must be greater than zero', group);
    if (group.lines.some((l) => key(l.supplyName) === key(supplyName))) {
      return fail(
        `supply "${supplyName}" appears twice in the recipe for "${product.name}"`,
        group,
      );
    }

    const supply = supplyByName.get(key(supplyName));
    if (supply) {
      try {
        convertQuantity(quantity, unit, supply.base_unit);
      } catch {
        return fail(
          `unit "${unit}" cannot be converted to the base unit "${supply.base_unit}" of "${supply.name}"`,
          group,
        );
      }
    } else if (options.createMissingSupplies) {
      const known = newSupplies.get(key(supplyName));
      if (known) {
        try {
          convertQuantity(quantity, unit, known);
        } catch {
          return fail(
            `unit "${unit}" is incompatible with "${supplyName}" used earlier in this file`,
            group,
          );
        }
      } else {
        newSupplies.set(key(supplyName), unit);
        plan.suppliesToCreate.push({ name: supplyName, baseUnit: unit });
      }
    } else {
      return fail(`supply "${supplyName}" was not found`, group);
    }
    group.lines.push({ row: line, supplyName, quantity, unit });
  });

  const usedSupplyKeys = new Set<string>();
  for (const group of groups.values()) {
    if (group.bad) continue;
    if (group.yields.size > 1) {
      plan.errors.push({
        row: group.rows[0],
        error: `rows for "${group.product.name}" disagree on yield`,
      });
      continue;
    }
    const existing = existingRecipes.has(group.product.id);
    if (existing && options.mode === 'skip') {
      plan.skippedExisting.push(group.product.name);
      continue;
    }
    for (const l of group.lines) usedSupplyKeys.add(key(l.supplyName));
    plan.recipes.push({
      productId: group.product.id,
      productName: group.product.name,
      yieldQuantity: [...group.yields][0] ?? 1,
      lines: group.lines,
      existing,
    });
  }

  const recipeProducts = new Set([...existingRecipes, ...plan.recipes.map((r) => r.productId)]);
  plan.unlinked.productsWithoutRecipe = products
    .filter((p) => !recipeProducts.has(p.id))
    .map((p) => p.name)
    .slice(0, 200);
  const usedByExisting = new Set(
    (
      db
        .prepare(
          'SELECT DISTINCT s.name FROM recipe_items ri JOIN supplies s ON s.id = ri.supply_id',
        )
        .all() as { name: string }[]
    ).map((r) => key(r.name)),
  );
  plan.unlinked.suppliesUsedByNoRecipe = supplies
    .filter((s) => !usedByExisting.has(key(s.name)) && !usedSupplyKeys.has(key(s.name)))
    .map((s) => s.name)
    .slice(0, 200);
  return plan;
}

export function applyRecipesImport(
  db: Db,
  plan: RecipesPlan,
  actorId: string,
): { batchId: string | null; created: number; replaced: number; suppliesCreated: number } {
  if (plan.recipes.length === 0)
    return { batchId: null, created: 0, replaced: 0, suppliesCreated: 0 };
  return withTxn(() => {
    const ids = new Map(Object.entries(plan.supplyIdsByName));
    const createdSupplyIds: string[] = [];
    for (const item of plan.suppliesToCreate) {
      const needed = plan.recipes.some((r) =>
        r.lines.some((l) => key(l.supplyName) === key(item.name)),
      );
      if (!needed) continue;
      const supply = createSupply(db, { name: item.name, baseUnit: item.baseUnit });
      ids.set(key(item.name), supply.id);
      createdSupplyIds.push(supply.id);
    }
    const entries: {
      productId: string;
      previous: {
        yield: number;
        items: { supplyId: string; quantity: number; unit: string }[];
      } | null;
    }[] = [];
    for (const recipe of plan.recipes) {
      const prior = db
        .prepare('SELECT id, yield_quantity FROM recipes WHERE product_id = ?')
        .get(recipe.productId) as { id: string; yield_quantity: number } | undefined;
      const previous = prior
        ? {
            yield: prior.yield_quantity,
            items: (
              db
                .prepare(
                  'SELECT supply_id, quantity, unit FROM recipe_items WHERE recipe_id = ? ORDER BY created_at, id',
                )
                .all(prior.id) as {
                supply_id: string;
                quantity: number;
                unit: string;
              }[]
            ).map((i) => ({ supplyId: i.supply_id, quantity: i.quantity, unit: i.unit })),
          }
        : null;
      saveRecipe(db, {
        productId: recipe.productId,
        yieldQuantity: recipe.yieldQuantity,
        items: recipe.lines.map((l) => ({
          supplyId: ids.get(key(l.supplyName)) as string,
          quantity: l.quantity,
          unit: l.unit,
        })),
      });
      entries.push({ productId: recipe.productId, previous });
    }
    const batchId = recordBatch(db, 'recipes', actorId, { createdSupplyIds, recipes: entries });
    recordAudit({
      action: 'recipe.imported',
      entityId: batchId,
      details: { recipes: entries.length },
    });
    return {
      batchId,
      created: entries.filter((e) => !e.previous).length,
      replaced: entries.filter((e) => e.previous).length,
      suppliesCreated: createdSupplyIds.length,
    };
  });
}

// ── Undo ────────────────────────────────────────────────────────────────────

export class BatchUndoError extends Error {
  constructor(
    readonly statusCode: number,
    message: string,
    readonly conflicts: string[] = [],
  ) {
    super(message);
  }
}

export function undoBatch(db: Db, batchId: string, actorId: string): { kind: CsvKind } {
  const batch = db.prepare('SELECT * FROM inventory_csv_batches WHERE id = ?').get(batchId) as
    | { id: string; kind: CsvKind; undone_at: string | null; payload: string }
    | undefined;
  if (!batch) throw new BatchUndoError(404, 'Import batch not found');
  if (batch.undone_at) throw new BatchUndoError(409, 'Import batch was already undone');
  const payload = JSON.parse(batch.payload);

  if (batch.kind === 'recipes') {
    const mine = new Set<string>(
      (payload.recipes as { productId: string }[]).map((r) => r.productId),
    );
    const newer = db
      .prepare(
        `SELECT payload FROM inventory_csv_batches
         WHERE kind = 'recipes' AND undone_at IS NULL AND rowid > (SELECT rowid FROM inventory_csv_batches WHERE id = ?)`,
      )
      .all(batch.id) as { payload: string }[];
    const overlaps = newer.some((n) =>
      (JSON.parse(n.payload).recipes as { productId: string }[]).some((r) => mine.has(r.productId)),
    );
    if (overlaps)
      throw new BatchUndoError(409, 'A newer import changed these recipes; undo it first', [
        'newer_import',
      ]);
  }

  return withTxn(() => {
    const conflicts: string[] = [];
    const supplyIds: string[] =
      batch.kind === 'supplies' ? payload.supplyIds : payload.createdSupplyIds;
    if (batch.kind === 'recipes') {
      for (const entry of payload.recipes as {
        productId: string;
        previous: {
          yield: number;
          items: { supplyId: string; quantity: number; unit: string }[];
        } | null;
      }[]) {
        if (entry.previous)
          saveRecipe(db, {
            productId: entry.productId,
            yieldQuantity: entry.previous.yield,
            items: entry.previous.items,
          });
        else if (db.prepare('SELECT 1 FROM recipes WHERE product_id = ?').get(entry.productId))
          deleteRecipe(db, entry.productId);
      }
    }
    for (const supplyId of supplyIds) {
      const supply = db
        .prepare('SELECT name, stock_quantity FROM supplies WHERE id = ? AND deleted_at IS NULL')
        .get(supplyId) as { name: string; stock_quantity: number } | undefined;
      if (!supply) continue;
      if (db.prepare('SELECT 1 FROM recipe_items WHERE supply_id = ? LIMIT 1').get(supplyId)) {
        conflicts.push(`${supply.name} is used by a recipe`);
        continue;
      }
      const movements = db
        .prepare(
          'SELECT id, quantity_delta, reference_type, reference_id FROM supply_movements WHERE supply_id = ?',
        )
        .all(supplyId) as {
        id: number;
        quantity_delta: number;
        reference_type: string | null;
        reference_id: string | null;
      }[];
      const foreign = movements.filter(
        (m) => !(m.reference_type === 'csv_import' && m.reference_id === batch.id),
      );
      if (foreign.length > 0) {
        conflicts.push(`${supply.name} has stock movements made after the import`);
        continue;
      }
      if (supply.stock_quantity !== 0) {
        applySupplyStockChange(db, {
          supplyId,
          quantityDelta: -supply.stock_quantity,
          movementType: 'adjustment',
          reason: 'csv_import_undo',
          actorUserId: actorId,
          referenceType: 'csv_import_undo',
          referenceId: batch.id,
        });
      }
      db.prepare('UPDATE supplies SET deleted_at = ?, updated_at = ? WHERE id = ?').run(
        now(),
        now(),
        supplyId,
      );
    }
    if (conflicts.length > 0)
      throw new BatchUndoError(409, 'Import batch cannot be undone', conflicts);
    db.prepare('UPDATE inventory_csv_batches SET undone_at = ? WHERE id = ?').run(now(), batch.id);
    recordAudit({
      action: batch.kind === 'supplies' ? 'supply.import_undone' : 'recipe.import_undone',
      entityId: batch.id,
    });
    return { kind: batch.kind };
  });
}

// ── Export ──────────────────────────────────────────────────────────────────

export function exportSuppliesCsv(db: Db): string {
  const rows = db
    .prepare(
      'SELECT name, base_unit, stock_quantity, low_stock_threshold, is_active FROM supplies WHERE deleted_at IS NULL ORDER BY name COLLATE NOCASE',
    )
    .all() as {
    name: string;
    base_unit: string;
    stock_quantity: number;
    low_stock_threshold: number | null;
    is_active: number;
  }[];
  return [
    `${SUPPLIES_HEADER},${FLO_CSV_ENCODING_COLUMN}`,
    ...rows.map((r) =>
      toQuoteV1CsvRow([
        r.name,
        r.base_unit,
        r.stock_quantity,
        r.low_stock_threshold ?? '',
        r.is_active ? 'yes' : 'no',
        FLO_CSV_ENCODING_QUOTE_V1,
      ]),
    ),
  ].join('\n');
}

export function exportRecipesCsv(db: Db): string {
  const rows = db
    .prepare(
      `SELECT p.name AS product, c.name AS category, cp.name AS category_parent, r.yield_quantity,
              s.name AS supply, ri.quantity, ri.unit
       FROM recipes r
       JOIN products p ON p.id = r.product_id AND p.deleted_at IS NULL
       JOIN recipe_items ri ON ri.recipe_id = r.id
       JOIN supplies s ON s.id = ri.supply_id
       LEFT JOIN categories c ON p.category_id = c.id
       LEFT JOIN categories cp ON c.parent_id = cp.id
       ORDER BY p.name COLLATE NOCASE, ri.created_at, ri.id`,
    )
    .all() as {
    product: string;
    category: string | null;
    category_parent: string | null;
    yield_quantity: number;
    supply: string;
    quantity: number;
    unit: string;
  }[];
  return [
    `${RECIPES_HEADER},${FLO_CSV_ENCODING_COLUMN}`,
    ...rows.map((r) =>
      toQuoteV1CsvRow([
        r.product,
        r.category ?? '',
        r.category_parent ?? '',
        r.yield_quantity,
        r.supply,
        r.quantity,
        r.unit,
        FLO_CSV_ENCODING_QUOTE_V1,
      ]),
    ),
  ].join('\n');
}
