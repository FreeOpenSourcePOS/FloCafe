import log from 'electron-log';
import { getDatabase, now } from '../db';
import { STOCK_SCOPES, STOCK_SHORTFALLS } from '../lib/operation-failure';
import { emitDomainEvent } from './domain-events';

export type InventoryMovementType = 'sale' | 'cancel_restore' | 'adjustment';

const INVENTORY_QUANTITY_PRECISION = 8;
const INVENTORY_QUANTITY_TOLERANCE = 1e-8;

export type StockScope = (typeof STOCK_SCOPES)[number];
export type StockShortfall = (typeof STOCK_SHORTFALLS)[number];

/** Low-cardinality description of a refused deduction: no item identity, no quantities. */
export interface StockRefusal {
  stock_scope: StockScope;
  stock_shortfall: StockShortfall;
}

export function describeStockRefusal(scope: StockScope, available: number): StockRefusal {
  return {
    stock_scope: scope,
    stock_shortfall: available > INVENTORY_QUANTITY_TOLERANCE ? 'partial' : 'out_of_stock',
  };
}

export class InventoryServiceError extends Error {
  readonly statusCode: number;
  readonly refusal?: StockRefusal;

  constructor(statusCode: number, message: string, refusal?: StockRefusal) {
    super(message);
    this.name = 'InventoryServiceError';
    this.statusCode = statusCode;
    this.refusal = refusal;
  }
}

export interface StockChangeOptions {
  /** Null when the delta moves an add-on pool, which has no owning product. */
  productId: string | number | null;
  variantId?: string | null;
  addonId?: string | null;
  quantityDelta: number;
  movementType: InventoryMovementType;
  actorUserId: string;
  referenceType?: string | null;
  referenceId?: string | number | bigint | null;
  reason?: string | null;
  createdAt?: string;
}

export interface InventoryMovementFilters {
  productId?: string;
  addonId?: string;
  movementType?: InventoryMovementType;
  referenceType?: string;
  referenceId?: string;
  beforeId?: number;
  perPage?: number;
}

export interface InventoryMovement {
  id: number;
  product_id: string | null;
  product_name: string | null;
  variant_id: string | null;
  addon_id: string | null;
  addon_name: string | null;
  quantity_delta: number;
  movement_type: InventoryMovementType;
  reference_type: string | null;
  reference_id: string | null;
  reason: string | null;
  actor_user_id: string;
  actor_name: string | null;
  stock_after: number;
  created_at: string;
  imported_by_user_id: string | null;
  import_batch_id: string | null;
  source_actor_user_id: string | null;
  source_reference_type: string | null;
  source_reference_id: string | null;
  source_reason: string | null;
  source_created_at: string | null;
}

export interface InventoryMovementPage {
  movements: InventoryMovement[];
  nextCursor: number | null;
}

/** Apply a stock delta and append its ledger row. Callers must provide the transaction boundary. */
export interface InventoryDeduction {
  productId: string;
  deductedQuantity: number;
  /** Set when the delta moves a variant's own stock pool rather than the product's. */
  variantId?: string;
}

export interface InventoryProductLike {
  id: string | number;
  track_inventory?: number | boolean | null;
  inventory_product_id?: string | null;
  inventory_deduction_quantity?: number | null;
}

/**
 * Resolve which stock a sale quantity consumes.
 *
 * A variant decides first: a recipe link depletes the base ingredient by a
 * multiplier, otherwise a tracked variant depletes its own stock pool. With no
 * variant the product's own link/track_inventory rules apply, so existing
 * callers keep their behaviour.
 */
