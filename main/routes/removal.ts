/** Delete, archive, restore and anonymize for admin-managed records. */
import { Router, type NextFunction, type Request, type Response } from 'express';
import expressRateLimit from 'express-rate-limit';
import {
  BULK_REMOVAL_ENTITIES,
  BULK_REMOVAL_MAX,
  CLEAR_CATALOG_PHRASE,
  IMPORT_BATCH_REMOVAL_MAX,
  REMOVAL_ACTIONS,
  REMOVAL_ENTITIES,
  REMOVAL_PERMISSIONS,
  REMOVAL_RESOLUTIONS,
  removalConfirmation,
  type BulkRemovalAction,
  type ImportBatch,
  type RemovalAction,
  type RemovalEntity,
  type RemovalResolution,
} from '../../shared/removal';
import { getDatabase } from '../db';
import { requireMasterPin } from '../middleware/master-pin';
import { AdministrationUnreachableError, hasPermission } from '../services/authorization';
import {
  RemovalError,
  assessCatalogClear,
  assessRemoval,
  clearCatalog,
  listArchivedRecords,
  performBulkRemoval,
  performRemoval,
} from '../services/removal';

const router = Router();

const readRateLimit = expressRateLimit({
  windowMs: 60 * 1000,
  limit: 300,
  standardHeaders: true,
  legacyHeaders: false,
});
const writeRateLimit = expressRateLimit({
  windowMs: 60 * 1000,
  limit: 120,
  standardHeaders: true,
  legacyHeaders: false,
});

const MAX_REASON_LENGTH = 200;

function actorId(req: Request): string {
  return String((req as Request & { user?: { userId?: string } }).user?.userId || '');
}

function admits(req: Request, entity: RemovalEntity): boolean {
  return REMOVAL_PERMISSIONS[entity].some((permission) => hasPermission(actorId(req), permission));
}

function requireEntity(entity?: RemovalEntity) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const requested = entity ?? (String(req.params.entity) as RemovalEntity);
    if (!(REMOVAL_ENTITIES as readonly string[]).includes(requested)) {
      res.status(404).json({ error: 'Unknown record type', code: 'invalid_removal_request' });
      return;
    }
    if (!admits(req, requested)) {
      res.status(403).json({ error: 'Insufficient permissions' });
      return;
    }
    next();
  };
}

function invalid(message: string): never {
  throw new RemovalError('invalid_removal_request', message, 400);
}

function resolutions(value: unknown): RemovalResolution[] {
  if (value === undefined) return [];
  if (
    !Array.isArray(value) ||
    value.some((entry) => !(REMOVAL_RESOLUTIONS as readonly unknown[]).includes(entry))
  ) {
    invalid('resolve must list known resolutions');
  }
  return value as RemovalResolution[];
}

function optionalText(value: unknown, field: string): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  if (typeof value !== 'string' || value.length > MAX_REASON_LENGTH) {
    invalid(`${field} must be a short string`);
  }
  return value as string;
}

/** Deeper subcategories are processed before their ancestors, so each parent is free when reached. */
function childrenFirst(ids: string[]): string[] {
  const parent = getDatabase().prepare('SELECT parent_id FROM categories WHERE id = ?');
  const depths = new Map<string, number>();
  const depthOf = (id: string): number => {
    const cached = depths.get(id);
    if (cached !== undefined) return cached;
    const seen = new Set<string>([id]);
    let depth = 0;
    let cursor: string | null = id;
    while (cursor) {
      const row = parent.get(cursor) as { parent_id: string | null } | undefined;
      const next = row?.parent_id ?? null;
      if (!next || seen.has(next)) break;
      seen.add(next);
      depth += 1;
      cursor = next;
    }
    depths.set(id, depth);
    return depth;
  };
  return [...ids].sort((a, b) => depthOf(b) - depthOf(a));
}

