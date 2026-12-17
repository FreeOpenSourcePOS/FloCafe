import { Router, Request, Response } from 'express';
import expressRateLimit from 'express-rate-limit';
import { isAllowedPrivateIp } from '../middleware/security';
import { getDatabase, now, withTxn, getSettingValue } from '../db';
import { randomUUID } from 'crypto';
import { hasPermission, requirePermission } from '../services/authorization';
import { cloudSync } from '../services/cloud-sync';
import { serializeOperationFailure } from '../lib/operation-failure';
import { adjustProductStock } from '../services/inventory';
import { getActiveCountryPack, hasConfiguredTaxCategories } from '../services/tax';
import { recordAudit } from '../services/audit-log';

const VALID_TAX_BEHAVIORS = ['country_default', 'inclusive', 'exclusive', 'exempt'];

const router = Router();

function captureSelectionBoundsRejection(): void {
  const failure = serializeOperationFailure({
    capture_point: 'fc.backend.addon_group.selection_bounds',
    outcome: 'not_applied',
  });
  try {
    if (failure) cloudSync.captureOperationFailure(failure);
  } catch {
    // Diagnostics cannot change the add-on selection response.
  }
}

function captureAddonGroupInputValidation(): void {
  const failure = serializeOperationFailure({
    capture_point: 'fc.backend.addon_group.input_validation',
    outcome: 'not_applied',
  });
  try {
    if (failure) cloudSync.captureOperationFailure(failure);
  } catch {
    // Diagnostics cannot change add-on validation responses.
  }
}

const addonGroupReadRateLimit = expressRateLimit({
  windowMs: 60 * 1000,
  limit: 120,
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req: Request) => isAllowedPrivateIp(req.ip || req.socket.remoteAddress || ''),
});
const configuredAddonGroupWriteLimit = Number.parseInt(
  process.env.FLO_ADDON_GROUP_WRITE_RATE_LIMIT_MAX || '',
  10,
);
const addonGroupWriteRateLimit = expressRateLimit({
  windowMs: 60 * 1000,
  limit:
    Number.isFinite(configuredAddonGroupWriteLimit) && configuredAddonGroupWriteLimit > 0
      ? configuredAddonGroupWriteLimit
      : 60,
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req: Request) => isAllowedPrivateIp(req.ip || req.socket.remoteAddress || ''),
});

type FieldErrors = Record<string, string[]>;

function hasOwn(body: Record<string, unknown>, field: string): boolean {
  return Object.prototype.hasOwnProperty.call(body, field);
}

function toBoolean(value: unknown): boolean {
  return value === true || value === 1;
}

function normalizeBoolean(value: unknown, defaultValue = true): boolean {
  if (value === undefined || value === null || value === '') return defaultValue;
  if (value === true || value === 1) return true;
  if (value === false || value === 0) return false;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    if (['true', '1', 'yes', 'y'].includes(normalized)) return true;
    if (['false', '0', 'no', 'n'].includes(normalized)) return false;
  }
  return Boolean(value);
}

function parseName(value: unknown, field: string, errors: FieldErrors): string {
  if (typeof value !== 'string' || value.trim() === '') {
    errors[field] = [`${field} is required`];
    return '';
  }
  return value.trim();
}

function parseNonNegativeNumber(
  value: unknown,
  field: string,
  errors: FieldErrors,
  defaultValue?: number,
): number {
  if ((value === undefined || value === null || value === '') && defaultValue !== undefined)
    return defaultValue;
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric < 0) {
    errors[field] = [`${field} must be a finite non-negative number`];
    return defaultValue ?? 0;
  }
  return numeric;
}

function parseNonNegativeInteger(
  value: unknown,
  field: string,
  errors: FieldErrors,
  defaultValue: number,
): number {
  if (value === undefined || value === null || value === '') return defaultValue;
  const numeric = Number(value);
  if (!Number.isInteger(numeric) || numeric < 0) {
    errors[field] = [`${field} must be a non-negative integer`];
    return defaultValue;
  }
  return numeric;
}

function parseNullablePositiveInteger(
  value: unknown,
  field: string,
  errors: FieldErrors,
  defaultValue: number | null = null,
): number | null {
  if (value === undefined) return defaultValue;
  if (value === null || value === '') return null;
  const numeric =
    typeof value === 'number' || (typeof value === 'string' && value.trim() !== '')
      ? Number(value)
      : Number.NaN;
  if (!Number.isSafeInteger(numeric) || numeric <= 0) {
    errors[field] = [`${field} must be a positive integer or null`];
    return defaultValue;
  }
  return numeric;
}

interface AddonInventoryFields {
  track_inventory: boolean;
  stock_quantity: number;
  low_stock_threshold: number;
  /** False when the caller omitted stock, so an update keeps the stored quantity. */
  hasStockQuantity: boolean;
}

