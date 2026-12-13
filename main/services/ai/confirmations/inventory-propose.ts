import type { AiConfirmationPreview } from '../../../../shared/ai-confirmations';
import { getDatabase } from '../../../db';
import {
  FLO_CSV_ENCODING_COLUMN,
  FLO_CSV_ENCODING_QUOTE_V1,
  toQuoteV1CsvRow,
} from '../../../lib/csv';
import { AiError } from '../../ai-error';
import {
  RECIPES_HEADER,
  SUPPLIES_HEADER,
  planRecipesImport,
  planSuppliesImport,
  readRows,
} from '../../inventory-csv';
import { convertQuantity, isSupplyUnit, type SupplyUnit } from '../../units';
import type { ConfirmedOperation } from '../tools/types';
import { callStaffRoute } from './dispatch';

type Line = {
  supply: string;
  unit: string;
  quantity?: number;
  quantity_source?: 'user' | 'suggested';
};
type Args = {
  supplies?: { name: string; base_unit: string; low_stock_threshold?: number }[];
  recipes?: { product: string; category?: string; yield?: number; lines: Line[] }[];
};
type Preview = Extract<AiConfirmationPreview, { kind: 'inventory.propose' }>;

const norm = (value: unknown) =>
  String(value ?? '')
    .trim()
    .toLowerCase();
const ENC = FLO_CSV_ENCODING_QUOTE_V1;

/** A blank, missing or non-positive quantity is unknown: the line is shown but never imported. */
const hasQuantity = (line: Line): line is Line & { quantity: number } =>
  typeof line.quantity === 'number' && line.quantity > 0;

/** The CSV the existing import pipeline reads; text is encoded so it cannot become a formula. */
function buildCsv(args: Args) {
  const supplies = (args.supplies ?? []).map((s) =>
    toQuoteV1CsvRow([
      String(s.name ?? ''),
      norm(s.base_unit),
      '',
      typeof s.low_stock_threshold === 'number' ? s.low_stock_threshold : '',
      'yes',
      ENC,
    ]),
  );
  const recipes: string[] = [];
  for (const recipe of args.recipes ?? []) {
    for (const line of recipe.lines ?? []) {
      if (!hasQuantity(line)) continue;
      recipes.push(
        toQuoteV1CsvRow([
          String(recipe.product ?? ''),
          String(recipe.category ?? ''),
          '',
          typeof recipe.yield === 'number' ? recipe.yield : '',
          String(line.supply ?? ''),
          line.quantity,
          norm(line.unit),
          ENC,
        ]),
      );
    }
  }
  const wrap = (header: string, rows: string[]) =>
    rows.length ? [`${header},${FLO_CSV_ENCODING_COLUMN}`, ...rows].join('\n') : null;
  return { supplies: wrap(SUPPLIES_HEADER, supplies), recipes: wrap(RECIPES_HEADER, recipes) };
}

function problems(errors: { error: string }[]): never {
  const list = errors.slice(0, 5).map((e) => e.error);
  throw new AiError(400, `The proposal cannot be imported: ${list.join('; ')}`);
}