export function resolveInventoryDeduction(
  product: InventoryProductLike,
  quantity: number,
  variant?: InventoryProductLike | null,
): InventoryDeduction | null {
  if (variant) {
    if (variant.inventory_product_id) {
      const factor = Number(variant.inventory_deduction_quantity ?? 1);
      if (!Number.isFinite(factor) || factor <= 0) return null;
      const deductedQuantity = quantity * factor;
      if (!Number.isFinite(deductedQuantity) || deductedQuantity <= 0) return null;
      return { productId: variant.inventory_product_id, deductedQuantity };
    }
    if (Number(variant.track_inventory) === 1 || variant.track_inventory === true) {
      if (!Number.isFinite(quantity) || quantity <= 0) return null;
      return {
        productId: String(product.id),
        deductedQuantity: quantity,
        variantId: String(variant.id),
      };
    }
  }
  if (product.inventory_product_id) {
    const factor = Number(product.inventory_deduction_quantity ?? 1);
    if (!Number.isFinite(factor) || factor <= 0) return null;
    const deductedQuantity = quantity * factor;
    if (!Number.isFinite(deductedQuantity) || deductedQuantity <= 0) return null;
    return { productId: product.inventory_product_id, deductedQuantity };
  }
  if (Number(product.track_inventory) === 1 || product.track_inventory === true) {
    if (!Number.isFinite(quantity) || quantity <= 0) return null;
    return { productId: String(product.id), deductedQuantity: quantity };
  }
  return null;
}

function getDecimalPlaces(value: number): number {
  if (!Number.isFinite(value) || Math.floor(value) === value) return 0;
  const str = value.toString();
  if (str.includes('e-')) {
    const [base, exp] = str.split('e-');
    const baseDecimals = base.includes('.') ? base.split('.')[1].length : 0;
    return baseDecimals + Number(exp);
  }
  return str.includes('.') ? str.split('.')[1].length : 0;
}

function emitStockEvents(
  db: ReturnType<typeof getDatabase>,
  change: {
    pool: 'product' | 'variant' | 'addon';
    id: string;
    productId: string | null;
    movementType: string;
    delta: number;
    stockBefore: number;
    stockAfter: number;
  },
): void {
  const data = {
    entity_type: change.pool,
    entity_id: change.id,
    product_id: change.productId,
    movement_type: change.movementType,
    quantity_delta: change.delta,
    stock_after: change.stockAfter,
  };
  emitDomainEvent('inventory.stock_changed', data, { db });
  if (change.pool !== 'product' || change.delta >= 0) return;
  const product = db
    .prepare('SELECT name, low_stock_threshold, track_inventory FROM products WHERE id = ?')
    .get(change.id) as
    | { name: string; low_stock_threshold: number | null; track_inventory: number }
    | undefined;
  const threshold = Number(product?.low_stock_threshold ?? 0);
  // Only the crossing alerts, so a rush on an already-low item stays quiet.
  if (!product?.track_inventory || change.stockAfter > threshold) return;
  if (change.stockBefore <= threshold) return;
  emitDomainEvent(
    'inventory.low_stock',
    { ...data, name: product.name, low_stock_threshold: threshold },
    { db },
  );
}

