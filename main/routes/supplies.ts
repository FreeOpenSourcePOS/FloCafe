import { Router, Request, Response } from 'express';
import { getDatabase, withTxn } from '../db';
import { requirePermission } from '../services/authorization';
import {
  MANUAL_MOVEMENT_TYPES,
  SupplyServiceError,
  SupplyMovementType,
  createSupply,
  getSupply,
  getSupplyDetails,
  listSupplies,
  listSupplyMovements,
  recordSupplyMovement,
  softDeleteSupply,
  updateSupply,
} from '../services/supplies';
import { cloudSync } from '../services/cloud-sync';
import { serializeOperationFailure } from '../lib/operation-failure';
import { UnitConversionError } from '../services/units';
import { recordAudit } from '../services/audit-log';

const router = Router();
const ALL_MOVEMENT_TYPES: SupplyMovementType[] = [
  ...MANUAL_MOVEMENT_TYPES,
  'recipe_depletion',
  'recipe_restore',
];

function sendError(res: Response, error: unknown): void {
  const details = error as { statusCode?: unknown; message?: unknown };
  const statusCode = Number.isInteger(details.statusCode) ? (details.statusCode as number) : 500;
  if (statusCode >= 500) console.error('[API] Internal error:', error);
  if (
    error instanceof SupplyServiceError &&
    error.diagnosticCode &&
    error.diagnosticCode !== 'recipe_linked'
  ) {
    captureSupplyValidation(error.diagnosticCode);
  } else if (error instanceof UnitConversionError) {
    captureSupplyValidation(error.diagnosticCode);
  }
  res
    .status(statusCode)
    .json({ error: statusCode >= 500 ? 'Internal server error' : details.message });
}

function captureSupplyValidation(validationCode: string): void {
  const failure = serializeOperationFailure({
    capture_point: 'fc.backend.supply.validation',
    outcome: 'not_applied',
    facts: { validation_code: validationCode },
  });
  try {
    if (failure) cloudSync.captureOperationFailure(failure);
  } catch {
    // Diagnostics cannot change supply validation responses.
  }
}

function captureSupplyMovementQueryRejection(): void {
  const failure = serializeOperationFailure({
    capture_point: 'fc.backend.supply.movement_query.invalid',
    outcome: 'not_applied',
  });
  try {
    if (failure) cloudSync.captureOperationFailure(failure);
  } catch {
    // Diagnostics cannot change supply query validation.
  }
}

class SupplyQueryValidationError extends Error {
  readonly statusCode = 400;
}

function queryString(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > 128) {
    throw new SupplyQueryValidationError(
      `${field} must be a non-empty string of at most 128 characters`,
    );
  }
  return value.trim();
}

function captureSupplyDeleteBlocked(): void {
  const failure = serializeOperationFailure({
    capture_point: 'fc.backend.supply.delete.recipe_linked',
    outcome: 'not_applied',
  });
  try {
    if (failure) cloudSync.captureOperationFailure(failure);
  } catch {
    // Diagnostics cannot change supply deletion behavior.
  }
}

router.get('/', requirePermission('supplies.manage'), (req: Request, res: Response) => {
  try {
    const db = getDatabase();
    const includeInactive =
      req.query.include_inactive === 'true' || req.query.include_inactive === '1';
    const lowStockOnly = req.query.low_stock === 'true' || req.query.low_stock === '1';
    const search = queryString(req.query.search, 'search');
    const supplies = listSupplies(db, { includeInactive, lowStockOnly, search });
    res.json({ supplies });
  } catch (error: unknown) {
    sendError(res, error);
  }
});

router.post('/', requirePermission('supplies.manage'), (req: Request, res: Response) => {
  try {
    const body = req.body || {};
    const actorId = String((req as Request & { user?: { userId?: string } }).user?.userId || '');
    if (!actorId) return res.status(403).json({ error: 'Authentication required' });
    const supply = withTxn(() => {
      const created = createSupply(getDatabase(), {
        name: body.name,
        baseUnit: body.base_unit,
        stockQuantity: body.stock_quantity,
        lowStockThreshold: body.low_stock_threshold,
        unitCost: body.unit_cost,
        unitCostUnit: body.unit_cost_unit,
        isActive: body.is_active,
        actorUserId: actorId,
      });
      recordAudit({
        action: 'supply.created',
        entityId: created.id,
        entityName: created.name,
        details: { base_unit: created.base_unit, stock_quantity: created.stock_quantity },
      });
      return created;
    });
    res.status(201).json({ supply });
  } catch (error: unknown) {
    sendError(res, error);
  }
});