function handle(work: (req: Request, res: Response) => void) {
  return (req: Request, res: Response): void => {
    try {
      work(req, res);
    } catch (error) {
      if (error instanceof RemovalError) {
        res
          .status(error.statusCode)
          .json({ error: error.message, code: error.code, impact: error.impact });
        return;
      }
      if (error instanceof AdministrationUnreachableError) {
        res.status(400).json({ error: error.message, code: 'administration_unreachable' });
        return;
      }
      // The database is the last guard: a reference the assessment did not know about.
      if (String((error as { code?: string }).code).startsWith('SQLITE_CONSTRAINT')) {
        res
          .status(409)
          .json({ error: 'Other records still refer to this one', code: 'removal_blocked' });
        return;
      }
      res.locals.postHogError = error;
      console.error('[API] Removal request failed:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  };
}

router.get(
  '/catalog/clear',
  readRateLimit,
  requireEntity('product'),
  handle((_req, res) => {
    res.json(assessCatalogClear());
  }),
);

router.post(
  '/catalog/clear',
  writeRateLimit,
  requireEntity('product'),
  requireMasterPin,
  handle((req, res) => {
    if (req.body?.confirmation !== CLEAR_CATALOG_PHRASE) {
      throw new RemovalError(
        'removal_confirmation_required',
        `Type ${CLEAR_CATALOG_PHRASE} to confirm`,
        400,
      );
    }
    res.json({ summary: clearCatalog(actorId(req)) });
  }),
);

router.get(
  '/customer/import-batches',
  readRateLimit,
  requireEntity('customer'),
  handle((_req, res) => {
    const batches = getDatabase()
      .prepare(
        `SELECT import_batch_id AS batch_id, MIN(created_at) AS imported_at,
                COUNT(*) AS total, SUM(anonymized_at IS NULL) AS remaining
         FROM customers WHERE import_batch_id IS NOT NULL
         GROUP BY import_batch_id ORDER BY imported_at DESC LIMIT 100`,
      )
      .all() as ImportBatch[];
    res.json({ batches });
  }),
);

router.get(
  '/:entity/archived',
  readRateLimit,
  requireEntity(),
  handle((req, res) => {
    res.json({ records: listArchivedRecords(req.params.entity as RemovalEntity) });
  }),
);

router.post(
  '/:entity/bulk',
  writeRateLimit,
  requireEntity(),
  handle((req, res) => {
    const entity = req.params.entity as RemovalEntity;
    if (!(BULK_REMOVAL_ENTITIES as readonly string[]).includes(entity)) {
      invalid('This record type has no bulk action');
    }
    const action = req.body?.action as BulkRemovalAction;
    if (!['auto', 'delete', 'archive'].includes(action)) invalid('action is invalid');

    let ids: unknown = req.body?.ids;
    const batchId = req.body?.import_batch_id;
    const isImportBatch = batchId !== undefined;
    if (isImportBatch) {
      if (entity !== 'customer' || typeof batchId !== 'string' || !batchId.trim()) {
        invalid('import_batch_id');
      }
      ids = (
        getDatabase()
          .prepare('SELECT id FROM customers WHERE import_batch_id = ? LIMIT ?')
          .all(batchId, IMPORT_BATCH_REMOVAL_MAX + 1) as { id: string }[]
      ).map((row) => row.id);
    }
    if (
      !Array.isArray(ids) ||
      ids.length === 0 ||
      ids.some((id) => typeof id !== 'string' || !id)
    ) {
      invalid('ids must be a non-empty list');
    }
    let unique = [...new Set(ids as string[])];
    const maxRecords = isImportBatch ? IMPORT_BATCH_REMOVAL_MAX : BULK_REMOVAL_MAX;
    if (unique.length > maxRecords) {
      invalid(`At most ${maxRecords} records at a time`);
    }
    if (entity === 'category') unique = childrenFirst(unique);
    // Anything irreversible is confirmed by typing how many records are affected.
    if (
      action !== 'archive' &&
      String(req.body?.confirmation ?? '').trim() !== String(unique.length)
    ) {
      throw new RemovalError(
        'removal_confirmation_required',
        `Type ${unique.length} to confirm`,
        400,
      );
    }
    res.json({
      results: performBulkRemoval(
        entity,
        unique,
        {
          action,
          resolve: resolutions(req.body?.resolve),
          reason: optionalText(req.body?.reason, 'reason'),
        },
        actorId(req),
      ),
    });
  }),
);

router.get(
  '/:entity/:id',
  readRateLimit,
  requireEntity(),
  handle((req, res) => {
    res.json(
      assessRemoval(req.params.entity as RemovalEntity, String(req.params.id), actorId(req)),
    );
  }),
);

router.post(
  '/:entity/:id',
  writeRateLimit,
  requireEntity(),
  (req: Request, res: Response, next: NextFunction) => {
    const action = req.body?.action as RemovalAction;
    if (
      (REMOVAL_ACTIONS as readonly string[]).includes(action) &&
      removalConfirmation(req.params.entity as RemovalEntity, action) === 'master_pin'
    ) {
      requireMasterPin(req, res, next);
      return;
    }
    next();
  },
  handle((req, res) => {
    const action = req.body?.action as RemovalAction;
    if (!(REMOVAL_ACTIONS as readonly string[]).includes(action)) invalid('action is invalid');
    res.json({
      success: true,
      ...performRemoval(
        req.params.entity as RemovalEntity,
        String(req.params.id),
        {
          action,
          resolve: resolutions(req.body?.resolve),
          target_id: optionalText(req.body?.target_id, 'target_id'),
          confirmation:
            typeof req.body?.confirmation === 'string' ? req.body.confirmation : undefined,
          reason: optionalText(req.body?.reason, 'reason'),
        },
        actorId(req),
      ),
    });
  }),
);

export const removalRoutes = router;