export function adjustProductStock(
  db: ReturnType<typeof getDatabase>,
  options: StockChangeOptions,
): { stockBefore: number; stockAfter: number } {
  if (!Number.isFinite(options.quantityDelta) || options.quantityDelta === 0) {
    throw new InventoryServiceError(400, 'quantity_delta must be a non-zero finite number');
  }
  const normalizedQuantityDelta = Number(
    options.quantityDelta.toFixed(INVENTORY_QUANTITY_PRECISION),
  );
  if (normalizedQuantityDelta === 0) {
    throw new InventoryServiceError(400, 'quantity_delta is too small to change stock');
  }
  if (!options.actorUserId) {
    throw new InventoryServiceError(400, 'actor_user_id is required');
  }
  if (
    options.reason !== undefined &&
    options.reason !== null &&
    typeof options.reason !== 'string'
  ) {
    throw new InventoryServiceError(400, 'reason must be a string');
  }
  if (typeof options.reason === 'string' && options.reason.length > 500) {
    throw new InventoryServiceError(400, 'reason is too long');
  }
  const addonId = options.addonId ?? null;
  const variantId = options.variantId ?? null;
  // One movement moves one pool. Naming two would write a ledger row that the
  // validator cannot attribute to a single snapshot row.
  if (addonId && variantId) {
    throw new InventoryServiceError(
      400,
      'A movement moves either a variant pool or an add-on pool, not both',
    );
  }
  if (addonId && options.productId) {
    throw new InventoryServiceError(
      400,
      'A movement moves either a product pool or an add-on pool, not both',
    );
  }
  if (!options.productId && !addonId) {
    throw new InventoryServiceError(400, 'product_id or addon_id is required');
  }

  const updatedAt = options.createdAt || now();
  // A variant keeps its own stock pool but shares the product id, and an add-on
  // owns a pool with no product at all, so the ledger row names only the pool
  // the delta actually moved.
  let stockTable = 'products';
  let stockKey = 'id = ?';
  let stockLabel = 'Product';
  let stockIdArgs: (string | number)[] = [options.productId as string | number];
  if (addonId) {
    stockTable = 'addons';
    stockLabel = 'Add-on';
    stockIdArgs = [String(addonId)];
  } else if (variantId) {
    stockTable = 'product_variants';
    stockKey = 'id = ? AND product_id = ?';
    stockLabel = 'Variant';
    stockIdArgs = [variantId, options.productId as string | number];
  }
  const readStock = db.prepare(`SELECT stock_quantity, name FROM ${stockTable} WHERE ${stockKey}`);
  const current = readStock.get(...stockIdArgs) as
    | { stock_quantity: number | null; name?: string }
    | undefined;
  let itemName: string | null = null;
  if (current?.name) {
    const safeName = (name: string) => (name.length > 60 ? `${name.slice(0, 57)}...` : name);
    if (variantId && options.productId) {
      const productRow = db
        .prepare('SELECT name FROM products WHERE id = ?')
        .get(options.productId as string | number) as { name?: string } | undefined;
      itemName = productRow?.name
        ? `"${safeName(productRow.name)}" (${safeName(current.name)})`
        : `variant "${safeName(current.name)}"`;
    } else if (addonId) {
      itemName = `add-on "${safeName(current.name)}"`;
    } else {
      itemName = `"${safeName(current.name)}"`;
    }
  }
  const stockBefore = Number(current?.stock_quantity ?? 0);
  const legacyPrecision = Math.max(
    getDecimalPlaces(stockBefore),
    getDecimalPlaces(normalizedQuantityDelta),
  );
  const isLegacyPrecision = legacyPrecision > INVENTORY_QUANTITY_PRECISION;
  const update = isLegacyPrecision
    ? db.prepare(`
        UPDATE ${stockTable}
        SET stock_quantity = CASE
          WHEN ABS(COALESCE(stock_quantity, 0) + ?) <= ? THEN 0
          ELSE COALESCE(stock_quantity, 0) + ?
        END, updated_at = ?
        WHERE ${stockKey}
          AND COALESCE(stock_quantity, 0) + ? >= -?
          AND CASE
            WHEN ABS(COALESCE(stock_quantity, 0) + ?) <= ? THEN 0
            ELSE COALESCE(stock_quantity, 0) + ?
          END != COALESCE(stock_quantity, 0)
      `)
    : db.prepare(`
        UPDATE ${stockTable}
        SET stock_quantity = CASE
          WHEN ABS(COALESCE(stock_quantity, 0) + ?) <= ? THEN 0
          ELSE ROUND(COALESCE(stock_quantity, 0) + ?, ${INVENTORY_QUANTITY_PRECISION})
        END, updated_at = ?
        WHERE ${stockKey}
          AND COALESCE(stock_quantity, 0) + ? >= -?
          AND CASE
            WHEN ABS(COALESCE(stock_quantity, 0) + ?) <= ? THEN 0
            ELSE ROUND(COALESCE(stock_quantity, 0) + ?, ${INVENTORY_QUANTITY_PRECISION})
          END != COALESCE(stock_quantity, 0)
      `);
  const result = update.run(
    normalizedQuantityDelta,
    INVENTORY_QUANTITY_TOLERANCE,
    normalizedQuantityDelta,
    updatedAt,
    ...stockIdArgs,
    normalizedQuantityDelta,
    INVENTORY_QUANTITY_TOLERANCE,
    normalizedQuantityDelta,
    INVENTORY_QUANTITY_TOLERANCE,
    normalizedQuantityDelta,
  );
  if (result.changes !== 1) {
    if (!current) {
      throw new InventoryServiceError(404, `${stockLabel} not found`);
    }
    const refusedScope = addonId ? 'addon' : variantId ? 'variant' : 'product';
    log.info(
      `[Inventory] stock refused: scope=${refusedScope} id=${stockIdArgs.join('/')} ` +
        `tracked=${stockBefore} delta=${normalizedQuantityDelta}`,
    );
    throw new InventoryServiceError(
      400,
      itemName ? `Insufficient stock for ${itemName}` : 'Insufficient stock',
      describeStockRefusal(addonId ? 'addon' : variantId ? 'variant' : 'product', stockBefore),
    );
  }

  const updatedStock = readStock.get(...stockIdArgs) as { stock_quantity: number };
  const stockAfter = Number(updatedStock.stock_quantity);
  const effectiveQuantityDelta = isLegacyPrecision
    ? stockAfter - stockBefore
    : Number((stockAfter - stockBefore).toFixed(INVENTORY_QUANTITY_PRECISION));

  db.prepare(`
    INSERT INTO inventory_movements (
      product_id, variant_id, addon_id, quantity_delta, movement_type, reference_type, reference_id,
      reason, actor_user_id, stock_after, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    options.productId ?? null,
    variantId,
    addonId,
    effectiveQuantityDelta,
    options.movementType,
    options.referenceType ?? null,
    options.referenceId === null || options.referenceId === undefined
      ? null
      : String(options.referenceId),
    options.reason ?? null,
    options.actorUserId,
    stockAfter,
    updatedAt,
  );

  emitStockEvents(db, {
    pool: addonId ? 'addon' : variantId ? 'variant' : 'product',
    id: String(addonId ?? variantId ?? options.productId),
    productId: options.productId == null ? null : String(options.productId),
    movementType: options.movementType,
    delta: effectiveQuantityDelta,
    stockBefore,
    stockAfter,
  });

  return { stockBefore, stockAfter };
}

export function listInventoryMovements(
  db: ReturnType<typeof getDatabase>,
  filters: InventoryMovementFilters = {},
): InventoryMovementPage {
  const conditions: string[] = [];
  const params: (string | number)[] = [];

  if (filters.productId) {
    conditions.push('m.product_id = ?');
    params.push(filters.productId);
  }
  if (filters.addonId) {
    conditions.push('m.addon_id = ?');
    params.push(filters.addonId);
  }
  if (filters.movementType) {
    conditions.push('m.movement_type = ?');
    params.push(filters.movementType);
  }
  if (filters.referenceType && filters.referenceId) {
    conditions.push(
      '((m.reference_type = ? AND m.reference_id = ?) OR (m.source_reference_type = ? AND m.source_reference_id = ?))',
    );
    params.push(
      filters.referenceType,
      filters.referenceId,
      filters.referenceType,
      filters.referenceId,
    );
  } else if (filters.referenceType) {
    conditions.push('(m.reference_type = ? OR m.source_reference_type = ?)');
    params.push(filters.referenceType, filters.referenceType);
  } else if (filters.referenceId) {
    conditions.push('(m.reference_id = ? OR m.source_reference_id = ?)');
    params.push(filters.referenceId, filters.referenceId);
  }
  if (filters.beforeId !== undefined) {
    const cursor = db
      .prepare('SELECT created_at FROM inventory_movements WHERE id = ?')
      .get(filters.beforeId) as { created_at: string } | undefined;
    if (cursor) {
      conditions.push('(m.created_at, m.id) < (?, ?)');
      params.push(cursor.created_at, filters.beforeId);
    }
  }

  const perPage = filters.perPage ?? 50;
  const whereSql = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const rows = db
    .prepare(`
    SELECT
      m.id,
      m.product_id,
      p.name AS product_name,
      m.variant_id,
      m.addon_id,
      a.name AS addon_name,
      m.quantity_delta,
      m.movement_type,
      m.reference_type,
      m.reference_id,
      m.reason,
      m.actor_user_id,
      u.name AS actor_name,
      m.stock_after,
      m.created_at,
      m.imported_by_user_id,
      m.import_batch_id,
      m.source_actor_user_id,
      m.source_reference_type,
      m.source_reference_id,
      m.source_reason,
      m.source_created_at
    FROM inventory_movements m
    LEFT JOIN products p ON p.id = m.product_id
    LEFT JOIN addons a ON a.id = m.addon_id
    LEFT JOIN users u ON u.id = m.actor_user_id
    ${whereSql}
    ORDER BY m.created_at DESC, m.id DESC
    LIMIT ?
  `)
    .all(...params, perPage + 1) as InventoryMovement[];

  const hasMore = rows.length > perPage;
  const movements = hasMore ? rows.slice(0, perPage) : rows;
  return {
    movements,
    nextCursor: hasMore ? movements[movements.length - 1].id : null,
  };
}