router.get('/movements', requirePermission('supplies.manage'), (req: Request, res: Response) => {
  try {
    const supplyId = queryString(req.query.supply_id, 'supply_id');
    const movementType = queryString(req.query.movement_type, 'movement_type') as
      | SupplyMovementType
      | undefined;
    if (movementType && !ALL_MOVEMENT_TYPES.includes(movementType)) {
      captureSupplyMovementQueryRejection();
      return res.status(400).json({ error: 'movement_type is invalid' });
    }
    const search = queryString(req.query.search, 'search');
    const rawBeforeId = req.query.before_id;
    const beforeId =
      rawBeforeId === undefined
        ? undefined
        : typeof rawBeforeId === 'string' && /^\d+$/.test(rawBeforeId)
          ? Number(rawBeforeId)
          : NaN;
    if (beforeId !== undefined && (!Number.isSafeInteger(beforeId) || beforeId <= 0)) {
      captureSupplyMovementQueryRejection();
      return res.status(400).json({ error: 'before_id must be a positive integer' });
    }
    const rawPerPage = req.query.per_page;
    const requestedPerPage = rawPerPage === undefined ? NaN : Number(rawPerPage);
    const perPage =
      Number.isInteger(requestedPerPage) && requestedPerPage > 0
        ? Math.min(requestedPerPage, 500)
        : 50;

    const page = listSupplyMovements(getDatabase(), {
      supplyId,
      movementType,
      search,
      beforeId,
      perPage,
    });
    res.json({
      movements: page.movements,
      ...(page.nextCursor !== null && { nextCursor: page.nextCursor }),
    });
  } catch (error: unknown) {
    if (error instanceof SupplyQueryValidationError) captureSupplyMovementQueryRejection();
    sendError(res, error);
  }
});

router.get('/:id', requirePermission('supplies.manage'), (req: Request, res: Response) => {
  try {
    const supply = getSupply(getDatabase(), String(req.params.id));
    res.json({ supply });
  } catch (error: unknown) {
    sendError(res, error);
  }
});

router.get('/:id/details', requirePermission('supplies.manage'), (req: Request, res: Response) => {
  try {
    res.json(getSupplyDetails(getDatabase(), String(req.params.id)));
  } catch (error: unknown) {
    sendError(res, error);
  }
});

router.put('/:id', requirePermission('supplies.manage'), (req: Request, res: Response) => {
  try {
    const body = req.body || {};
    const supply = withTxn(() => {
      const before = getSupply(getDatabase(), String(req.params.id));
      const saved = updateSupply(getDatabase(), String(req.params.id), {
        name: body.name,
        isActive: body.is_active,
        lowStockThreshold: body.low_stock_threshold,
        unitCost: body.unit_cost,
        unitCostUnit: body.unit_cost_unit,
      });
      recordAudit({
        action: 'supply.updated',
        entityId: saved.id,
        entityName: saved.name,
        before: { ...before },
        after: { ...saved },
      });
      return saved;
    });
    res.json({ supply });
  } catch (error: unknown) {
    sendError(res, error);
  }
});

router.delete('/:id', requirePermission('supplies.manage'), (req: Request, res: Response) => {
  try {
    withTxn(() => {
      const before = getSupply(getDatabase(), String(req.params.id));
      softDeleteSupply(getDatabase(), String(req.params.id));
      recordAudit({
        action: 'supply.archived',
        entityId: before.id,
        entityName: before.name,
        details: { base_unit: before.base_unit, stock_quantity: before.stock_quantity },
      });
    });
    res.json({ success: true });
  } catch (error: unknown) {
    if (error instanceof SupplyServiceError && error.diagnosticCode === 'recipe_linked') {
      captureSupplyDeleteBlocked();
    }
    sendError(res, error);
  }
});

router.post(
  '/:id/movements',
  requirePermission('supplies.manage'),
  (req: Request, res: Response) => {
    try {
      const actorId = String((req as Request & { user?: { userId?: string } }).user?.userId || '');
      if (!actorId) return res.status(403).json({ error: 'Authentication required' });
      const body = req.body || {};
      const movementType = body.movement_type;
      if (!MANUAL_MOVEMENT_TYPES.includes(movementType)) {
        captureSupplyValidation('movement_type_invalid');
        return res
          .status(400)
          .json({ error: `movement_type must be one of: ${MANUAL_MOVEMENT_TYPES.join(', ')}` });
      }
      const movement = withTxn(() => {
        const recorded = recordSupplyMovement(getDatabase(), {
          supplyId: String(req.params.id),
          movementType,
          quantity: body.quantity,
          unit: body.unit,
          unitCost: body.unit_cost,
          totalCost: body.total_cost,
          reason: body.reason,
          actorUserId: actorId,
        });
        recordAudit({
          action: 'supply.stock_adjusted',
          entityId: String(req.params.id),
          entityName: recorded?.supply_name,
          amount: recorded?.total_cost ?? undefined,
          details: {
            movement_type: movementType,
            quantity_delta: recorded?.quantity_delta,
            unit: recorded?.unit,
            stock_after: recorded?.stock_after,
            reason: recorded?.reason,
          },
        });
        return recorded;
      });
      res.status(201).json({ movement });
    } catch (error: unknown) {
      sendError(res, error);
    }
  },
);

export const supplyRoutes = router;
