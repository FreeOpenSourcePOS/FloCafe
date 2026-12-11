import { Router, Request, Response } from 'express';
import { getDatabase } from '../db';
import { requirePermission } from '../services/authorization';
import { CsvImportError } from '../lib/csv';
import {
  BatchUndoError,
  TEMPLATES,
  applyRecipesImport,
  applySuppliesImport,
  exportRecipesCsv,
  exportSuppliesCsv,
  planRecipesImport,
  planSuppliesImport,
  readRows,
  reviewTokenFor,
  undoBatch,
  type CsvKind,
  type RecipeMode,
} from '../services/inventory-csv';

const router = Router();
const guard = requirePermission('catalog.import-export');

function actorOf(req: Request): string {
  return String((req as Request & { user?: { userId?: string } }).user?.userId || '');
}

function fail(res: Response, error: unknown) {
  res.locals.postHogError = error;
  if (error instanceof CsvImportError) return res.status(400).json({ error: error.message });
  if (error instanceof BatchUndoError) {
    return res.status(error.statusCode).json({ error: error.message, conflicts: error.conflicts });
  }
  console.error('[API] Inventory CSV failed:', error);
  return res.status(500).json({ error: 'Inventory CSV request failed' });
}

router.get('/template/:type', guard, (req: Request, res: Response) => {
  const csv = TEMPLATES[req.params.type as CsvKind];
  if (!csv) return res.status(404).json({ error: 'Unknown template type' });
  res.setHeader('Content-Type', 'text/csv');
  res.setHeader('Content-Disposition', `attachment; filename="${req.params.type}-template.csv"`);
  res.send(csv);
});

router.get('/export/:type', guard, (req: Request, res: Response) => {
  const db = getDatabase();
  const type = req.params.type;
  if (type !== 'supplies' && type !== 'recipes')
    return res.status(404).json({ error: 'Unknown export type' });
  res.setHeader('Content-Type', 'text/csv');
  res.setHeader('Content-Disposition', `attachment; filename="${type}-export.csv"`);
  res.send(type === 'supplies' ? exportSuppliesCsv(db) : exportRecipesCsv(db));
});

// Two-step import: `dryRun: true` returns the plan and a reviewToken; the commit must echo it.
router.post('/import/supplies', guard, (req: Request, res: Response) => {
  try {
    const { csv, dryRun, reviewToken } = req.body as {
      csv: string;
      dryRun?: boolean;
      reviewToken?: string;
    };
    const db = getDatabase();
    const plan = planSuppliesImport(db, readRows(csv, ['name', 'base_unit']));
    const token = reviewTokenFor(['supplies', csv]);
    const summary = {
      toCreate: plan.create.map((r) => ({
        row: r.row,
        name: r.name,
        baseUnit: r.baseUnit,
        openingStock: r.openingStock,
      })),
      skippedExisting: plan.skippedExisting,
      errors: plan.errors,
    };
    if (dryRun) return res.json({ dryRun: true, reviewToken: token, ...summary });
    if (reviewToken !== token) {
      return res.status(409).json({ error: 'Review the import first', code: 'review_required' });
    }
    const result = applySuppliesImport(db, plan, actorOf(req));
    res.status(201).json({ ...summary, ...result });
  } catch (error) {
    fail(res, error);
  }
});

router.post('/import/recipes', guard, (req: Request, res: Response) => {
  try {
    const body = req.body as {
      csv: string;
      dryRun?: boolean;
      reviewToken?: string;
      mode?: string;
      createMissingSupplies?: boolean;
    };
    const mode: RecipeMode = body.mode === 'replace' ? 'replace' : 'skip';
    if (body.mode !== undefined && body.mode !== 'skip' && body.mode !== 'replace') {
      return res.status(400).json({ error: 'mode must be skip or replace' });
    }
    const createMissingSupplies = body.createMissingSupplies === true;
    const db = getDatabase();
    const plan = planRecipesImport(
      db,
      readRows(body.csv, ['product', 'supply', 'quantity', 'unit']),
      { mode, createMissingSupplies },
    );
    const token = reviewTokenFor(['recipes', body.csv, mode, createMissingSupplies]);
    const summary = {
      mode,
      toSave: plan.recipes.map((r) => ({
        product: r.productName,
        replacesExisting: r.existing,
        lines: r.lines.length,
      })),
      suppliesToCreate: plan.suppliesToCreate,
      skippedExisting: plan.skippedExisting,
      unlinked: plan.unlinked,
      errors: plan.errors,
    };
    if (body.dryRun) return res.json({ dryRun: true, reviewToken: token, ...summary });
    if (body.reviewToken !== token) {
      return res.status(409).json({ error: 'Review the import first', code: 'review_required' });
    }
    const result = applyRecipesImport(db, plan, actorOf(req));
    res.status(201).json({ ...summary, ...result });
  } catch (error) {
    fail(res, error);
  }
});

router.get('/batches', guard, (_req: Request, res: Response) => {
  const rows = getDatabase()
    .prepare(
      'SELECT id, kind, created_by, created_at, undone_at FROM inventory_csv_batches ORDER BY created_at DESC, rowid DESC LIMIT 100',
    )
    .all();
  res.json({ batches: rows });
});

router.post('/batches/:id/undo', guard, (req: Request, res: Response) => {
  try {
    const result = undoBatch(getDatabase(), String(req.params.id), actorOf(req));
    res.json({ success: true, kind: result.kind });
  } catch (error) {
    fail(res, error);
  }
});

export { router as inventoryCsvRoutes };