/** Falls back to the stored row so an omitted field keeps its current value on update. */
function parseAddonInventoryFields(
  addon: Record<string, unknown>,
  prefix: string,
  errors: FieldErrors,
  existing?: Record<string, unknown>,
): AddonInventoryFields {
  const field = (name: string) => (prefix ? `${prefix}.${name}` : name);
  const track_inventory = hasOwn(addon ?? {}, 'track_inventory')
    ? normalizeBoolean(addon?.track_inventory, false)
    : Boolean(Number(existing?.track_inventory ?? 0));
  return {
    track_inventory,
    stock_quantity: parseNonNegativeNumber(
      addon?.stock_quantity,
      field('stock_quantity'),
      errors,
      Number(existing?.stock_quantity ?? 0),
    ),
    low_stock_threshold: parseNonNegativeNumber(
      addon?.low_stock_threshold,
      field('low_stock_threshold'),
      errors,
      Number(existing?.low_stock_threshold ?? 0),
    ),
    hasStockQuantity:
      hasOwn(addon ?? {}, 'stock_quantity') &&
      addon?.stock_quantity !== null &&
      addon?.stock_quantity !== undefined,
  };
}

/**
 * A stock change is a ledger event, never a silent overwrite: the add-on pool has
 * to reconcile against its own movements or restore validation rejects the store.
 */
export function applyAddonStockAdjustment(
  db: ReturnType<typeof getDatabase>,
  addonId: string,
  requestedStock: number,
  actorUserId: string,
  referenceType: 'opening_balance' | 'manual_adjustment',
): void {
  const current = db.prepare('SELECT stock_quantity FROM addons WHERE id = ?').get(addonId) as
    | { stock_quantity?: number }
    | undefined;
  if (!current) return;
  const quantityDelta = requestedStock - Number(current.stock_quantity ?? 0);
  if (quantityDelta === 0) return;
  adjustProductStock(db, {
    productId: null,
    addonId,
    quantityDelta,
    movementType: 'adjustment',
    referenceType,
    referenceId: addonId,
    reason:
      referenceType === 'opening_balance' ? 'Opening add-on stock' : 'Manual add-on stock update',
    actorUserId,
  });
}

function validationErrorResponse(res: Response, errors: FieldErrors): Response | null {
  if (Object.keys(errors).length === 0) return null;
  captureAddonGroupInputValidation();
  return res.status(400).json({ errors });
}

function serializeAddon(addon: any): any {
  if (!addon) return addon;
  return {
    ...addon,
    is_active: toBoolean(addon.is_active),
    inherit_parent_tax_category: toBoolean(addon.inherit_parent_tax_category),
    track_inventory: toBoolean(addon.track_inventory),
    stock_quantity: Number(addon.stock_quantity ?? 0),
    low_stock_threshold: Number(addon.low_stock_threshold ?? 0),
  };
}

function serializeAddonGroup(group: any): any {
  if (!group) return group;
  return {
    ...group,
    is_required: toBoolean(group.is_required),
    allow_multiple_quantities: toBoolean(group.allow_multiple_quantities),
    is_active: toBoolean(group.is_active),
    addons: Array.isArray(group.addons) ? group.addons.map(serializeAddon) : group.addons,
  };
}

function invalidTaxBehavior(addons: any[] | undefined): string | null {
  if (!Array.isArray(addons)) return null;
  for (const addon of addons) {
    if (
      addon?.tax_behavior !== undefined &&
      addon.tax_behavior !== null &&
      !VALID_TAX_BEHAVIORS.includes(addon.tax_behavior)
    ) {
      return `tax_behavior must be one of: ${VALID_TAX_BEHAVIORS.join(', ')}`;
    }
  }
  return null;
}

function invalidTaxCategory(addons: any[] | undefined): string | null {
  if (!Array.isArray(addons)) return null;
  const country = getSettingValue('country') || '';
  const businessType = getSettingValue('business_type') || 'restaurant';
  const pack = getActiveCountryPack(country);
  for (const addon of addons) {
    const categoryId = addon?.tax_category_id;
    if (categoryId === null || categoryId === undefined || categoryId === '') continue;
    if (typeof categoryId !== 'string') return 'tax_category_id must be a string or null';
    if (!hasConfiguredTaxCategories(pack, businessType)) {
      return `No configured tax categories are available for country ${country} and business type ${businessType}`;
    }
    if (!pack.categories.some((category) => category.id === categoryId)) {
      return `Unknown tax_category_id "${categoryId}" for country ${country}`;
    }
  }
  return null;
}

export function effectiveMinSelection(isRequired: boolean | number, minSelection: number): number {
  const min = Number(minSelection) || 0;
  return Boolean(isRequired) ? Math.max(1, min) : min;
}

function validateSelectionBounds(
  minSelection: number,
  maxSelection: number,
  activeAddonCount: number,
  isRequired: boolean | number = false,
  options: { checkActiveAddonCount?: boolean } = {},
): Record<string, string[]> | null {
  const requiredMin = effectiveMinSelection(isRequired, minSelection);
  if (requiredMin > maxSelection) {
    return { min_selection: ['Minimum selection cannot exceed maximum selection'] };
  }
  if (options.checkActiveAddonCount !== false && requiredMin > activeAddonCount) {
    return {
      min_selection: [
        `Minimum selection cannot exceed the number of active add-ons (${activeAddonCount})`,
      ],
    };
  }
  return null;
}