export const inventoryPropose: ConfirmedOperation<Args> = {
  prepare(args) {
    const db = getDatabase();
    const csv = buildCsv(args);
    const standalone = new Map<string, string>();
    for (const s of args.supplies ?? []) {
      standalone.set(norm(s.name), norm(s.base_unit));
    }
    for (const recipe of args.recipes ?? []) {
      for (const line of recipe.lines ?? []) {
        const base = standalone.get(norm(line.supply));
        if (!base || !hasQuantity(line) || !isSupplyUnit(norm(line.unit))) continue;
        try {
          convertQuantity(line.quantity, norm(line.unit), base as SupplyUnit);
        } catch {
          problems([
            { error: `unit "${line.unit}" does not fit supply "${line.supply}" (${base})` },
          ]);
        }
      }
    }
    const suppliesPlan = csv.supplies
      ? planSuppliesImport(db, readRows(csv.supplies, ['name', 'base_unit']))
      : null;
    const recipesPlan = csv.recipes
      ? planRecipesImport(db, readRows(csv.recipes, ['product', 'supply', 'quantity', 'unit']), {
          mode: 'skip',
          createMissingSupplies: true,
        })
      : null;
    const errors = [...(suppliesPlan?.errors ?? []), ...(recipesPlan?.errors ?? [])];
    if (errors.length > 0) problems(errors);

    const existingSupplies = new Set(Object.keys(recipesPlan?.supplyIdsByName ?? {}));
    if (!recipesPlan) {
      for (const row of db.prepare('SELECT name FROM supplies WHERE deleted_at IS NULL').all() as {
        name: string;
      }[]) {
        existingSupplies.add(norm(row.name));
      }
    }
    const saved = new Set((recipesPlan?.recipes ?? []).map((r) => norm(r.productName)));
    const skipped = new Set((recipesPlan?.skippedExisting ?? []).map(norm));
    const recipes: Preview['recipes'] = [];
    for (const recipe of args.recipes ?? []) {
      const key = norm(recipe.product);
      if (skipped.has(key)) continue;
      const importing = saved.has(key);
      const planned = recipesPlan?.recipes.find((r) => norm(r.productName) === key);
      if (!importing && recipe.lines.some(hasQuantity)) continue;
      recipes.push({
        product: planned?.productName ?? String(recipe.product).trim(),
        yield: planned?.yieldQuantity ?? (typeof recipe.yield === 'number' ? recipe.yield : 1),
        lines: recipe.lines.map((line) => ({
          supply: String(line.supply).trim(),
          unit: norm(line.unit),
          quantity: hasQuantity(line) ? line.quantity : null,
          suggested: hasQuantity(line) && line.quantity_source !== 'user',
          newSupply: !existingSupplies.has(norm(line.supply)) && !standalone.has(norm(line.supply)),
        })),
      });
    }
    const supplies: Preview['supplies'] = (suppliesPlan?.create ?? []).map((s) => ({
      name: s.name,
      baseUnit: s.baseUnit,
      lowStockThreshold: s.lowStockThreshold,
    }));
    const importable = recipes.filter((r) => r.lines.some((l) => l.quantity !== null));
    if (supplies.length === 0 && importable.length === 0) {
      throw new AiError(
        400,
        'Nothing new to import: the supplies and recipes already exist, or no quantity is known',
      );
    }
    return {
      preview: {
        kind: 'inventory.propose',
        supplies,
        recipes,
        skippedExisting: [
          ...(suppliesPlan?.skippedExisting ?? []),
          ...(recipesPlan?.skippedExisting ?? []),
        ],
      },
    };
  },
  async execute({ userId }, args) {
    const router = (await import('../../../routes/inventory-csv')).inventoryCsvRoutes;
    const csv = buildCsv(args);
    // The import routes' own two-step review: a dry run issues the token the commit must echo.
    const run = async (path: string, body: Record<string, unknown>) => {
      const dry = await callStaffRoute({
        userId,
        router,
        method: 'post',
        path,
        body: { ...body, dryRun: true },
      });
      return callStaffRoute({
        userId,
        router,
        method: 'post',
        path,
        body: { ...body, dryRun: false, reviewToken: dry.reviewToken },
      });
    };
    const supplies = csv.supplies ? await run('/import/supplies', { csv: csv.supplies }) : null;
    const suppliesCreated = Number(supplies?.created ?? 0);
    let recipes: Awaited<ReturnType<typeof run>> | null = null;
    try {
      recipes = csv.recipes
        ? await run('/import/recipes', {
            csv: csv.recipes,
            mode: 'skip',
            createMissingSupplies: true,
          })
        : null;
    } catch (error) {
      // The supplies import is already committed: say so instead of reporting a plain failure.
      if (!(error instanceof AiError) || suppliesCreated === 0) throw error;
      return { suppliesCreated, recipesSaved: 0, recipesRefused: true };
    }
    return {
      suppliesCreated: suppliesCreated + Number(recipes?.suppliesCreated ?? 0),
      recipesSaved: Number(recipes?.created ?? 0),
      recipesRefused: false,
    };
  },
};
