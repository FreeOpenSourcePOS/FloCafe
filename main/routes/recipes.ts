import { Router, Request, Response } from 'express';
import { getDatabase, withTxn } from '../db';
import { requirePermission } from '../services/authorization';
import {
  deleteRecipe,
  getRecipeByProduct,
  listRecipes,
  RecipeServiceError,
  saveRecipe,
} from '../services/recipes';
import { cloudSync } from '../services/cloud-sync';
import { serializeOperationFailure } from '../lib/operation-failure';
import { recordAudit } from '../services/audit-log';

const router = Router();

function sendError(res: Response, error: unknown): void {
  const details = error as { statusCode?: unknown; message?: unknown };
  const statusCode = Number.isInteger(details.statusCode) ? (details.statusCode as number) : 500;
  if (error instanceof RecipeServiceError && error.diagnosticCode) {
    const failure = serializeOperationFailure({
      capture_point: 'fc.backend.recipe.save.invalid_component',
      outcome: 'not_applied',
      facts: { validation_code: error.diagnosticCode },
    });
    try {
      if (failure) cloudSync.captureOperationFailure(failure);
    } catch {
      // Diagnostics cannot change the recipe validation response.
    }
  }
  if (statusCode >= 500) console.error('[API] Internal error:', error);
  res
    .status(statusCode)
    .json({ error: statusCode >= 500 ? 'Internal server error' : details.message });
}

function productName(productId: string): string | null {
  const row = getDatabase().prepare('SELECT name FROM products WHERE id = ?').get(productId) as
    | { name: string }
    | undefined;
  return row?.name ?? null;
}

function recipeSummary(recipe: ReturnType<typeof getRecipeByProduct>) {
  if (!recipe) return null;
  return {
    yield_quantity: recipe.yield_quantity,
    is_active: recipe.is_active,
    items: recipe.items.map((item) => ({ supply_id: item.supply_id, quantity: item.quantity })),
  };
}

router.get('/', requirePermission('supplies.manage'), (_req: Request, res: Response) => {
  try {
    res.json({ recipes: listRecipes(getDatabase()) });
  } catch (error: unknown) {
    sendError(res, error);
  }
});

router.get(
  '/product/:productId',
  requirePermission('supplies.manage'),
  (req: Request, res: Response) => {
    try {
      const recipe = getRecipeByProduct(getDatabase(), String(req.params.productId));
      res.json({ recipe });
    } catch (error: unknown) {
      sendError(res, error);
    }
  },
);

router.put(
  '/product/:productId',
  requirePermission('supplies.manage'),
  (req: Request, res: Response) => {
    try {
      const body = req.body || {};
      const productId = String(req.params.productId);
      const recipe = withTxn(() => {
        const before = getRecipeByProduct(getDatabase(), productId);
        const saved = saveRecipe(getDatabase(), {
          productId,
          yieldQuantity: body.yield_quantity,
          isActive: body.is_active,
          items: body.items,
        });
        recordAudit({
          action: 'recipe.updated',
          entityId: productId,
          entityName: productName(productId),
          details: { previous: recipeSummary(before), saved: recipeSummary(saved) },
        });
        return saved;
      });
      res.json({ recipe });
    } catch (error: unknown) {
      sendError(res, error);
    }
  },
);

router.delete(
  '/product/:productId',
  requirePermission('supplies.manage'),
  (req: Request, res: Response) => {
    try {
      const productId = String(req.params.productId);
      withTxn(() => {
        const before = getRecipeByProduct(getDatabase(), productId);
        deleteRecipe(getDatabase(), productId);
        recordAudit({
          action: 'recipe.deleted',
          entityId: productId,
          entityName: productName(productId),
          details: { previous: recipeSummary(before) },
        });
      });
      res.json({ success: true });
    } catch (error: unknown) {
      sendError(res, error);
    }
  },
);

export const recipeRoutes = router;