// Guards against deactivating/deleting the last addon(s) that a group's effective min_selection depends on.
export function wouldBreakMinSelection(
  db: ReturnType<typeof getDatabase>,
  groupId: string,
  excludeAddonId: string,
): Record<string, string[]> | null {
  const group = db
    .prepare('SELECT is_required, min_selection FROM addon_groups WHERE id = ?')
    .get(groupId) as { is_required: number; min_selection: number } | undefined;
  if (!group) return null;

  const remaining = (
    db
      .prepare(
        'SELECT COUNT(*) as count FROM addons WHERE addon_group_id = ? AND is_active = 1 AND id != ?',
      )
      .get(groupId, excludeAddonId) as { count: number }
  ).count;

  const requiredMin = effectiveMinSelection(group.is_required, group.min_selection);
  if (remaining < requiredMin) {
    return {
      min_selection: [
        `Cannot remove this addon — only ${remaining} would remain active, below the group's minimum selection of ${requiredMin}. Lower the minimum selection first.`,
      ],
    };
  }
  return null;
}

router.get(
  '/',
  addonGroupReadRateLimit,
  requirePermission('catalog.view'),
  (req: Request, res: Response) => {
    try {
      const db = getDatabase();
      const includeInactive =
        req.query.include_inactive === 'true' &&
        hasPermission(
          (req as Request & { user?: { userId?: string } }).user?.userId || '',
          'catalog.manage',
        );
      const groups = db
        .prepare(`
      SELECT * FROM addon_groups ${includeInactive ? '' : 'WHERE is_active = 1'} ORDER BY sort_order, name
    `)
        .all();

      const groupsWithAddons = groups.map((group: any) => {
        const addons = db
          .prepare(
            'SELECT * FROM addons WHERE addon_group_id = ? AND is_active = 1 ORDER BY sort_order, name',
          )
          .all(group.id);
        return serializeAddonGroup({ ...group, addons });
      });

      res.json({ addon_groups: groupsWithAddons });
    } catch (error: any) {
      res.locals.postHogError = error;
      console.error('[API] Internal error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },
);

router.get(
  '/:id',
  addonGroupReadRateLimit,
  requirePermission('catalog.view'),
  (req: Request, res: Response) => {
    try {
      const db = getDatabase();
      const group = db.prepare('SELECT * FROM addon_groups WHERE id = ?').get(req.params.id);
      if (!group) {
        return res.status(404).json({ error: 'Addon group not found' });
      }

      const addons = db
        .prepare('SELECT * FROM addons WHERE addon_group_id = ? ORDER BY sort_order, name')
        .all(req.params.id);
      res.json({ addon_group: serializeAddonGroup({ ...(group as any), addons }) });
    } catch (error: any) {
      res.locals.postHogError = error;
      console.error('[API] Internal error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },
);

export function auditAddonSnapshot(db: ReturnType<typeof getDatabase>, groupId: string) {
  return db
    .prepare(
      'SELECT id, name, price, max_quantity, is_active FROM addons WHERE addon_group_id = ? ORDER BY id',
    )
    .all(groupId) as {
    id: string;
    name: string;
    price: number;
    max_quantity: number | null;
    is_active: number;
  }[];
}

router.post(
  '/',
  addonGroupWriteRateLimit,
  requirePermission('catalog.manage'),
  (req: Request, res: Response) => {
    try {
      const {
        name,
        description,
        is_required,
        min_selection,
        max_selection,
        allow_multiple_quantities,
        sort_order,
        is_active,
        addons,
      } = req.body;

      const errors: FieldErrors = {};
      const groupName = parseName(name, 'name', errors);
      const min = parseNonNegativeInteger(min_selection, 'min_selection', errors, 0);
      const max = parseNonNegativeInteger(max_selection, 'max_selection', errors, 1);
      const order = parseNonNegativeInteger(sort_order, 'sort_order', errors, 0);
      if (addons !== undefined && !Array.isArray(addons)) {
        errors.addons = ['addons must be an array'];
      }
      const normalizedAddons = Array.isArray(addons)
        ? addons.map((addon: any, index: number) => {
            const addonErrors: FieldErrors = {};
            const addonName = parseName(addon?.name, `addons.${index}.name`, addonErrors);
            const price = parseNonNegativeNumber(
              addon?.price,
              `addons.${index}.price`,
              addonErrors,
              0,
            );
            const inventory = parseAddonInventoryFields(addon, `addons.${index}`, addonErrors);
            const maxQuantity = parseNullablePositiveInteger(
              addon?.max_quantity,
              `addons.${index}.max_quantity`,
              addonErrors,
            );
            Object.assign(errors, addonErrors);
            return {
              ...addon,
              name: addonName,
              price,
              is_active: normalizeBoolean(addon?.is_active, true),
              track_inventory: inventory.track_inventory,
              stock_quantity: inventory.stock_quantity,
              low_stock_threshold: inventory.low_stock_threshold,
              has_stock_quantity: inventory.hasStockQuantity,
              max_quantity: maxQuantity,
            };
          })
        : [];
      const activeAddonCount = normalizedAddons.filter((a: any) => a.is_active).length;
      const isRequired = normalizeBoolean(is_required, false);
      const validationResponse = validationErrorResponse(res, errors);
      if (validationResponse) return validationResponse;
      const boundsError = validateSelectionBounds(min, max, activeAddonCount, isRequired);
      if (boundsError) {
        captureSelectionBoundsRejection();
        return res.status(400).json({ errors: boundsError });
      }
      const taxBehaviorError = invalidTaxBehavior(normalizedAddons);
      if (taxBehaviorError) {
        captureAddonGroupInputValidation();
        return res.status(400).json({ error: taxBehaviorError });
      }
      const taxCategoryError = invalidTaxCategory(normalizedAddons);
      if (taxCategoryError) {
        captureAddonGroupInputValidation();
        return res.status(400).json({ error: taxCategoryError });
      }

      const db = getDatabase();
      const actorUserId = String(
        (req as Request & { user?: { userId?: string } }).user?.userId || '',
      );
      const groupId = randomUUID();
      const { group, groupAddons } = withTxn(() => {
        db.prepare(`
        INSERT INTO addon_groups (id, name, description, is_required, min_selection, max_selection, allow_multiple_quantities, sort_order, is_active, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
          groupId,
          groupName,
          description || null,
          normalizeBoolean(is_required, false) ? 1 : 0,
          min,
          max,
          normalizeBoolean(allow_multiple_quantities, false) ? 1 : 0,
          order,
          normalizeBoolean(is_active, true) ? 1 : 0,
          now(),
          now(),
        );

        if (normalizedAddons.length > 0) {
          const insertAddon = db.prepare(`
          INSERT INTO addons (id, addon_group_id, name, price, max_quantity, tax_category_id, tax_behavior, inherit_parent_tax_category, track_inventory, stock_quantity, low_stock_threshold, is_active, sort_order, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)
        `);
          normalizedAddons.forEach((addon: any, index: number) => {
            const addonId = randomUUID();
            insertAddon.run(
              addonId,
              groupId,
              addon.name,
              addon.price || 0,
              addon.max_quantity,
              addon.tax_category_id || null,
              addon.tax_behavior || 'country_default',
              addon.inherit_parent_tax_category !== false ? 1 : 0,
              addon.track_inventory ? 1 : 0,
              addon.low_stock_threshold,
              addon.is_active ? 1 : 0,
              index,
              now(),
              now(),
            );
            if (addon.has_stock_quantity) {
              applyAddonStockAdjustment(
                db,
                addonId,
                addon.stock_quantity,
                actorUserId,
                'opening_balance',
              );
            }
          });
        }

        recordAudit({
          action: 'addon_group.created',
          entityId: groupId,
          entityName: groupName,
          details: { addons: auditAddonSnapshot(db, groupId) },
        });

        return {
          group: db.prepare('SELECT * FROM addon_groups WHERE id = ?').get(groupId),
          groupAddons: db.prepare('SELECT * FROM addons WHERE addon_group_id = ?').all(groupId),
        };
      });

      res.status(201).json({
        addon_group: serializeAddonGroup(Object.assign({}, group, { addons: groupAddons })),
      });
    } catch (error: any) {
      res.locals.postHogError = error;
      console.error('[API] Internal error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },
);

router.put(
  '/:id',
  addonGroupWriteRateLimit,
  requirePermission('catalog.manage'),
  (req: Request, res: Response) => {
    try {
      const db = getDatabase();
      const group = db.prepare('SELECT * FROM addon_groups WHERE id = ?').get(req.params.id);
      if (!group) {
        return res.status(404).json({ error: 'Addon group not found' });
      }

      const {
        name,
        description,
        is_required,
        min_selection,
        max_selection,
        allow_multiple_quantities,
        sort_order,
        is_active,
        addons,
      } = req.body;

      const errors: FieldErrors = {};
      const groupName = name === undefined ? null : parseName(name, 'name', errors);
      const effectiveMin = parseNonNegativeInteger(
        min_selection,
        'min_selection',
        errors,
        (group as any).min_selection,
      );
      const effectiveMax = parseNonNegativeInteger(
        max_selection,
        'max_selection',
        errors,
        (group as any).max_selection,
      );
      const order = parseNonNegativeInteger(
        sort_order,
        'sort_order',
        errors,
        (group as any).sort_order,
      );
      if (addons !== undefined && !Array.isArray(addons)) {
        errors.addons = ['addons must be an array'];
      }
      const existingAddonRows = db
        .prepare('SELECT * FROM addons WHERE addon_group_id = ?')
        .all(req.params.id) as any[];
      const existingAddonIds = new Set(existingAddonRows.map((addon) => addon.id));
      const existingAddonById = new Map(existingAddonRows.map((addon) => [addon.id, addon]));
      const normalizedAddons = Array.isArray(addons)
        ? addons.map((addon: any, index: number) => {
            const addonErrors: FieldErrors = {};
            const addonName = parseName(addon?.name, `addons.${index}.name`, addonErrors);
            const price = parseNonNegativeNumber(
              addon?.price,
              `addons.${index}.price`,
              addonErrors,
              0,
            );
            if (
              addon?.id !== undefined &&
              (typeof addon.id !== 'string' || !existingAddonIds.has(addon.id))
            ) {
              addonErrors[`addons.${index}.id`] = ['addon id must belong to this group'];
            }
            const inventory = parseAddonInventoryFields(
              addon,
              `addons.${index}`,
              addonErrors,
              addon?.id ? existingAddonById.get(addon.id) : undefined,
            );
            const maxQuantity = parseNullablePositiveInteger(
              addon?.max_quantity,
              `addons.${index}.max_quantity`,
              addonErrors,
              addon?.id ? (existingAddonById.get(addon.id)?.max_quantity ?? null) : null,
            );
            Object.assign(errors, addonErrors);
            return {
              ...addon,
              name: addonName,
              price,
              is_active: normalizeBoolean(addon?.is_active, true),
              track_inventory: inventory.track_inventory,
              stock_quantity: inventory.stock_quantity,
              low_stock_threshold: inventory.low_stock_threshold,
              has_stock_quantity: inventory.hasStockQuantity,
              max_quantity: maxQuantity,
            };
          })
        : null;
      const validationResponse = validationErrorResponse(res, errors);
      if (validationResponse) return validationResponse;
      const activeAddonCount = Array.isArray(addons)
        ? normalizedAddons!.filter((a: any) => a.is_active).length
        : (
            db
              .prepare(
                'SELECT COUNT(*) as count FROM addons WHERE addon_group_id = ? AND is_active = 1',
              )
              .get(req.params.id) as { count: number }
          ).count;
      const groupFlags = group as { is_required: number; is_active: number };
      const nextRequired =
        is_required === undefined
          ? Boolean(groupFlags.is_required)
          : normalizeBoolean(is_required, false);
      const nextActive =
        is_active === undefined ? Boolean(groupFlags.is_active) : normalizeBoolean(is_active, true);
      const boundsError = validateSelectionBounds(
        effectiveMin,
        effectiveMax,
        activeAddonCount,
        nextRequired,
        { checkActiveAddonCount: nextActive },
      );
      if (boundsError) {
        captureSelectionBoundsRejection();
        return res.status(400).json({ errors: boundsError });
      }
      const taxBehaviorError = invalidTaxBehavior(normalizedAddons || undefined);
      if (taxBehaviorError) {
        captureAddonGroupInputValidation();
        return res.status(400).json({ error: taxBehaviorError });
      }
      const taxCategoryError = invalidTaxCategory(normalizedAddons || undefined);
      if (taxCategoryError) {
        captureAddonGroupInputValidation();
        return res.status(400).json({ error: taxCategoryError });
      }

      const reqName = groupName;
      const hasDescription = hasOwn(req.body, 'description');
      const reqDesc =
        description === undefined || description === null || description === ''
          ? null
          : description;
      const reqReq =
        is_required === undefined ? null : normalizeBoolean(is_required, false) ? 1 : 0;
      const reqMin = min_selection === undefined ? null : effectiveMin;
      const reqMax = max_selection === undefined ? null : effectiveMax;
      const reqAllowMult =
        allow_multiple_quantities === undefined
          ? null
          : normalizeBoolean(allow_multiple_quantities, false)
            ? 1
            : 0;
      const reqSort = sort_order === undefined ? null : order;
      const reqActive = is_active === undefined ? null : normalizeBoolean(is_active, true) ? 1 : 0;
      const actorUserId = String(
        (req as Request & { user?: { userId?: string } }).user?.userId || '',
      );

      const { updated, updatedAddons } = withTxn(() => {
        const addonsBefore = auditAddonSnapshot(db, String(req.params.id));
        db.prepare(`
        UPDATE addon_groups SET name = COALESCE(?, name), description = CASE WHEN ? = 1 THEN ? ELSE description END,
          is_required = COALESCE(?, is_required), min_selection = COALESCE(?, min_selection),
          max_selection = COALESCE(?, max_selection), allow_multiple_quantities = COALESCE(?, allow_multiple_quantities),
          sort_order = COALESCE(?, sort_order), is_active = COALESCE(?, is_active), updated_at = ?
        WHERE id = ?
      `).run(
          reqName,
          hasDescription ? 1 : 0,
          reqDesc,
          reqReq,
          reqMin,
          reqMax,
          reqAllowMult,
          reqSort,
          reqActive,
          now(),
          req.params.id,
        );

        if (normalizedAddons) {
          const touchedIds = new Set<string>();
          const updateAddon = db.prepare(`
          UPDATE addons SET name = ?, price = ?, max_quantity = ?, tax_category_id = ?, tax_behavior = ?,
            inherit_parent_tax_category = ?, track_inventory = ?, low_stock_threshold = ?,
            is_active = ?, sort_order = ?, updated_at = ?
          WHERE id = ? AND addon_group_id = ?
        `);
          const insertAddon = db.prepare(`
          INSERT INTO addons (id, addon_group_id, name, price, max_quantity, tax_category_id, tax_behavior, inherit_parent_tax_category, track_inventory, stock_quantity, low_stock_threshold, is_active, sort_order, created_at, updated_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)
        `);
          normalizedAddons.forEach((addon: any, index: number) => {
            const addonId = addon.id || randomUUID();
            touchedIds.add(addonId);
            const values = [
              addon.name,
              addon.price,
              addon.max_quantity,
              addon.tax_category_id || null,
              addon.tax_behavior || 'country_default',
              addon.inherit_parent_tax_category !== false ? 1 : 0,
              addon.track_inventory ? 1 : 0,
              addon.low_stock_threshold,
              addon.is_active ? 1 : 0,
              index,
              now(),
            ];
            if (addon.id) {
              updateAddon.run(...values, addonId, req.params.id);
            } else {
              insertAddon.run(addonId, req.params.id, ...values.slice(0, -1), now(), now());
            }
            if (addon.has_stock_quantity) {
              applyAddonStockAdjustment(
                db,
                addonId,
                addon.stock_quantity,
                actorUserId,
                addon.id ? 'manual_adjustment' : 'opening_balance',
              );
            }
          });
          for (const existingAddon of existingAddonRows) {
            if (!touchedIds.has(existingAddon.id) && existingAddon.is_active) {
              db.prepare('UPDATE addons SET is_active = 0, updated_at = ? WHERE id = ?').run(
                now(),
                existingAddon.id,
              );
            }
          }
        }

        const saved = db.prepare('SELECT * FROM addon_groups WHERE id = ?').get(req.params.id) as {
          name: string;
        };
        const addonsAfter = auditAddonSnapshot(db, String(req.params.id));
        const addonsChanged = JSON.stringify(addonsBefore) !== JSON.stringify(addonsAfter);
        const priceChanged = addonsAfter.some((addon) =>
          addonsBefore.some(
            (previous) => previous.id === addon.id && previous.price !== addon.price,
          ),
        );
        recordAudit({
          action: priceChanged ? 'addon.price_changed' : 'addon_group.updated',
          entityId: String(req.params.id),
          entityName: saved.name,
          before: {
            ...(group as Record<string, unknown>),
            ...(addonsChanged ? { addons: addonsBefore } : {}),
          },
          after: { ...saved, ...(addonsChanged ? { addons: addonsAfter } : {}) },
          events: priceChanged ? ['menu.addon_group.updated'] : undefined,
        });

        return {
          updated: db.prepare('SELECT * FROM addon_groups WHERE id = ?').get(req.params.id),
          updatedAddons: db
            .prepare('SELECT * FROM addons WHERE addon_group_id = ?')
            .all(req.params.id),
        };
      });

      res.json({
        addon_group: serializeAddonGroup(Object.assign({}, updated, { addons: updatedAddons })),
      });
    } catch (error: any) {
      res.locals.postHogError = error;
      console.error('[API] Internal error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },
);

router.delete(
  '/:id',
  addonGroupWriteRateLimit,
  requirePermission('catalog.manage'),
  (req: Request, res: Response) => {
    try {
      const db = getDatabase();
      const group = db.prepare('SELECT * FROM addon_groups WHERE id = ?').get(req.params.id);
      if (!group) {
        return res.status(404).json({ error: 'Addon group not found' });
      }

      // Soft delete to avoid dangling references in historical records.
      withTxn(() => {
        db.prepare('UPDATE addon_groups SET is_active = 0, updated_at = ? WHERE id = ?').run(
          now(),
          req.params.id,
        );
        recordAudit({
          action: 'addon_group.archived',
          entityId: String(req.params.id),
          entityName: (group as { name: string }).name,
        });
      });
      res.json({ message: 'Addon group deleted' });
    } catch (error: any) {
      res.locals.postHogError = error;
      console.error('[API] Internal error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },
);

// Addon management within a group
router.post(
  '/:groupId/addons',
  addonGroupWriteRateLimit,
  requirePermission('catalog.manage'),
  (req: Request, res: Response) => {
    try {
      const {
        name,
        price,
        tax_category_id,
        tax_behavior,
        inherit_parent_tax_category,
        max_quantity,
        is_active,
        sort_order,
      } = req.body;

      const errors: FieldErrors = {};
      const addonName = parseName(name, 'name', errors);
      const addonPrice = parseNonNegativeNumber(price, 'price', errors);
      const addonActive = normalizeBoolean(is_active, true);
      const addonSort = parseNonNegativeInteger(sort_order, 'sort_order', errors, 0);
      const inventory = parseAddonInventoryFields(req.body, '', errors);
      const maxQuantity = parseNullablePositiveInteger(max_quantity, 'max_quantity', errors);
      const validationResponse = validationErrorResponse(res, errors);
      if (validationResponse) return validationResponse;
      if (
        tax_behavior !== undefined &&
        tax_behavior !== null &&
        !VALID_TAX_BEHAVIORS.includes(tax_behavior)
      ) {
        captureAddonGroupInputValidation();
        return res
          .status(400)
          .json({ error: `tax_behavior must be one of: ${VALID_TAX_BEHAVIORS.join(', ')}` });
      }
      const taxCategoryError = invalidTaxCategory([{ tax_category_id }]);
      if (taxCategoryError) {
        captureAddonGroupInputValidation();
        return res.status(400).json({ error: taxCategoryError });
      }

      const db = getDatabase();
      const group = db.prepare('SELECT * FROM addon_groups WHERE id = ?').get(req.params.groupId);
      if (!group) {
        return res.status(404).json({ error: 'Addon group not found' });
      }
      if (!(group as any).is_active) {
        captureAddonGroupInputValidation();
        return res.status(400).json({ error: 'Cannot add add-ons to an inactive group' });
      }
      if (addonActive) {
        const activeAddonCount =
          (
            db
              .prepare(
                'SELECT COUNT(*) as count FROM addons WHERE addon_group_id = ? AND is_active = 1',
              )
              .get(req.params.groupId) as { count: number }
          ).count + 1;
        const boundsError = validateSelectionBounds(
          (group as any).min_selection,
          (group as any).max_selection,
          activeAddonCount,
          (group as { is_required: number }).is_required,
        );
        if (boundsError) {
          captureSelectionBoundsRejection();
          return res.status(400).json({ errors: boundsError });
        }
      }

      const addonId = randomUUID();
      const actorUserId = String(
        (req as Request & { user?: { userId?: string } }).user?.userId || '',
      );
      withTxn(() => {
        db.prepare(`
        INSERT INTO addons (id, addon_group_id, name, price, max_quantity, tax_category_id, tax_behavior, inherit_parent_tax_category, track_inventory, stock_quantity, low_stock_threshold, is_active, sort_order, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?)
      `).run(
          addonId,
          req.params.groupId,
          addonName,
          addonPrice,
          maxQuantity,
          tax_category_id || null,
          tax_behavior || 'country_default',
          inherit_parent_tax_category !== false ? 1 : 0,
          inventory.track_inventory ? 1 : 0,
          inventory.low_stock_threshold,
          addonActive ? 1 : 0,
          addonSort,
          now(),
          now(),
        );
        if (inventory.hasStockQuantity) {
          applyAddonStockAdjustment(
            db,
            addonId,
            inventory.stock_quantity,
            actorUserId,
            'opening_balance',
          );
        }
        recordAudit({
          action: 'addon.created',
          entityId: addonId,
          entityName: addonName,
          details: { addon_group_id: req.params.groupId, price: addonPrice },
          eventData: { addon_group_id: req.params.groupId },
        });
      });

      const addon = db.prepare('SELECT * FROM addons WHERE id = ?').get(addonId);
      res.status(201).json({ addon: serializeAddon(addon) });
    } catch (error: any) {
      res.locals.postHogError = error;
      console.error('[API] Internal error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },
);

router.put(
  '/:groupId/addons/:addonId',
  addonGroupWriteRateLimit,
  requirePermission('catalog.manage'),
  (req: Request, res: Response) => {
    try {
      const {
        name,
        price,
        tax_category_id,
        tax_behavior,
        inherit_parent_tax_category,
        max_quantity,
        is_active,
        sort_order,
      } = req.body;

      const errors: FieldErrors = {};
      const addonName = name === undefined ? null : parseName(name, 'name', errors);
      const addonPrice =
        price === undefined ? null : parseNonNegativeNumber(price, 'price', errors);
      const addonSort =
        sort_order === undefined
          ? null
          : parseNonNegativeInteger(sort_order, 'sort_order', errors, 0);
      const addonActive = is_active === undefined ? null : normalizeBoolean(is_active, true);
      const inventory = parseAddonInventoryFields(req.body, '', errors);
      const maxQuantity = parseNullablePositiveInteger(max_quantity, 'max_quantity', errors);
      const validationResponse = validationErrorResponse(res, errors);
      if (validationResponse) return validationResponse;
      if (
        tax_behavior !== undefined &&
        tax_behavior !== null &&
        !VALID_TAX_BEHAVIORS.includes(tax_behavior)
      ) {
        captureAddonGroupInputValidation();
        return res
          .status(400)
          .json({ error: `tax_behavior must be one of: ${VALID_TAX_BEHAVIORS.join(', ')}` });
      }
      const taxCategoryError = invalidTaxCategory([{ tax_category_id }]);
      if (taxCategoryError) {
        captureAddonGroupInputValidation();
        return res.status(400).json({ error: taxCategoryError });
      }

      const db = getDatabase();
      const addon = db
        .prepare('SELECT * FROM addons WHERE id = ? AND addon_group_id = ?')
        .get(req.params.addonId, req.params.groupId) as { is_active: number } | undefined;
      if (!addon) {
        return res.status(404).json({ error: 'Addon not found' });
      }
      const group = db.prepare('SELECT * FROM addon_groups WHERE id = ?').get(req.params.groupId);
      if (!group || !(group as any).is_active) {
        captureAddonGroupInputValidation();
        return res.status(400).json({ error: 'Cannot update add-ons for an inactive group' });
      }

      const hasTaxCategoryId = 'tax_category_id' in req.body;
      const actorUserId = String(
        (req as Request & { user?: { userId?: string } }).user?.userId || '',
      );
      const updatedAtomically = withTxn(() => {
        const current = db
          .prepare('SELECT is_active FROM addons WHERE id = ? AND addon_group_id = ?')
          .get(req.params.addonId, req.params.groupId) as { is_active: number } | undefined;
        if (!current) return false;
        if (addonActive === false && current.is_active) {
          const boundsError = wouldBreakMinSelection(
            db,
            req.params.groupId as string,
            req.params.addonId as string,
          );
          if (boundsError) return boundsError;
        }

        db.prepare(`
        UPDATE addons SET name = COALESCE(?, name), price = COALESCE(?, price),
          max_quantity = CASE WHEN ? = 1 THEN ? ELSE max_quantity END,
          tax_category_id = CASE WHEN ? = 1 THEN ? ELSE tax_category_id END,
          tax_behavior = COALESCE(?, tax_behavior),
          inherit_parent_tax_category = COALESCE(?, inherit_parent_tax_category),
          track_inventory = COALESCE(?, track_inventory),
          low_stock_threshold = COALESCE(?, low_stock_threshold),
          is_active = COALESCE(?, is_active), sort_order = COALESCE(?, sort_order)
        WHERE id = ?
      `).run(
          addonName,
          addonPrice,
          hasOwn(req.body, 'max_quantity') ? 1 : 0,
          maxQuantity,
          hasTaxCategoryId ? 1 : 0,
          tax_category_id,
          tax_behavior,
          inherit_parent_tax_category === undefined ? null : inherit_parent_tax_category ? 1 : 0,
          hasOwn(req.body, 'track_inventory') ? (inventory.track_inventory ? 1 : 0) : null,
          hasOwn(req.body, 'low_stock_threshold') &&
            req.body.low_stock_threshold !== null &&
            req.body.low_stock_threshold !== undefined
            ? inventory.low_stock_threshold
            : null,
          addonActive === null ? null : addonActive ? 1 : 0,
          addonSort,
          req.params.addonId,
        );
        if (inventory.hasStockQuantity) {
          applyAddonStockAdjustment(
            db,
            req.params.addonId as string,
            inventory.stock_quantity,
            actorUserId,
            'manual_adjustment',
          );
        }
        const saved = db.prepare('SELECT * FROM addons WHERE id = ?').get(req.params.addonId) as {
          name: string;
          price: number;
        };
        recordAudit({
          action:
            Number((addon as { price?: number }).price) !== Number(saved.price)
              ? 'addon.price_changed'
              : 'addon.updated',
          entityId: String(req.params.addonId),
          entityName: saved.name,
          before: addon as unknown as Record<string, unknown>,
          after: saved,
          eventData: { addon_group_id: req.params.groupId },
        });
        return true;
      });
      if (updatedAtomically !== true) {
        if (updatedAtomically === false) return res.status(404).json({ error: 'Addon not found' });
        captureSelectionBoundsRejection();
        return res.status(400).json({ errors: updatedAtomically });
      }

      const updated = db.prepare('SELECT * FROM addons WHERE id = ?').get(req.params.addonId);
      res.json({ addon: serializeAddon(updated) });
    } catch (error: any) {
      res.locals.postHogError = error;
      console.error('[API] Internal error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },
);

router.delete(
  '/:groupId/addons/:addonId',
  addonGroupWriteRateLimit,
  requirePermission('catalog.manage'),
  (req: Request, res: Response) => {
    try {
      const db = getDatabase();
      const group = db.prepare('SELECT * FROM addon_groups WHERE id = ?').get(req.params.groupId);
      if (!group || !(group as any).is_active) {
        captureAddonGroupInputValidation();
        return res.status(400).json({ error: 'Cannot delete add-ons from an inactive group' });
      }
      const addon = db
        .prepare('SELECT * FROM addons WHERE id = ? AND addon_group_id = ?')
        .get(req.params.addonId, req.params.groupId) as { is_active: number } | undefined;
      if (!addon) {
        return res.status(404).json({ error: 'Addon not found' });
      }

      const deletedAtomically = withTxn(() => {
        const current = db
          .prepare('SELECT is_active FROM addons WHERE id = ? AND addon_group_id = ?')
          .get(req.params.addonId, req.params.groupId) as { is_active: number } | undefined;
        if (!current) return false;
        if (current.is_active) {
          const boundsError = wouldBreakMinSelection(
            db,
            req.params.groupId as string,
            req.params.addonId as string,
          );
          if (boundsError) return boundsError;
        }
        db.prepare('UPDATE addons SET is_active = 0, updated_at = ? WHERE id = ?').run(
          now(),
          req.params.addonId,
        );
        recordAudit({
          action: 'addon.archived',
          entityId: String(req.params.addonId),
          entityName: (addon as { name?: string }).name,
          eventData: { addon_group_id: req.params.groupId },
        });
        return true;
      });
      if (deletedAtomically !== true) {
        if (deletedAtomically === false) return res.status(404).json({ error: 'Addon not found' });
        captureSelectionBoundsRejection();
        return res.status(400).json({ errors: deletedAtomically });
      }
      res.json({ message: 'Addon deleted' });
    } catch (error: any) {
      res.locals.postHogError = error;
      console.error('[API] Internal error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },
);

export const addonGroupRoutes = router;
