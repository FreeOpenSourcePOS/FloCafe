import { Router, type Request, type Response } from 'express';
import { requirePermission } from '../services/authorization';
import {
  BulkTablesError,
  createBulkTables,
  previewBulkTables,
  updateBulkTables,
} from '../services/bulk-tables';

const router = Router();

function handle(work: (body: Record<string, unknown>, res: Response) => void) {
  return (req: Request, res: Response): void => {
    try {
      const body = req.body && typeof req.body === 'object' ? req.body : {};
      work(body as Record<string, unknown>, res);
    } catch (error) {
      if (error instanceof BulkTablesError) {
        res
          .status(error.statusCode)
          .json({ code: error.code, error: error.message, ...(error.plan ?? {}) });
        return;
      }
      res.locals.postHogError = error;
      console.error('[API] Bulk table request failed:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  };
}

router.post(
  '/bulk',
  requirePermission('tables.manage'),
  handle((body, res) => {
    if (body.dry_run === true) res.json(previewBulkTables(body));
    else res.status(201).json(createBulkTables(body));
  }),
);

router.post(
  '/bulk-update',
  requirePermission('tables.manage'),
  handle((body, res) => {
    res.json(updateBulkTables(body));
  }),
);

export const bulkTableRoutes = router;
