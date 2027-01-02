import { createHash } from 'crypto';
import { Router, Request, Response } from 'express';
import QRCode from 'qrcode';
import {
  getDatabase,
  generateOrderNumber,
  now,
  parseItemJson,
  parseRowJson,
  withTxn,
  verifyPinAsync,
  getSettingValue,
  insertOrderItemAddons,
  attachEffectiveAddons,
  utcDayBounds,
  utcTodayDate,
  recordOrderAudit,
  isKdsEnabled,
  registerOrderSearchFunctions,
  expandCategoryIdsWithSubcategories,
  getKdsStationRoutingScope,
  getUserKdsStationIds,
  hasUserKdsStationAssignments,
  isKdsStationItemAllowed,
  kdsScopeArgs,
} from '../db';
import type { OrderCreateDisplayCode } from '../lib/order-create-display-codes';
import { orderCreateDisplayCodeFromError } from '../lib/order-create-display-codes';
import { asyncHandler } from '../middleware/async-handler';
import {
  calculateDocumentTaxes,
  calculateItemTax,
  combineItemAndChargeTaxes,
  getActiveCountryPack,
  getConfiguredChargeTaxCategories,
  getCountryPackByVersion,
  invertTaxBreakdown,
  invertTaxSnapshot,
  normalizeChargeAmount,
  type Customer,
} from '../services/tax';
import { applyPayableRounding } from '../services/tax-engine';
import { assertMayAddToOrder, type SaleProductRow } from '../services/menu-access';
import {
  calculateOrderTotals,
  completedKdsProjectionCutoff,
  recomputeOrderTotals,
  reconcileActiveOrderStatusFromItems,
  releaseTableIfUnoccupied,
} from '../services/orders';
import {
  collectProjectedCompletedOrderIds,
  parseBoardOrderTypes,
  parseBoardStatuses,
  selectBoardEligibleOrderPage,
  type DisplayFeedCursor,
} from '../services/customer-display-tokens';
import { CUSTOMER_DISPLAY_ORDER_TYPES } from '../services/customer-display-config';
import {
  buildAppliedCharges,
  ChargeValidationError,
  serializeAppliedCharges,
} from '../services/charges';
import {
  adjustProductStock,
  InventoryServiceError,
  describeStockRefusal,
  resolveInventoryDeduction,
} from '../services/inventory';
import {
  resolveOrderItemVariant,
  variantUnitPrice,
  type ProductVariant,
} from '../services/product-variants';
import {
  applyRecipeSnapshot,
  buildRecipeSnapshot,
  extractOrderItemCostFromSnapshot,
  parseRecipeSnapshot,
  scaleRecipeSnapshot,
} from '../services/recipes';
import {
  carryPriceOverride,
  ITEM_PRICE_OVERRIDE_PERMISSION,
  markItemPriceOverridden,
  parsePriceOverrideInput,
  type PriceOverrideInput,
} from '../services/item-price-override';
import { notifyKdsUpdate, notifyOrderUpdated } from '../services/kds';
import * as dt from '../services/drive-through';
import { isOrderPrepaid } from '../services/service-model';
import { cloudSync } from '../services/cloud-sync';
import {
  validateOrderNotes,
  validateItemNotes,
  validateProductQuantity,
  validateDeliveryAddress,
  validateDeliveryNote,
  normalizeOrderLabel,
  resolveExpectedPaymentMethod,
  resolveExpectedPaymentMethodIdentity,
} from './orders-validation';
import { hasPermission, requireAnyPermission, requirePermission } from '../services/authorization';
import { kitchenCancellationFields, kitchenNoticeItemIds } from '../services/kitchen-notice';
import {
  isServedReadyMadeLine,
  itemBlocksOrderCancel,
  itemRemovalIsVoid,
  orderHasRecordedPayment,
} from '../services/order-item-removal';
import { resolveOrderLevelDiscountAmount } from '../services/order-discount';
import { clearCouponForManualDiscount } from '../services/coupons';
import {
  assertScheduledOrderUnpaidForEdit,
  decodeScheduledOrdersCursor,
  encodeScheduledOrdersCursor,
  isScheduledOrderRow,
  isUnreleasedOrderRow,
  releaseScheduledOrder,
  ScheduledOrderError,
  validateScheduledOrderRequest,
} from '../services/scheduled-orders';
import { ROLE_ACCESS, hasRole } from '../../shared/role-permissions';
import { isTerminalItemStatus } from '../../shared/order-item-status';
import { parseCategoryIds } from './auth';
import { getCurrencyFractionDigits, getCurrencyMinorUnitFactor } from '../countries';
import {
  checkKitchenDeliveryStatus,
  completeExactBalanceSettlement,
  createOrSyncBillForOrder,
  flushPendingExactBalanceAutomations,
  getTenantCurrency,
  paymentMethodCorrectionEligibility,
  preVerifyKitchenDeliveryPin,
  syncUnpaidBillsForOrder,
} from './bills';
import { addItemsToSplitCheck, resolveSplitTarget } from '../services/split-check-items';
import expressRateLimit from 'express-rate-limit';
import { randomUUID } from 'crypto';
import {
  isAllowedPrivateIp,
  checkPinRateLimit,
  isPinRateLimited,
  clearPinRateLimit,
  resetPinRateLimitForTests,
  withPinVerificationLock,
  normalizeIpForPinRateLimit,
  PIN_MAX_ATTEMPTS,
  PIN_WINDOW_MS,
} from '../middleware/security';

export {
  checkPinRateLimit,
  isPinRateLimited,
  clearPinRateLimit,
  resetPinRateLimitForTests,
  withPinVerificationLock,
  PIN_MAX_ATTEMPTS,
  PIN_WINDOW_MS,
};
import {
  classifySqlitePersistenceFailure,
  isOperationReference,
  serializeOperationFailure,
} from '../lib/operation-failure';
import { recordAudit } from '../services/audit-log';
import { emitDomainEvent } from '../services/domain-events';
import { deletedTable } from '../services/order-table-name';

type PinApproverCandidate = { id: string; role: string; pin_hash: string };

const registeredSearchDatabases = new WeakSet<object>();

function ensureOrderSearchFunctions(dbInstance: ReturnType<typeof getDatabase>): void {
  if (registeredSearchDatabases.has(dbInstance)) return;
  registerOrderSearchFunctions(dbInstance);
  registeredSearchDatabases.add(dbInstance);
}

function isSearchIndexAvailable(dbInstance: ReturnType<typeof getDatabase>): boolean {
  try {
    const row = dbInstance
      .prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'orders_search_fts'")
      .get();
    return Boolean(row);
  } catch {
    return false;
  }
}

const router = Router();
const ORDER_WRITE_RATE_LIMIT_ERROR = {
  error: 'Too many requests, please try again later.',
};

export function resolveOrderWriteRateLimitMax(
  rawLimit = process.env.FLO_ORDER_WRITE_RATE_LIMIT_MAX,
): number {
  const configured = Number.parseInt(rawLimit || '', 10);
  return Number.isFinite(configured) && configured > 0 ? configured : 60;
}

export function shouldSkipOrderWriteRateLimit(req: Request): boolean {
  const userId = String((req as Request & { user?: { userId?: string } }).user?.userId || '');
  if (!userId) return false;
  return isAllowedPrivateIp(req.socket?.remoteAddress || '');
}

const configuredOrderReadLimit = Number.parseInt(
  process.env.FLO_ORDER_READ_RATE_LIMIT_MAX || '',
  10,
);
const orderReadRateLimit = expressRateLimit({
  windowMs: 60 * 1000,
  limit:
    Number.isFinite(configuredOrderReadLimit) && configuredOrderReadLimit > 0
      ? configuredOrderReadLimit
      : 120,
  standardHeaders: true,
  legacyHeaders: false,
});
const scheduledOrderReadRateLimit = expressRateLimit({
  windowMs: 60 * 1000,
  limit: 240,
  standardHeaders: true,
  legacyHeaders: false,
  message: ORDER_WRITE_RATE_LIMIT_ERROR,
});
export const orderWriteRateLimit = expressRateLimit({
  windowMs: 60 * 1000,
  limit: () => resolveOrderWriteRateLimitMax(),
  standardHeaders: true,
  legacyHeaders: false,
  message: ORDER_WRITE_RATE_LIMIT_ERROR,
  skip: shouldSkipOrderWriteRateLimit,
});
// Kept as its own bucket rather than folded into orderWriteRateLimit: this limit
// had its own counter when the route lived in the registrar, and sharing a
// counter would let unrelated order writes exhaust the item-void budget.
const orderItemCancelRateLimit = expressRateLimit({
  windowMs: 60 * 1000,
  limit: () => resolveOrderWriteRateLimitMax(),
  standardHeaders: true,
  legacyHeaders: false,
  message: ORDER_WRITE_RATE_LIMIT_ERROR,
  skip: shouldSkipOrderWriteRateLimit,
});
const MAX_ORDER_IDEMPOTENCY_KEY_LENGTH = 128;
const MAX_ORDER_ITEMS = 200;

export function structuredOperationFailure(
  req: Request,
  capturePoint: string,
  outcome: 'not_applied' | 'applied',
  error: string,
  displayCode?: string,
  facts?: Record<string, string | number>,
  options: { capture?: boolean } = {},
): Record<string, unknown> {
  const header = req.get('x-operation-id');
  const correlationId = isOperationReference(header) ? header : randomUUID();
  const mergedFacts = {
    ...(displayCode ? { display_code: displayCode } : {}),
    ...(facts ?? {}),
  };
  const failure = serializeOperationFailure({
    capture_point: capturePoint,
    outcome,
    correlation_id: correlationId,
    ...(Object.keys(mergedFacts).length > 0 ? { facts: mergedFacts } : {}),
  });
  if (!failure) return { error };
  const responseFacts = { ...failure.facts };
  delete responseFacts.display_code;
  if (options.capture !== false) {
    (req as Request & { diagnosticsCaptured?: boolean }).diagnosticsCaptured = true;
    try {
      cloudSync.captureOperationFailure(failure);
    } catch {
      /* Diagnostics must not affect order handling. */
    }
  }
  return {
    error,
    reason_code: failure.reason_code,
    operation: failure.operation,
    stage: failure.stage,
    classification: failure.classification,
    outcome: failure.outcome,
    correlation_id: failure.correlation_id,
    ...(failure.facts.display_code ? { display_code: failure.facts.display_code } : {}),
    ...(Object.keys(responseFacts).length > 0 ? { facts: responseFacts } : {}),
  };
}

/** Answers an unparseable order-write body in the shape the client reads. Not captured: the request is unauthenticated. */
export function malformedOrderBodyPayload(req: Request): Record<string, unknown> | null {
  if (req.method !== 'POST') return null;
  const pathname = req.originalUrl.split('?')[0].replace(/\/+$/, '').toLowerCase();
  let capturePoint: string;
  let displayCode: OrderCreateDisplayCode | undefined;
  if (pathname === '/api/orders') {
    capturePoint = 'fc.backend.order.create.other_validation';
    displayCode = 'malformed_body';
  } else if (/^\/api\/orders\/[^/]+\/items$/.test(pathname)) {
    capturePoint = 'fc.backend.order.append.validation';
  } else return null;
  return structuredOperationFailure(
    req,
    capturePoint,
    'not_applied',
    'Malformed JSON request body',
    displayCode,
    undefined,
    { capture: false },
  );
}

/** Only an unclassified refusal carries a code from the thrown error. */
const otherValidationCode = (point: string, error: unknown) =>
  point === 'fc.backend.order.create.other_validation'
    ? orderCreateDisplayCodeFromError(error)
    : undefined;

/** A pre-storage order refusal: the closed code says which check refused it. */
function orderRefusal(req: Request, message: string, displayCode: OrderCreateDisplayCode) {
  return structuredOperationFailure(
    req,
    'fc.backend.order.create.other_validation',
    'not_applied',
    message,
    displayCode,
  );
}

/**
 * Resolves the unified engine's charges for an order, carrying forward the
 * waivers already recorded on it so a recompute never silently un-waives a fee.
 * Returns null when the merchant configured nothing that matches this order, so
 * the row keeps the charge amounts it already carried.
 */
/** The order columns the charge engine reads. */
interface EngineChargeOrderRow {
  type?: string | null;
  charges_breakdown?: string | null;
  service_charge?: number | null;
  packaging_charge?: number | null;
}

export function resolveEngineCharges(
  order: EngineChargeOrderRow,
  subtotal: number,
  discountAmount: number,
) {
  const resolved = buildAppliedCharges({
    currency: getTenantCurrency(),
    orderType: String(order?.type || ''),
    subtotal,
    discountAmount,
    existingBreakdown: order?.charges_breakdown,
  });
  if (
    !resolved.configured &&
    !resolved.ownsServiceChargeColumn &&
    !resolved.ownsPackagingChargeColumn
  )
    return null;
  const chargeColumnOverrides: { service_charge?: number; packaging_charge?: number } = {};
  if (resolved.ownsServiceChargeColumn)
    chargeColumnOverrides.service_charge = resolved.columns.service_charge;
  if (resolved.ownsPackagingChargeColumn)
    chargeColumnOverrides.packaging_charge = resolved.columns.packaging_charge;
  return {
    appliedCharges: resolved.charges,
    ownsServiceChargeColumn: resolved.ownsServiceChargeColumn,
    ownsPackagingChargeColumn: resolved.ownsPackagingChargeColumn,
    chargeColumnOverrides,
    // Applicable definitions and retained snapshots own their standard column;
    // unmatched legacy amounts stay on the row.
    columns: {
      ...resolved.columns,
      service_charge: resolved.ownsServiceChargeColumn
        ? resolved.columns.service_charge
        : Number(order?.service_charge || 0),
      packaging_charge: resolved.ownsPackagingChargeColumn
        ? resolved.columns.packaging_charge
        : Number(order?.packaging_charge || 0),
    },
    chargesJson: serializeAppliedCharges(resolved.charges),
  };
}

function orderIdempotencyKey(req: Request): string | null {
  const raw = req.get('Idempotency-Key');
  if (raw === undefined) return null;
  const supplied = raw.trim();
  if (!supplied) return null;
  if (supplied.length > MAX_ORDER_IDEMPOTENCY_KEY_LENGTH || !/^[\x21-\x7e]+$/.test(supplied)) {
    throw Object.assign(new Error('Idempotency-Key is invalid or too long'), { statusCode: 400 });
  }
  return supplied;
}

function getStoredOrderReplay(
  db: ReturnType<typeof getDatabase>,
  userId: string,
  idempotencyKey: string,
  requestHash: string,
): unknown | null {
  const prior = db
    .prepare(`
    SELECT request_hash, response_json
    FROM order_idempotency
    WHERE (user_id = ? OR user_id = 'legacy') AND idempotency_key = ?
    ORDER BY CASE WHEN user_id = ? THEN 0 ELSE 1 END
    LIMIT 1
  `)
    .get(userId, idempotencyKey, userId) as
    | { request_hash: string; response_json: string }
    | undefined;
  if (!prior) return null;
  if (prior.request_hash !== requestHash) {
    throw Object.assign(
      new Error('Idempotency-Key was already used for a different order request'),
      { statusCode: 409, diagnosticCode: 'IDEMPOTENCY_KEY_REUSED' },
    );
  }
  try {
    return JSON.parse(prior.response_json);
  } catch {
    throw Object.assign(new Error('Stored order response is invalid'), { statusCode: 500 });
  }
}

function syncCustomerTagCounts(
  db: ReturnType<typeof getDatabase>,
  customerId: string,
  items: { product_id: string; quantity: number }[],
) {
  const row = db.prepare('SELECT tag_counts FROM customers WHERE id = ?').get(customerId) as
    | { tag_counts?: string | null }
    | undefined;
  if (!row) return;
  let counts: Record<string, number> = {};
  try {
    counts = row.tag_counts ? JSON.parse(row.tag_counts) : {};
  } catch {
    counts = {};
  }
  for (const item of items) {
    const product = db.prepare('SELECT tags FROM products WHERE id = ?').get(item.product_id) as
      | { tags?: string | null }
      | undefined;
    if (!product?.tags) continue;
    let tags: string[] = [];
    try {
      tags = JSON.parse(product.tags);
    } catch {
      continue;
    }
    for (const tag of tags) {
      if (tag && typeof tag === 'string') counts[tag] = (counts[tag] || 0) + (item.quantity || 1);
    }
  }
  db.prepare('UPDATE customers SET tag_counts = ?, updated_at = ? WHERE id = ?').run(
    JSON.stringify(counts),
    now(),
    customerId,
  );
}

function variantSelectionSnapshot(variant: ProductVariant): string {
  return JSON.stringify({
    id: variant.id,
    name: variant.name,
    price: Number(variant.price),
    sku: variant.sku,
  });
}

/**
 * The stock pool an order item consumed, read from the pool recorded on the line
 * at sale time. Re-resolving the current variant settings could refund a pool
 * the sale never debited after a track_inventory or recipe-link edit.
 */
function orderItemInventoryTarget(
  db: ReturnType<typeof getDatabase>,
  item: {
    product_id: string;
    variant_id?: string | null;
    quantity?: number;
    inventory_product_id?: string | null;
    inventory_variant_id?: string | null;
  },
): { productId: string; variantId: string | null } | null {
  const recordedProductId = item.inventory_product_id || item.product_id;
  const recordedVariantId = item.inventory_variant_id ? String(item.inventory_variant_id) : null;
  const recorded = db.prepare('SELECT id FROM products WHERE id = ?').get(recordedProductId) as
    | { id: string }
    | undefined;
  return recorded ? { productId: recorded.id, variantId: recordedVariantId } : null;
}

/** One add-on pool an order line consumed, carrying the snapshot quantity taken. */
interface AddonStockLine {
  id: string | null;
  name: string;
  inventory_deducted_quantity: number;
}

/** Move the add-on pools an order line consumed, using the snapshot recorded on the line. */
function moveOrderItemAddonStock(
  db: ReturnType<typeof getDatabase>,
  addons: AddonStockLine[],
  options: {
    direction: 'deplete' | 'restore';
    actorUserId: string;
    referenceId: string;
    reason?: string;
    createdAt?: string;
  },
): void {
  const sign = options.direction === 'deplete' ? -1 : 1;
  const movementType = options.direction === 'deplete' ? 'sale' : 'cancel_restore';
  for (const addon of addons) {
    const quantity = Number(addon.inventory_deducted_quantity) || 0;
    if (quantity <= 0 || !addon.id) continue;
    try {
      adjustProductStock(db, {
        productId: null,
        addonId: addon.id,
        quantityDelta: sign * quantity,
        movementType,
        referenceType: 'order_item',
        referenceId: options.referenceId,
        reason: options.reason ?? null,
        actorUserId: options.actorUserId,
        createdAt: options.createdAt,
      });
    } catch (err) {
      // Two lines can each clear the per-line check and jointly exhaust the
      // pool; the ledger guard stops the second, so name the add-on as the
      // pre-check does rather than returning a bare "Insufficient stock".
      if (!(err instanceof InventoryServiceError) || err.statusCode !== 400) throw err;
      const pool = db.prepare('SELECT stock_quantity FROM addons WHERE id = ?').get(addon.id) as
        | { stock_quantity: number }
        | undefined;
      throw new InventoryServiceError(
        400,
        `Add-on "${addon.name}" is out of stock (requested ${quantity}, available ${Number(pool?.stock_quantity ?? 0)})`,
        describeStockRefusal('addon', Number(pool?.stock_quantity ?? 0)),
      );
    }
  }
}

/** The add-on snapshot rows an order line drew out of its pools, read at sale time. */
function orderItemAddonStockLines(
  db: ReturnType<typeof getDatabase>,
  orderItemId: number | bigint,
): AddonStockLine[] {
  return db
    .prepare(`
    SELECT addon_id AS id, addon_name AS name, inventory_deducted_quantity
    FROM order_item_addons
    WHERE order_item_id = ? AND inventory_deducted_quantity > 0
  `)
    .all(orderItemId) as AddonStockLine[];
}

/** Resolves and validates item add-ons against catalog to enforce authoritative pricing. */
export function resolveItemAddons(
  db: ReturnType<typeof getDatabase>,
  productId: string,
  addons: any[] | null | undefined,
  itemQuantity: unknown,
  options?: { deferStockDeduction?: boolean },
): {
  id: string;
  name: string;
  price: number;
  quantity: number;
  inventory_deducted_quantity: number;
}[] {
  const addonInputs = Array.isArray(addons) ? addons : [];

  const product = db.prepare('SELECT category_id FROM products WHERE id = ?').get(productId) as
    | { category_id: string | null }
    | undefined;
  const productGroupIds = (
    db
      .prepare('SELECT addon_group_id FROM addon_group_product WHERE product_id = ?')
      .all(productId) as { addon_group_id: string }[]
  ).map((row) => row.addon_group_id);
  const categoryGroupIds = product?.category_id
    ? (
        db
          .prepare('SELECT addon_group_id FROM category_addon_groups WHERE category_id = ?')
          .all(product.category_id) as { addon_group_id: string }[]
      ).map((row) => row.addon_group_id)
    : [];
  const linkedGroupIds = new Set([...productGroupIds, ...categoryGroupIds]);

  const resolved: {
    id: string;
    name: string;
    price: number;
    quantity: number;
    inventory_deducted_quantity: number;
  }[] = [];
  const groupSelections = new Map<string, { totalQty: number; hasMultiQty: boolean }>();
  const addonQuantities = new Map<string, number>();

  for (const addon of addonInputs) {
    if (!addon) continue;
    if (!addon.id || typeof addon.id !== 'string') {
      throw new Error('Each add-on must reference a valid catalog add-on ID');
    }
    const catalog = db
      .prepare(`
      SELECT addons.*, addon_groups.is_active AS addon_group_is_active
      FROM addons LEFT JOIN addon_groups ON addon_groups.id = addons.addon_group_id
      WHERE addons.id = ?
    `)
      .get(addon.id) as
      | {
          id: string;
          addon_group_id: string | null;
          name: string;
          price: number;
          is_active: number;
          addon_group_is_active: number | null;
          track_inventory: number | null;
          stock_quantity: number | null;
          max_quantity: number | null;
        }
      | undefined;
    if (!catalog) {
      throw new Error(`Add-on "${addon.id}" was not found`);
    }
    if (
      catalog.is_active !== 1 ||
      (catalog.addon_group_id !== null && catalog.addon_group_is_active !== 1)
    ) {
      throw new Error(`Add-on "${catalog.name}" is not available`);
    }
    const addonGroupId = catalog.addon_group_id;
    if (!addonGroupId || !linkedGroupIds.has(addonGroupId)) {
      throw new Error(`Add-on "${catalog.name}" is not available for this product`);
    }

    const quantity = addon.quantity ?? 1;
    if (typeof quantity !== 'number' || !Number.isInteger(quantity) || quantity <= 0) {
      throw Object.assign(
        new Error(`Invalid add-on quantity for "${catalog.name}": must be a positive integer`),
        { statusCode: 400, diagnosticCode: 'ADDON_QUANTITY_INVALID' },
      );
    }
    // Counted across entries, so repeating an add-on id cannot exceed its cap.
    const requestedQuantity = (addonQuantities.get(catalog.id) || 0) + quantity;
    if (catalog.max_quantity !== null && requestedQuantity > catalog.max_quantity) {
      throw Object.assign(
        new Error(
          `Add-on "${catalog.name}" exceeds its maximum quantity (${catalog.max_quantity})`,
        ),
        { statusCode: 400, diagnosticCode: 'ADDON_MAX_QUANTITY_EXCEEDED' },
      );
    }

    // One tracked add-on on a line consumes a whole item's worth: three burgers
    // with two extra bacon each take six, not two. An item quantity that is not
    // yet a positive number is refused by validateProductQuantity before the
    // order is written, so there is no requirement to check here.
    const unitCount = Number(itemQuantity);
    const requirement = Number.isFinite(unitCount) && unitCount > 0 ? unitCount * quantity : 0;
    let inventoryDeductedQuantity = 0;
    if (Number(catalog.track_inventory) === 1 && !options?.deferStockDeduction) {
      const available = Number(catalog.stock_quantity ?? 0);
      // Refusing is the point: a tracked add-on with nothing left must not be
      // silently substituted, so there is no variant-style fallback here.
      if (requirement - available > 1e-8) {
        throw new InventoryServiceError(
          400,
          `Add-on "${catalog.name}" is out of stock (requested ${requirement}, available ${available})`,
          describeStockRefusal('addon', available),
        );
      }
      inventoryDeductedQuantity = requirement;
    }

    resolved.push({
      id: catalog.id,
      name: catalog.name,
      price: Number(catalog.price) || 0,
      quantity,
      inventory_deducted_quantity: inventoryDeductedQuantity,
    });

    const qty = Math.max(1, Math.floor(quantity));
    const addonTotalQty = (addonQuantities.get(catalog.id) || 0) + qty;
    addonQuantities.set(catalog.id, addonTotalQty);
    const current = groupSelections.get(addonGroupId) || { totalQty: 0, hasMultiQty: false };
    groupSelections.set(addonGroupId, {
      totalQty: current.totalQty + qty,
      hasMultiQty: current.hasMultiQty || addonTotalQty > 1,
    });
  }

  // Validate every group linked to the product, not just ones with a selection —
  // otherwise a required group (e.g. Size) can be silently skipped by omitting `addons`.
  for (const groupId of linkedGroupIds) {
    const group = db
      .prepare('SELECT * FROM addon_groups WHERE id = ? AND is_active = 1')
      .get(groupId) as
      | {
          id: string;
          name: string;
          allow_multiple_quantities: number;
          max_selection: number | null;
          is_required: number;
          min_selection: number | null;
        }
      | undefined;
    if (!group) continue;
    const selection = groupSelections.get(groupId) || { totalQty: 0, hasMultiQty: false };

    if (!group.allow_multiple_quantities && selection.hasMultiQty) {
      throw new Error(`Add-on group "${group.name}" does not allow multiple quantities`);
    }

    if (
      group.max_selection !== null &&
      group.max_selection !== undefined &&
      selection.totalQty > group.max_selection
    ) {
      throw new Error(
        `Total add-on quantity for group "${group.name}" exceeds maximum allowed (${group.max_selection})`,
      );
    }

    const requiredMin = group.is_required
      ? Math.max(1, group.min_selection || 1)
      : group.min_selection || 0;
    if (requiredMin > 0 && selection.totalQty < requiredMin) {
      throw new Error(
        `Selection for group "${group.name}" requires at least ${requiredMin} item(s)`,
      );
    }
  }

  return resolved;
}

router.get(
  '/',
  orderReadRateLimit,
  requirePermission('orders.read'),
  (req: Request, res: Response) => {
    try {
      const db = getDatabase();
      const wheres: string[] = [];
      const params: unknown[] = [];
      const view = typeof req.query.view === 'string' ? req.query.view : 'all';
      if (!['all', 'active', 'unpaid'].includes(view)) {
        return res.status(400).json({ error: 'Invalid view parameter.' });
      }
      const boardStatuses =
        req.query.board_status !== undefined ? parseBoardStatuses(req.query.board_status) : null;
      if (req.query.board_status !== undefined && boardStatuses === null) {
        return res.status(400).json({ error: 'Invalid board_status parameter.' });
      }
      const boardOrderTypes =
        boardStatuses !== null
          ? req.query.type !== undefined
            ? parseBoardOrderTypes(req.query.type)
            : CUSTOMER_DISPLAY_ORDER_TYPES
          : null;
      if (boardStatuses !== null && boardOrderTypes === null) {
        return res.status(400).json({ error: 'Invalid type parameter.' });
      }
      const statusQuery = typeof req.query.status === 'string' ? req.query.status : '';
      const statuses = statusQuery ? statusQuery.split(',') : [];
      const statusIsActive = statuses.length === 1 && statuses[0] === 'active';
      if (boardStatuses === null && (view === 'active' || statusIsActive)) {
        wheres.push(`orders.id IN (
          SELECT ao.id FROM orders AS ao
          WHERE ao.status IN ('pending', 'preparing', 'ready', 'served')
          UNION ALL
          SELECT co.id FROM orders AS co
          WHERE ? = 1
            AND +co.status = 'completed'
            AND co.created_at >= ?
            AND EXISTS (
              SELECT 1 FROM order_items AS active_item
              WHERE active_item.order_id = co.id
                AND active_item.status IN ('pending', 'preparing', 'ready')
                AND active_item.quantity > 0
            )
        )`);
        params.push(isKdsEnabled() ? 1 : 0, completedKdsProjectionCutoff());
      }
      if (view === 'unpaid') {
        wheres.push("orders.status != 'cancelled'");
        wheres.push(`(
          NOT EXISTS (SELECT 1 FROM bills AS existing_bill WHERE existing_bill.order_id = orders.id)
          OR EXISTS (
            SELECT 1 FROM bills AS payable_bill
            WHERE payable_bill.order_id = orders.id
              AND COALESCE(payable_bill.payment_status, 'unpaid') IN ('unpaid', 'partial')
              AND payable_bill.balance > 0
          )
        )`);
      }

      if (statuses.length > 0 && !statusIsActive) {
        if (statuses.length === 1) {
          wheres.push('orders.status = ?');
          params.push(statuses[0]);
        } else {
          wheres.push(`orders.status IN (${statuses.map(() => '?').join(',')})`);
          params.push(...statuses);
        }
      }
      if (boardStatuses === null && req.query.type !== undefined) {
        if (typeof req.query.type !== 'string') {
          return res.status(400).json({ error: 'type must be a single string value' });
        }
        if (req.query.type) {
          const typeValues = req.query.type.split(',').filter(Boolean);
          if (typeValues.length === 1) {
            wheres.push('orders.type = ?');
            params.push(typeValues[0]);
          } else if (typeValues.length > 1) {
            wheres.push(`orders.type IN (${typeValues.map(() => '?').join(',')})`);
            params.push(...typeValues);
          } else {
            wheres.push('orders.type = ?');
            params.push(req.query.type);
          }
        }
      }
      const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';
      if (search) {
        ensureOrderSearchFunctions(db);
        const phoneDigits = search.replace(/\D/g, '');
        const isPhoneSearch = Boolean(phoneDigits && !/\p{L}/u.test(search));
        const customerSearch = ['orders_search_contains(search_customer.name, ?)'];
        if (isPhoneSearch) {
          customerSearch.push('orders_search_digits_contains(search_customer.phone_digits, ?)');
          customerSearch.push('orders_search_digits_contains(search_customer.phone, ?)');
        }
        const udfClause = `(
        orders_search_contains(orders.order_number, ?)
        OR orders_search_contains(orders.order_label, ?)
        OR EXISTS (
          SELECT 1 FROM customers AS search_customer
          WHERE search_customer.id = orders.customer_id
            AND (${customerSearch.join(' OR ')})
        )
      )`;

        const isPrintableAscii = /^[\x20-\x7E]+$/.test(search) && !/[iI]$/.test(search);
        const isEligible = isPrintableAscii && search.length >= 3;
        const hasFts = isEligible && isSearchIndexAvailable(db);

        if (hasFts) {
          let candidateClause: string;
          const candidateParams: unknown[] = [];
          const ftsSearch = '"' + search.replace(/"/g, '""') + '"';

          if (isPhoneSearch) {
            // For phone searches, customer phone strings may contain varied formatting
            // (e.g. "+1/555 ext 0199"). Querying customers table with digit UDF efficiently
            // identifies matching customer IDs across the small customers table, avoiding a
            // full orders scan while preserving full parity across phone formats.
            candidateClause = `(
              orders.id IN (SELECT rowid FROM orders_search_fts WHERE orders_search_fts MATCH ?)
              OR orders.id IN (SELECT id FROM orders WHERE order_label IS NOT NULL)
              OR orders.customer_id IN (
                SELECT id FROM customers
                WHERE (phone_digits IS NOT NULL AND orders_search_digits_contains(phone_digits, ?))
                   OR (phone IS NOT NULL AND orders_search_digits_contains(phone, ?))
                   OR orders_search_contains(name, ?)
              )
            )`;
            candidateParams.push(ftsSearch, phoneDigits, phoneDigits, search);
          } else {
            candidateClause = `(
              orders.id IN (SELECT rowid FROM orders_search_fts WHERE orders_search_fts MATCH ?)
              OR orders.id IN (SELECT id FROM orders WHERE order_label IS NOT NULL)
              OR orders.customer_id IN (
                SELECT id FROM customers WHERE rowid IN (
                  SELECT rowid FROM customers_search_fts WHERE customers_search_fts MATCH ?
                )
              )
            )`;
            candidateParams.push(ftsSearch, ftsSearch);
          }

          wheres.push(`(${candidateClause} AND ${udfClause})`);
          params.push(...candidateParams, search, search, search);
          if (isPhoneSearch) params.push(phoneDigits, phoneDigits);
        } else {
          wheres.push(udfClause);
          params.push(search, search, search);
          if (isPhoneSearch) params.push(phoneDigits, phoneDigits);
        }
      }
      // Filter by UTC day or date range across indexed created_at column.
      if (req.query.today && req.query.today !== '0' && req.query.today !== 'false') {
        const [s, e] = utcDayBounds(utcTodayDate());
        wheres.push('created_at >= ? AND created_at < ?');
        params.push(s, e);
      } else {
        const startDate =
          typeof req.query.start_date === 'string' &&
          /^\d{4}-\d{2}-\d{2}$/.test(req.query.start_date)
            ? req.query.start_date
            : null;
        const endDate =
          typeof req.query.end_date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.end_date)
            ? req.query.end_date
            : null;
        if (startDate) {
          wheres.push('created_at >= ?');
          params.push(utcDayBounds(startDate)[0]);
        }
        if (endDate) {
          wheres.push('created_at < ?');
          params.push(utcDayBounds(endDate)[1]);
        }
      }
      if (req.query.table_id !== undefined) {
        if (typeof req.query.table_id !== 'string') {
          return res.status(400).json({ error: 'table_id must be a single string value' });
        }
        if (req.query.table_id) {
          wheres.push('orders.table_id = ?');
          params.push(req.query.table_id);
        }
      }
      // Cursor pagination: `before` / `after` are ORDER BY keys (created_at),
      // composed with `id` to break ties when many orders share a second.
      let beforeCursor: DisplayFeedCursor | null = null;
      if (typeof req.query.before_id === 'string' && /^\d+$/.test(req.query.before_id)) {
        const oid = parseInt(req.query.before_id, 10);
        if (Number.isSafeInteger(oid) && oid > 0) {
          const ref = db.prepare('SELECT created_at FROM orders WHERE id = ?').get(oid) as
            | { created_at: string }
            | undefined;
          if (ref) {
            beforeCursor = { created_at: ref.created_at, id: oid };
          }
        }
      }

      // Limit per-page items with default 50 and maximum 500.
      const requestedPerPage = req.query.per_page
        ? parseInt(req.query.per_page as string, 10)
        : NaN;
      const perPage =
        Number.isInteger(requestedPerPage) && requestedPerPage > 0
          ? Math.min(requestedPerPage, 500)
          : 50;

      if (boardStatuses !== null && boardOrderTypes !== null && wheres.length === 0) {
        const { pageRows, hasMore } = selectBoardEligibleOrderPage(db, {
          statuses: boardStatuses,
          orderTypes: boardOrderTypes,
          cursor: beforeCursor,
          limit: perPage,
        });
        if (pageRows.length === 0) {
          return res.json({ orders: [] });
        }
        const idPlaceholders = pageRows.map(() => '?').join(',');
        type OrderRow = { id: number } & Record<string, unknown>;
        const fetchedOrders = db
          .prepare(`SELECT orders.* FROM orders WHERE orders.id IN (${idPlaceholders})`)
          .all(...pageRows.map((row) => row.id)) as OrderRow[];
        const orderById = new Map(fetchedOrders.map((order) => [Number(order.id), order]));
        const pageOrders = pageRows
          .map((row) => orderById.get(row.id))
          .filter((order): order is OrderRow => order !== undefined);
        const nextCursor =
          hasMore && pageOrders.length > 0 ? pageOrders[pageOrders.length - 1].id : null;
        const ordersWithRelations = batchHydrateOrders(db, pageOrders);
        return res.json({
          orders: ordersWithRelations,
          ...(nextCursor !== null && { nextCursor }),
        });
      }

      if (boardStatuses !== null && boardOrderTypes !== null) {
        const boardPlaceholders = boardStatuses.map(() => '?').join(',');
        const boardOrderTypePlaceholders = boardOrderTypes.map(() => '?').join(',');
        const projectedCompletedIds = collectProjectedCompletedOrderIds(
          db,
          boardStatuses,
          beforeCursor,
          boardOrderTypes,
        );
        if (projectedCompletedIds.length > 0) {
          wheres.push(`orders.id IN (
            SELECT ao.id FROM orders AS ao
            WHERE ao.status IN (${boardPlaceholders})
              AND ao.release_status = 'released'
              AND +ao.type IN (${boardOrderTypePlaceholders})
            UNION ALL
            SELECT CAST(value AS INTEGER) FROM json_each(?)
          )`);
          params.push(...boardStatuses, ...boardOrderTypes, JSON.stringify(projectedCompletedIds));
        } else {
          wheres.push(`orders.id IN (
            SELECT ao.id FROM orders AS ao
            WHERE ao.status IN (${boardPlaceholders})
              AND ao.release_status = 'released'
              AND +ao.type IN (${boardOrderTypePlaceholders})
          )`);
          params.push(...boardStatuses, ...boardOrderTypes);
        }
      }
      if (beforeCursor) {
        wheres.push('(orders.created_at, orders.id) < (?, ?)');
        params.push(beforeCursor.created_at, beforeCursor.id);
      }

      const whereSql = wheres.length > 0 ? `WHERE ${wheres.join(' AND ')}` : '';
      const perPagePlusOne = perPage + 1;

      const orders = db
        .prepare(`
      SELECT orders.* FROM orders
      ${whereSql}
      ORDER BY orders.created_at DESC, orders.id DESC
      LIMIT ?
    `)
        .all(...params, perPagePlusOne) as any[];

      const hasMore = orders.length > perPage;
      const pageOrders = hasMore ? orders.slice(0, perPage) : orders;
      const nextCursor = hasMore ? pageOrders[pageOrders.length - 1].id : null;

      // Batch hydrate relations for page orders.
      const ordersWithRelations = batchHydrateOrders(db, pageOrders);

      res.json({
        orders: ordersWithRelations,
        ...(nextCursor !== null && { nextCursor }),
      });
    } catch (error: unknown) {
      res.locals.postHogError = error;
      console.error('[API] Internal error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },
);

/** Batches order relations and WhatsApp receipt status into IN queries. */
type WhatsAppReceiptStatus = 'sent' | 'partial' | 'pending' | 'failed' | null;

function summarizeWhatsAppReceiptStatuses(statuses: (string | null)[]): WhatsAppReceiptStatus {
  const positiveStatuses = statuses.filter(
    (status) => status === 'sent' || status === 'delivered' || status === 'read',
  );
  if (positiveStatuses.length === statuses.length && statuses.length > 0) return 'sent';
  if (positiveStatuses.length > 0) return 'partial';
  if (statuses.some((status) => status === 'queued' || status === 'typing')) return 'pending';
  if (statuses.some((status) => status === 'failed')) return 'failed';
  return null;
}

type TaxProductRow = Parameters<typeof calculateItemTax>[1];
type TaxCustomerRow = Parameters<typeof calculateItemTax>[3];
type ProductRow = TaxProductRow & {
  id: string;
  name: string;
  sku: string | null;
  price: string | number;
  requires_kitchen?: number | null;
};

function productRequiresKitchen(product: { requires_kitchen?: number | null }): boolean {
  return product.requires_kitchen !== 0;
}

interface OrderItemInput {
  product_id: string;
  quantity: number;
  unit_price?: number;
  discount_amount?: number;
  variant_id?: string | null;
  variant_selection?: unknown;
  modifier_selection?: unknown;
  special_instructions?: string | null;
  /** Owner-only manual selling price, applied instead of the menu price. */
  price_override?: { price?: unknown; reason?: unknown } | null;
  recipe_snapshot?: unknown;
  inventory_deducted_quantity?: number;
  inventory_target_product_id?: string | null;
  inventory_target_variant_id?: string | null;
  addons?:
    | {
        id?: string;
        name?: string;
        price?: number;
        quantity?: number;
        inventory_deducted_quantity?: number;
      }[]
    | null;
}

function assertProductAvailableForSale(product: SaleProductRow, actorUserId: string): void {
  assertMayAddToOrder(actorUserId, product);
  const label = product.name || product.id;
  if (product.deleted_at) {
    throw Object.assign(new Error(`Product "${label}" is no longer available in the catalog.`), {
      statusCode: 409,
      code: 'PRODUCT_UNAVAILABLE',
      diagnosticCode: 'PRODUCT_UNAVAILABLE',
    });
  }
  if (Number(product.is_active) !== 1) {
    throw Object.assign(new Error(`Product "${label}" is currently inactive.`), {
      statusCode: 409,
      code: 'PRODUCT_INACTIVE',
      diagnosticCode: 'PRODUCT_INACTIVE',
    });
  }
}

function insertOrderItems(
  db: ReturnType<typeof getDatabase>,
  orderId: string | number,
  items: OrderItemInput[],
  context: {
    tenantInfo: Parameters<typeof calculateItemTax>[0];
    customer: TaxCustomerRow;
    isOnlineOrder: boolean;
    actorUserId: string;
    /** Credit for the lines when it is not the actor; null credits nobody. */
    addedBy?: string | null;
    initialStatus?: string;
    preserveUnitPrice?: boolean;
    /** Whether the actor may apply `price_override` to new lines. */
    canOverridePrice?: boolean;
    /** Quantity reductions keep the stored variant/add-on selections verbatim. */
    preserveSelections?: boolean;
    /** Scheduled orders defer product/add-on/recipe stock depletion until release. */
    deferStockDeduction?: boolean;
    /** Quantity edits keep a ready-made line off the KDS even if the catalog flag changed. */
    keepReadyMade?: boolean;
  },
): (number | bigint)[] {
  const { tenantInfo, customer, isOnlineOrder, actorUserId } = context;
  const initialStatus = context.initialStatus ?? 'pending';
  const insertItem = db.prepare(`
  INSERT INTO order_items (order_id, product_id, variant_id, product_name, product_sku, unit_price, quantity, inventory_deducted_quantity, inventory_product_id, inventory_variant_id,
    subtotal, tax_amount, tax_breakdown, tax_snapshot, tax_type, discount_amount, total, variant_selection,
    modifier_selection, special_instructions, recipe_snapshot, ingredient_cost, ingredient_cost_known, status, created_at, updated_at, requires_kitchen, added_by)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
`);

  const insertedItemIds: (number | bigint)[] = [];
  for (const item of items) {
    const product = db.prepare('SELECT * FROM products WHERE id = ?').get(item.product_id) as
      | ProductRow
      | undefined;
    if (!product) {
      throw Object.assign(new Error(`Product ${item.product_id} not found`), {
        statusCode: 404,
      });
    }
    if (!context.preserveSelections) {
      assertProductAvailableForSale(product, actorUserId);
    }
    const quantity = item.quantity;
    // Item discounts are applied via dedicated discount routes, not creation;
    // quantity edits on existing items preserve their scaled discount.
    const itemDiscount =
      context.preserveUnitPrice &&
      typeof item.discount_amount === 'number' &&
      Number.isFinite(item.discount_amount) &&
      item.discount_amount > 0
        ? item.discount_amount
        : 0;

    // Validate quantity and price
    validateProductQuantity(product, quantity);
    const variant = resolveOrderItemVariant(db, product, item, isOnlineOrder, {
      // A quantity reduction keeps the stored selection even if the merchant
      // has since disabled the variant or added variants the line never had;
      // the line was valid when it was sold. Increases and replacements
      // re-validate against the current catalog.
      allowInactive: !!context.preserveSelections,
      allowUnselected: !!context.preserveSelections,
    });
    let unitPrice = context.preserveUnitPrice
      ? Number(item.unit_price)
      : variant
        ? variantUnitPrice(variant, isOnlineOrder)
        : parseFloat(String(product.price));
    const menuUnitPrice = unitPrice;
    let priceOverride: PriceOverrideInput | null = null;
    if (item.price_override !== undefined && item.price_override !== null) {
      if (!context.canOverridePrice) {
        throw Object.assign(new Error('You do not have permission to override item prices'), {
          statusCode: 403,
        });
      }
      priceOverride = parsePriceOverrideInput(
        item.price_override,
        getCurrencyFractionDigits(getTenantCurrency()),
      );
      unitPrice = priceOverride.price;
    }
    const deduction = context.deferStockDeduction
      ? null
      : context.preserveSelections && typeof item.inventory_deducted_quantity === 'number'
        ? item.inventory_deducted_quantity > 0
          ? {
              productId: item.inventory_target_product_id ?? product.id,
              variantId:
                item.inventory_target_variant_id !== undefined
                  ? item.inventory_target_variant_id
                  : (variant?.id ?? null),
              deductedQuantity: item.inventory_deducted_quantity,
            }
          : null
        : resolveInventoryDeduction(product, quantity, variant);
    if (unitPrice < 0 || !Number.isFinite(unitPrice)) {
      throw Object.assign(
        new Error(`Invalid price for ${product.name}: must be a non-negative number`),
        { statusCode: 400 },
      );
    }

    let itemSubtotal = unitPrice * quantity;
    if (item.addons && Array.isArray(item.addons)) {
      for (const addon of item.addons) {
        if (!addon) continue;
        if (addon.quantity !== undefined) {
          if (
            typeof addon.quantity !== 'number' ||
            !Number.isInteger(addon.quantity) ||
            addon.quantity <= 0
          ) {
            throw Object.assign(
              new Error(
                `Invalid add-on quantity for ${addon.name || 'addon'}: must be a positive integer`,
              ),
              { statusCode: 400 },
            );
          }
        }
        const addonQty = addon.quantity || 1;
        itemSubtotal += (addon.price || 0) * addonQty * quantity;
      }
    }
    itemSubtotal = Math.max(0, itemSubtotal - itemDiscount);

    const taxResult = calculateItemTax(tenantInfo, product, itemSubtotal, customer);
    const itemTotal =
      itemSubtotal + (taxResult.tax_type === 'inclusive' ? 0 : taxResult.tax_amount);
    const itemTaxSnapshotJson = taxResult.tax_snapshot
      ? JSON.stringify(taxResult.tax_snapshot)
      : null;

    const itemCreatedAt = now();
    const recipeSnapshot = context.deferStockDeduction
      ? null
      : context.preserveSelections && item.recipe_snapshot !== undefined
        ? (item.recipe_snapshot as ReturnType<typeof buildRecipeSnapshot>)
        : buildRecipeSnapshot(db, product.id, quantity, variant?.recipe_multiplier ?? 1);
    const { ingredientCost, ingredientCostKnown } =
      extractOrderItemCostFromSnapshot(recipeSnapshot);
    const requiresKitchen = !context.keepReadyMade && productRequiresKitchen(product);
    const insertItemResult = insertItem.run(
      orderId,
      product.id,
      variant ? variant.id : null,
      product.name,
      product.sku,
      unitPrice,
      quantity,
      deduction ? deduction.deductedQuantity : 0,
      deduction ? deduction.productId : null,
      deduction?.variantId ?? null,
      itemSubtotal,
      taxResult.tax_amount,
      JSON.stringify(taxResult.tax_breakdown),
      itemTaxSnapshotJson,
      taxResult.tax_type,
      itemDiscount,
      itemTotal,
      context.preserveSelections && item.variant_selection !== undefined
        ? JSON.stringify(item.variant_selection ?? null)
        : variant
          ? variantSelectionSnapshot(variant)
          : JSON.stringify(item.variant_selection || null),
      JSON.stringify(item.modifier_selection || null),
      item.special_instructions || null,
      recipeSnapshot ? JSON.stringify(recipeSnapshot) : null,
      ingredientCost,
      ingredientCostKnown,
      requiresKitchen ? initialStatus : 'served',
      itemCreatedAt,
      itemCreatedAt,
      requiresKitchen ? 1 : 0,
      context.addedBy !== undefined ? context.addedBy : actorUserId,
    );
    insertOrderItemAddons(db, insertItemResult.lastInsertRowid, item.addons, itemCreatedAt);
    insertedItemIds.push(insertItemResult.lastInsertRowid);
    if (priceOverride) {
      markItemPriceOverridden(db, insertItemResult.lastInsertRowid, {
        originalUnitPrice: menuUnitPrice,
        reason: priceOverride.reason,
        actorUserId,
        at: itemCreatedAt,
      });
      recordOrderAudit(db, {
        orderId,
        orderItemId: Number(insertItemResult.lastInsertRowid),
        actorUserId,
        action: 'item_price_overridden',
        details: {
          original_unit_price: menuUnitPrice,
          new_unit_price: priceOverride.price,
          reason: priceOverride.reason,
        },
      });
    }

    if (!context.deferStockDeduction) {
      if (deduction) {
        adjustProductStock(db, {
          productId: deduction.productId,
          variantId: deduction.variantId ?? null,
          quantityDelta: -deduction.deductedQuantity,
          movementType: 'sale',
          referenceType: 'order_item',
          referenceId: String(insertItemResult.lastInsertRowid),
          actorUserId: actorUserId,
          createdAt: itemCreatedAt,
        });
      }
      moveOrderItemAddonStock(db, (item.addons ?? []) as AddonStockLine[], {
        direction: 'deplete',
        actorUserId: actorUserId,
        referenceId: String(insertItemResult.lastInsertRowid),
        createdAt: itemCreatedAt,
      });

      if (recipeSnapshot) {
        applyRecipeSnapshot(db, recipeSnapshot, {
          direction: 'deplete',
          actorUserId: actorUserId,
          referenceId: String(insertItemResult.lastInsertRowid),
          createdAt: itemCreatedAt,
        });
      }
    }
  }
  return insertedItemIds;
}

interface EditableOrderRow extends EngineChargeOrderRow {
  id: number;
  coupon_code: string | null;
  status: string;
  customer_id: string | null;
  online_platform: string | null;
  subtotal: number;
  discount_amount: number | null;
  discount_type: string | null;
  discount_value: number | null;
  delivery_charge: number | null;
  scheduled_for?: string | null;
  release_status?: string | null;
  released_at?: string | null;
  release_blocked_reason?: string | null;
}

interface OrderItemRow {
  id: number;
  status: string;
  requires_kitchen: number | null;
  product_id: string;
  variant_id: string | null;
  quantity: number;
  unit_price: number;
  discount_amount?: number | null;
  special_instructions: string | null;
  inventory_deducted_quantity: number;
  inventory_product_id: string | null;
  inventory_variant_id: string | null;
  recipe_snapshot: string | null;
  updated_at: string;
  added_by: string | null;
}

function cancelOrderItemAndRestoreStock(
  db: ReturnType<typeof getDatabase>,
  currentItem: OrderItemRow,
  actorId: string,
  reason: string | undefined,
  options?: { skipStockRestore?: boolean },
): void {
  // Cancel the item and restore the inventory quantity recorded when it was added.
  db.prepare("UPDATE order_items SET status = 'cancelled', updated_at = ? WHERE id = ?").run(
    now(),
    currentItem.id,
  );
  if (options?.skipStockRestore) {
    return;
  }

  const inventoryTarget =
    currentItem.inventory_deducted_quantity > 0 ? orderItemInventoryTarget(db, currentItem) : null;
  if (inventoryTarget) {
    adjustProductStock(db, {
      productId: inventoryTarget.productId,
      variantId: inventoryTarget.variantId,
      quantityDelta: currentItem.inventory_deducted_quantity,
      movementType: 'cancel_restore',
      referenceType: 'order_item',
      referenceId: `${currentItem.id}:${currentItem.updated_at}`,
      reason: reason || 'Item cancelled',
      actorUserId: actorId,
    });
  }
  moveOrderItemAddonStock(db, orderItemAddonStockLines(db, currentItem.id), {
    direction: 'restore',
    actorUserId: actorId,
    referenceId: `${currentItem.id}:${currentItem.updated_at}`,
    reason: reason || 'Item cancelled',
  });
  const recipeSnapshot = parseRecipeSnapshot(currentItem.recipe_snapshot);
  if (recipeSnapshot) {
    applyRecipeSnapshot(db, recipeSnapshot, {
      direction: 'restore',
      actorUserId: actorId,
      referenceId: `${currentItem.id}:${currentItem.updated_at}`,
    });
  }
}

function batchHydrateOrders(db: ReturnType<typeof getDatabase>, orders: any[]) {
  if (orders.length === 0) return [];
  // Normalize JSON text columns on orders and items.
  const parsedOrders = orders.map(parseRowJson);
  const ids = parsedOrders.map((o) => o.id);
  const tableIds = Array.from(new Set(parsedOrders.map((o: any) => o.table_id).filter(Boolean)));
  const customerIds = Array.from(
    new Set(parsedOrders.map((o: any) => o.customer_id).filter(Boolean)),
  );

  const orderIdsCsv = `(${ids.map(() => '?').join(',')})`;
  const itemsRows = db
    .prepare(`SELECT * FROM order_items WHERE order_id IN ${orderIdsCsv} ORDER BY order_id, id`)
    .all(...ids)
    .map(parseItemJson);
  // Attach resolved addons and audit metadata, then regroup by order_id.
  const itemsWithAddons = attachEffectiveAddons(db, itemsRows as any[]);
  const itemsByOrder = new Map<number, any[]>();
  for (const it of itemsWithAddons) {
    const list = itemsByOrder.get(it.order_id) || [];
    list.push(it);
    itemsByOrder.set(it.order_id, list);
  }

  const tablesById = new Map<string, any>();
  if (tableIds.length > 0) {
    const ph = tableIds.map(() => '?').join(',');
    const rows = db.prepare(`SELECT * FROM tables WHERE id IN (${ph})`).all(...tableIds) as any[];
    for (const t of rows) tablesById.set(t.id, t);
  }
  const customersById = new Map<string, any>();
  if (customerIds.length > 0) {
    const ph = customerIds.map(() => '?').join(',');
    const rows = db.prepare(`SELECT * FROM customers WHERE id IN (${ph})`).all(...customerIds);
    for (const c of rows as any[]) customersById.set(c.id, parseRowJson(c));
  }
  const billsByOrderId = new Map<number, any[]>();
  const billsById = new Map<number, any>();
  const billRows = db
    .prepare(`SELECT * FROM bills WHERE order_id IN ${orderIdsCsv}`)
    .all(...ids) as any[];
  for (const b of billRows) {
    const parsed = parseRowJson(b);
    parsed.payment_method_correction = paymentMethodCorrectionEligibility(db, parsed);
    const siblings = billsByOrderId.get(parsed.order_id) || [];
    siblings.push(parsed);
    billsByOrderId.set(parsed.order_id, siblings);
    billsById.set(parsed.id, parsed);
  }
  const loyaltyByBillId = new Map<number, { earned: number; redeemed: number }>();
  if (billsById.size > 0) {
    const billIds = Array.from(billsById.keys());
    const ph = billIds.map(() => '?').join(',');
    const rows = db
      .prepare(
        `SELECT bill_id, type, COALESCE(SUM(amount),0) as total FROM loyalty_ledger WHERE bill_id IN (${ph}) AND type IN ('credit', 'debit') GROUP BY bill_id, type`,
      )
      .all(...billIds) as { bill_id: number; type: 'credit' | 'debit'; total: number }[];
    for (const r of rows) {
      const current = loyaltyByBillId.get(r.bill_id) || { earned: 0, redeemed: 0 };
      if (r.type === 'credit') current.earned = Number(r.total) || 0;
      if (r.type === 'debit') current.redeemed = Number(r.total) || 0;
      loyaltyByBillId.set(r.bill_id, current);
    }
  }
  const whatsappReceiptStatusByBillId = new Map<number, string>();
  const paidBillIdsByOrderId = new Map<number, number[]>();
  const receiptBillIds = Array.from(billsByOrderId.entries()).flatMap(([orderId, bills]) => {
    const paidBillIds = bills
      .filter((bill) => bill.payment_status === 'paid')
      .map((bill) => bill.id);
    paidBillIdsByOrderId.set(orderId, paidBillIds);
    return paidBillIds;
  });
  if (receiptBillIds.length > 0) {
    const ph = receiptBillIds.map(() => '?').join(',');
    const rows = db
      .prepare(`
      SELECT bill_id, status
      FROM whatsapp_messages
      WHERE direction = 'outbound'
        AND kind = 'bill_receipt'
        AND bill_id IN (${ph})
      ORDER BY id DESC
    `)
      .all(...receiptBillIds) as { bill_id: number; status: string }[];
    for (const row of rows) {
      if (!whatsappReceiptStatusByBillId.has(row.bill_id)) {
        whatsappReceiptStatusByBillId.set(row.bill_id, row.status);
      }
    }
  }
  const whatsappReceiptStatusByOrderId = new Map<number, WhatsAppReceiptStatus>();
  for (const [orderId, billIds] of paidBillIdsByOrderId) {
    whatsappReceiptStatusByOrderId.set(
      orderId,
      summarizeWhatsAppReceiptStatuses(
        billIds.map((billId) => whatsappReceiptStatusByBillId.get(billId) ?? null),
      ),
    );
  }
  const loyaltyEnabled = ['true', '1'].includes(getSettingValue('loyalty_enabled') || '');
  const loyaltyByCustomerId = new Map<string, { credits: number; debits: number }>();
  const billCustomerIds = Array.from(
    new Set(
      Array.from(billsById.values())
        .map((bill) => bill.customer_id)
        .filter(Boolean),
    ),
  );
  if (loyaltyEnabled && billCustomerIds.length > 0) {
    const ph = billCustomerIds.map(() => '?').join(',');
    const rows = db
      .prepare(`
      SELECT customer_id, type, COALESCE(SUM(amount), 0) as total
      FROM loyalty_ledger
      WHERE customer_id IN (${ph})
        AND type IN ('credit', 'debit')
      GROUP BY customer_id, type
    `)
      .all(...billCustomerIds) as {
      customer_id: string | number;
      type: 'credit' | 'debit';
      total: number;
    }[];
    for (const r of rows) {
      const key = String(r.customer_id);
      const current = loyaltyByCustomerId.get(key) || { credits: 0, debits: 0 };
      if (r.type === 'credit') current.credits = Number(r.total) || 0;
      if (r.type === 'debit') current.debits = Number(r.total) || 0;
      loyaltyByCustomerId.set(key, current);
    }
  }

  return parsedOrders.map((order) => {
    const itemList = itemsByOrder.get(order.id) || [];
    const tableRow = order.table_id ? tablesById.get(order.table_id) : null;
    const table = tableRow ? { ...tableRow, name: tableRow.number } : deletedTable(order);
    const customer = order.customer_id ? customersById.get(order.customer_id) : null;
    const bills = billsByOrderId.get(order.id) || [];
    for (const billRow of bills) {
      if (billRow.customer_id) {
        const billLoyalty = loyaltyByBillId.get(billRow.id) || { earned: 0, redeemed: 0 };
        const customerLoyalty = loyaltyByCustomerId.get(String(billRow.customer_id));
        billRow.points_earned = billLoyalty.earned;
        billRow.points_redeemed = billLoyalty.redeemed;
        billRow.points_balance =
          loyaltyEnabled && customerLoyalty
            ? Math.max(0, customerLoyalty.credits - customerLoyalty.debits)
            : null;
      }
    }
    const bill = bills.find((row) => row.payment_status !== 'paid') || bills[0] || null;
    return {
      ...order,
      items: itemList,
      table,
      customer,
      bill,
      bills,
      whatsapp_receipt_status: whatsappReceiptStatusByOrderId.get(order.id) ?? null,
    };
  });
}

router.get(
  '/scheduled',
  scheduledOrderReadRateLimit,
  requirePermission('orders.read'),
  (req: Request, res: Response) => {
    try {
      const db = getDatabase();

      let limit = 200;
      const rawLimit = req.query.limit;
      if (typeof rawLimit === 'string') {
        const parsedLimit = parseInt(rawLimit, 10);
        if (Number.isFinite(parsedLimit) && parsedLimit > 0) {
          limit = Math.min(parsedLimit, 200);
        }
      }

      let cursor: ReturnType<typeof decodeScheduledOrdersCursor> = null;
      if (typeof req.query.cursor === 'string' && req.query.cursor.trim()) {
        cursor = decodeScheduledOrdersCursor(req.query.cursor.trim());
        if (!cursor) {
          return res.status(400).json({ error: 'Invalid cursor', code: 'INVALID_CURSOR' });
        }
      }

      const countRow = db
        .prepare(
          `SELECT
             COUNT(CASE WHEN release_status = 'scheduled' THEN 1 END) AS scheduled_count,
             COUNT(CASE WHEN release_status = 'blocked' THEN 1 END) AS blocked_count
           FROM orders
           WHERE release_status IN ('scheduled', 'blocked')
             AND scheduled_for IS NOT NULL
             AND status NOT IN ('cancelled', 'completed')`,
        )
        .get() as { scheduled_count: number; blocked_count: number } | undefined;

      const scheduled_count = countRow?.scheduled_count ?? 0;
      const blocked_count = countRow?.blocked_count ?? 0;

      let sql = `SELECT * FROM orders
                 WHERE release_status IN ('scheduled', 'blocked')
                   AND scheduled_for IS NOT NULL
                   AND status NOT IN ('cancelled', 'completed')`;
      const params: unknown[] = [];

      if (cursor) {
        sql += ` AND (
          (CASE WHEN release_status = 'blocked' THEN 0 ELSE 1 END > ?)
          OR (
            (CASE WHEN release_status = 'blocked' THEN 0 ELSE 1 END = ?)
            AND (
              (COALESCE(scheduled_for, '') > ?)
              OR (COALESCE(scheduled_for, '') = ? AND id > ?)
            )
          )
        )`;
        params.push(
          cursor.rank,
          cursor.rank,
          cursor.scheduled_for,
          cursor.scheduled_for,
          cursor.id,
        );
      }

      sql += ` ORDER BY CASE WHEN release_status = 'blocked' THEN 0 ELSE 1 END ASC,
                        scheduled_for ASC,
                        id ASC
               LIMIT ?`;
      params.push(limit + 1);

      const rows = (db.prepare(sql).all(...params) as Record<string, unknown>[]).map(parseRowJson);
      const hasMore = rows.length > limit;
      const pageRows = hasMore ? rows.slice(0, limit) : rows;
      const next_cursor =
        hasMore && pageRows.length > 0
          ? encodeScheduledOrdersCursor({
              rank: pageRows[pageRows.length - 1].release_status === 'blocked' ? 0 : 1,
              scheduled_for: String(pageRows[pageRows.length - 1].scheduled_for || ''),
              id: Number(pageRows[pageRows.length - 1].id),
            })
          : null;

      const orders = batchHydrateOrders(db, pageRows);
      res.json({
        orders,
        next_cursor,
        scheduled_count,
        blocked_count,
      });
    } catch (error: unknown) {
      res.locals.postHogError = error;
      console.error('[API] Internal error:', error);
      res.status(500).json({ error: 'Failed to load scheduled orders' });
    }
  },
);

router.get(
  '/awaiting-payment',
  orderReadRateLimit,
  requirePermission('orders.read'),
  (req: Request, res: Response) => {
    try {
      const db = getDatabase();

      let limit = 50;
      const rawLimit = req.query.limit;
      if (typeof rawLimit === 'string') {
        const parsedLimit = parseInt(rawLimit, 10);
        if (Number.isFinite(parsedLimit) && parsedLimit > 0) {
          limit = Math.min(parsedLimit, 200);
        }
      }

      const search = typeof req.query.search === 'string' ? req.query.search.trim() : '';

      let cursor: { rank: number; created_at: string; id: number } | null = null;
      if (typeof req.query.cursor === 'string' && req.query.cursor.trim()) {
        try {
          const decoded = JSON.parse(
            Buffer.from(req.query.cursor.trim(), 'base64').toString('utf8'),
          );
          if (
            typeof decoded.rank === 'number' &&
            typeof decoded.created_at === 'string' &&
            typeof decoded.id === 'number'
          ) {
            cursor = decoded;
          }
        } catch {
          return res.status(400).json({ error: 'Invalid cursor', code: 'INVALID_CURSOR' });
        }
      }

      const countRow = db
        .prepare(
          `SELECT
             COUNT(CASE WHEN o.checkout_stage = 'awaiting_payment' THEN 1 END) AS awaiting_count,
             COUNT(CASE WHEN o.release_status = 'blocked' AND o.dispatch_policy = 'on_payment' THEN 1 END) AS blocked_count
           FROM orders o
           WHERE (o.checkout_stage = 'awaiting_payment' OR (o.release_status = 'blocked' AND o.dispatch_policy = 'on_payment'))
             AND o.status NOT IN ('cancelled', 'completed')`,
        )
        .get() as { awaiting_count: number; blocked_count: number } | undefined;

      const awaiting_count = countRow?.awaiting_count ?? 0;
      const blocked_count = countRow?.blocked_count ?? 0;
      const total_count = awaiting_count + blocked_count;

      let sql = `
        SELECT
          o.id,
          o.order_number,
          o.type,
          o.table_id,
          t.number AS table_name,
          o.customer_id,
          c.name AS customer_name,
          c.phone AS customer_phone,
          o.scheduled_for,
          o.total,
          o.total AS total_amount,
          o.round_off,
          o.checkout_stage,
          o.dispatch_policy,
          o.release_status,
          o.release_blocked_reason,
          o.created_at,
          o.updated_at,
          b.id AS bill_id,
          b.bill_number,
          COALESCE(b.paid_amount, 0) AS paid_amount,
          COALESCE(b.balance, o.total) AS balance,
          COALESCE(b.payment_status, 'unpaid') AS bill_payment_status
        FROM orders o
        LEFT JOIN tables t ON t.id = o.table_id
        LEFT JOIN customers c ON c.id = o.customer_id
        LEFT JOIN bills b ON b.id = COALESCE(
          (SELECT id FROM bills WHERE order_id = o.id AND payment_status NOT IN ('paid', 'refunded') ORDER BY id ASC LIMIT 1),
          (SELECT id FROM bills WHERE order_id = o.id ORDER BY id ASC LIMIT 1)
        )
        WHERE (o.checkout_stage = 'awaiting_payment' OR (o.release_status = 'blocked' AND o.dispatch_policy = 'on_payment'))
          AND o.status NOT IN ('cancelled', 'completed')
      `;
      const params: unknown[] = [];

      if (search) {
        const searchPattern = `%${search.replace(/[\\%_]/g, '\\$&')}%`;
        sql += ` AND (o.order_number LIKE ? ESCAPE '\\' OR t.number LIKE ? ESCAPE '\\' OR c.name LIKE ? ESCAPE '\\' OR c.phone LIKE ? ESCAPE '\\' OR o.order_label LIKE ? ESCAPE '\\')`;
        params.push(searchPattern, searchPattern, searchPattern, searchPattern, searchPattern);
      }

      if (cursor) {
        sql += ` AND (
          (CASE WHEN o.release_status = 'blocked' THEN 0 ELSE 1 END > ?)
          OR (
            (CASE WHEN o.release_status = 'blocked' THEN 0 ELSE 1 END = ?)
            AND (
              (o.created_at > ?)
              OR (o.created_at = ? AND o.id > ?)
            )
          )
        )`;
        params.push(cursor.rank, cursor.rank, cursor.created_at, cursor.created_at, cursor.id);
      }

      sql += ` ORDER BY CASE WHEN o.release_status = 'blocked' THEN 0 ELSE 1 END ASC,
                        o.created_at ASC,
                        o.id ASC
               LIMIT ?`;
      params.push(limit + 1);

      const rows = (db.prepare(sql).all(...params) as Record<string, unknown>[]).map(parseRowJson);
      const hasMore = rows.length > limit;
      const pageRows = hasMore ? rows.slice(0, limit) : rows;
      const next_cursor =
        hasMore && pageRows.length > 0
          ? Buffer.from(
              JSON.stringify({
                rank: pageRows[pageRows.length - 1].release_status === 'blocked' ? 0 : 1,
                created_at: String(pageRows[pageRows.length - 1].created_at || ''),
                id: Number(pageRows[pageRows.length - 1].id),
              }),
              'utf8',
            ).toString('base64')
          : null;
      const tickets = pageRows.map((order) => {
        const paymentTotals = evaluateOrderStatusPaymentBlock(
          db,
          order.id,
          order.total,
          order.round_off,
        );
        return {
          ...order,
          ticket_balance: paymentTotals.totalOutstandingMinor / paymentTotals.minorFactor,
          ticket_paid_amount: paymentTotals.totalCollectedMinor / paymentTotals.minorFactor,
        };
      });

      res.json({
        orders: tickets,
        tickets,
        next_cursor,
        has_more: hasMore,
        awaiting_count,
        blocked_count,
        total_count,
        counts: {
          awaiting_count,
          blocked_count,
          total_count,
        },
      });
    } catch (error: unknown) {
      res.locals.postHogError = error;
      console.error('[API] Awaiting payment queue error:', error);
      res.status(500).json({ error: 'Failed to load awaiting payment queue' });
    }
  },
);

router.get(
  '/by-ticket/:ticket',
  orderReadRateLimit,
  requirePermission('orders.read'),
  (req: Request, res: Response) => {
    try {
      const db = getDatabase();
      const rawTicket = String(req.params.ticket || '').trim();
      const cleanTicket = rawTicket.replace(/^FLOCAFE-TICKET:/i, '').trim();

      if (!cleanTicket) {
        return res.status(400).json({ error: 'Ticket number is required' });
      }

      const byParam = String(req.query.by || '').trim();
      const loadById = byParam === 'id' && /^\d+$/.test(cleanTicket);

      const orderRow = db
        .prepare(
          `SELECT * FROM orders
           WHERE ${loadById ? 'id = ?' : 'order_number = ?'}
             AND status NOT IN ('cancelled', 'completed')
             AND checkout_stage = 'awaiting_payment'`,
        )
        .get(loadById ? Number(cleanTicket) : cleanTicket) as any;

      if (!orderRow) {
        return res.status(404).json({ error: 'Ticket not found or already paid' });
      }

      const [hydrated] = batchHydrateOrders(db, [parseRowJson(orderRow)]);
      const bills = (
        db
          .prepare('SELECT * FROM bills WHERE order_id = ? ORDER BY id ASC')
          .all(orderRow.id) as any[]
      ).map(parseRowJson);

      const payableBill = bills.find(
        (b: any) => b.payment_status !== 'paid' && Number(b.balance || 0) > 0,
      );
      const primaryBill = payableBill || bills[0] || null;

      const allBillsSettled =
        bills.length > 0 &&
        bills.every((b: any) => b.payment_status === 'paid' && Number(b.balance || 0) <= 0);
      if (allBillsSettled) {
        return res.status(404).json({ error: 'Ticket not found or already paid' });
      }

      res.json({
        order: hydrated,
        bill: primaryBill,
        bills,
      });
    } catch (error: unknown) {
      res.locals.postHogError = error;
      console.error('[API] Ticket lookup error:', error);
      res.status(500).json({ error: 'Failed to lookup ticket' });
    }
  },
);

router.get(
  '/:id',
  orderReadRateLimit,
  requirePermission('orders.read'),
  (req: Request, res: Response) => {
    try {
      const db = getDatabase();
      const order = parseRowJson(
        db.prepare('SELECT * FROM orders WHERE id = ?').get(req.params.id),
      );
      if (!order) {
        return res.status(404).json({ error: 'Order not found' });
      }

      // Hydrate relations using batchHydrateOrders.
      const [hydrated] = batchHydrateOrders(db, [order]);
      res.json({ order: hydrated });
    } catch (error: unknown) {
      res.locals.postHogError = error;
      console.error('[API] Internal error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },
);

router.post(
  '/',
  orderWriteRateLimit,
  requirePermission('orders.create'),
  asyncHandler(async (req: Request, res: Response) => {
    let operationCommitted = false;
    try {
      const body = req.body || {};
      const {
        table_id,
        customer_id,
        type,
        guest_count,
        special_instructions,
        packaging_charge,
        delivery_charge,
        service_charge,
        items,
        online_platform,
        external_order_id,
        delivery_address,
        expected_payment_method,
        expected_payment_method_id,
        delivery_note,
        waived_charge_ids,
        opted_in_charge_ids,
        dispatch_policy,
        checkout_stage,
      } = body;
      // Carries optional service charge without automatic calculation policy.
      const idempotencyKey = orderIdempotencyKey(req);
      const idempotencyUserId = String((req as any).user.userId);
      const requestHash = idempotencyKey
        ? createHash('sha256').update(JSON.stringify(body)).digest('hex')
        : null;
      // Always use authenticated user ID to ensure correct server visibility and attribution.
      const authenticatedUserId = (req as any).user.userId;

      if (!Array.isArray(items) || items.length === 0) {
        return res.status(400).json(orderRefusal(req, 'At least one item is required', 'no_items'));
      }
      if (items.length > MAX_ORDER_ITEMS) {
        return res
          .status(400)
          .json(
            orderRefusal(
              req,
              `A maximum of ${MAX_ORDER_ITEMS} items is allowed per request`,
              'too_many_items',
            ),
          );
      }
      if (!dt.isOrderType(type)) {
        return res
          .status(400)
          .json(
            orderRefusal(
              req,
              'Valid type is required (dine_in, takeaway, delivery, online, drive_through)',
              'invalid_type',
            ),
          );
      }

      if (
        dispatch_policy !== undefined &&
        dispatch_policy !== null &&
        !['immediate', 'on_payment'].includes(dispatch_policy)
      ) {
        return res
          .status(400)
          .json(
            orderRefusal(
              req,
              'Valid dispatch_policy is required (immediate, on_payment)',
              'invalid_dispatch_policy',
            ),
          );
      }
      const isOnPayment = dispatch_policy === 'on_payment';
      if (isOnPayment && type === 'delivery') {
        return res
          .status(400)
          .json(
            orderRefusal(
              req,
              'Multi-counter payment flow is not supported for delivery orders',
              'dispatch_policy_unsupported',
            ),
          );
      }
      if (isOnPayment && !dt.ON_PAYMENT_ORDER_TYPES.includes(type)) {
        return res
          .status(400)
          .json(
            orderRefusal(
              req,
              'Multi-counter payment flow is only supported for takeaway, dine-in and drive-through orders',
              'dispatch_policy_unsupported',
            ),
          );
      }
      const derivedCheckoutStage = isOnPayment ? 'awaiting_payment' : 'paid';
      if (checkout_stage !== undefined && checkout_stage !== null) {
        if (
          !['building', 'awaiting_payment', 'paid'].includes(checkout_stage) ||
          checkout_stage !== derivedCheckoutStage
        ) {
          return res
            .status(400)
            .json(
              orderRefusal(
                req,
                `Invalid checkout_stage: expected '${derivedCheckoutStage}' for dispatch_policy '${isOnPayment ? 'on_payment' : 'immediate'}'`,
                'invalid_checkout_stage',
              ),
            );
        }
      }
      if (
        guest_count !== undefined &&
        guest_count !== null &&
        (!Number.isSafeInteger(guest_count) || guest_count < 1 || guest_count > 99)
      ) {
        return res
          .status(400)
          .json(
            orderRefusal(
              req,
              'guest_count must be a whole number between 1 and 99',
              'invalid_guest_count',
            ),
          );
      }

      let pkgCharge: number;
      let delCharge: number;
      let serviceCharge: number;
      try {
        pkgCharge = normalizeChargeAmount(packaging_charge, 'packaging');
        delCharge = normalizeChargeAmount(delivery_charge, 'delivery');
        serviceCharge = normalizeChargeAmount(service_charge, 'service_charge');
      } catch (error: unknown) {
        res.locals.postHogError = error;
        const statusCode =
          typeof error === 'object' &&
          error !== null &&
          'statusCode' in error &&
          typeof error.statusCode === 'number'
            ? error.statusCode
            : 400;
        const message = error instanceof Error ? error.message : 'Invalid charge amount';
        return res.status(statusCode).json(orderRefusal(req, message, 'invalid_charge_amount'));
      }

      // Cashier charge decisions taken in the cart travel with the order, so the
      // engine applies them instead of resetting to the merchant defaults.
      if (
        [waived_charge_ids, opted_in_charge_ids].some(
          (list) =>
            list !== undefined &&
            list !== null &&
            (!Array.isArray(list) || list.some((entry) => typeof entry !== 'string')),
        )
      ) {
        return res
          .status(400)
          .json(
            orderRefusal(
              req,
              'waived_charge_ids and opted_in_charge_ids must be arrays of charge ids',
              'invalid_charge_selection',
            ),
          );
      }
      const waivedChargeIds = (waived_charge_ids || []) as string[];
      const optedInChargeIds = (opted_in_charge_ids || []) as string[];

      if (
        online_platform !== undefined &&
        online_platform !== null &&
        typeof online_platform !== 'string'
      ) {
        return res
          .status(400)
          .json(orderRefusal(req, 'online_platform must be a string', 'invalid_online_platform'));
      }
      if (
        external_order_id !== undefined &&
        external_order_id !== null &&
        typeof external_order_id !== 'string'
      ) {
        return res
          .status(400)
          .json(
            orderRefusal(req, 'external_order_id must be a string', 'invalid_external_order_id'),
          );
      }
      if (
        delivery_address !== undefined &&
        delivery_address !== null &&
        typeof delivery_address !== 'string'
      ) {
        return res
          .status(400)
          .json(orderRefusal(req, 'delivery_address must be a string', 'invalid_delivery_address'));
      }
      const deliveryAddress =
        typeof delivery_address === 'string' ? delivery_address.trim() || null : null;
      if (
        delivery_note !== undefined &&
        delivery_note !== null &&
        typeof delivery_note !== 'string'
      ) {
        return res
          .status(400)
          .json(orderRefusal(req, 'delivery_note must be a string', 'invalid_delivery_note'));
      }
      let orderLabel: string | null;
      try {
        // Drive-through keeps its own plate field.
        orderLabel = normalizeOrderLabel(type === 'drive_through' ? null : req.body.order_label);
      } catch (err: unknown) {
        return res
          .status(400)
          .json(orderRefusal(req, (err as Error).message, 'invalid_order_label'));
      }
      // Courier-only details: other order types never store them.
      const isDelivery = type === 'delivery';
      const deliveryNote =
        isDelivery && typeof delivery_note === 'string' ? delivery_note.trim() || null : null;
      const onlinePlatform =
        typeof online_platform === 'string' ? online_platform.trim().slice(0, 100) : null;
      const externalOrderId =
        typeof external_order_id === 'string' ? external_order_id.trim().slice(0, 100) : null;
      const isOnlineOrder = Boolean(onlinePlatform);

      const db = getDatabase();

      if (idempotencyKey && requestHash) {
        const replayed = getStoredOrderReplay(
          db,
          idempotencyUserId,
          idempotencyKey,
          requestHash,
        ) as { order: any; qr_payload?: string | null; qr_data_url?: string | null } | null;
        if (replayed) {
          const replayedOrder = replayed.order;
          const qrPayload =
            replayed.qr_payload ??
            (replayedOrder?.dispatch_policy === 'on_payment'
              ? `FLOCAFE-TICKET:${replayedOrder.order_number}`
              : null);
          let qrDataUrl = replayed.qr_data_url ?? null;
          if (qrPayload && !qrDataUrl) {
            qrDataUrl = await QRCode.toDataURL(qrPayload, {
              errorCorrectionLevel: 'M',
              width: 256,
            });
          }
          return res.status(200).json({
            order: replayedOrder,
            ...(qrPayload ? { qr_payload: qrPayload, qr_data_url: qrDataUrl } : {}),
          });
        }
      }

      let scheduledOrderMeta: { scheduledForUtc: string; timezone: string } | null = null;
      try {
        scheduledOrderMeta = validateScheduledOrderRequest(db, {
          orderType: type,
          scheduledForInput: body.scheduled_for,
        });
      } catch (err: unknown) {
        res.locals.postHogError = err;
        const statusCode = err instanceof ScheduledOrderError ? err.statusCode : 400;
        const message =
          err instanceof Error ? err.message : 'Invalid scheduled kitchen release time';
        const code = err instanceof ScheduledOrderError ? err.code : undefined;
        return res.status(statusCode).json({
          ...structuredOperationFailure(
            req,
            'fc.backend.order.create.other_validation',
            'not_applied',
            message,
            'invalid_scheduled_release',
          ),
          ...(code ? { code } : {}),
        });
      }
      const isScheduledCreation = Boolean(scheduledOrderMeta);
      const shouldDeferRelease = isScheduledCreation || isOnPayment;

      // Free text that ends up printed on a courier slip, so it is capped and
      // validated the same way order notes are, at this boundary.
      let expectedPaymentMethod: string | null;
      let expectedPaymentMethodId: number | null = null;
      try {
        validateDeliveryAddress(db, deliveryAddress);
        validateDeliveryNote(db, deliveryNote);
        if (isDelivery) {
          // An explicit configured-method identity wins over the string contract:
          // a method literally named "Pending" or "Unknown" would otherwise be
          // read back as the sentinel. Its canonical name is stored with the ID.
          const identity = resolveExpectedPaymentMethodIdentity(
            db,
            expected_payment_method_id,
            expected_payment_method,
          );
          if (identity) {
            expectedPaymentMethod = identity.name;
            expectedPaymentMethodId = identity.id;
          } else {
            expectedPaymentMethod = resolveExpectedPaymentMethod(db, expected_payment_method);
          }
        } else {
          // Non-delivery orders ignore delivery collection metadata, like before.
          expectedPaymentMethod = null;
        }
      } catch (err: unknown) {
        return res
          .status(400)
          .json(
            orderRefusal(
              req,
              err instanceof Error ? err.message : 'Invalid delivery details',
              orderCreateDisplayCodeFromError(err) ?? 'invalid_delivery_details',
            ),
          );
      }

      try {
        validateOrderNotes(db, special_instructions);
        for (const item of items) {
          validateItemNotes(db, item.special_instructions);
          item.addons = resolveItemAddons(db, item.product_id, item.addons, item.quantity, {
            deferStockDeduction: shouldDeferRelease,
          });
        }
      } catch (err: unknown) {
        if (err instanceof InventoryServiceError) throw err;
        const msg = err instanceof Error ? err.message : 'Item validation failed';
        const isRequiredGroup =
          typeof msg === 'string' &&
          (msg.includes('requires at least') ||
            msg.includes('exceeds maximum allowed') ||
            msg.includes('does not allow multiple'));
        const isAddonUnavailable =
          typeof msg === 'string' &&
          (msg.includes('is not available') || msg.includes('was not found'));
        const point = isRequiredGroup
          ? 'fc.backend.order.create.addon_group_validation'
          : isAddonUnavailable
            ? 'fc.backend.order.create.addon_item_validation'
            : 'fc.backend.order.create.other_validation';
        return res
          .status(400)
          .json(
            structuredOperationFailure(
              req,
              point,
              'not_applied',
              msg,
              otherValidationCode(point, err),
            ),
          );
      }
      const result = withTxn(() => {
        if (idempotencyKey) {
          const prior = db
            .prepare(`
          SELECT request_hash, response_json
          FROM order_idempotency
          WHERE (user_id = ? OR user_id = 'legacy') AND idempotency_key = ?
          ORDER BY CASE WHEN user_id = ? THEN 0 ELSE 1 END
          LIMIT 1
        `)
            .get(idempotencyUserId, idempotencyKey, idempotencyUserId) as
            | { request_hash: string; response_json: string }
            | undefined;
          if (prior) {
            if (prior.request_hash !== requestHash) {
              throw Object.assign(
                new Error('Idempotency-Key was already used for a different order request'),
                { statusCode: 409, diagnosticCode: 'IDEMPOTENCY_KEY_REUSED' },
              );
            }
            try {
              const response = JSON.parse(prior.response_json);
              return {
                order: response.order,
                orderItems: response.order?.items || [],
                idempotentReplay: true,
              };
            } catch {
              throw Object.assign(new Error('Stored order response is invalid'), {
                statusCode: 500,
              });
            }
          }
        }
        const prepaid =
          (req as { internalInvocation?: boolean }).internalInvocation === true &&
          req.get('X-Flo-Channel-Prepaid') === '1';
        if (isOnPayment && !prepaid) {
          const setting = db
            .prepare("SELECT value FROM settings WHERE key = 'multi_counter_enabled'")
            .get() as { value: string } | undefined;
          if (setting?.value !== 'true') {
            throw Object.assign(new Error('Multi-counter ordering is disabled.'), {
              statusCode: 409,
              code: 'MULTI_COUNTER_DISABLED',
            });
          }
        }
        if (isScheduledCreation) {
          const setting = db
            .prepare("SELECT value FROM settings WHERE key = 'scheduled_orders_enabled'")
            .get() as { value: string } | undefined;
          if (setting?.value !== 'true') {
            throw Object.assign(new Error('Scheduled orders are disabled.'), {
              statusCode: 409,
              code: 'SCHEDULED_ORDERS_DISABLED',
            });
          }
        }
        // Generate order number inside transaction to prevent race conditions
        const orderNumber = generateOrderNumber();

        // Get settings for tax calculation
        const settings: Record<string, string> = {};
        db.prepare('SELECT key, value FROM settings')
          .all()
          .forEach((row: any) => {
            settings[row.key] = row.value;
          });

        const tenantInfo = {
          country: settings.country || '',
          business_type: settings.business_type || 'restaurant',
          state_code: settings.state_code || '',
          currency: getTenantCurrency(),
          taxes_enabled: settings.taxes_enabled === 'true',
        };
        const chargeCategories = getConfiguredChargeTaxCategories(tenantInfo.country);
        const chargeContext = {
          packaging_charge: pkgCharge,
          delivery_charge: delCharge,
          service_charge: serviceCharge,
          packaging_tax_category_id: chargeCategories.packaging?.categoryId || null,
          delivery_tax_category_id: chargeCategories.delivery?.categoryId || null,
          service_charge_tax_category_id: chargeCategories.service_charge?.categoryId || null,
        };

        const normalizedTableId =
          table_id !== undefined && table_id !== null && String(table_id).trim() !== ''
            ? String(table_id).trim()
            : null;
        const normalizedCustomerId =
          customer_id !== undefined && customer_id !== null && String(customer_id).trim() !== ''
            ? String(customer_id).trim()
            : null;

        let tableRow:
          | {
              id: string;
              is_active: number;
              status: string | null;
              reservation_customer_id: string | null;
            }
          | undefined;
        if (normalizedTableId) {
          tableRow = db
            .prepare(
              'SELECT id, is_active, status, reservation_customer_id FROM tables WHERE id = ?',
            )
            .get(normalizedTableId) as
            | {
                id: string;
                is_active: number;
                status: string | null;
                reservation_customer_id: string | null;
              }
            | undefined;
          if (!tableRow || Number(tableRow.is_active) !== 1) {
            throw Object.assign(new Error('Selected table is no longer available'), {
              statusCode: 409,
              code: 'table_unavailable',
            });
          }
          if (type === 'dine_in') {
            const existingActiveOrder = db
              .prepare(
                "SELECT id, order_number FROM orders WHERE table_id = ? AND status NOT IN ('completed', 'cancelled') LIMIT 1",
              )
              .get(tableRow.id) as { id: number; order_number: string } | undefined;
            if (existingActiveOrder) {
              const message = `Order ${existingActiveOrder.order_number} is already open on this table. Add items to that order instead.`;
              throw Object.assign(new Error(message), {
                statusCode: 409,
                code: 'table_occupied',
                existing_order_id: existingActiveOrder.id,
              });
            }
          }
        }
        const orderTableId = tableRow?.id ?? null;

        let validCustomer: { id: string } | undefined;
        if (normalizedCustomerId) {
          validCustomer = db
            .prepare(
              'SELECT id FROM customers WHERE id = ? AND is_active = 1 AND anonymized_at IS NULL',
            )
            .get(normalizedCustomerId) as { id: string } | undefined;
          if (!validCustomer) {
            throw Object.assign(new Error('Selected customer is no longer available'), {
              statusCode: 409,
              code: 'customer_unavailable',
            });
          }
        }

        let reservedCustomerId: string | null = null;
        if (
          !validCustomer &&
          type === 'dine_in' &&
          tableRow &&
          tableRow.status === 'reserved' &&
          tableRow.reservation_customer_id
        ) {
          const validReservedCustomer = db
            .prepare(
              'SELECT id FROM customers WHERE id = ? AND is_active = 1 AND anonymized_at IS NULL',
            )
            .get(tableRow.reservation_customer_id) as { id: string } | undefined;
          reservedCustomerId = validReservedCustomer ? validReservedCustomer.id : null;
        }
        const orderCustomerId = validCustomer?.id ?? reservedCustomerId ?? null;

        const orderResult = db
          .prepare(`
        INSERT INTO orders (order_number, table_id, customer_id, user_id, type, delivery_address, expected_payment_method, expected_payment_method_id, delivery_note, guest_count, special_instructions, order_label,
          packaging_charge, delivery_charge, packaging_tax_category_id, delivery_tax_category_id,
          service_charge, service_charge_tax_category_id, online_platform, external_order_id,
          scheduled_for, release_status, released_at, release_blocked_reason,
          checkout_stage, dispatch_policy,
          status, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?, 'pending', ?, ?)
      `)
          .run(
            orderNumber,
            orderTableId,
            orderCustomerId,
            authenticatedUserId,
            type,
            deliveryAddress,
            expectedPaymentMethod,
            expectedPaymentMethodId,
            deliveryNote,
            guest_count || null,
            special_instructions || null,
            orderLabel,
            pkgCharge,
            delCharge,
            chargeContext.packaging_tax_category_id,
            chargeContext.delivery_tax_category_id,
            serviceCharge,
            chargeContext.service_charge_tax_category_id,
            onlinePlatform || null,
            externalOrderId || null,
            scheduledOrderMeta ? scheduledOrderMeta.scheduledForUtc : null,
            shouldDeferRelease ? 'scheduled' : 'released',
            derivedCheckoutStage,
            isOnPayment ? 'on_payment' : dispatch_policy || 'immediate',
            now(),
            now(),
          );

        const orderId = orderResult.lastInsertRowid;
        dt.saveOrderDriveThrough(db, orderId, type, req.body.drive_through, orderCustomerId);

        let subtotal = 0;
        let totalTax = 0;
        let exclusiveTax = 0;
        const allTaxBreakdowns: any[] = [];
        const allTaxSnapshots: (string | null)[] = [];
        const customer = orderCustomerId
          ? (db.prepare('SELECT * FROM customers WHERE id = ?').get(orderCustomerId) as any)
          : null;

        const insertItem = db.prepare(`
        INSERT INTO order_items (order_id, product_id, variant_id, product_name, product_sku, unit_price, quantity, inventory_deducted_quantity, inventory_product_id, inventory_variant_id,
          subtotal, tax_amount, tax_breakdown, tax_snapshot, tax_type, discount_amount, total, variant_selection,
          modifier_selection, special_instructions, recipe_snapshot, ingredient_cost, ingredient_cost_known, status, created_at, updated_at, requires_kitchen, added_by)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

        const validatedItems: Array<{
          item: any;
          product: ProductRow;
          quantity: number;
          variant: ReturnType<typeof resolveOrderItemVariant>;
          unitPrice: number;
          menuUnitPrice: number;
          priceOverride: PriceOverrideInput | null;
          deduction: ReturnType<typeof resolveInventoryDeduction>;
          itemSubtotal: number;
          itemId: string;
        }> = [];

        for (let idx = 0; idx < items.length; idx++) {
          const item = items[idx];
          const product = db
            .prepare('SELECT * FROM products WHERE id = ?')
            .get(item.product_id) as any;
          if (!product) {
            throw Object.assign(new Error(`Product ${item.product_id} not found`), {
              statusCode: 404,
              diagnosticCode: 'PRODUCT_NOT_FOUND',
            });
          }
          assertProductAvailableForSale(product, idempotencyUserId);

          const quantity = item.quantity;
          // Item discounts are applied via dedicated discount routes, not creation.
          const itemDiscount = 0;

          // Validate quantity and price
          validateProductQuantity(product, quantity);
          const variant = resolveOrderItemVariant(db, product, item, isOnlineOrder);
          let unitPrice = variant
            ? variantUnitPrice(variant, isOnlineOrder)
            : parseFloat(product.price);
          const menuUnitPrice = unitPrice;
          let priceOverride: PriceOverrideInput | null = null;
          if (item.price_override !== undefined && item.price_override !== null) {
            if (!hasPermission(authenticatedUserId, ITEM_PRICE_OVERRIDE_PERMISSION)) {
              throw Object.assign(new Error('You do not have permission to override item prices'), {
                statusCode: 403,
                diagnosticCode: 'PRICE_OVERRIDE_FORBIDDEN',
              });
            }
            priceOverride = parsePriceOverrideInput(
              item.price_override,
              getCurrencyFractionDigits(getTenantCurrency()),
            );
            unitPrice = priceOverride.price;
          }
          const deduction = shouldDeferRelease
            ? null
            : resolveInventoryDeduction(product, quantity, variant);
          if (unitPrice < 0 || !Number.isFinite(unitPrice)) {
            throw Object.assign(
              new Error(`Invalid price for ${product.name}: must be a non-negative number`),
              { statusCode: 400, diagnosticCode: 'PRICE_INVALID' },
            );
          }

          let itemSubtotal = unitPrice * quantity;
          if (item.addons && Array.isArray(item.addons)) {
            for (const addon of item.addons) {
              if (!addon) continue;
              if (addon.quantity !== undefined) {
                if (
                  typeof addon.quantity !== 'number' ||
                  !Number.isInteger(addon.quantity) ||
                  addon.quantity <= 0
                ) {
                  throw Object.assign(
                    new Error(
                      `Invalid add-on quantity for ${addon.name || 'addon'}: must be a positive integer`,
                    ),
                    { statusCode: 400, diagnosticCode: 'ADDON_QUANTITY_INVALID' },
                  );
                }
              }
              const addonQty = addon.quantity || 1;
              itemSubtotal += (addon.price || 0) * addonQty * quantity;
            }
          }
          itemSubtotal = Math.max(0, itemSubtotal - itemDiscount);

          const itemId = String(item.id || item.product_id || idx + 1);
          validatedItems.push({
            item,
            product,
            quantity,
            variant,
            unitPrice,
            menuUnitPrice,
            priceOverride,
            deduction,
            itemSubtotal,
            itemId,
          });
        }

        const itemsSubtotal = validatedItems.reduce((acc, v) => acc + v.itemSubtotal, 0);

        const currency = getTenantCurrency();
        const decimals = getCurrencyFractionDigits(currency);
        const minorFactor = getCurrencyMinorUnitFactor(currency);

        const resolvedCharges = buildAppliedCharges({
          currency,
          orderType: type,
          subtotal: itemsSubtotal,
          discountAmount: 0,
          waivedIds: waivedChargeIds,
          optedInIds: optedInChargeIds,
        });
        const engineColumns = resolvedCharges.configured ? resolvedCharges.columns : null;
        const appliedServiceCharge = resolvedCharges.ownsServiceChargeColumn
          ? resolvedCharges.columns.service_charge
          : serviceCharge;
        const appliedPackagingCharge = resolvedCharges.ownsPackagingChargeColumn
          ? resolvedCharges.columns.packaging_charge
          : pkgCharge;
        const otherCharges = engineColumns ? engineColumns.other_charges : 0;
        const appliedChargeContext: typeof chargeContext = {
          ...chargeContext,
          service_charge: appliedServiceCharge,
          packaging_charge: appliedPackagingCharge,
        };

        const { itemResults: documentTaxResults, chargeTaxes } = calculateDocumentTaxes(
          tenantInfo,
          {
            items: validatedItems.map((v, idx) => ({
              lineId: `line-${String(idx + 1).padStart(4, '0')}:${v.itemId}`,
              product: v.product,
              taxableAmount: v.itemSubtotal,
            })),
            chargeContext: appliedChargeContext,
            customer,
          },
        );

        for (let idx = 0; idx < validatedItems.length; idx++) {
          const {
            item,
            product,
            quantity,
            variant,
            unitPrice,
            menuUnitPrice,
            priceOverride,
            deduction,
            itemSubtotal,
          } = validatedItems[idx];
          const taxResult = documentTaxResults[idx];

          totalTax += taxResult.tax_amount;
          if (taxResult.tax_type !== 'inclusive') {
            exclusiveTax += taxResult.tax_amount;
          }
          if (taxResult.tax_breakdown) {
            allTaxBreakdowns.push(taxResult.tax_breakdown);
          }
          const itemTaxSnapshotJson = taxResult.tax_snapshot
            ? JSON.stringify(taxResult.tax_snapshot)
            : null;
          allTaxSnapshots.push(itemTaxSnapshotJson);

          const itemTotal =
            itemSubtotal + (taxResult.tax_type === 'inclusive' ? 0 : taxResult.tax_amount);
          subtotal += itemSubtotal;

          const itemCreatedAt = now();
          const recipeSnapshot = shouldDeferRelease
            ? null
            : buildRecipeSnapshot(db, product.id, quantity, variant?.recipe_multiplier ?? 1);
          const { ingredientCost, ingredientCostKnown } =
            extractOrderItemCostFromSnapshot(recipeSnapshot);
          const insertItemResult = insertItem.run(
            orderId,
            product.id,
            variant ? variant.id : null,
            product.name,
            product.sku,
            unitPrice,
            quantity,
            deduction ? deduction.deductedQuantity : 0,
            deduction ? deduction.productId : null,
            deduction?.variantId ?? null,
            itemSubtotal,
            taxResult.tax_amount,
            JSON.stringify(taxResult.tax_breakdown),
            itemTaxSnapshotJson,
            taxResult.tax_type,
            0,
            itemTotal,
            variant
              ? variantSelectionSnapshot(variant)
              : JSON.stringify(item.variant_selection || null),
            JSON.stringify(item.modifier_selection || null),
            item.special_instructions || null,
            recipeSnapshot ? JSON.stringify(recipeSnapshot) : null,
            ingredientCost,
            ingredientCostKnown,
            productRequiresKitchen(product) ? 'pending' : 'served',
            itemCreatedAt,
            itemCreatedAt,
            productRequiresKitchen(product) ? 1 : 0,
            authenticatedUserId,
          );
          insertOrderItemAddons(db, insertItemResult.lastInsertRowid, item.addons, itemCreatedAt);
          if (priceOverride) {
            markItemPriceOverridden(db, insertItemResult.lastInsertRowid, {
              originalUnitPrice: menuUnitPrice,
              reason: priceOverride.reason,
              actorUserId: authenticatedUserId,
              at: itemCreatedAt,
            });
            recordOrderAudit(db, {
              orderId: Number(orderId),
              orderItemId: Number(insertItemResult.lastInsertRowid),
              actorUserId: authenticatedUserId,
              action: 'item_price_overridden',
              details: {
                original_unit_price: menuUnitPrice,
                new_unit_price: priceOverride.price,
                reason: priceOverride.reason,
              },
            });
          }

          if (!shouldDeferRelease) {
            if (deduction) {
              adjustProductStock(db, {
                productId: deduction.productId,
                variantId: deduction.variantId ?? null,
                quantityDelta: -deduction.deductedQuantity,
                movementType: 'sale',
                referenceType: 'order_item',
                referenceId: String(insertItemResult.lastInsertRowid),
                actorUserId: authenticatedUserId,
                createdAt: itemCreatedAt,
              });
            }
            moveOrderItemAddonStock(db, item.addons, {
              direction: 'deplete',
              actorUserId: authenticatedUserId,
              referenceId: String(insertItemResult.lastInsertRowid),
              createdAt: itemCreatedAt,
            });

            if (recipeSnapshot) {
              applyRecipeSnapshot(db, recipeSnapshot, {
                direction: 'deplete',
                actorUserId: authenticatedUserId,
                referenceId: String(insertItemResult.lastInsertRowid),
                createdAt: itemCreatedAt,
              });
            }
          }
        }

        const taxRollup = combineItemAndChargeTaxes({
          itemTaxAmount: totalTax,
          itemExclusiveTaxAmount: exclusiveTax,
          itemBreakdowns: allTaxBreakdowns,
          itemSnapshots: allTaxSnapshots,
          itemTaxRatio: 1,
          chargeTaxes,
          minorFactor,
        });
        const preRoundTotal =
          subtotal +
          taxRollup.exclusiveTaxAmount +
          delCharge +
          appliedPackagingCharge +
          appliedServiceCharge +
          otherCharges;
        const total = Number(preRoundTotal.toFixed(decimals));
        if (!Number.isSafeInteger(Math.round(total * minorFactor))) {
          throw new ChargeValidationError('Order total exceeds the supported currency precision');
        }
        const roundOff = 0;

        db.prepare(`
        UPDATE orders SET subtotal = ?, tax_amount = ?, tax_breakdown = ?, tax_snapshot = ?, total = ?,
          service_charge = ?, packaging_charge = ?, charges_breakdown = ?, round_off = ?, updated_at = ? WHERE id = ?
      `).run(
          subtotal,
          taxRollup.taxAmount,
          JSON.stringify(taxRollup.breakdowns),
          taxRollup.snapshotJson,
          total,
          appliedServiceCharge,
          appliedPackagingCharge,
          engineColumns ? serializeAppliedCharges(resolvedCharges.charges) : null,
          roundOff,
          now(),
          orderId,
        );

        if (orderTableId && type === 'dine_in') {
          db.prepare("UPDATE tables SET status = 'occupied', updated_at = ? WHERE id = ?").run(
            now(),
            orderTableId,
          );
        }

        if (isScheduledCreation && scheduledOrderMeta) {
          recordOrderAudit(db, {
            orderId: Number(orderId),
            actorUserId: authenticatedUserId,
            action: 'order_scheduled',
            details: {
              scheduled_for: scheduledOrderMeta.scheduledForUtc,
              timezone: scheduledOrderMeta.timezone,
            },
          });
        }

        if (isOnPayment) {
          createOrSyncBillForOrder(db, Number(orderId));
          recordOrderAudit(db, {
            orderId: Number(orderId),
            actorUserId: authenticatedUserId,
            action: 'order_sent_to_payment',
            details: {
              dispatch_policy: 'on_payment',
              checkout_stage: 'awaiting_payment',
            },
          });
        }

        const order = parseRowJson(
          db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId),
        ) as any;
        const orderItems = attachEffectiveAddons(
          db,
          db
            .prepare('SELECT * FROM order_items WHERE order_id = ?')
            .all(orderId)
            .map(parseItemJson) as any[],
        );
        const createdData = {
          order_number: order.order_number,
          type: order.type,
          table_id: order.table_id ?? null,
          release_status: order.release_status,
          item_count: orderItems.length,
        };
        // Scheduled and prepaid orders already have their order_audit_log entry.
        if (isScheduledCreation || isOnPayment) {
          emitDomainEvent('order.created', {
            entity_type: 'order',
            entity_id: String(orderId),
            ...createdData,
          });
        } else {
          recordAudit({
            action: 'order.created',
            entityId: Number(orderId),
            entityName: order.order_number,
            amount: order.total,
            details: createdData,
            eventData: createdData,
          });
        }
        if (order.table_id && order.type === 'dine_in') {
          emitDomainEvent('table.status_changed', {
            entity_type: 'table',
            entity_id: String(order.table_id),
            status: 'occupied',
          });
        }

        const response = { order: Object.assign({}, order, { items: orderItems }) };
        if (idempotencyKey && requestHash) {
          db.prepare(
            'INSERT INTO order_idempotency (user_id, idempotency_key, request_hash, response_json, created_at) VALUES (?, ?, ?, ?, ?)',
          ).run(idempotencyUserId, idempotencyKey, requestHash, JSON.stringify(response), now());
        }
        return { order, orderItems, idempotentReplay: false };
      });
      operationCommitted = true;

      if (!result.idempotentReplay) {
        if (shouldDeferRelease) {
          notifyOrderUpdated();
        } else {
          notifyKdsUpdate();
        }

        if (result.order.customer_id) {
          try {
            syncCustomerTagCounts(db, result.order.customer_id, items);
          } catch (err) {
            console.error('[Orders] Tag sync failed:', err);
          }
        }
      }

      const qrPayload =
        result.order?.dispatch_policy === 'on_payment'
          ? `FLOCAFE-TICKET:${result.order.order_number}`
          : null;
      let qrDataUrl: string | null = null;
      if (qrPayload) {
        qrDataUrl = await QRCode.toDataURL(qrPayload, {
          errorCorrectionLevel: 'M',
          width: 256,
        });
      }

      if (idempotencyKey && requestHash && qrPayload) {
        try {
          db.prepare(
            'UPDATE order_idempotency SET response_json = ? WHERE user_id = ? AND idempotency_key = ?',
          ).run(
            JSON.stringify({
              order: Object.assign({}, result.order, { items: result.orderItems }),
              qr_payload: qrPayload,
              qr_data_url: qrDataUrl,
            }),
            idempotencyUserId,
            idempotencyKey,
          );
        } catch {
          // ignore cache update error
        }
      }

      res.status(result.idempotentReplay ? 200 : 201).json({
        order: Object.assign({}, result.order, { items: result.orderItems }),
        ...(qrPayload ? { qr_payload: qrPayload, qr_data_url: qrDataUrl } : {}),
      });
    } catch (error: any) {
      res.locals.postHogError = error;
      console.error('[Orders] Create error:', error);
      console.error('[API] Internal error:', error);
      const statusCode = error.statusCode || 500;
      const point = operationCommitted
        ? 'fc.backend.order.create.completion'
        : error?.diagnosticCode === 'quantity_invalid'
          ? 'fc.backend.order.create.quantity_validation'
          : error instanceof InventoryServiceError && error.statusCode === 400
            ? 'fc.backend.order.create.stock_validation'
            : statusCode >= 500
              ? 'fc.backend.order.create.persistence'
              : 'fc.backend.order.create.other_validation';
      return res.status(statusCode).json({
        ...structuredOperationFailure(
          req,
          point,
          operationCommitted ? 'applied' : 'not_applied',
          error.statusCode ? error.message : 'Internal server error',
          otherValidationCode(point, error),
          point === 'fc.backend.order.create.persistence'
            ? { failure_class: classifySqlitePersistenceFailure(error) }
            : point === 'fc.backend.order.create.stock_validation' && error.refusal
              ? { ...error.refusal }
              : undefined,
        ),
        ...(error.statusCode && typeof error.code === 'string' ? { code: error.code } : {}),
        ...(error.statusCode && error.existing_order_id !== undefined
          ? { existing_order_id: error.existing_order_id }
          : {}),
      });
    }
  }),
);

router.patch(
  '/:id/schedule',
  orderWriteRateLimit,
  requireAnyPermission('orders.create', 'orders.status.update'),
  (req: Request, res: Response) => {
    try {
      const db = getDatabase();
      const actorId = String((req as Request & { user?: { userId?: string } }).user?.userId || '');
      if (!actorId) {
        return res.status(401).json({ error: 'Authentication required' });
      }
      const rawScheduledFor = req.body?.scheduled_for;
      if (rawScheduledFor === undefined || rawScheduledFor === null || rawScheduledFor === '') {
        return res.status(400).json({
          error:
            'scheduled_for is required. Use Release now to send the order to the kitchen immediately.',
          code: 'INVALID_FORMAT',
        });
      }

      const updatedOrderRow = withTxn(() => {
        const currentOrder = db.prepare('SELECT * FROM orders WHERE id = ?').get(req.params.id) as
          | {
              id: number | string;
              status: string;
              type: string;
              scheduled_for: string | null;
              release_status: string | null;
            }
          | undefined;
        if (!currentOrder) {
          throw new ScheduledOrderError(404, 'Order not found', 'ORDER_NOT_FOUND');
        }
        if (['completed', 'cancelled'].includes(currentOrder.status)) {
          throw new ScheduledOrderError(
            409,
            `Cannot reschedule a ${currentOrder.status} order`,
            'INVALID_ORDER_STATUS',
          );
        }
        if (!currentOrder.release_status || currentOrder.release_status === 'released') {
          throw new ScheduledOrderError(
            409,
            'Order has already been released to the kitchen and can no longer be rescheduled.',
            'ALREADY_RELEASED',
          );
        }

        const scheduledMeta = validateScheduledOrderRequest(db, {
          orderType: currentOrder.type,
          scheduledForInput: rawScheduledFor,
        });
        if (!scheduledMeta) {
          throw new ScheduledOrderError(400, 'scheduled_for is required.', 'INVALID_FORMAT');
        }

        const changedAt = now();
        const isBlocked = currentOrder.release_status === 'blocked';
        if (isBlocked) {
          db.prepare(
            `UPDATE orders
             SET scheduled_for = ?,
                 updated_at = ?
             WHERE id = ?`,
          ).run(scheduledMeta.scheduledForUtc, changedAt, currentOrder.id);
        } else {
          db.prepare(
            `UPDATE orders
             SET scheduled_for = ?,
                 release_status = 'scheduled',
                 release_blocked_reason = NULL,
                 updated_at = ?
             WHERE id = ?`,
          ).run(scheduledMeta.scheduledForUtc, changedAt, currentOrder.id);
        }

        recordOrderAudit(db, {
          orderId: String(currentOrder.id),
          actorUserId: actorId,
          action: 'schedule_updated',
          details: {
            previous_scheduled_for: currentOrder.scheduled_for,
            scheduled_for: scheduledMeta.scheduledForUtc,
            previous_release_status: currentOrder.release_status,
            release_status: isBlocked ? 'blocked' : 'scheduled',
            timezone: scheduledMeta.timezone,
          },
        });

        return db.prepare('SELECT * FROM orders WHERE id = ?').get(currentOrder.id);
      });

      const [hydrated] = batchHydrateOrders(db, [updatedOrderRow]);
      notifyOrderUpdated();
      return res.json({ order: hydrated });
    } catch (error: unknown) {
      res.locals.postHogError = error;
      if (error instanceof ScheduledOrderError) {
        return res.status(error.statusCode).json({ error: error.message, code: error.code });
      }
      const errObj = error as { statusCode?: number; message?: string };
      console.error('[Orders] Schedule update error:', error);
      return res
        .status(errObj.statusCode || 500)
        .json({ error: errObj.statusCode ? errObj.message : 'Internal server error' });
    }
  },
);

router.post(
  '/:id/release',
  orderWriteRateLimit,
  requireAnyPermission('orders.create', 'orders.status.update'),
  asyncHandler(async (req: Request, res: Response) => {
    try {
      const db = getDatabase();
      const actorId = String((req as Request & { user?: { userId?: string } }).user?.userId || '');
      const result = await releaseScheduledOrder(db, String(req.params.id), {
        trigger: 'manual',
        actorUserId: actorId || null,
      });
      const [hydrated] = batchHydrateOrders(db, [result.order]);
      if (result.outcome === 'blocked') {
        return res.status(409).json({
          error: result.reason || 'Order release blocked due to stock or catalog availability.',
          code: 'RELEASE_BLOCKED',
          order: hydrated,
        });
      }
      return res.json({
        order: hydrated,
        already_released: result.outcome === 'already_released',
        kot_auto_printed: result.kotAutoPrinted,
      });
    } catch (error: unknown) {
      res.locals.postHogError = error;
      if (error instanceof ScheduledOrderError) {
        return res.status(error.statusCode).json({ error: error.message, code: error.code });
      }
      const errObj = error as { statusCode?: number; message?: string };
      console.error('[Orders] Release error:', error);
      return res
        .status(errObj.statusCode || 500)
        .json({ error: errObj.statusCode ? errObj.message : 'Internal server error' });
    }
  }),
);

router.post(
  '/:id/items',
  orderWriteRateLimit,
  requirePermission('orders.create'),
  (req: Request, res: Response) => {
    let operationCommitted = false;
    try {
      const db = getDatabase();
      const body = req.body || {};
      const { items, special_instructions } = body;
      const idempotencyKey = orderIdempotencyKey(req);
      const idempotencyUserId = String((req as any).user.userId);
      const requestHash = idempotencyKey
        ? createHash('sha256')
            .update(
              JSON.stringify({
                order_id: req.params.id,
                items,
                special_instructions,
                order_label: body.order_label,
              }),
            )
            .digest('hex')
        : null;

      const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(req.params.id) as any;
      if (!order) throw Object.assign(new Error('Order not found'), { statusCode: 404 });

      // Return stored idempotent replay if already processed.
      if (idempotencyKey && requestHash) {
        const replayResponse = getStoredOrderReplay(
          db,
          idempotencyUserId,
          idempotencyKey,
          requestHash,
        );
        if (replayResponse) return res.json(replayResponse);
      }

      if (!Array.isArray(items) || items.length === 0) {
        return res
          .status(400)
          .json(
            structuredOperationFailure(
              req,
              'fc.backend.order.append.validation',
              'not_applied',
              'At least one item is required',
            ),
          );
      }
      if (items.length > MAX_ORDER_ITEMS) {
        return res
          .status(400)
          .json(
            structuredOperationFailure(
              req,
              'fc.backend.order.append.validation',
              'not_applied',
              `A maximum of ${MAX_ORDER_ITEMS} items is allowed per request`,
            ),
          );
      }

      // Get settings
      const settings: Record<string, string> = {};
      db.prepare('SELECT key, value FROM settings')
        .all()
        .forEach((row: any) => {
          settings[row.key] = row.value;
        });

      const tenantInfo = {
        country: settings.country || '',
        business_type: settings.business_type || 'restaurant',
        state_code: settings.state_code || '',
        currency: getTenantCurrency(),
        taxes_enabled: settings.taxes_enabled === 'true',
      };

      const result = withTxn(() => {
        // Re-fetch and re-validate order state inside transaction to prevent concurrency races.
        const currentOrder = db
          .prepare('SELECT * FROM orders WHERE id = ?')
          .get(req.params.id) as any;
        if (!currentOrder) {
          throw Object.assign(new Error('Order not found'), { statusCode: 404 });
        }

        // Re-check idempotency under transaction lock.
        if (idempotencyKey && requestHash) {
          const replayResponse = getStoredOrderReplay(
            db,
            idempotencyUserId,
            idempotencyKey,
            requestHash,
          );
          if (replayResponse) return { replayResponse };
        }

        assertScheduledOrderUnpaidForEdit(db, req.params.id as string, currentOrder);

        if (['completed', 'cancelled'].includes(currentOrder.status)) {
          throw Object.assign(new Error('Cannot add items to a completed or cancelled order'), {
            statusCode: 400,
          });
        }
        const splitCheckId = resolveSplitTarget(db, currentOrder.id, body.split_bill_id);
        const settledBill = db
          .prepare(
            `SELECT payment_status FROM bills WHERE order_id = ? AND payment_status IN ('paid', 'refunded', 'partially_refunded') LIMIT 1`,
          )
          .get(req.params.id) as { payment_status: string } | undefined;
        if (settledBill && splitCheckId === null) {
          throw Object.assign(
            new Error(
              settledBill.payment_status === 'paid'
                ? 'Cannot add items to a paid order'
                : 'Cannot add items to a refunded order',
            ),
            {
              statusCode: 409,
            },
          );
        }
        const deferUnreleased = isUnreleasedOrderRow(currentOrder);

        try {
          for (const item of items) {
            validateItemNotes(db, item.special_instructions);
            item.addons = resolveItemAddons(db, item.product_id, item.addons, item.quantity, {
              deferStockDeduction: deferUnreleased,
            });
          }
          if (special_instructions !== undefined) {
            validateOrderNotes(db, special_instructions);
          }
          normalizeOrderLabel(body.order_label);
        } catch (err: unknown) {
          throw Object.assign(
            new Error(err instanceof Error ? err.message : 'Invalid order item'),
            { statusCode: 400 },
          );
        }

        const customer = currentOrder.customer_id
          ? (db
              .prepare('SELECT * FROM customers WHERE id = ?')
              .get(currentOrder.customer_id) as any)
          : null;
        const isOnlineOrder = !!currentOrder.online_platform;

        const insertedItemIds = insertOrderItems(db, req.params.id as string, items, {
          tenantInfo,
          customer,
          isOnlineOrder,
          actorUserId: idempotencyUserId,
          canOverridePrice: hasPermission(idempotencyUserId, ITEM_PRICE_OVERRIDE_PERMISSION),
          deferStockDeduction: deferUnreleased,
        });

        // BUG #3 FIX: Filter out terminal items from total recalculation.
        const totals = calculateOrderTotals(db, req.params.id as string);
        const { subtotal } = totals;

        // BUG #12 FIX: Preserve order-level discount (scale percentage proportionally)
        const currency = getTenantCurrency();
        const decimals = getCurrencyFractionDigits(currency);
        const newDiscountAmount = resolveOrderLevelDiscountAmount(currentOrder, subtotal, decimals);

        const engineCharges = resolveEngineCharges(currentOrder, subtotal, newDiscountAmount);
        const { taxRollup, total, roundOff } = recomputeOrderTotals({
          tenantInfo,
          chargeContext: currentOrder,
          customer,
          totals,
          discountAmount: newDiscountAmount,
          taxScaling: 'when-discounted',
          appliedCharges: engineCharges ? engineCharges.appliedCharges : null,
          chargeColumnOverrides: engineCharges?.chargeColumnOverrides,
        });

        const syncedServiceCharge = engineCharges
          ? engineCharges.columns.service_charge
          : currentOrder.service_charge || 0;
        const syncedPackagingCharge = engineCharges
          ? engineCharges.columns.packaging_charge
          : currentOrder.packaging_charge || 0;
        const syncedChargesJson = engineCharges
          ? engineCharges.chargesJson
          : (currentOrder.charges_breakdown ?? null);

        // Update order totals and optionally update order-level notes
        if (special_instructions !== undefined) {
          db.prepare(`
          UPDATE orders SET subtotal = ?, tax_amount = ?, tax_breakdown = ?, tax_snapshot = ?, discount_amount = ?, total = ?, service_charge = ?, packaging_charge = ?, charges_breakdown = ?, round_off = ?, special_instructions = ?, updated_at = ? WHERE id = ?
        `).run(
            subtotal,
            taxRollup.taxAmount,
            JSON.stringify(taxRollup.breakdowns),
            taxRollup.snapshotJson,
            newDiscountAmount,
            total,
            syncedServiceCharge,
            syncedPackagingCharge,
            syncedChargesJson,
            roundOff,
            special_instructions || null,
            now(),
            req.params.id,
          );
        } else {
          db.prepare(`
          UPDATE orders SET subtotal = ?, tax_amount = ?, tax_breakdown = ?, tax_snapshot = ?, discount_amount = ?, total = ?, service_charge = ?, packaging_charge = ?, charges_breakdown = ?, round_off = ?, updated_at = ? WHERE id = ?
        `).run(
            subtotal,
            taxRollup.taxAmount,
            JSON.stringify(taxRollup.breakdowns),
            taxRollup.snapshotJson,
            newDiscountAmount,
            total,
            syncedServiceCharge,
            syncedPackagingCharge,
            syncedChargesJson,
            roundOff,
            now(),
            req.params.id,
          );
        }

        // BUG #4 FIX: Sync bill if it exists (add-items didn't update the bill)
        const existingBill = db
          .prepare("SELECT * FROM bills WHERE order_id = ? AND payment_status != 'paid'")
          .get(req.params.id) as any;
        if (splitCheckId !== null) {
          addItemsToSplitCheck(db, {
            order: currentOrder,
            checkId: splitCheckId,
            itemIds: insertedItemIds,
            source: {
              subtotal,
              taxAmount: taxRollup.taxAmount,
              taxBreakdown: JSON.stringify(taxRollup.breakdowns),
              taxSnapshot: taxRollup.snapshotJson,
              discountAmount: newDiscountAmount,
              deliveryCharge: currentOrder.delivery_charge || 0,
              packagingCharge: syncedPackagingCharge,
              serviceCharge: syncedServiceCharge,
              chargesBreakdown: syncedChargesJson,
              total,
            },
          });
        } else if (existingBill) {
          const pack = getActiveCountryPack(tenantInfo.country);
          const { total: billTotal, adjustment: billRoundOff } = applyPayableRounding(
            total,
            pack,
            currency,
          );
          const newBillBalance = Math.max(0, billTotal - (existingBill.paid_amount || 0));
          db.prepare(
            `UPDATE bills SET subtotal = ?, total = ?, balance = ?, tax_amount = ?, tax_breakdown = ?, tax_snapshot = ?, discount_amount = ?, service_charge = ?, packaging_charge = ?, charges_breakdown = ?, round_off = ?, updated_at = ? WHERE id = ?`,
          ).run(
            subtotal,
            billTotal,
            newBillBalance,
            taxRollup.taxAmount,
            JSON.stringify(taxRollup.breakdowns),
            taxRollup.snapshotJson,
            newDiscountAmount,
            syncedServiceCharge,
            syncedPackagingCharge,
            syncedChargesJson,
            billRoundOff,
            now(),
            existingBill.id,
          );
        }

        if (body.order_label !== undefined && currentOrder.type !== 'drive_through') {
          db.prepare('UPDATE orders SET order_label = ? WHERE id = ?').run(
            normalizeOrderLabel(body.order_label),
            req.params.id,
          );
        }

        recordOrderAudit(db, {
          orderId: req.params.id as string,
          actorUserId: idempotencyUserId,
          action: 'items_added',
          details: {
            item_ids: insertedItemIds,
            ...(splitCheckId !== null && { split_bill_id: splitCheckId }),
          },
        });

        reconcileActiveOrderStatusFromItems(db, req.params.id as string, idempotencyUserId);

        const updatedOrder = parseRowJson(
          db.prepare('SELECT * FROM orders WHERE id = ?').get(req.params.id),
        ) as any;
        const updatedItems = attachEffectiveAddons(
          db,
          db
            .prepare('SELECT * FROM order_items WHERE order_id = ?')
            .all(req.params.id)
            .map(parseItemJson) as any[],
        );
        const addedItems = updatedItems.filter((item) => insertedItemIds.includes(Number(item.id)));
        const response = {
          order: Object.assign({}, updatedOrder, { items: updatedItems }),
          added_item_ids: insertedItemIds,
          added_items: addedItems,
          ...(splitCheckId !== null && { split_bill_id: splitCheckId }),
        };
        if (idempotencyKey && requestHash) {
          db.prepare(
            'INSERT INTO order_idempotency (user_id, idempotency_key, request_hash, response_json, created_at) VALUES (?, ?, ?, ?, ?)',
          ).run(idempotencyUserId, idempotencyKey, requestHash, JSON.stringify(response), now());
        }
        return { updatedOrder, updatedItems, response, replayResponse: null };
      });
      operationCommitted = true;

      if (result.replayResponse) return res.json(result.replayResponse);
      if (isUnreleasedOrderRow(result.updatedOrder)) {
        notifyOrderUpdated();
      } else {
        notifyKdsUpdate();
      }

      res.json(result.response);
    } catch (error: any) {
      // Asking which check gets the items is a normal question, not a fault to report.
      const asksForCheck = Boolean(error.splitChecks);
      if (!asksForCheck) {
        res.locals.postHogError = error;
        console.error('[API] Internal error:', error);
      }
      const statusCode = error.statusCode || 500;
      const message = error.statusCode ? error.message : 'Internal server error';
      const point = operationCommitted
        ? 'fc.backend.order.append.completion'
        : statusCode >= 500
          ? 'fc.backend.order.append.persistence'
          : 'fc.backend.order.append.validation';
      return res.status(statusCode).json({
        ...structuredOperationFailure(
          req,
          point,
          operationCommitted ? 'applied' : 'not_applied',
          message,
          undefined,
          undefined,
          { capture: !asksForCheck },
        ),
        ...(error.code ? { code: error.code } : {}),
        ...(error.splitChecks ? { split_checks: error.splitChecks } : {}),
      });
    }
  },
);

function evaluateOrderStatusPaymentBlock(
  db: ReturnType<typeof getDatabase>,
  orderId: string | number | unknown,
  orderTotal: unknown,
  orderRoundOff: unknown,
): {
  minorFactor: number;
  roundCurrency: (amount: number) => number;
  evaluatedBills: Array<{
    id: string;
    paymentStatus: string;
    totalMinor: number;
    unroundedTotalMinor: number;
    recordedPaidMinor: number;
    effectiveCollectedMinor: number;
    hasCollectedFunds: boolean;
    isPayable: boolean;
    unpaidBalanceMinor: number;
    isSettled: boolean;
  }>;
  orderTotalMinor: number;
  payableBills: Array<{
    id: string;
    paymentStatus: string;
    totalMinor: number;
    unroundedTotalMinor: number;
    recordedPaidMinor: number;
    effectiveCollectedMinor: number;
    hasCollectedFunds: boolean;
    isPayable: boolean;
    unpaidBalanceMinor: number;
    isSettled: boolean;
  }>;
  totalOutstandingMinor: number;
  totalCollectedMinor: number;
  paymentBlocksCompletion: boolean;
} {
  const tenantCurrency = getTenantCurrency();
  const minorFactor = getCurrencyMinorUnitFactor(tenantCurrency);
  const fractionDigits = getCurrencyFractionDigits(tenantCurrency);
  const roundCurrency = (amount: number): number =>
    fractionDigits === 0 ? Math.round(amount) : Number(amount.toFixed(fractionDigits));

  const billRows = db
    .prepare(`
      SELECT b.*,
             COALESCE((SELECT SUM(r.amount_cents) FROM refunds r WHERE r.bill_id = b.id), 0) AS refunded_cents
      FROM bills b
      WHERE b.order_id = ?
      ORDER BY b.id ASC
    `)
    .all(String(orderId)) as Array<{
    id: string;
    total?: number | null;
    round_off?: number | null;
    paid_amount?: number | null;
    refunded_cents?: number | null;
    balance?: number | null;
    payment_details?: unknown;
    payment_status?: string | null;
  }>;

  const evaluatedBills = billRows.map((b) => {
    const totalMinor = Math.max(0, Math.round(Number(b.total || 0) * minorFactor));
    const roundOffMinor = Math.round(Number(b.round_off || 0) * minorFactor);
    const unroundedTotalMinor = Math.max(0, totalMinor - roundOffMinor);
    const paidMinor = Math.max(0, Math.round(Number(b.paid_amount || 0) * minorFactor));
    const refundedMinor = Math.max(0, Math.round(Number(b.refunded_cents || 0)));
    const fallbackBalance = Math.max(0, Number(b.total || 0) - Number(b.paid_amount || 0));
    const storedBalanceMinor = Math.max(
      0,
      Math.round(Number(b.balance ?? fallbackBalance) * minorFactor),
    );
    let parsedPaymentDetails: Array<{ amount?: unknown }> = [];
    if (typeof b.payment_details === 'string' && b.payment_details.trim()) {
      try {
        const parsed = JSON.parse(b.payment_details);
        if (Array.isArray(parsed)) parsedPaymentDetails = parsed;
      } catch {
        parsedPaymentDetails = [];
      }
    } else if (Array.isArray(b.payment_details)) {
      parsedPaymentDetails = b.payment_details as Array<{ amount?: unknown }>;
    }
    const detailsPaidMinor = parsedPaymentDetails.reduce(
      (sum, entry) => sum + Math.max(0, Math.round(Number(entry?.amount || 0) * minorFactor)),
      0,
    );
    const recordedPaidMinor = Math.max(paidMinor, detailsPaidMinor);
    const netCollectedMinor = Math.max(0, recordedPaidMinor - refundedMinor);
    const paymentStatus = String(b.payment_status || '');
    const effectiveCollectedMinor = Math.max(
      netCollectedMinor,
      paymentStatus === 'paid' ? Math.max(0, totalMinor - refundedMinor) : 0,
    );
    const hasCollectedFunds =
      effectiveCollectedMinor > 0 ||
      (recordedPaidMinor > 0 && paymentStatus !== 'refunded') ||
      paymentStatus === 'partial' ||
      paymentStatus === 'partially_refunded' ||
      (paymentStatus === 'paid' && (totalMinor > 0 || parsedPaymentDetails.length > 0));
    const isPayable = totalMinor > 0 || storedBalanceMinor > 0;
    const unpaidBalanceMinor = isPayable
      ? Math.max(storedBalanceMinor, Math.max(0, totalMinor - recordedPaidMinor))
      : 0;
    const isSettled =
      !isPayable ||
      (paymentStatus === 'paid' && unpaidBalanceMinor === 0 && recordedPaidMinor >= totalMinor);
    return {
      id: b.id,
      paymentStatus,
      totalMinor,
      unroundedTotalMinor,
      recordedPaidMinor,
      effectiveCollectedMinor,
      hasCollectedFunds,
      isPayable,
      unpaidBalanceMinor,
      isSettled,
    };
  });

  const orderTotalMinor = Math.max(0, Math.round(Number(orderTotal || 0) * minorFactor));
  const orderRoundOffMinor = Math.round(Number(orderRoundOff || 0) * minorFactor);
  const orderUnroundedTotalMinor = Math.max(0, orderTotalMinor - orderRoundOffMinor);
  const effectiveOrderTargetMinor = Math.min(orderTotalMinor, orderUnroundedTotalMinor);
  const payableBills = evaluatedBills.filter((b) => b.isPayable);
  const billedCoverageMinor = evaluatedBills.reduce(
    (sum, b) => sum + Math.max(b.totalMinor, b.unroundedTotalMinor),
    0,
  );
  const unbilledMinor =
    payableBills.length === 0
      ? orderTotalMinor
      : Math.max(0, effectiveOrderTargetMinor - billedCoverageMinor);
  const totalOutstandingMinor =
    payableBills.reduce((sum, b) => sum + b.unpaidBalanceMinor, 0) + unbilledMinor;
  const totalCollectedMinor = evaluatedBills.reduce((sum, b) => sum + b.effectiveCollectedMinor, 0);

  const paymentBlocksCompletion =
    totalOutstandingMinor > 0 ||
    (orderTotalMinor > 0 && payableBills.length === 0) ||
    payableBills.some((b) => !b.isSettled);

  return {
    minorFactor,
    roundCurrency,
    evaluatedBills,
    orderTotalMinor,
    payableBills,
    totalOutstandingMinor,
    totalCollectedMinor,
    paymentBlocksCompletion,
  };
}

router.patch(
  '/:id/status',
  orderWriteRateLimit,
  requirePermission('orders.status.update'),
  asyncHandler(async (req: Request, res: Response) => {
    try {
      const { status, reason, override_pin, free_table } = req.body;

      if (!status) {
        return res.status(400).json({ error: 'Status is required' });
      }

      const validStatuses = ['preparing', 'ready', 'served', 'completed', 'cancelled'];
      if (!validStatuses.includes(status)) {
        return res.status(400).json({ error: `Invalid status. Use: ${validStatuses.join(', ')}` });
      }

      // reason is optional for cancellation

      const db = getDatabase();
      // Validate order existence before beginning authoritative transaction.
      const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(req.params.id) as
        | {
            total?: number | null;
            round_off?: number | null;
            scheduled_for?: string | null;
            release_status?: string | null;
          }
        | undefined;
      if (!order) {
        return res.status(404).json({ error: 'Order not found' });
      }
      if (isUnreleasedOrderRow(order) && status !== 'cancelled') {
        return res.status(409).json({
          error: 'Scheduled order must be released to the kitchen before updating kitchen status.',
          code: 'ORDER_NOT_RELEASED',
        });
      }
      if (status === 'cancelled' && isScheduledOrderRow(order)) {
        const preCancelPaymentCheck = evaluateOrderStatusPaymentBlock(
          db,
          req.params.id,
          order.total,
          order.round_off,
        );
        if (preCancelPaymentCheck.evaluatedBills.some((b) => b.hasCollectedFunds)) {
          return res.status(409).json({
            error: 'Collected payment must be fully refunded before cancelling a scheduled order.',
            code: 'REFUND_REQUIRED_BEFORE_CANCEL',
          });
        }
      }

      let preVerifiedStatusApprover: { id: string; verifiedPinHash: string } | null = null;
      if (
        (status === 'cancelled' || status === 'completed') &&
        override_pin &&
        typeof override_pin === 'string'
      ) {
        const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
        const canonicalIp = normalizeIpForPinRateLimit(clientIp);
        const rateLimitKey =
          status === 'cancelled'
            ? `pin:${canonicalIp}:order-cancel`
            : `pin:${canonicalIp}:order-complete`;
        if (isPinRateLimited(rateLimitKey)) {
          return res.status(429).json({ error: 'Too many PIN attempts. Try again in 15 minutes.' });
        }
        if (!/^\d{4,6}$/.test(override_pin)) {
          checkPinRateLimit(rateLimitKey);
          return res.status(403).json({ error: 'Invalid manager PIN' });
        }

        const preVerificationRequiresPayment =
          status === 'completed' &&
          evaluateOrderStatusPaymentBlock(db, req.params.id, order.total, order.round_off)
            .paymentBlocksCompletion;

        const explicitApproverId = req.body.approver_id || req.body.manager_id || req.body.user_id;
        const candidateUsers = explicitApproverId
          ? (db
              .prepare(
                "SELECT id, role, pin_hash FROM users WHERE id = ? AND is_active = 1 AND role IN ('owner', 'manager') AND pin_hash IS NOT NULL",
              )
              .all(explicitApproverId) as PinApproverCandidate[])
          : (db
              .prepare(
                "SELECT id, role, pin_hash FROM users WHERE is_active = 1 AND role IN ('owner', 'manager') AND pin_hash IS NOT NULL",
              )
              .all() as PinApproverCandidate[]);

        const preVerifiedCandidate = await withPinVerificationLock(rateLimitKey, async () => {
          if (isPinRateLimited(rateLimitKey)) {
            return { rateLimited: true };
          }
          for (const candidate of candidateUsers) {
            if (
              hasRole(candidate.role, ROLE_ACCESS.ownerManager) &&
              hasPermission(candidate.id, 'orders.status.update') &&
              (status !== 'cancelled' || hasPermission(candidate.id, 'orders.item.cancel')) &&
              (!preVerificationRequiresPayment || hasPermission(candidate.id, 'payments.take'))
            ) {
              if (await verifyPinAsync(candidate.pin_hash, override_pin)) {
                clearPinRateLimit(rateLimitKey);
                return {
                  approver: {
                    id: candidate.id,
                    verifiedPinHash: candidate.pin_hash,
                  },
                };
              }
            }
          }
          checkPinRateLimit(rateLimitKey);
          return { approver: null };
        });

        if (preVerifiedCandidate.rateLimited) {
          return res.status(429).json({ error: 'Too many PIN attempts. Try again in 15 minutes.' });
        }
        if (!preVerifiedCandidate.approver) {
          return res.status(403).json({ error: 'Invalid manager PIN' });
        }
        preVerifiedStatusApprover = preVerifiedCandidate.approver;
      }

      const nowStr = now();

      const { updatedOrder, orderItems, table, kitchenItemIds, changed } = withTxn(() => {
        const currentOrder = db
          .prepare('SELECT * FROM orders WHERE id = ?')
          .get(req.params.id) as any;
        if (!currentOrder) {
          throw Object.assign(new Error('Order not found'), { statusCode: 404 });
        }

        const authUser = (req as any).user;
        if (!authUser?.userId || !hasPermission(authUser.userId, 'orders.status.update')) {
          throw Object.assign(new Error('Insufficient permissions'), { statusCode: 403 });
        }

        const liveUser = db
          .prepare('SELECT role, category_ids FROM users WHERE id = ? AND is_active = 1')
          .get(authUser.userId) as { role: string; category_ids: string | null } | undefined;
        if (!liveUser) {
          throw Object.assign(new Error('Insufficient permissions'), { statusCode: 403 });
        }
        const categoryIds = hasRole(liveUser.role, ROLE_ACCESS.ownerManager)
          ? []
          : expandCategoryIdsWithSubcategories(db, parseCategoryIds(liveUser.category_ids));
        const stationIds = getUserKdsStationIds(db, authUser.userId);
        const hasStationAssignments = hasUserKdsStationAssignments(db, authUser.userId);
        if (!stationIds || hasStationAssignments === null) {
          throw Object.assign(new Error('Insufficient permissions'), { statusCode: 403 });
        }
        if (hasStationAssignments && stationIds.length === 0) {
          throw Object.assign(new Error('Insufficient permissions'), { statusCode: 403 });
        }
        if (categoryIds.length > 0 || stationIds.length > 0) {
          const stationScope = getKdsStationRoutingScope(db, stationIds, categoryIds);
          if (!stationScope) {
            throw Object.assign(new Error('Insufficient permissions'), { statusCode: 403 });
          }
          const orderStationRow = currentOrder.table_id
            ? (db
                .prepare('SELECT kitchen_station_id FROM tables WHERE id = ?')
                .get(currentOrder.table_id) as { kitchen_station_id: string | null } | undefined)
            : undefined;
          const orderStationId = orderStationRow?.kitchen_station_id;
          if (
            stationIds.length > 0 &&
            orderStationId &&
            !stationIds.includes(String(orderStationId))
          ) {
            throw Object.assign(new Error('Insufficient permissions'), { statusCode: 403 });
          }
          const activeItemCategories = db
            .prepare(`
              SELECT oi.id, oi.product_id, p.category_id
              FROM order_items oi
              LEFT JOIN products p ON p.id = oi.product_id
              WHERE oi.order_id = ?
                AND oi.status NOT IN ('cancelled', 'voided', 'void_adjustment', 'refunded')
                AND oi.quantity > 0
            `)
            .all(req.params.id) as Array<{
            id: number;
            product_id: string | null;
            category_id: string | null;
          }>;
          if (activeItemCategories.length === 0) {
            if (
              categoryIds.length > 0 ||
              (stationIds.length > 0 &&
                !isKdsStationItemAllowed(
                  stationIds,
                  stationScope.tablelessCategoryIds,
                  orderStationId,
                  null,
                  ...kdsScopeArgs(stationScope, null, orderStationId),
                ))
            ) {
              throw Object.assign(new Error('Insufficient permissions'), { statusCode: 403 });
            }
          }
          for (const item of activeItemCategories) {
            if (
              categoryIds.length > 0 &&
              (!item.category_id || !categoryIds.includes(String(item.category_id)))
            ) {
              throw Object.assign(new Error('Insufficient permissions'), { statusCode: 403 });
            }
            if (
              stationIds.length > 0 &&
              !isKdsStationItemAllowed(
                stationIds,
                stationScope.tablelessCategoryIds,
                orderStationId,
                item.category_id,
                ...kdsScopeArgs(stationScope, item.product_id, orderStationId),
              )
            ) {
              throw Object.assign(new Error('Insufficient permissions'), { statusCode: 403 });
            }
          }
        }

        if (currentOrder.status === status) {
          // Idempotent same-state request for order
          const items = attachEffectiveAddons(
            db,
            db
              .prepare('SELECT * FROM order_items WHERE order_id = ?')
              .all(req.params.id)
              .map(parseItemJson) as any[],
          );
          const tableRow = currentOrder.table_id
            ? (db.prepare('SELECT * FROM tables WHERE id = ?').get(currentOrder.table_id) as any)
            : null;
          const tableObj = tableRow ? { ...tableRow, name: tableRow.number } : null;
          return {
            updatedOrder: parseRowJson(currentOrder),
            orderItems: items,
            table: tableObj,
            kitchenItemIds: [],
            changed: false,
          };
        }

        const VALID_TRANSITIONS: Record<string, string[]> = {
          pending: ['preparing', 'ready', 'served', 'completed', 'cancelled'],
          preparing: ['ready', 'served', 'completed', 'cancelled'],
          ready: ['served', 'completed', 'cancelled'],
          served: ['completed', 'cancelled'],
          completed: [],
          cancelled: [],
        };

        const allowedTargets = VALID_TRANSITIONS[currentOrder.status] || [];
        if (!allowedTargets.includes(status)) {
          throw Object.assign(
            new Error(
              `Cannot transition order status from '${currentOrder.status}' to '${status}'`,
            ),
            { statusCode: 400 },
          );
        }
        if (isUnreleasedOrderRow(currentOrder) && status !== 'cancelled') {
          throw Object.assign(
            new Error(
              'Scheduled order must be released to the kitchen before updating kitchen status.',
            ),
            { statusCode: 409, code: 'ORDER_NOT_RELEASED' },
          );
        }

        // Evaluate item progress, kitchen delivery policy, and bill/payment state
        // inside the authoritative transaction.
        const hasRecordedPayment = orderHasRecordedPayment(db, currentOrder.id);
        const orderLines = db
          .prepare('SELECT * FROM order_items WHERE order_id = ?')
          .all(currentOrder.id) as OrderItemRow[];
        const hasItemsInProgress = orderLines.some((line) =>
          itemBlocksOrderCancel(currentOrder, line, authUser.userId, hasRecordedPayment),
        );
        const statusOrder = ['pending', 'preparing', 'ready', 'served', 'completed'];
        const currentStatusIndex = statusOrder.indexOf(currentOrder.status);

        const {
          minorFactor,
          roundCurrency,
          evaluatedBills,
          totalOutstandingMinor,
          totalCollectedMinor,
          paymentBlocksCompletion: rawPaymentBlocksCompletion,
        } = evaluateOrderStatusPaymentBlock(
          db,
          req.params.id,
          currentOrder.total,
          currentOrder.round_off,
        );
        const paymentBlocksCompletion = status === 'completed' && rawPaymentBlocksCompletion;

        const requireKitchenDelivered = db
          .prepare(
            "SELECT value FROM settings WHERE key = 'require_kitchen_delivered_before_settlement'",
          )
          .get() as { value: string } | undefined;
        const kdsEnabled = db
          .prepare("SELECT value FROM settings WHERE key = 'kds_enabled'")
          .get() as { value: string } | undefined;
        const kitchenPolicyApplies =
          requireKitchenDelivered?.value === 'true' &&
          kdsEnabled?.value !== 'false' &&
          !isOrderPrepaid(db, currentOrder.type);
        const undeliveredKitchenItems =
          status === 'completed' && kitchenPolicyApplies
            ? (db
                .prepare(`
                  SELECT product_name FROM order_items
                  WHERE order_id = ? AND status IN ('pending', 'preparing', 'ready')
                `)
                .all(req.params.id) as { product_name: string }[])
            : [];
        const kitchenBlocksCompletion =
          status === 'completed' && undeliveredKitchenItems.length > 0;

        const orderInProgressForCancel = currentStatusIndex > 0 || hasItemsInProgress;
        const hasCollectedFundsOnOrder = evaluatedBills.some((b) => b.hasCollectedFunds);
        if (
          status === 'cancelled' &&
          isScheduledOrderRow(currentOrder) &&
          hasCollectedFundsOnOrder
        ) {
          throw Object.assign(
            new Error(
              'Collected payment must be fully refunded before cancelling a scheduled order.',
            ),
            { statusCode: 409, code: 'REFUND_REQUIRED_BEFORE_CANCEL' },
          );
        }
        const requiresCancelOverride =
          status === 'cancelled' && (orderInProgressForCancel || hasCollectedFundsOnOrder);
        const requiresCompleteOverride =
          status === 'completed' && (paymentBlocksCompletion || kitchenBlocksCompletion);
        const requiresOverride = requiresCancelOverride || requiresCompleteOverride;

        const overriddenSafeguards: string[] = [];
        if (status === 'completed') {
          if (paymentBlocksCompletion) overriddenSafeguards.push('unsettled_payment');
          if (kitchenBlocksCompletion) overriddenSafeguards.push('kitchen_undelivered');
        } else if (status === 'cancelled') {
          if (orderInProgressForCancel) overriddenSafeguards.push('order_in_progress');
          if (hasCollectedFundsOnOrder) overriddenSafeguards.push('collected_funds');
        }

        let approvedByUserId: string | undefined;
        if (requiresOverride) {
          if (!override_pin || typeof override_pin !== 'string') {
            let missingPinMessage = 'Manager PIN required to cancel order in progress';
            if (status === 'cancelled' && hasCollectedFundsOnOrder && !orderInProgressForCancel) {
              missingPinMessage = 'Manager PIN required to cancel order with collected payment';
            } else if (status === 'completed') {
              if (paymentBlocksCompletion && kitchenBlocksCompletion) {
                missingPinMessage =
                  'Manager PIN required to complete unpaid order with undelivered kitchen items';
              } else if (paymentBlocksCompletion) {
                missingPinMessage = 'Manager PIN required to complete unpaid order';
              } else {
                missingPinMessage =
                  'Manager PIN required to complete order with undelivered kitchen items';
              }
            }
            throw Object.assign(new Error(missingPinMessage), { statusCode: 400 });
          }

          const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
          const canonicalIp = normalizeIpForPinRateLimit(clientIp);
          const rateLimitKey =
            status === 'cancelled'
              ? `pin:${canonicalIp}:order-cancel`
              : `pin:${canonicalIp}:order-complete`;
          if (isPinRateLimited(rateLimitKey)) {
            throw Object.assign(new Error('Too many PIN attempts. Try again in 15 minutes.'), {
              statusCode: 429,
            });
          }

          const explicitApproverId =
            req.body.approver_id || req.body.manager_id || req.body.user_id;

          let user: PinApproverCandidate | undefined;
          if (preVerifiedStatusApprover) {
            const candidate = db
              .prepare(
                "SELECT id, role, pin_hash, is_active FROM users WHERE id = ? AND role IN ('owner', 'manager')",
              )
              .get(preVerifiedStatusApprover.id) as
              | { id: string; role: string; pin_hash: string | null; is_active: number }
              | undefined;
            if (
              candidate &&
              candidate.is_active === 1 &&
              candidate.pin_hash === preVerifiedStatusApprover.verifiedPinHash &&
              hasRole(candidate.role, ROLE_ACCESS.ownerManager) &&
              hasPermission(candidate.id, 'orders.status.update') &&
              (status !== 'cancelled' || hasPermission(candidate.id, 'orders.item.cancel')) &&
              (!paymentBlocksCompletion || hasPermission(candidate.id, 'payments.take')) &&
              (!explicitApproverId || candidate.id === explicitApproverId)
            ) {
              user = { id: candidate.id, role: candidate.role, pin_hash: candidate.pin_hash };
            }
          }

          if (!user) {
            checkPinRateLimit(rateLimitKey);
            throw Object.assign(new Error('Invalid manager PIN'), { statusCode: 403 });
          }
          clearPinRateLimit(rateLimitKey);
          approvedByUserId = user.id;
        }

        const kitchenItemIds =
          status === 'cancelled' ? kitchenNoticeItemIds(currentOrder, orderLines) : [];
        switch (status) {
          case 'preparing':
            db.prepare(
              'UPDATE orders SET status = ?, cooking_started_at = ?, updated_at = ? WHERE id = ?',
            ).run(status, nowStr, nowStr, req.params.id);
            break;

          case 'ready':
            db.prepare(
              'UPDATE orders SET status = ?, ready_at = ?, updated_at = ? WHERE id = ?',
            ).run(status, nowStr, nowStr, req.params.id);
            break;

          case 'served':
            db.prepare(
              'UPDATE orders SET status = ?, served_at = ?, updated_at = ? WHERE id = ?',
            ).run(status, nowStr, nowStr, req.params.id);
            break;

          case 'completed':
            db.prepare(
              'UPDATE orders SET status = ?, completed_at = ?, updated_at = ? WHERE id = ?',
            ).run(status, nowStr, nowStr, req.params.id);
            db.prepare(`
            UPDATE order_items SET status = 'served', updated_at = ?
            WHERE order_id = ? AND status IN ('pending', 'preparing', 'ready')
          `).run(nowStr, req.params.id);
            if (currentOrder.table_id) {
              releaseTableIfUnoccupied(db, currentOrder.table_id, nowStr);
            }
            break;

          case 'cancelled': {
            // Lines nobody prepared go back to stock; unreleased orders never deducted any.
            for (const line of orderLines) {
              if (
                line.status === 'pending' ||
                (isServedReadyMadeLine(line) && !hasRecordedPayment)
              ) {
                cancelOrderItemAndRestoreStock(
                  db,
                  line,
                  authUser.userId,
                  reason || 'Order cancelled',
                  { skipStockRestore: isUnreleasedOrderRow(currentOrder) },
                );
              }
            }

            db.prepare(`
            UPDATE order_items SET status = 'cancelled', updated_at = ?
            WHERE order_id = ? AND status NOT IN ('cancelled', 'voided', 'void_adjustment', 'refunded')
          `).run(nowStr, req.params.id);

            db.prepare(
              'UPDATE orders SET status = ?, cancelled_at = ?, cancellation_reason = ?, updated_at = ? WHERE id = ?',
            ).run(status, nowStr, reason, nowStr, req.params.id);
            // Only free table if explicitly requested (default: true for backward compatibility)
            if (currentOrder.table_id && free_table !== false) {
              releaseTableIfUnoccupied(db, currentOrder.table_id, nowStr);
            }
            break;
          }
        }

        recordOrderAudit(db, {
          orderId: req.params.id as string,
          actorUserId: authUser.userId,
          action: 'status_changed',
          details: {
            from: currentOrder.status,
            to: status,
            ...(approvedByUserId && {
              actor_user_id: authUser.userId,
              approved_by: approvedByUserId,
              overridden_safeguards: overriddenSafeguards,
              bill_ids: evaluatedBills.map((b) => b.id),
              outstanding_amount: roundCurrency(totalOutstandingMinor / minorFactor),
              outstanding_amounts: evaluatedBills.map((b) => ({
                bill_id: b.id,
                outstanding_amount: roundCurrency(b.unpaidBalanceMinor / minorFactor),
                collected_amount: roundCurrency(b.effectiveCollectedMinor / minorFactor),
              })),
              collected_amount: roundCurrency(totalCollectedMinor / minorFactor),
              ...(kitchenBlocksCompletion
                ? { undelivered_items: undeliveredKitchenItems.map((i) => i.product_name) }
                : {}),
            }),
            ...(status === 'cancelled' && reason ? { reason } : {}),
          },
        });

        const updatedOrder = parseRowJson(
          db.prepare('SELECT * FROM orders WHERE id = ?').get(req.params.id),
        ) as any;
        const orderItems = attachEffectiveAddons(
          db,
          db
            .prepare('SELECT * FROM order_items WHERE order_id = ?')
            .all(req.params.id)
            .map(parseItemJson) as any[],
        );
        const tableRow2 = updatedOrder.table_id
          ? (db.prepare('SELECT * FROM tables WHERE id = ?').get(updatedOrder.table_id) as any)
          : null;
        const table = tableRow2 ? { ...tableRow2, name: tableRow2.number } : null;
        return { updatedOrder, orderItems, table, kitchenItemIds, changed: true };
      });

      if (changed) {
        if (isUnreleasedOrderRow(updatedOrder)) {
          notifyOrderUpdated();
        } else {
          notifyKdsUpdate();
        }
      }

      res.json({
        order: Object.assign({}, updatedOrder, { items: orderItems, table }),
        ...(status === 'cancelled'
          ? kitchenCancellationFields(getDatabase(), updatedOrder.id, kitchenItemIds)
          : {}),
      });
    } catch (error: any) {
      res.locals.postHogError = error;
      console.error('[API] Internal error:', error);
      res.status(error.statusCode || 500).json({
        error: error.statusCode ? error.message : 'Internal server error',
        ...(error.code ? { code: error.code } : {}),
      });
    }
  }),
);

router.patch(
  '/:id/customer',
  orderWriteRateLimit,
  requirePermission('orders.customer.update'),
  (req: Request, res: Response) => {
    try {
      const db = getDatabase();
      const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(req.params.id) as any;
      if (!order) {
        return res.status(404).json({ error: 'Order not found' });
      }

      const { customer_id } = req.body;

      // Validate customer exists if providing one
      if (customer_id) {
        const customer = db
          .prepare(
            'SELECT * FROM customers WHERE id = ? AND is_active = 1 AND anonymized_at IS NULL',
          )
          .get(customer_id);
        if (!customer) {
          return res.status(404).json({ error: 'Customer not found' });
        }
      }

      const nowStr = now();
      const actorId = String((req as Request & { user?: { userId?: string } }).user?.userId || '');
      const updatedOrder = withTxn(() => {
        const currentOrder = db.prepare('SELECT * FROM orders WHERE id = ?').get(req.params.id) as
          | EditableOrderRow
          | undefined;
        if (!currentOrder) {
          throw Object.assign(new Error('Order not found'), { statusCode: 404 });
        }
        if (['completed', 'cancelled'].includes(currentOrder.status)) {
          throw Object.assign(
            new Error('Cannot update customer on a completed or cancelled order'),
            { statusCode: 400 },
          );
        }
        assertScheduledOrderUnpaidForEdit(db, req.params.id as string, currentOrder);

        const blockingBill = db
          .prepare(
            `SELECT id FROM bills
             WHERE order_id = ?
               AND (
                 split_group_id IS NOT NULL
                 OR payment_status IN ('paid', 'partial', 'partially_paid', 'partially_refunded', 'refunded')
                 OR COALESCE(paid_amount, 0) > 0
               )
             LIMIT 1`,
          )
          .get(req.params.id);
        if (blockingBill) {
          throw Object.assign(
            new Error('Cannot change customer once a bill has payments, a split, or a refund'),
            { statusCode: 409 },
          );
        }

        const oldCustomer = currentOrder.customer_id
          ? ((db.prepare('SELECT * FROM customers WHERE id = ?').get(currentOrder.customer_id) as
              | Customer
              | undefined) ?? null)
          : null;
        const customer = customer_id
          ? ((db
              .prepare(
                'SELECT * FROM customers WHERE id = ? AND is_active = 1 AND anonymized_at IS NULL',
              )
              .get(customer_id) as (Customer & { id: string }) | undefined) ?? null)
          : null;
        if (customer_id && !customer) {
          throw Object.assign(new Error('Customer not found'), { statusCode: 404 });
        }

        const tenantInfo = {
          country: getSettingValue('country') || '',
          business_type: getSettingValue('business_type') || 'restaurant',
          state_code: getSettingValue('state_code') || '',
          currency: getTenantCurrency(),
          taxes_enabled: getSettingValue('taxes_enabled') === 'true',
        };

        if (tenantInfo.taxes_enabled) {
          const oldRegNum =
            oldCustomer?.taxRegistrationNumber || oldCustomer?.tax_registration_number;
          const oldCustomerState = oldCustomer?.customer_state_code ?? undefined;
          const oldIsB2B = Boolean(oldRegNum && oldCustomerState);
          const newRegNum = customer?.taxRegistrationNumber || customer?.tax_registration_number;
          const newCustomerState = customer?.customer_state_code ?? undefined;
          const newIsB2B = Boolean(newRegNum && newCustomerState);
          const customerTaxContextUnchanged =
            oldIsB2B === newIsB2B && (oldCustomerState ?? null) === (newCustomerState ?? null);

          const itemRows = db
            .prepare('SELECT * FROM order_items WHERE order_id = ? ORDER BY rowid ASC')
            .all(req.params.id) as Array<{
            id: number;
            product_id: string | null;
            subtotal: number | null;
            status: string | null;
            tax_snapshot: string | null;
          }>;
          const activeItemRows = itemRows.filter(
            (item) =>
              item.status === null ||
              item.status === undefined ||
              !isTerminalItemStatus(item.status),
          );
          const allActiveItemsHaveValidTaxSnapshot =
            activeItemRows.length > 0 &&
            activeItemRows.every((item) => {
              if (!item.tax_snapshot) return false;
              try {
                const parsed =
                  typeof item.tax_snapshot === 'string'
                    ? JSON.parse(item.tax_snapshot)
                    : item.tax_snapshot;
                return Boolean(
                  parsed &&
                  typeof parsed === 'object' &&
                  Array.isArray(parsed.lines) &&
                  parsed.lines[0]?.categoryId,
                );
              } catch {
                return false;
              }
            });

          if (!(customerTaxContextUnchanged && allActiveItemsHaveValidTaxSnapshot)) {
            const updateItemTax = db.prepare(
              `UPDATE order_items
               SET tax_amount = ?, tax_breakdown = ?, tax_snapshot = ?, tax_type = ?, total = ?, updated_at = ?
               WHERE id = ?`,
            );
            for (const item of activeItemRows) {
              if (!item.tax_snapshot) continue;
              let savedSnapshot: {
                packId?: string;
                packVersion?: string;
                lines?: Array<{
                  categoryId?: string | null;
                  categorySource?: string;
                  taxBehavior?: 'exclusive' | 'inclusive' | 'exempt';
                }>;
                merchantOverridesApplied?: unknown[];
              } | null = null;
              try {
                savedSnapshot =
                  typeof item.tax_snapshot === 'string'
                    ? JSON.parse(item.tax_snapshot)
                    : item.tax_snapshot;
              } catch {
                continue;
              }
              const savedLine = Array.isArray(savedSnapshot?.lines) ? savedSnapshot.lines[0] : null;
              const itemPack = getCountryPackByVersion(
                savedSnapshot?.packId,
                savedSnapshot?.packVersion,
                tenantInfo.country,
              );
              if (
                !savedLine?.categoryId ||
                !itemPack ||
                (savedSnapshot?.packId && itemPack.id !== savedSnapshot.packId) ||
                !itemPack.categories.some((cat) => cat.id === savedLine.categoryId)
              ) {
                continue;
              }
              const effectiveProduct: Parameters<typeof calculateItemTax>[1] = {
                tax_type: 'exclusive',
                tax_rate: 0,
                tax_category_id: savedLine.categoryId,
                tax_category: savedLine.categoryId,
                tax_behavior: savedLine.taxBehavior || 'country_default',
              };
              const itemSubtotal = Number(item.subtotal || 0);
              const taxResult = calculateItemTax(
                tenantInfo,
                effectiveProduct,
                itemSubtotal,
                customer,
                itemPack,
              );
              if (
                taxResult.tax_snapshot &&
                Array.isArray((taxResult.tax_snapshot as { lines?: unknown[] }).lines) &&
                (taxResult.tax_snapshot as { lines: Array<Record<string, unknown>> }).lines[0]
              ) {
                if (savedLine.categorySource) {
                  (
                    taxResult.tax_snapshot as { lines: Array<Record<string, unknown>> }
                  ).lines[0].categorySource = savedLine.categorySource;
                }
                if (Array.isArray(savedSnapshot?.merchantOverridesApplied)) {
                  (taxResult.tax_snapshot as Record<string, unknown>).merchantOverridesApplied =
                    savedSnapshot.merchantOverridesApplied;
                }
              }
              const itemTotal =
                itemSubtotal + (taxResult.tax_type === 'inclusive' ? 0 : taxResult.tax_amount);
              const itemTaxSnapshotJson = taxResult.tax_snapshot
                ? JSON.stringify(taxResult.tax_snapshot)
                : null;
              updateItemTax.run(
                taxResult.tax_amount,
                JSON.stringify(taxResult.tax_breakdown),
                itemTaxSnapshotJson,
                taxResult.tax_type,
                itemTotal,
                nowStr,
                item.id,
              );
            }
          }
        }

        const totals = calculateOrderTotals(db, req.params.id as string);
        const decimals = getCurrencyFractionDigits(tenantInfo.currency);
        const discountAmount = resolveOrderLevelDiscountAmount(
          currentOrder,
          totals.subtotal,
          decimals,
          customer,
        );

        const engineCharges = resolveEngineCharges(currentOrder, totals.subtotal, discountAmount);
        const { taxRollup, total, roundOff } = recomputeOrderTotals({
          tenantInfo,
          chargeContext: currentOrder,
          customer,
          totals,
          discountAmount,
          taxScaling: 'when-discounted',
          appliedCharges: engineCharges ? engineCharges.appliedCharges : null,
          chargeColumnOverrides: engineCharges?.chargeColumnOverrides,
        });
        const syncedServiceCharge = engineCharges
          ? engineCharges.columns.service_charge
          : Number(currentOrder.service_charge || 0);
        const syncedPackagingCharge = engineCharges
          ? engineCharges.columns.packaging_charge
          : Number(currentOrder.packaging_charge || 0);
        const syncedChargesJson = engineCharges
          ? engineCharges.chargesJson
          : (currentOrder.charges_breakdown ?? null);

        db.prepare(
          `UPDATE orders
           SET customer_id = ?, subtotal = ?, tax_amount = ?, tax_breakdown = ?, tax_snapshot = ?,
               discount_amount = ?, service_charge = ?, packaging_charge = ?, charges_breakdown = ?,
               total = ?, round_off = ?, updated_at = ?
           WHERE id = ?`,
        ).run(
          customer?.id ?? null,
          totals.subtotal,
          taxRollup.taxAmount,
          JSON.stringify(taxRollup.breakdowns),
          taxRollup.snapshotJson,
          discountAmount,
          syncedServiceCharge,
          syncedPackagingCharge,
          syncedChargesJson,
          total,
          roundOff,
          nowStr,
          req.params.id,
        );

        // Keep every unpaid guest check attached to the same customer.
        db.prepare(
          "UPDATE bills SET customer_id = ?, updated_at = ? WHERE order_id = ? AND payment_status IN ('unpaid', 'partial', 'partially_paid')",
        ).run(customer?.id ?? null, nowStr, req.params.id);

        syncUnpaidBillsForOrder(
          db,
          req.params.id as string,
          {
            subtotal: totals.subtotal,
            taxAmount: taxRollup.taxAmount,
            taxBreakdown: JSON.stringify(taxRollup.breakdowns),
            taxSnapshot: taxRollup.snapshotJson,
            discountAmount,
            deliveryCharge: Number(currentOrder.delivery_charge || 0),
            packagingCharge: syncedPackagingCharge,
            serviceCharge: syncedServiceCharge,
            chargesBreakdown: syncedChargesJson,
            total,
          },
          tenantInfo.country,
        );

        if (actorId) {
          recordOrderAudit(db, {
            orderId: req.params.id as string,
            actorUserId: actorId,
            action: 'customer_updated',
            details: {
              previous_customer_id: currentOrder.customer_id || null,
              customer_id: customer?.id ?? null,
            },
          });
        }

        return parseRowJson(
          db.prepare('SELECT * FROM orders WHERE id = ?').get(req.params.id),
        ) as any;
      });

      const customer = updatedOrder.customer_id
        ? db.prepare('SELECT * FROM customers WHERE id = ?').get(updatedOrder.customer_id)
        : null;

      notifyOrderUpdated();

      res.json({ order: { ...updatedOrder, customer } });
    } catch (error: unknown) {
      res.locals.postHogError = error;
      const err = error as { statusCode?: number; message?: string; code?: string };
      console.error('[API] Internal error:', err);
      res.status(err.statusCode || 500).json({
        error: err.statusCode ? err.message : 'Internal server error',
        ...(err.code ? { code: err.code } : {}),
      });
    }
  },
);

router.patch(
  '/:id/convert-to-takeaway',
  orderWriteRateLimit,
  requirePermission('orders.create'),
  (req: Request, res: Response) => {
    try {
      const db = getDatabase();
      const nowStr = now();
      const actorId = String((req as Request & { user?: { userId?: string } }).user?.userId || '');

      withTxn(() => {
        const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(req.params.id) as any;
        if (!order) {
          throw Object.assign(new Error('Order not found'), { statusCode: 404 });
        }
        if (order.type !== 'dine_in') {
          throw Object.assign(new Error('Only dine-in orders can be converted to takeaway'), {
            statusCode: 400,
          });
        }
        if (['completed', 'cancelled'].includes(order.status)) {
          throw Object.assign(new Error('Cannot convert a completed or cancelled order'), {
            statusCode: 400,
          });
        }
        assertScheduledOrderUnpaidForEdit(db, req.params.id as string, order);
        const bills = db
          .prepare('SELECT * FROM bills WHERE order_id = ? ORDER BY id')
          .all(req.params.id) as Array<{
          id: number;
          split_group_id: string | null;
          payment_status: string;
          paid_amount: number | null;
        }>;
        if (
          bills.some((bill) => bill.split_group_id !== null && bill.split_group_id !== undefined)
        ) {
          throw Object.assign(new Error('A split dine-in check cannot be converted to takeaway'), {
            statusCode: 409,
          });
        }
        if (
          bills.some((bill) =>
            ['paid', 'partially_refunded', 'refunded'].includes(bill.payment_status),
          )
        ) {
          throw Object.assign(new Error('Cannot convert an order with a paid or refunded bill'), {
            statusCode: 409,
          });
        }

        // Charges are defined per order type, so converting re-resolves them
        // against 'takeaway'. The dine-in breakdown is deliberately not carried
        // forward: its waivers belong to a charge set the takeaway order no longer
        // uses, and a takeaway order that configures no charge must end at zero
        // rather than keep the dine-in fee.
        const totals = calculateOrderTotals(db, req.params.id as string);
        const discountAmount = Number(order.discount_amount || 0);
        const engineCharges = resolveEngineCharges(
          { ...order, type: 'takeaway', charges_breakdown: null },
          totals.subtotal,
          discountAmount,
        );
        const syncedServiceCharge = engineCharges ? engineCharges.columns.service_charge : 0;
        const syncedPackagingCharge = engineCharges ? engineCharges.columns.packaging_charge : 0;
        const syncedChargesJson = engineCharges ? engineCharges.chargesJson : '[]';

        const tenantInfo = {
          country: getSettingValue('country') || '',
          business_type: getSettingValue('business_type') || 'restaurant',
          state_code: getSettingValue('state_code') || '',
          currency: getTenantCurrency(),
          taxes_enabled: getSettingValue('taxes_enabled') === 'true',
        };
        const customer = order.customer_id
          ? (db
              .prepare('SELECT * FROM customers WHERE id = ?')
              .get(order.customer_id) as Customer | null)
          : null;

        // The order type changed, so tax, rounding and the payable total are all
        // stale until they are recomputed from the item data.
        const { taxRollup, total, roundOff } = recomputeOrderTotals({
          tenantInfo,
          chargeContext: {
            ...order,
            service_charge: syncedServiceCharge,
            packaging_charge: syncedPackagingCharge,
          },
          customer,
          totals,
          discountAmount,
          taxScaling: 'when-discounted',
          appliedCharges: engineCharges ? engineCharges.appliedCharges : [],
          chargeColumnOverrides: engineCharges?.chargeColumnOverrides,
        });

        const { total: roundedOrderTotal } = applyPayableRounding(
          total,
          getActiveCountryPack(tenantInfo.country),
          tenantInfo.currency,
        );
        const collected = bills.reduce((sum, bill) => sum + Number(bill.paid_amount || 0), 0);
        if (roundedOrderTotal < collected) {
          throw Object.assign(
            new Error('Cannot convert order below already collected payment amount'),
            { statusCode: 409, diagnosticCode: 'below_collected_funds' },
          );
        }

        db.prepare(`
        UPDATE orders SET type = 'takeaway', table_id = NULL, subtotal = ?, tax_amount = ?, tax_breakdown = ?,
          tax_snapshot = ?, service_charge = ?, packaging_charge = ?, charges_breakdown = ?,
          total = ?, round_off = ?, updated_at = ? WHERE id = ?
      `).run(
          totals.subtotal,
          taxRollup.taxAmount,
          JSON.stringify(taxRollup.breakdowns),
          taxRollup.snapshotJson,
          syncedServiceCharge,
          syncedPackagingCharge,
          syncedChargesJson,
          total,
          roundOff,
          nowStr,
          req.params.id,
        );

        syncUnpaidBillsForOrder(
          db,
          req.params.id as string,
          {
            subtotal: totals.subtotal,
            taxAmount: taxRollup.taxAmount,
            taxBreakdown: JSON.stringify(taxRollup.breakdowns),
            taxSnapshot: taxRollup.snapshotJson,
            discountAmount,
            deliveryCharge: Number(order.delivery_charge || 0),
            packagingCharge: syncedPackagingCharge,
            serviceCharge: syncedServiceCharge,
            chargesBreakdown: syncedChargesJson,
            total,
          },
          tenantInfo.country,
        );

        if (actorId) {
          recordOrderAudit(db, {
            orderId: req.params.id as string,
            actorUserId: actorId,
            action: 'converted_to_takeaway',
            details: {
              from_type: order.type,
              to_type: 'takeaway',
              ...(order.table_id ? { previous_table_id: order.table_id } : {}),
            },
          });
        }

        if (order.table_id) {
          releaseTableIfUnoccupied(db, order.table_id, nowStr);
        }
        return order.table_id;
      });

      const updatedOrder = parseRowJson(
        db.prepare('SELECT * FROM orders WHERE id = ?').get(req.params.id),
      ) as any;
      const orderItems = attachEffectiveAddons(
        db,
        db
          .prepare('SELECT * FROM order_items WHERE order_id = ?')
          .all(req.params.id)
          .map(parseItemJson) as any[],
      );

      notifyKdsUpdate();

      res.json({ order: Object.assign({}, updatedOrder, { items: orderItems, table: null }) });
    } catch (error: any) {
      res.locals.postHogError = error;
      console.error('[API] Internal error:', error);
      res.status(error.statusCode || 500).json({
        error: error.statusCode ? error.message : 'Internal server error',
        ...(error.diagnosticCode
          ? { code: error.diagnosticCode, display_code: error.diagnosticCode }
          : error.code
            ? { code: error.code }
            : {}),
      });
    }
  },
);

/** Refuses a discount or coupon change once money or a split has fixed the order's totals. */
function assertOrderDiscountable(
  db: ReturnType<typeof getDatabase>,
  orderId: string,
  currentOrder: EditableOrderRow,
): void {
  try {
    assertScheduledOrderUnpaidForEdit(db, orderId, currentOrder);
  } catch (err: unknown) {
    const typedErr = err as { statusCode?: number; message?: string };
    throw Object.assign(
      new Error(typedErr.message || 'Scheduled order edit locked after payment'),
      {
        statusCode: typedErr.statusCode || 409,
        diagnosticCode: 'paid',
        code: 'SCHEDULED_ORDER_PAID',
      },
    );
  }
  if (['completed', 'cancelled'].includes(currentOrder.status)) {
    throw Object.assign(new Error('Cannot apply discount to a completed or cancelled order'), {
      statusCode: 400,
      diagnosticCode: 'order_not_discountable',
    });
  }
  const splitBill = db
    .prepare('SELECT 1 FROM bills WHERE order_id = ? AND split_group_id IS NOT NULL LIMIT 1')
    .get(orderId);
  if (splitBill) {
    throw Object.assign(new Error('Discounts cannot be changed after a check has been split'), {
      statusCode: 409,
      diagnosticCode: 'split_check',
    });
  }
  const settledBill = db
    .prepare(
      `SELECT payment_status FROM bills WHERE order_id = ? AND payment_status IN ('paid', 'refunded', 'partially_refunded') LIMIT 1`,
    )
    .get(orderId) as { payment_status: string } | undefined;
  if (settledBill) {
    throw Object.assign(
      new Error(
        settledBill.payment_status === 'paid'
          ? 'Cannot apply discount to a paid bill'
          : 'Cannot apply discount to a refunded bill',
      ),
      {
        statusCode: 409,
        diagnosticCode: settledBill.payment_status === 'paid' ? 'paid' : 'refunded',
      },
    );
  }
}

export function sendOrderDiscountFailure(
  req: Request,
  res: Response,
  error: any,
  operationCommitted: boolean,
) {
  res.locals.postHogError = error;
  console.error('[API] Internal error:', error);
  const statusCode = error.statusCode || 500;
  const message = error.statusCode ? error.message : 'Internal server error';
  if (statusCode === 404 && !operationCommitted)
    return res.status(statusCode).json({ error: message });
  const point = operationCommitted
    ? 'fc.backend.order.discount.completion'
    : statusCode >= 500
      ? 'fc.backend.order.discount.persistence'
      : 'fc.backend.order.discount.validation';
  return res.status(statusCode).json({
    ...structuredOperationFailure(
      req,
      point,
      operationCommitted ? 'applied' : 'not_applied',
      message,
      operationCommitted ? undefined : error.diagnosticCode,
      undefined,
      { capture: !error.couponDetails },
    ),
    ...(error.code ? { code: error.code } : {}),
    ...(error.couponDetails ? { coupon: error.couponDetails } : {}),
  });
}

/** Writes one order-level discount, retotals the order and its open bill. Call in a transaction. */
export function writeOrderDiscount(
  db: ReturnType<typeof getDatabase>,
  input: {
    orderId: string;
    actorUserId: string;
    kitchenApproval?: [
      pin: unknown,
      clientIp: string,
      manager: Parameters<typeof checkKitchenDeliveryStatus>[5],
      approverId: string | undefined,
    ];
    resolve: (
      order: EditableOrderRow,
      subtotal: number,
      decimals: number,
    ) => { type: string | null; value: number | null; reason: string | null; amount: number };
    audit?: { action: string; details: Record<string, unknown> };
  },
) {
  const { orderId } = input;
  const [overridePin, clientIp, kitchenManager, approverId] = input.kitchenApproval ?? [];
  const tenantInfo = {
    country: getSettingValue('country') || '',
    business_type: getSettingValue('business_type') || 'restaurant',
    state_code: getSettingValue('state_code') || '',
    currency: getTenantCurrency(),
    taxes_enabled: getSettingValue('taxes_enabled') === 'true',
  };
  // Re-fetch and re-validate under transaction lock to prevent races with concurrent edits.
  const currentOrder = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId) as
    | EditableOrderRow
    | undefined;
  if (!currentOrder) {
    throw Object.assign(new Error('Order not found'), { statusCode: 404 });
  }
  assertOrderDiscountable(db, orderId, currentOrder);

  const customer = currentOrder.customer_id
    ? ((db.prepare('SELECT * FROM customers WHERE id = ?').get(currentOrder.customer_id) as
        | Customer
        | undefined) ?? null)
    : null;
  const currency = getTenantCurrency();
  const decimals = getCurrencyFractionDigits(currency);

  // Recalculate tax from item-level data to avoid compounding on repeated discount edits.
  // The fresh item sum is the only basis: it describes exactly the items the
  // tax is summed over, and the write below heals the stored column to match.
  const totals = calculateOrderTotals(db, orderId);

  const discount = input.resolve(currentOrder, totals.subtotal, decimals);
  const discountAmount = discount.amount;

  const engineCharges = resolveEngineCharges(currentOrder, totals.subtotal, discountAmount);
  const {
    taxRollup,
    total: newTotal,
    roundOff,
  } = recomputeOrderTotals({
    tenantInfo,
    chargeContext: currentOrder,
    customer,
    totals,
    discountAmount,
    taxScaling: 'when-discounted',
    appliedCharges: engineCharges ? engineCharges.appliedCharges : null,
    chargeColumnOverrides: engineCharges?.chargeColumnOverrides,
  });

  const syncedServiceCharge = engineCharges
    ? engineCharges.columns.service_charge
    : currentOrder.service_charge || 0;
  const syncedPackagingCharge = engineCharges
    ? engineCharges.columns.packaging_charge
    : currentOrder.packaging_charge || 0;
  const syncedChargesJson = engineCharges
    ? engineCharges.chargesJson
    : (currentOrder.charges_breakdown ?? null);

  db.prepare(`
        UPDATE orders SET subtotal = ?, discount_amount = ?, discount_type = ?, discount_value = ?,
          discount_reason = ?, tax_amount = ?, tax_breakdown = ?, tax_snapshot = ?, total = ?,
          service_charge = ?, packaging_charge = ?, charges_breakdown = ?, round_off = ?, updated_at = ? WHERE id = ?
      `).run(
    totals.subtotal,
    discountAmount,
    discount.type,
    discount.value,
    discount.reason,
    taxRollup.taxAmount,
    JSON.stringify(taxRollup.breakdowns),
    taxRollup.snapshotJson,
    newTotal,
    syncedServiceCharge,
    syncedPackagingCharge,
    syncedChargesJson,
    roundOff,
    now(),
    orderId,
  );

  // Sync discount to bill if it exists and is unpaid
  const existingBill = db
    .prepare('SELECT * FROM bills WHERE order_id = ? AND payment_status != ?')
    .get(orderId, 'paid') as any;
  if (existingBill) {
    const pack = getActiveCountryPack(tenantInfo.country);
    const { total: billTotal, adjustment: billRoundOff } = applyPayableRounding(
      newTotal,
      pack,
      currency,
    );
    const billPaidAmount = Number(existingBill.paid_amount || 0);
    if (billPaidAmount > 0 && billTotal < billPaidAmount) {
      throw Object.assign(new Error('Discount cannot reduce bill total below collected payments'), {
        statusCode: 409,
        diagnosticCode: 'below_collected_funds',
      });
    }
    const newBillBalance = Math.max(0, billTotal - billPaidAmount);
    const kitchenStatus = checkKitchenDeliveryStatus(
      db,
      orderId,
      overridePin,
      clientIp,
      existingBill.id,
      kitchenManager,
      approverId,
    );
    const isBillNowPaid = billPaidAmount > 0 && newBillBalance === 0 && kitchenStatus.allowed;
    db.prepare(`
          UPDATE bills SET subtotal = ?, discount_amount = ?, discount_type = ?, discount_value = ?,
            discount_reason = ?, tax_amount = ?, tax_breakdown = ?, tax_snapshot = ?, total = ?, balance = ?,
            service_charge = ?, packaging_charge = ?, charges_breakdown = ?, round_off = ?,
            updated_at = ?
          WHERE id = ?
        `).run(
      totals.subtotal,
      discountAmount,
      discount.type,
      discount.value,
      discount.reason,
      taxRollup.taxAmount,
      JSON.stringify(taxRollup.breakdowns),
      taxRollup.snapshotJson,
      billTotal,
      newBillBalance,
      syncedServiceCharge,
      syncedPackagingCharge,
      syncedChargesJson,
      billRoundOff,
      now(),
      existingBill.id,
    );
    if (isBillNowPaid) {
      completeExactBalanceSettlement(
        db,
        existingBill.id,
        billTotal,
        currency,
        now(),
        overridePin,
        clientIp,
        kitchenManager,
        approverId,
      );
    }
    if (kitchenStatus.overridden && isBillNowPaid) {
      recordOrderAudit(db, {
        orderId,
        actorUserId: input.actorUserId,
        action: 'kitchen_delivery_override',
        details: {
          manager_user_id: kitchenStatus.managerUserId,
          undelivered_count: kitchenStatus.count,
        },
      });
    }
  }

  if (input.audit) {
    recordOrderAudit(db, { orderId, actorUserId: input.actorUserId, ...input.audit });
  }

  const updatedOrder = parseRowJson(
    db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId),
  ) as any;
  return updatedOrder;
}

const handleOrderDiscount = asyncHandler(async (req: Request, res: Response) => {
  let operationCommitted = false;
  try {
    const db = getDatabase();
    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(req.params.id) as any;
    if (!order) {
      return res.status(404).json({ error: 'Order not found' });
    }
    assertOrderDiscountable(db, String(req.params.id), order);

    const {
      discount_type,
      discount_value,
      discount_reason,
      override_pin,
      approver_id,
      user_id,
      manager_id,
    } = req.body || {};
    const clientIp = req.ip || req.socket.remoteAddress || 'unknown';

    // Validate discount_type
    if (
      discount_value !== 0 &&
      (!discount_type || !['percentage', 'amount'].includes(discount_type))
    ) {
      return res
        .status(400)
        .json(
          structuredOperationFailure(
            req,
            'fc.backend.order.discount.validation',
            'not_applied',
            'discount_type must be "percentage" or "amount"',
            'invalid_type',
          ),
        );
    }

    // Validate discount_value is a non-negative finite number
    if (
      discount_value === undefined ||
      discount_value === null ||
      typeof discount_value !== 'number' ||
      discount_value < 0 ||
      !Number.isFinite(discount_value)
    ) {
      return res
        .status(400)
        .json(
          structuredOperationFailure(
            req,
            'fc.backend.order.discount.validation',
            'not_applied',
            'discount_value must be a non-negative number',
            'invalid_value',
          ),
        );
    }

    // Check if approval is required
    const suppliedApproverIds = [approver_id, manager_id, user_id]
      .filter((val) => val !== undefined && val !== null && String(val).trim() !== '')
      .map((val) => String(val).trim());
    if (new Set(suppliedApproverIds).size > 1) {
      return res.status(400).json({ error: 'Conflicting approver identifiers' });
    }
    const explicitApproverId = suppliedApproverIds[0];
    let approvedByUserId: string | undefined;
    let preVerifiedOrderDiscountPinHash: string | undefined;
    if (discount_value > 0) {
      const requiresApproval = getSettingValue('discount_requires_approval') === 'true';
      if (requiresApproval) {
        if (!override_pin) {
          return res.status(403).json({
            ...structuredOperationFailure(
              req,
              'fc.backend.order.discount.validation',
              'not_applied',
              'Manager PIN required for discounts',
            ),
            requiresApproval: true,
          });
        }
        const canonicalIp = normalizeIpForPinRateLimit(clientIp);
        const rateLimitKey = `pin:${canonicalIp}:discount`;
        if (isPinRateLimited(rateLimitKey)) {
          return res
            .status(429)
            .json(
              structuredOperationFailure(
                req,
                'fc.backend.order.discount.validation',
                'not_applied',
                'Too many PIN attempts. Try again in 15 minutes.',
              ),
            );
        }
        if (typeof override_pin !== 'string' || !/^\d{4,6}$/.test(override_pin)) {
          checkPinRateLimit(rateLimitKey);
          return res
            .status(403)
            .json(
              structuredOperationFailure(
                req,
                'fc.backend.order.discount.validation',
                'not_applied',
                'Invalid manager PIN',
              ),
            );
        }
        const candidateUsers = explicitApproverId
          ? (db
              .prepare(
                "SELECT id, role, pin_hash FROM users WHERE id = ? AND is_active = 1 AND role IN ('owner', 'manager') AND pin_hash IS NOT NULL",
              )
              .all(explicitApproverId) as PinApproverCandidate[])
          : (db
              .prepare(
                "SELECT id, role, pin_hash FROM users WHERE is_active = 1 AND role IN ('owner', 'manager') AND pin_hash IS NOT NULL",
              )
              .all() as PinApproverCandidate[]);

        const verifiedResult = await withPinVerificationLock(rateLimitKey, async () => {
          if (isPinRateLimited(rateLimitKey)) {
            return { rateLimited: true };
          }
          let user: PinApproverCandidate | undefined;
          for (const candidate of candidateUsers) {
            if (
              hasRole(candidate.role, ROLE_ACCESS.ownerManager) &&
              hasPermission(candidate.id, 'orders.discount.apply') &&
              (await verifyPinAsync(candidate.pin_hash, override_pin))
            ) {
              user = candidate;
              break;
            }
          }
          if (!user) {
            checkPinRateLimit(rateLimitKey);
            return { user: null };
          }
          clearPinRateLimit(rateLimitKey);
          return { user };
        });

        if (verifiedResult.rateLimited) {
          return res
            .status(429)
            .json(
              structuredOperationFailure(
                req,
                'fc.backend.order.discount.validation',
                'not_applied',
                'Too many PIN attempts. Try again in 15 minutes.',
              ),
            );
        }
        if (!verifiedResult.user) {
          return res
            .status(403)
            .json(
              structuredOperationFailure(
                req,
                'fc.backend.order.discount.validation',
                'not_applied',
                'Invalid manager PIN',
              ),
            );
        }
        approvedByUserId = verifiedResult.user.id;
        preVerifiedOrderDiscountPinHash = verifiedResult.user.pin_hash;
      }
    }

    let preVerifiedKitchenManager: { id: string; verifiedPinHash: string } | null = null;
    if (approvedByUserId && preVerifiedOrderDiscountPinHash) {
      preVerifiedKitchenManager = {
        id: approvedByUserId,
        verifiedPinHash: preVerifiedOrderDiscountPinHash,
      };
    } else if (override_pin) {
      const existingBill = db
        .prepare('SELECT id FROM bills WHERE order_id = ? AND payment_status != ?')
        .get(req.params.id, 'paid') as { id: string | number } | undefined;
      const initialKitchenStatus = checkKitchenDeliveryStatus(
        db,
        String(req.params.id),
        undefined,
        clientIp,
        existingBill?.id,
      );
      if (!initialKitchenStatus.allowed) {
        preVerifiedKitchenManager = await preVerifyKitchenDeliveryPin(
          db,
          override_pin,
          clientIp,
          explicitApproverId,
        );
      }
    }

    // Check discount mode
    if (discount_value > 0) {
      const discountMode = getSettingValue('discount_mode') || 'percentage';
      if (discountMode === 'none') {
        return res
          .status(400)
          .json(
            structuredOperationFailure(
              req,
              'fc.backend.order.discount.validation',
              'not_applied',
              'Discounts are disabled',
              'disabled',
            ),
          );
      }
      if (discountMode === 'flat' && discount_type === 'percentage') {
        return res
          .status(400)
          .json(
            structuredOperationFailure(
              req,
              'fc.backend.order.discount.validation',
              'not_applied',
              'Percentage discounts are disabled',
              'type_disabled',
            ),
          );
      }
      if (discountMode === 'percentage' && discount_type === 'amount') {
        return res
          .status(400)
          .json(
            structuredOperationFailure(
              req,
              'fc.backend.order.discount.validation',
              'not_applied',
              'Flat amount discounts are disabled',
              'type_disabled',
            ),
          );
      }
    }

    // Check against limits from settings (0 = no limit)
    if (discount_value > 0) {
      if (discount_type === 'percentage') {
        const maxPercentage = parseFloat(getSettingValue('discount_max_percentage') || '25');
        if (maxPercentage > 0 && discount_value > maxPercentage) {
          return res
            .status(400)
            .json(
              structuredOperationFailure(
                req,
                'fc.backend.order.discount.validation',
                'not_applied',
                `discount_value exceeds maximum percentage of ${maxPercentage}`,
                'limit_exceeded',
              ),
            );
        }
      } else if (discount_type === 'amount') {
        const maxAmount = parseFloat(getSettingValue('discount_max_amount') || '0');
        if (maxAmount > 0 && discount_value > maxAmount) {
          return res
            .status(400)
            .json(
              structuredOperationFailure(
                req,
                'fc.backend.order.discount.validation',
                'not_applied',
                `discount_value exceeds maximum amount of ${maxAmount}`,
                'limit_exceeded',
              ),
            );
        }
      }
    }
    // Wrap discount, tax recalculation, and bill sync in transaction.
    const result = withTxn(() => {
      if (approvedByUserId && preVerifiedOrderDiscountPinHash) {
        const approver = db
          .prepare(
            "SELECT id, role, pin_hash, is_active FROM users WHERE id = ? AND role IN ('owner', 'manager')",
          )
          .get(approvedByUserId) as
          | { id: string; role: string; pin_hash: string | null; is_active: number }
          | undefined;
        if (
          !approver ||
          approver.is_active !== 1 ||
          !hasRole(approver.role, ROLE_ACCESS.ownerManager) ||
          !hasPermission(approver.id, 'orders.discount.apply') ||
          approver.pin_hash !== preVerifiedOrderDiscountPinHash
        ) {
          throw Object.assign(new Error('Invalid manager PIN'), { statusCode: 403 });
        }
      }

      return writeOrderDiscount(db, {
        orderId: String(req.params.id),
        actorUserId: (req as any).user.userId,
        kitchenApproval: [override_pin, clientIp, preVerifiedKitchenManager, explicitApproverId],
        resolve: (currentOrder, subtotal, decimals) => {
          clearCouponForManualDiscount(db, currentOrder, discount_value, req.body.replace_coupon);
          let amount = 0;
          if (discount_value > 0) {
            amount =
              discount_type === 'percentage'
                ? (subtotal * discount_value) / 100
                : Math.min(discount_value, subtotal);
          }
          return {
            type: discount_value > 0 ? discount_type : null,
            value: discount_value > 0 ? discount_value : null,
            reason: discount_value > 0 ? discount_reason || null : null,
            amount: Number(amount.toFixed(decimals)),
          };
        },
        audit: {
          action: 'order_discount_applied',
          details: {
            discount_type,
            discount_value,
            ...(approvedByUserId && { approved_by: approvedByUserId }),
          },
        },
      });
    });
    operationCommitted = true;
    flushPendingExactBalanceAutomations();

    notifyOrderUpdated();
    res.json({ order: result });
  } catch (error: any) {
    return sendOrderDiscountFailure(req, res, error, operationCommitted);
  }
});

router.patch(
  '/:id/discount',
  orderWriteRateLimit,
  requirePermission('orders.discount.apply'),
  handleOrderDiscount,
);
router.post(
  '/:id/discount',
  orderWriteRateLimit,
  requirePermission('orders.discount.apply'),
  handleOrderDiscount,
);

const handleItemDiscount = asyncHandler(async (req: Request, res: Response) => {
  try {
    const db = getDatabase();
    const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(req.params.id) as any;
    if (!order) {
      return res.status(404).json({ error: 'Order not found' });
    }
    try {
      assertScheduledOrderUnpaidForEdit(db, req.params.id as string, order);
    } catch (err: unknown) {
      res.locals.postHogError = err;
      const typedErr = err as { statusCode?: number; message?: string; code?: string };
      return res.status(typedErr.statusCode || 409).json({
        error:
          typedErr.message ||
          'Item and financial edits are locked after payment is recorded on a scheduled order.',
        code: typedErr.code || 'SCHEDULED_ORDER_PAID',
      });
    }
    if (
      db
        .prepare('SELECT 1 FROM bills WHERE order_id = ? AND split_group_id IS NOT NULL LIMIT 1')
        .get(req.params.id)
    ) {
      return res
        .status(409)
        .json({ error: 'Discounts cannot be changed after a check has been split' });
    }

    const refundedBill = db
      .prepare(
        `SELECT 1 FROM bills WHERE order_id = ? AND payment_status IN ('refunded', 'partially_refunded') LIMIT 1`,
      )
      .get(req.params.id);
    if (refundedBill) {
      return res.status(409).json({ error: 'Cannot apply discount to a refunded bill' });
    }
    // Cannot apply discount to completed or cancelled orders
    if (['completed', 'cancelled'].includes(order.status)) {
      return res
        .status(400)
        .json({ error: 'Cannot apply discount to a completed or cancelled order' });
    }
    const paidBill = db
      .prepare(`SELECT 1 FROM bills WHERE order_id = ? AND payment_status = 'paid' LIMIT 1`)
      .get(req.params.id);
    if (paidBill) {
      return res.status(409).json({ error: 'Cannot apply discount to a paid bill' });
    }

    const item = db
      .prepare('SELECT * FROM order_items WHERE id = ? AND order_id = ?')
      .get(req.params.itemId, req.params.id) as any;
    if (!item) {
      return res.status(404).json({ error: 'Item not found' });
    }
    if (['cancelled', 'voided', 'void_adjustment', 'refunded'].includes(item.status)) {
      return res
        .status(400)
        .json({ error: 'Cannot apply discount to a cancelled, voided, or refunded item' });
    }

    const { discount_type, discount_value, override_pin, approver_id, user_id } = req.body;
    const clientIp = req.ip || req.socket.remoteAddress || 'unknown';

    // Validate discount_type
    if (!discount_type || !['percentage', 'amount'].includes(discount_type)) {
      return res.status(400).json({ error: 'discount_type must be "percentage" or "amount"' });
    }

    // Validate discount_value is a positive number
    if (
      discount_value === undefined ||
      discount_value === null ||
      typeof discount_value !== 'number' ||
      discount_value <= 0
    ) {
      return res.status(400).json({ error: 'discount_value must be a positive number' });
    }

    // Check if approval is required
    const suppliedApproverIds = [approver_id, req.body.manager_id, user_id]
      .filter((val) => val !== undefined && val !== null && String(val).trim() !== '')
      .map((val) => String(val).trim());
    if (new Set(suppliedApproverIds).size > 1) {
      return res.status(400).json({ error: 'Conflicting approver identifiers' });
    }
    const explicitApproverId = suppliedApproverIds[0];
    let approvedByUserId: string | undefined;
    let preVerifiedItemDiscountPinHash: string | undefined;
    const requiresApproval = getSettingValue('discount_requires_approval') === 'true';
    if (requiresApproval) {
      if (!override_pin) {
        return res
          .status(403)
          .json({ error: 'Manager PIN required for discounts', requiresApproval: true });
      }
      const canonicalIp = normalizeIpForPinRateLimit(clientIp);
      const rateLimitKey = `pin:${canonicalIp}:item-discount`;
      if (isPinRateLimited(rateLimitKey)) {
        return res.status(429).json({ error: 'Too many PIN attempts. Try again in 15 minutes.' });
      }
      if (typeof override_pin !== 'string' || !/^\d{4,6}$/.test(override_pin)) {
        checkPinRateLimit(rateLimitKey);
        return res.status(403).json({ error: 'Invalid manager PIN' });
      }
      const candidateUsers = explicitApproverId
        ? (db
            .prepare(
              "SELECT id, role, pin_hash FROM users WHERE id = ? AND is_active = 1 AND role IN ('owner', 'manager') AND pin_hash IS NOT NULL",
            )
            .all(explicitApproverId) as PinApproverCandidate[])
        : (db
            .prepare(
              "SELECT id, role, pin_hash FROM users WHERE is_active = 1 AND role IN ('owner', 'manager') AND pin_hash IS NOT NULL",
            )
            .all() as PinApproverCandidate[]);

      const verifiedResult = await withPinVerificationLock(rateLimitKey, async () => {
        if (isPinRateLimited(rateLimitKey)) {
          return { rateLimited: true };
        }
        let user: PinApproverCandidate | undefined;
        for (const candidate of candidateUsers) {
          if (
            hasRole(candidate.role, ROLE_ACCESS.ownerManager) &&
            hasPermission(candidate.id, 'orders.discount.apply') &&
            (await verifyPinAsync(candidate.pin_hash, override_pin))
          ) {
            user = candidate;
            break;
          }
        }
        if (!user) {
          checkPinRateLimit(rateLimitKey);
          return { user: null };
        }
        clearPinRateLimit(rateLimitKey);
        return { user };
      });

      if (verifiedResult.rateLimited) {
        return res.status(429).json({ error: 'Too many PIN attempts. Try again in 15 minutes.' });
      }
      if (!verifiedResult.user) {
        return res.status(403).json({ error: 'Invalid manager PIN' });
      }
      approvedByUserId = verifiedResult.user.id;
      preVerifiedItemDiscountPinHash = verifiedResult.user.pin_hash;
    }

    let preVerifiedKitchenManager: { id: string; verifiedPinHash: string } | null = null;
    if (approvedByUserId && preVerifiedItemDiscountPinHash) {
      preVerifiedKitchenManager = {
        id: approvedByUserId,
        verifiedPinHash: preVerifiedItemDiscountPinHash,
      };
    } else if (override_pin) {
      const existingBill = db
        .prepare('SELECT id FROM bills WHERE order_id = ? AND payment_status != ?')
        .get(req.params.id, 'paid') as { id: string | number } | undefined;
      const initialKitchenStatus = checkKitchenDeliveryStatus(
        db,
        String(req.params.id),
        undefined,
        clientIp,
        existingBill?.id,
      );
      if (!initialKitchenStatus.allowed) {
        preVerifiedKitchenManager = await preVerifyKitchenDeliveryPin(
          db,
          override_pin,
          clientIp,
          explicitApproverId,
        );
      }
    }

    // Check discount mode
    const discountMode = getSettingValue('discount_mode') || 'percentage';
    if (discountMode === 'none') {
      return res.status(400).json({ error: 'Discounts are disabled' });
    }
    if (discountMode === 'flat' && discount_type === 'percentage') {
      return res.status(400).json({ error: 'Percentage discounts are disabled' });
    }
    if (discountMode === 'percentage' && discount_type === 'amount') {
      return res.status(400).json({ error: 'Flat amount discounts are disabled' });
    }

    // BUG #14 FIX: Check item-level discount against max settings (0 = no limit)
    if (discount_type === 'percentage') {
      const maxPercentage = parseFloat(getSettingValue('discount_max_percentage') || '25');
      if (maxPercentage > 0 && discount_value > maxPercentage) {
        return res
          .status(400)
          .json({ error: `discount_value exceeds maximum percentage of ${maxPercentage}` });
      }
    } else if (discount_type === 'amount') {
      const maxAmount = parseFloat(getSettingValue('discount_max_amount') || '0');
      if (maxAmount > 0 && discount_value > maxAmount) {
        return res
          .status(400)
          .json({ error: `discount_value exceeds maximum amount of ${maxAmount}` });
      }
    }

    const currency = getTenantCurrency();
    const decimals = getCurrencyFractionDigits(currency);

    const updatedItem = withTxn(() => {
      if (approvedByUserId && preVerifiedItemDiscountPinHash) {
        const approver = db
          .prepare(
            "SELECT id, role, pin_hash, is_active FROM users WHERE id = ? AND role IN ('owner', 'manager')",
          )
          .get(approvedByUserId) as
          | { id: string; role: string; pin_hash: string | null; is_active: number }
          | undefined;
        if (
          !approver ||
          approver.is_active !== 1 ||
          !hasRole(approver.role, ROLE_ACCESS.ownerManager) ||
          !hasPermission(approver.id, 'orders.discount.apply') ||
          approver.pin_hash !== preVerifiedItemDiscountPinHash
        ) {
          throw Object.assign(new Error('Invalid manager PIN'), { statusCode: 403 });
        }
      }

      // Re-read current order and item under transaction lock to prevent financial state races
      const currentOrder = db.prepare('SELECT * FROM orders WHERE id = ?').get(req.params.id) as
        | EditableOrderRow
        | undefined;
      if (!currentOrder) {
        throw Object.assign(new Error('Order not found'), { statusCode: 404 });
      }
      try {
        assertScheduledOrderUnpaidForEdit(db, req.params.id as string, currentOrder);
      } catch (err: unknown) {
        const typedErr = err as { statusCode?: number; message?: string; code?: string };
        throw Object.assign(
          new Error(typedErr.message || 'Scheduled order edit locked after payment'),
          {
            statusCode: typedErr.statusCode || 409,
            code: typedErr.code || 'SCHEDULED_ORDER_PAID',
          },
        );
      }
      if (['completed', 'cancelled'].includes(currentOrder.status)) {
        throw Object.assign(new Error('Cannot apply discount to a completed or cancelled order'), {
          statusCode: 400,
        });
      }

      const splitBill = db
        .prepare('SELECT 1 FROM bills WHERE order_id = ? AND split_group_id IS NOT NULL LIMIT 1')
        .get(req.params.id);
      if (splitBill) {
        throw Object.assign(new Error('Discounts cannot be changed after a check has been split'), {
          statusCode: 409,
        });
      }

      const settledBill = db
        .prepare(
          `SELECT payment_status FROM bills WHERE order_id = ? AND payment_status IN ('paid', 'refunded', 'partially_refunded') LIMIT 1`,
        )
        .get(req.params.id) as { payment_status: string } | undefined;
      if (settledBill) {
        throw Object.assign(
          new Error(
            settledBill.payment_status === 'paid'
              ? 'Cannot apply discount to a paid bill'
              : 'Cannot apply discount to a refunded bill',
          ),
          {
            statusCode: 409,
          },
        );
      }

      const currentItem = db
        .prepare('SELECT * FROM order_items WHERE id = ? AND order_id = ?')
        .get(req.params.itemId, req.params.id) as OrderItemRow | undefined;
      if (!currentItem) {
        throw Object.assign(new Error('Item not found'), { statusCode: 404 });
      }
      if (['cancelled', 'voided', 'void_adjustment', 'refunded'].includes(currentItem.status)) {
        throw Object.assign(
          new Error('Cannot apply discount to a cancelled, voided, or refunded item'),
          { statusCode: 400 },
        );
      }

      // Calculate item discount amount using fresh quantity and addons
      const addonRows = db
        .prepare('SELECT price, quantity FROM order_item_addons WHERE order_item_id = ?')
        .all(currentItem.id) as { price: number; quantity?: number }[];
      const addonTotal = addonRows.reduce(
        (sum, addon) => sum + (addon.price || 0) * (addon.quantity || 1) * currentItem.quantity,
        0,
      );
      const freshItemBaseTotal = currentItem.unit_price * currentItem.quantity + addonTotal;

      let discountAmount: number;
      if (discount_type === 'percentage') {
        discountAmount = (freshItemBaseTotal * discount_value) / 100;
      } else {
        discountAmount = Math.min(discount_value, freshItemBaseTotal);
      }
      discountAmount = Number(discountAmount.toFixed(decimals));

      // Recalculate item subtotal after discount
      const newSubtotal = Math.max(0, freshItemBaseTotal - discountAmount);

      // Recalculate tax on discounted subtotal
      const product = db
        .prepare('SELECT * FROM products WHERE id = ?')
        .get(currentItem.product_id) as ProductRow | undefined;
      if (!product) {
        throw Object.assign(new Error('Product not found'), { statusCode: 404 });
      }
      const customer = currentOrder.customer_id
        ? ((db.prepare('SELECT * FROM customers WHERE id = ?').get(currentOrder.customer_id) as
            | Customer
            | undefined) ?? null)
        : null;
      const settings = db
        .prepare(
          "SELECT key, value FROM settings WHERE key IN ('country', 'business_type', 'state_code', 'taxes_enabled')",
        )
        .all() as { key: string; value: string }[];
      const settingsMap = Object.fromEntries(settings.map((s) => [s.key, s.value]));
      const tenantInfo = {
        country: settingsMap.country || '',
        business_type: settingsMap.business_type || 'restaurant',
        state_code: settingsMap.state_code || '',
        currency: getTenantCurrency(),
        taxes_enabled: settingsMap.taxes_enabled === 'true',
      };
      const taxResult = calculateItemTax(tenantInfo, product, newSubtotal, customer);
      const newTaxAmount = taxResult.tax_amount;
      const newTaxBreakdown = taxResult.tax_breakdown;
      const newTaxSnapshotJson = taxResult.tax_snapshot
        ? JSON.stringify(taxResult.tax_snapshot)
        : null;

      const newTotal = newSubtotal + (taxResult.tax_type === 'inclusive' ? 0 : newTaxAmount);

      // Update item with recalculated tax
      db.prepare(`
        UPDATE order_items SET discount_amount = ?,
          subtotal = ?, tax_amount = ?, tax_breakdown = ?, tax_snapshot = ?, tax_type = ?,
          total = ?, updated_at = ? WHERE id = ?
      `).run(
        discountAmount,
        newSubtotal,
        newTaxAmount,
        JSON.stringify(newTaxBreakdown),
        newTaxSnapshotJson,
        taxResult.tax_type,
        newTotal,
        now(),
        req.params.itemId,
      );

      // Update order totals excluding terminal items.
      const orderTotals = calculateOrderTotals(db, req.params.id as string);

      // Recalculate order-level discount on new subtotal (scale percentage; clamp flat amount)
      const newOrderDiscount = resolveOrderLevelDiscountAmount(
        currentOrder,
        orderTotals.subtotal,
        decimals,
      );

      // Recalculate tax on discounted subtotal
      const engineCharges = resolveEngineCharges(
        currentOrder,
        orderTotals.subtotal,
        newOrderDiscount,
      );
      const {
        taxRollup,
        total: orderTotal,
        roundOff,
      } = recomputeOrderTotals({
        tenantInfo,
        chargeContext: currentOrder,
        customer,
        totals: orderTotals,
        discountAmount: newOrderDiscount,
        taxScaling: 'when-discounted',
        appliedCharges: engineCharges ? engineCharges.appliedCharges : null,
        chargeColumnOverrides: engineCharges?.chargeColumnOverrides,
      });

      const syncedServiceCharge = engineCharges
        ? engineCharges.columns.service_charge
        : currentOrder.service_charge || 0;
      const syncedPackagingCharge = engineCharges
        ? engineCharges.columns.packaging_charge
        : currentOrder.packaging_charge || 0;
      const syncedChargesJson = engineCharges
        ? engineCharges.chargesJson
        : (currentOrder.charges_breakdown ?? null);

      db.prepare(`
        UPDATE orders SET subtotal = ?, tax_amount = ?, tax_breakdown = ?, tax_snapshot = ?, discount_amount = ?, total = ?,
          service_charge = ?, packaging_charge = ?, charges_breakdown = ?, round_off = ?, updated_at = ? WHERE id = ?
      `).run(
        orderTotals.subtotal,
        taxRollup.taxAmount,
        JSON.stringify(taxRollup.breakdowns),
        taxRollup.snapshotJson,
        newOrderDiscount,
        orderTotal,
        syncedServiceCharge,
        syncedPackagingCharge,
        syncedChargesJson,
        roundOff,
        now(),
        req.params.id,
      );

      // BUG #15 FIX: Sync item-level discount to bill
      const existingBill = db
        .prepare("SELECT * FROM bills WHERE order_id = ? AND payment_status != 'paid'")
        .get(req.params.id) as any;
      if (existingBill) {
        const pack = getActiveCountryPack(tenantInfo.country);
        const { total: billTotal, adjustment: billRoundOff } = applyPayableRounding(
          orderTotal,
          pack,
          currency,
        );
        const billPaidAmount = Number(existingBill.paid_amount || 0);
        if (billPaidAmount > 0 && billTotal < billPaidAmount) {
          throw Object.assign(
            new Error('Discount cannot reduce bill total below collected payments'),
            { statusCode: 409, diagnosticCode: 'below_collected_funds' },
          );
        }
        const newBillBalance = Math.max(0, billTotal - billPaidAmount);
        const kitchenStatus = checkKitchenDeliveryStatus(
          db,
          String(req.params.id),
          override_pin,
          clientIp,
          existingBill.id,
          preVerifiedKitchenManager,
          explicitApproverId,
        );
        const isBillNowPaid = billPaidAmount > 0 && newBillBalance === 0 && kitchenStatus.allowed;
        db.prepare(
          `UPDATE bills SET subtotal = ?, total = ?, balance = ?, tax_amount = ?, tax_breakdown = ?, tax_snapshot = ?, discount_amount = ?, service_charge = ?, packaging_charge = ?, charges_breakdown = ?, round_off = ?,
            updated_at = ? WHERE id = ?`,
        ).run(
          orderTotals.subtotal,
          billTotal,
          newBillBalance,
          taxRollup.taxAmount,
          JSON.stringify(taxRollup.breakdowns),
          taxRollup.snapshotJson,
          newOrderDiscount,
          syncedServiceCharge,
          syncedPackagingCharge,
          syncedChargesJson,
          billRoundOff,
          now(),
          existingBill.id,
        );
        if (isBillNowPaid) {
          completeExactBalanceSettlement(
            db,
            existingBill.id,
            billTotal,
            currency,
            now(),
            override_pin,
            clientIp,
            preVerifiedKitchenManager,
            explicitApproverId,
          );
        }
        if (kitchenStatus.overridden && isBillNowPaid) {
          recordOrderAudit(db, {
            orderId: req.params.id as string,
            orderItemId: req.params.itemId as string,
            actorUserId: (req as any).user.userId,
            action: 'kitchen_delivery_override',
            details: {
              manager_user_id: kitchenStatus.managerUserId,
              undelivered_count: kitchenStatus.count,
            },
          });
        }
      }

      recordOrderAudit(db, {
        orderId: req.params.id as string,
        orderItemId: req.params.itemId as string,
        actorUserId: (req as any).user.userId,
        action: 'item_discount_applied',
        details: {
          discount_type,
          discount_value,
          ...(approvedByUserId && { approved_by: approvedByUserId }),
        },
      });

      const updatedRow = db
        .prepare('SELECT * FROM order_items WHERE id = ?')
        .get(req.params.itemId) as Record<string, unknown>;
      return {
        ...updatedRow,
        edit_version: getOrderItemEditVersion(
          db,
          req.params.id as string,
          req.params.itemId as string,
        ),
      };
    });

    flushPendingExactBalanceAutomations();
    res.json({ item: updatedItem });
  } catch (error: any) {
    res.locals.postHogError = error;
    console.error('[API] Internal error:', error);
    res.status(error.statusCode || 500).json({
      error: error.statusCode ? error.message : 'Internal server error',
      ...(error.code ? { code: error.code } : {}),
    });
  }
});

router.patch(
  '/:id/items/:itemId/discount',
  orderWriteRateLimit,
  requirePermission('orders.discount.apply'),
  handleItemDiscount,
);
router.post(
  '/:id/items/:itemId/discount',
  orderWriteRateLimit,
  requirePermission('orders.discount.apply'),
  handleItemDiscount,
);

const handleItemPriceOverride = asyncHandler(async (req: Request, res: Response) => {
  try {
    const db = getDatabase();
    const currency = getTenantCurrency();
    const decimals = getCurrencyFractionDigits(currency);
    const override = parsePriceOverrideInput(req.body, decimals);
    const actorId = (req as Request & { user: { userId: string } }).user.userId;

    const updatedItem = withTxn(() => {
      const currentOrder = db.prepare('SELECT * FROM orders WHERE id = ?').get(req.params.id) as
        | EditableOrderRow
        | undefined;
      if (!currentOrder) {
        throw Object.assign(new Error('Order not found'), { statusCode: 404 });
      }
      if (['completed', 'cancelled'].includes(currentOrder.status)) {
        throw Object.assign(new Error('Cannot override prices on a completed or cancelled order'), {
          statusCode: 400,
        });
      }
      assertScheduledOrderUnpaidForEdit(db, req.params.id as string, currentOrder);

      const blockingBill = db
        .prepare(
          `SELECT payment_status, split_group_id, COALESCE(paid_amount, 0) AS paid_amount
           FROM bills WHERE order_id = ?
             AND (split_group_id IS NOT NULL
                  OR payment_status IN ('paid', 'partial', 'refunded', 'partially_refunded')
                  OR COALESCE(paid_amount, 0) > 0)
           LIMIT 1`,
        )
        .get(req.params.id);
      if (blockingBill) {
        throw Object.assign(
          new Error('Prices cannot be overridden once a bill has payments, a split, or a refund'),
          { statusCode: 409 },
        );
      }

      const currentItem = db
        .prepare('SELECT * FROM order_items WHERE id = ? AND order_id = ?')
        .get(req.params.itemId, req.params.id) as
        | (OrderItemRow & {
            price_overridden: number;
            original_unit_price: number | null;
            discount_amount: number | null;
          })
        | undefined;
      if (!currentItem) {
        throw Object.assign(new Error('Item not found'), { statusCode: 404 });
      }
      if (['cancelled', 'voided', 'void_adjustment', 'refunded'].includes(currentItem.status)) {
        throw Object.assign(new Error('Cannot override the price of a cancelled or voided item'), {
          statusCode: 400,
        });
      }
      const product = db
        .prepare('SELECT * FROM products WHERE id = ?')
        .get(currentItem.product_id) as ProductRow | undefined;
      if (!product) {
        throw Object.assign(new Error('Product not found'), { statusCode: 404 });
      }

      const addonRows = db
        .prepare('SELECT price, quantity FROM order_item_addons WHERE order_item_id = ?')
        .all(currentItem.id) as { price: number; quantity?: number }[];
      const addonTotal = addonRows.reduce(
        (sum, addon) => sum + (addon.price || 0) * (addon.quantity || 1) * currentItem.quantity,
        0,
      );
      const baseTotal = override.price * currentItem.quantity + addonTotal;
      // An existing item discount stays, capped so the line never goes negative.
      const itemDiscount = Number(
        Math.min(Number(currentItem.discount_amount || 0), baseTotal).toFixed(decimals),
      );
      const newSubtotal = Math.max(0, Number((baseTotal - itemDiscount).toFixed(decimals)));

      const customer = currentOrder.customer_id
        ? ((db.prepare('SELECT * FROM customers WHERE id = ?').get(currentOrder.customer_id) as
            | Customer
            | undefined) ?? null)
        : null;
      const settingsMap = Object.fromEntries(
        (
          db
            .prepare(
              "SELECT key, value FROM settings WHERE key IN ('country', 'business_type', 'state_code', 'taxes_enabled')",
            )
            .all() as { key: string; value: string }[]
        ).map((s) => [s.key, s.value]),
      );
      const tenantInfo = {
        country: settingsMap.country || '',
        business_type: settingsMap.business_type || 'restaurant',
        state_code: settingsMap.state_code || '',
        currency,
        taxes_enabled: settingsMap.taxes_enabled === 'true',
      };
      const taxResult = calculateItemTax(tenantInfo, product, newSubtotal, customer);
      const newTotal =
        newSubtotal + (taxResult.tax_type === 'inclusive' ? 0 : taxResult.tax_amount);
      const at = now();
      const originalUnitPrice = currentItem.price_overridden
        ? Number(currentItem.original_unit_price ?? currentItem.unit_price)
        : Number(currentItem.unit_price);

      db.prepare(
        `UPDATE order_items SET unit_price = ?, discount_amount = ?, subtotal = ?, tax_amount = ?,
           tax_breakdown = ?, tax_snapshot = ?, tax_type = ?, total = ?, updated_at = ? WHERE id = ?`,
      ).run(
        override.price,
        itemDiscount,
        newSubtotal,
        taxResult.tax_amount,
        JSON.stringify(taxResult.tax_breakdown),
        taxResult.tax_snapshot ? JSON.stringify(taxResult.tax_snapshot) : null,
        taxResult.tax_type,
        newTotal,
        at,
        currentItem.id,
      );
      markItemPriceOverridden(db, currentItem.id, {
        originalUnitPrice,
        reason: override.reason,
        actorUserId: actorId,
        at,
      });

      const orderTotals = calculateOrderTotals(db, req.params.id as string);
      const newOrderDiscount = resolveOrderLevelDiscountAmount(
        currentOrder,
        orderTotals.subtotal,
        decimals,
      );
      const engineCharges = resolveEngineCharges(
        currentOrder,
        orderTotals.subtotal,
        newOrderDiscount,
      );
      const {
        taxRollup,
        total: orderTotal,
        roundOff,
      } = recomputeOrderTotals({
        tenantInfo,
        chargeContext: currentOrder,
        customer,
        totals: orderTotals,
        discountAmount: newOrderDiscount,
        taxScaling: 'when-discounted',
        appliedCharges: engineCharges ? engineCharges.appliedCharges : null,
        chargeColumnOverrides: engineCharges?.chargeColumnOverrides,
      });
      const syncedServiceCharge = engineCharges
        ? engineCharges.columns.service_charge
        : currentOrder.service_charge || 0;
      const syncedPackagingCharge = engineCharges
        ? engineCharges.columns.packaging_charge
        : currentOrder.packaging_charge || 0;
      const syncedChargesJson = engineCharges
        ? engineCharges.chargesJson
        : (currentOrder.charges_breakdown ?? null);

      db.prepare(
        `UPDATE orders SET subtotal = ?, tax_amount = ?, tax_breakdown = ?, tax_snapshot = ?, discount_amount = ?, total = ?,
           service_charge = ?, packaging_charge = ?, charges_breakdown = ?, round_off = ?, updated_at = ? WHERE id = ?`,
      ).run(
        orderTotals.subtotal,
        taxRollup.taxAmount,
        JSON.stringify(taxRollup.breakdowns),
        taxRollup.snapshotJson,
        newOrderDiscount,
        orderTotal,
        syncedServiceCharge,
        syncedPackagingCharge,
        syncedChargesJson,
        roundOff,
        at,
        req.params.id,
      );

      // No payments exist (checked above), so an open bill simply takes the new total.
      const existingBill = db
        .prepare("SELECT id FROM bills WHERE order_id = ? AND payment_status != 'paid'")
        .get(req.params.id) as { id: number } | undefined;
      if (existingBill) {
        const pack = getActiveCountryPack(tenantInfo.country);
        const { total: billTotal, adjustment: billRoundOff } = applyPayableRounding(
          orderTotal,
          pack,
          currency,
        );
        db.prepare(
          `UPDATE bills SET subtotal = ?, total = ?, balance = ?, tax_amount = ?, tax_breakdown = ?, tax_snapshot = ?,
             discount_amount = ?, service_charge = ?, packaging_charge = ?, charges_breakdown = ?, round_off = ?,
             updated_at = ? WHERE id = ?`,
        ).run(
          orderTotals.subtotal,
          billTotal,
          billTotal,
          taxRollup.taxAmount,
          JSON.stringify(taxRollup.breakdowns),
          taxRollup.snapshotJson,
          newOrderDiscount,
          syncedServiceCharge,
          syncedPackagingCharge,
          syncedChargesJson,
          billRoundOff,
          at,
          existingBill.id,
        );
      }

      recordOrderAudit(db, {
        orderId: req.params.id as string,
        orderItemId: req.params.itemId as string,
        actorUserId: actorId,
        action: 'item_price_overridden',
        details: {
          original_unit_price: originalUnitPrice,
          previous_unit_price: Number(currentItem.unit_price),
          new_unit_price: override.price,
          reason: override.reason,
        },
      });

      const updatedRow = db
        .prepare('SELECT * FROM order_items WHERE id = ?')
        .get(req.params.itemId) as Record<string, unknown>;
      return {
        ...updatedRow,
        edit_version: getOrderItemEditVersion(
          db,
          req.params.id as string,
          req.params.itemId as string,
        ),
      };
    });

    notifyOrderUpdated();
    res.json({ item: updatedItem });
  } catch (error: unknown) {
    res.locals.postHogError = error;
    console.error('[API] Internal error:', error);
    const failure = error as { statusCode?: number; message?: string; code?: string };
    res.status(failure.statusCode || 500).json({
      error: failure.statusCode ? failure.message : 'Internal server error',
      ...(failure.code ? { code: failure.code } : {}),
    });
  }
});

router.patch(
  '/:id/items/:itemId/price',
  orderWriteRateLimit,
  requirePermission(ITEM_PRICE_OVERRIDE_PERMISSION),
  handleItemPriceOverride,
);

function getOrderItemEditVersion(
  db: ReturnType<typeof getDatabase>,
  orderId: string | number,
  itemId: string | number,
): number {
  const row = db
    .prepare(
      'SELECT COALESCE(MAX(id), 0) AS v FROM order_audit_log WHERE order_id = ? AND order_item_id = ?',
    )
    .get(orderId, itemId) as { v: number } | undefined;
  return Number(row?.v ?? 0);
}

function isOrderItemSuperseded(
  db: ReturnType<typeof getDatabase>,
  orderId: string | number,
  itemId: string | number,
): boolean {
  const rows = db
    .prepare(
      `SELECT details_json FROM order_audit_log WHERE order_id = ? AND order_item_id = ? AND action = 'item_edited'`,
    )
    .all(orderId, itemId) as { details_json: string | null }[];
  return rows.some((row) => {
    if (!row.details_json) return false;
    try {
      const parsed = JSON.parse(row.details_json) as { superseded?: unknown } | null;
      return parsed?.superseded === true;
    } catch {
      return false;
    }
  });
}

function normalizeReplacementForHash(replacement: unknown): Record<string, unknown> | null {
  if (!replacement || typeof replacement !== 'object' || Array.isArray(replacement)) {
    return null;
  }
  const r = replacement as Record<string, unknown>;
  const addons = Array.isArray(r.addons)
    ? r.addons.map((a) => {
        if (!a || typeof a !== 'object') return a;
        const addon = a as Record<string, unknown>;
        return {
          id: addon.id ?? null,
          name: addon.name ?? null,
          price: addon.price !== undefined ? Number(addon.price) : null,
          quantity: addon.quantity !== undefined ? Number(addon.quantity) : 1,
        };
      })
    : null;
  return {
    product_id: String(r.product_id ?? ''),
    quantity: Number(r.quantity),
    variant_id: r.variant_id ?? null,
    variant_selection: r.variant_selection ?? null,
    modifier_selection: r.modifier_selection ?? null,
    special_instructions:
      typeof r.special_instructions === 'string' ? r.special_instructions.trim() || null : null,
    addons,
  };
}

function buildOrderItemEditRequestHash(params: {
  orderId: string;
  itemId: string;
  expectedEditVersion: number;
  hasQuantity: boolean;
  quantity: unknown;
  replacement: unknown;
  reason: unknown;
}): string {
  const normalized = {
    operation: 'order.item.edit',
    order_id: String(params.orderId),
    item_id: String(params.itemId),
    expected_edit_version: params.expectedEditVersion,
    kind: params.hasQuantity ? 'quantity' : 'replacement',
    quantity: params.hasQuantity ? Number(params.quantity) : null,
    replacement: params.hasQuantity ? null : normalizeReplacementForHash(params.replacement),
    reason: typeof params.reason === 'string' ? params.reason.trim() || null : null,
  };
  return createHash('sha256').update(JSON.stringify(normalized)).digest('hex');
}

export function getAppliedItemDiscountDetails(
  db: ReturnType<typeof getDatabase>,
  itemId: string | number,
): { discount_type: 'percentage' | 'amount'; discount_value: number; approved_by?: string } | null {
  const auditRow = db
    .prepare(
      `SELECT details_json FROM order_audit_log WHERE order_item_id = ? AND action = 'item_discount_applied' ORDER BY id DESC LIMIT 1`,
    )
    .get(itemId) as { details_json: string | null } | undefined;
  if (!auditRow?.details_json) return null;
  try {
    const details = JSON.parse(auditRow.details_json) as {
      discount_type?: string;
      discount_value?: number;
      approved_by?: string;
    } | null;
    if (
      (details?.discount_type === 'percentage' || details?.discount_type === 'amount') &&
      typeof details.discount_value === 'number'
    ) {
      return {
        discount_type: details.discount_type,
        discount_value: details.discount_value,
        ...(typeof details.approved_by === 'string' ? { approved_by: details.approved_by } : {}),
      };
    }
  } catch {
    // Fall back to proportional scaling.
  }
  return null;
}

function resolveEditedItemDiscountAmount(
  db: ReturnType<typeof getDatabase>,
  oldItem: OrderItemRow,
  itemBaseTotal: number,
  newQuantity: number,
  oldQuantity: number,
  decimals: number,
  extraLineOnly = false,
): number {
  const existingDiscount = Number(oldItem.discount_amount || 0);
  if (existingDiscount <= 0) return 0;
  const details = getAppliedItemDiscountDetails(db, oldItem.id);
  if (details?.discount_type === 'percentage') {
    return Math.min(
      itemBaseTotal,
      Number(((itemBaseTotal * details.discount_value) / 100).toFixed(decimals)),
    );
  }
  if (details?.discount_type === 'amount') {
    if (extraLineOnly) return 0;
    return Math.min(itemBaseTotal, Number(details.discount_value.toFixed(decimals)));
  }
  if (extraLineOnly) return 0;
  const scaled =
    oldQuantity > 0 ? (existingDiscount * newQuantity) / oldQuantity : existingDiscount;
  return Math.min(itemBaseTotal, Number(scaled.toFixed(decimals)));
}

// Cancel or void an order item (frontend calls this)
router.patch(
  '/:orderId/items/:itemId/cancel',
  orderItemCancelRateLimit,
  asyncHandler(async (req: Request, res: Response) => {
    try {
      const orderId = String(req.params.orderId);
      const itemId = String(req.params.itemId);
      const { override_pin, reason } = req.body;

      // requireAuth (main/server.ts) already verified the token and attached
      // the user's current DB role to req.user — use that, not the JWT claim.
      const actorId = String((req as any).user?.userId || '');
      if (!actorId) return res.status(403).json({ error: 'Authentication required' });

      const db = getDatabase();
      // Look up pre-transaction rows for initial 404 validation.
      const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId) as any;
      if (!order) {
        return res.status(404).json({ error: 'Order not found' });
      }
      const item = db
        .prepare('SELECT * FROM order_items WHERE id = ? AND order_id = ?')
        .get(itemId, orderId) as any;
      if (!item) {
        return res.status(404).json({ error: 'Item not found in this order' });
      }

      const isItemVoidInProgress = itemRemovalIsVoid(order, item, actorId);
      const suppliedApproverIds = [req.body.approver_id, req.body.manager_id, req.body.user_id]
        .filter((val) => val !== undefined && val !== null && String(val).trim() !== '')
        .map((val) => String(val).trim());
      const managerId = suppliedApproverIds[0];
      let preVerifiedVoidApprover: { id: string; verifiedPinHash: string } | null = null;
      if (isItemVoidInProgress && override_pin && typeof override_pin === 'string') {
        const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
        const canonicalIp = normalizeIpForPinRateLimit(clientIp);
        const rateLimitKey = `pin:${canonicalIp}:item-void`;
        if (isPinRateLimited(rateLimitKey)) {
          return res.status(429).json({ error: 'Too many PIN attempts. Try again in 15 minutes.' });
        }
        if (!/^\d{4,6}$/.test(override_pin)) {
          checkPinRateLimit(rateLimitKey);
          return res.status(403).json({ error: 'Invalid manager PIN' });
        }
        if (new Set(suppliedApproverIds).size > 1) {
          return res.status(400).json({ error: 'Conflicting approver identifiers' });
        }
        const candidateUsers = managerId
          ? (db
              .prepare(
                "SELECT id, role, pin_hash, is_active FROM users WHERE id = ? AND role IN ('owner', 'manager') AND pin_hash IS NOT NULL AND is_active = 1",
              )
              .all(managerId) as {
              id: string;
              role: string;
              pin_hash: string;
              is_active: number;
            }[])
          : (db
              .prepare(
                "SELECT id, role, pin_hash, is_active FROM users WHERE role IN ('owner', 'manager') AND pin_hash IS NOT NULL AND is_active = 1",
              )
              .all() as { id: string; role: string; pin_hash: string; is_active: number }[]);

        const preVerifiedCandidate = await withPinVerificationLock(rateLimitKey, async () => {
          if (isPinRateLimited(rateLimitKey)) {
            return { rateLimited: true };
          }
          for (const candidate of candidateUsers) {
            if (
              hasRole(candidate.role, ROLE_ACCESS.ownerManager) &&
              hasPermission(candidate.id, 'orders.item.void')
            ) {
              if (await verifyPinAsync(candidate.pin_hash, override_pin)) {
                clearPinRateLimit(rateLimitKey);
                return {
                  approver: { id: candidate.id, verifiedPinHash: candidate.pin_hash },
                };
              }
            }
          }
          checkPinRateLimit(rateLimitKey);
          return { approver: null };
        });

        if (preVerifiedCandidate.rateLimited) {
          return res.status(429).json({ error: 'Too many PIN attempts. Try again in 15 minutes.' });
        }
        if (!preVerifiedCandidate.approver) {
          return res.status(403).json({ error: 'Invalid manager PIN' });
        }
        preVerifiedVoidApprover = preVerifiedCandidate.approver;
      }

      // Wrap item cancel and total recalculation in transaction.
      const result = withTxn(() => {
        const currentOrder = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId) as any;
        const currentItem = db
          .prepare('SELECT * FROM order_items WHERE id = ? AND order_id = ?')
          .get(itemId, orderId) as any;
        if (!currentItem || !currentOrder) {
          throw Object.assign(new Error('Item or order not found'), { statusCode: 404 });
        }
        const actor = db
          .prepare('SELECT id FROM users WHERE id = ? AND is_active = 1')
          .get(actorId) as { id: string } | undefined;
        if (!actor) {
          throw Object.assign(new Error('Authentication required'), { statusCode: 403 });
        }
        // Idempotent no-op for already-terminal items.
        if (['cancelled', 'voided', 'void_adjustment', 'refunded'].includes(currentItem.status)) {
          const terminalPermission =
            currentItem.status === 'cancelled' ? 'orders.item.cancel' : 'orders.item.void';
          if (!hasPermission(actorId, terminalPermission)) {
            throw Object.assign(new Error('Only owner or manager can cancel this item'), {
              statusCode: 403,
            });
          }
          const items = attachEffectiveAddons(
            db,
            db
              .prepare('SELECT * FROM order_items WHERE order_id = ?')
              .all(orderId)
              .map(parseItemJson) as any[],
          );
          return {
            updatedOrder: currentOrder,
            items,
            orderCancelled: currentOrder.status === 'cancelled',
            kitchenItemIds: [],
            changed: false,
          };
        }

        assertScheduledOrderUnpaidForEdit(db, orderId, currentOrder);

        if (orderHasRecordedPayment(db, orderId)) {
          throw Object.assign(new Error('Cannot cancel items on a paid or partially paid order'), {
            statusCode: 409,
          });
        }

        // Completed and cancelled orders are terminal.
        if (['completed', 'cancelled'].includes(currentOrder.status)) {
          throw Object.assign(new Error('Cannot cancel items on completed or cancelled orders'), {
            statusCode: 400,
          });
        }

        // Voiding items in preparation or already served requires manager PIN and records a void adjustment line.
        const isItemVoid = itemRemovalIsVoid(currentOrder, currentItem, actorId);
        const requiredPermission = isItemVoid ? 'orders.item.void' : 'orders.item.cancel';
        if (!hasPermission(actorId, requiredPermission)) {
          throw Object.assign(new Error('Only owner or manager can cancel this item'), {
            statusCode: 403,
          });
        }
        let approvedByUserId: string | undefined;
        if (isItemVoid) {
          if (!override_pin) {
            throw Object.assign(
              new Error('Manager PIN required to void an item already in progress'),
              { statusCode: 400 },
            );
          }

          const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
          const canonicalIp = normalizeIpForPinRateLimit(clientIp);
          // Rate-limit attempts per client rather than per item to prevent brute force attacks.
          const rateLimitKey = `pin:${canonicalIp}:item-void`;
          if (isPinRateLimited(rateLimitKey)) {
            throw Object.assign(new Error('Too many PIN attempts. Try again in 15 minutes.'), {
              statusCode: 429,
            });
          }

          let pinUser: any = null;
          if (preVerifiedVoidApprover) {
            const candidate = db
              .prepare(
                "SELECT id, role, pin_hash, is_active FROM users WHERE id = ? AND role IN ('owner', 'manager')",
              )
              .get(preVerifiedVoidApprover.id) as any;
            if (
              candidate &&
              candidate.is_active === 1 &&
              candidate.pin_hash === preVerifiedVoidApprover.verifiedPinHash &&
              hasRole(candidate.role, ROLE_ACCESS.ownerManager) &&
              hasPermission(candidate.id, 'orders.item.void') &&
              (!managerId || candidate.id === managerId)
            ) {
              pinUser = candidate;
            }
          }
          if (!pinUser) {
            checkPinRateLimit(rateLimitKey);
            throw Object.assign(new Error('Invalid manager PIN'), { statusCode: 403 });
          }
          clearPinRateLimit(rateLimitKey);
          approvedByUserId = pinUser.id;
        }

        const kitchenItemIds = kitchenNoticeItemIds(currentOrder, [currentItem]);
        if (isItemVoid) {
          // Record mirrored negative line to adjust bill total while preserving original item line.
          db.prepare(`
          INSERT INTO order_items (
            order_id, product_id, product_name, product_sku, unit_price, quantity,
            subtotal, tax_amount, tax_breakdown, tax_snapshot, tax_type, discount_amount, total,
            variant_selection, modifier_selection, requires_kitchen, status, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'void_adjustment', ?, ?)
        `).run(
            orderId,
            currentItem.product_id,
            `Void: ${currentItem.product_name}`,
            currentItem.product_sku,
            -currentItem.unit_price,
            currentItem.quantity,
            -currentItem.subtotal,
            -(currentItem.tax_amount || 0),
            invertTaxBreakdown(currentItem.tax_breakdown),
            invertTaxSnapshot(currentItem.tax_snapshot),
            currentItem.tax_type,
            -(currentItem.discount_amount || 0),
            -currentItem.total,
            currentItem.variant_selection,
            currentItem.modifier_selection,
            now(),
            now(),
          );
          // Mark item voided without restoring deducted inventory.
          db.prepare(
            "UPDATE order_items SET status = 'voided', voided_at = ?, updated_at = ? WHERE id = ?",
          ).run(now(), now(), itemId);
        } else {
          cancelOrderItemAndRestoreStock(db, currentItem, actorId, reason, {
            skipStockRestore: isUnreleasedOrderRow(currentOrder),
          });
        }

        // Recalculate order totals excluding terminal items.
        const orderTotals = calculateOrderTotals(db, orderId);
        const { activeItems, subtotal } = orderTotals;
        // BUG #13 FIX: Preserve order-level discount (scale percentage proportionally)
        const currency = getTenantCurrency();
        const decimals = getCurrencyFractionDigits(currency);
        const newDiscountAmount = resolveOrderLevelDiscountAmount(currentOrder, subtotal, decimals);

        const tenantInfo = {
          country: getSettingValue('country') || '',
          business_type: getSettingValue('business_type') || 'restaurant',
          state_code: getSettingValue('state_code') || '',
          currency: getTenantCurrency(),
          taxes_enabled: getSettingValue('taxes_enabled') === 'true',
        };
        const customer = currentOrder.customer_id
          ? (db
              .prepare('SELECT * FROM customers WHERE id = ?')
              .get(currentOrder.customer_id) as any)
          : null;
        // BUG #5 FIX: Correct round-off formula; BUG #24 FIX: include delivery_charge (was missing, causing total mismatch with bill generation)
        const engineCharges = resolveEngineCharges(currentOrder, subtotal, newDiscountAmount);
        const orderCancelled = activeItems.length === 0 && currentOrder.status !== 'cancelled';
        const chargeColumnOverrides =
          engineCharges && orderCancelled
            ? {
                ...(engineCharges.ownsServiceChargeColumn ? { service_charge: 0 } : {}),
                ...(engineCharges.ownsPackagingChargeColumn ? { packaging_charge: 0 } : {}),
              }
            : engineCharges?.chargeColumnOverrides;
        const syncedCharges = orderCancelled && engineCharges ? [] : engineCharges?.appliedCharges;
        const { taxRollup, total, roundOff } = recomputeOrderTotals({
          tenantInfo,
          chargeContext: currentOrder,
          customer,
          totals: orderTotals,
          discountAmount: newDiscountAmount,
          taxScaling: 'when-discounted',
          appliedCharges: syncedCharges ?? null,
          chargeColumnOverrides,
        });

        const syncedServiceCharge =
          orderCancelled && engineCharges?.ownsServiceChargeColumn
            ? 0
            : (engineCharges?.columns.service_charge ?? (currentOrder.service_charge || 0));
        const syncedPackagingCharge =
          orderCancelled && engineCharges?.ownsPackagingChargeColumn
            ? 0
            : (engineCharges?.columns.packaging_charge ?? (currentOrder.packaging_charge || 0));
        const syncedChargesJson =
          orderCancelled && engineCharges
            ? '[]'
            : engineCharges
              ? engineCharges.chargesJson
              : (currentOrder.charges_breakdown ?? null);

        // Cancelling the last active item marks the entire order cancelled and frees table.

        if (orderCancelled) {
          db.prepare(`
          UPDATE orders SET subtotal = ?, tax_amount = ?, tax_breakdown = ?, tax_snapshot = ?, discount_amount = ?, total = ?,
            service_charge = ?, packaging_charge = ?, charges_breakdown = ?, round_off = ?,
            status = 'cancelled', cancelled_at = ?, cancellation_reason = ?, updated_at = ? WHERE id = ?
        `).run(
            subtotal,
            taxRollup.taxAmount,
            JSON.stringify(taxRollup.breakdowns),
            taxRollup.snapshotJson,
            newDiscountAmount,
            total,
            syncedServiceCharge,
            syncedPackagingCharge,
            syncedChargesJson,
            roundOff,
            now(),
            'All items cancelled',
            now(),
            orderId,
          );
          if (currentOrder.table_id) {
            releaseTableIfUnoccupied(db, currentOrder.table_id, now());
          }
        } else {
          db.prepare(`
          UPDATE orders SET subtotal = ?, tax_amount = ?, tax_breakdown = ?, tax_snapshot = ?, discount_amount = ?, total = ?,
            service_charge = ?, packaging_charge = ?, charges_breakdown = ?, round_off = ?, updated_at = ? WHERE id = ?
        `).run(
            subtotal,
            taxRollup.taxAmount,
            JSON.stringify(taxRollup.breakdowns),
            taxRollup.snapshotJson,
            newDiscountAmount,
            total,
            syncedServiceCharge,
            syncedPackagingCharge,
            syncedChargesJson,
            roundOff,
            now(),
            orderId,
          );
        }

        syncUnpaidBillsForOrder(
          db,
          orderId,
          {
            subtotal,
            taxAmount: taxRollup.taxAmount,
            taxBreakdown: JSON.stringify(taxRollup.breakdowns),
            taxSnapshot: taxRollup.snapshotJson,
            discountAmount: newDiscountAmount,
            deliveryCharge: currentOrder.delivery_charge || 0,
            packagingCharge: syncedPackagingCharge,
            serviceCharge: syncedServiceCharge,
            chargesBreakdown: syncedChargesJson,
            total,
          },
          tenantInfo.country,
        );

        recordOrderAudit(db, {
          orderId,
          orderItemId: itemId,
          actorUserId: actorId,
          action: isItemVoid ? 'item_voided' : 'item_cancelled',
          details: { ...(approvedByUserId && { approved_by: approvedByUserId }) },
        });

        if (!orderCancelled) {
          reconcileActiveOrderStatusFromItems(db, orderId, actorId);
        }

        const updatedOrder = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId) as any;
        const items = attachEffectiveAddons(
          db,
          db
            .prepare('SELECT * FROM order_items WHERE order_id = ?')
            .all(orderId)
            .map(parseItemJson) as any[],
        );
        return {
          updatedOrder,
          items,
          orderCancelled,
          kitchenItemIds,
          changed: true,
        };
      });

      if (result.changed) {
        if (isUnreleasedOrderRow(result.updatedOrder)) {
          notifyOrderUpdated();
        } else {
          notifyKdsUpdate();
        }
      }
      res.json({
        order: { ...result.updatedOrder, items: result.items },
        ...kitchenCancellationFields(getDatabase(), result.updatedOrder.id, result.kitchenItemIds),
      });
    } catch (error: any) {
      res.locals.postHogError = error;
      console.error('[Orders] Cancel item error:', error);
      console.error('[API] Internal error:', error);
      res.status(error.statusCode || 500).json({
        error: error.statusCode ? error.message : 'Internal server error',
        ...(error.code ? { code: error.code } : {}),
      });
    }
  }),
);

// Owner-only edit of a live order line: change its quantity or swap it for another product.
router.patch(
  '/:orderId/items/:itemId/edit',
  orderWriteRateLimit,
  requirePermission('orders.item.edit'),
  (req: Request, res: Response) => {
    try {
      const orderId = String(req.params.orderId);
      const itemId = String(req.params.itemId);
      const actorId = String((req as Request & { user?: { userId?: string } }).user?.userId || '');
      if (!actorId) return res.status(403).json({ error: 'Authentication required' });

      const idempotencyKey = orderIdempotencyKey(req);
      if (!idempotencyKey) {
        return res.status(400).json({ error: 'Idempotency-Key header is required' });
      }

      const { quantity, replacement, reason, expected_edit_version } = req.body || {};
      if (
        typeof expected_edit_version !== 'number' ||
        !Number.isSafeInteger(expected_edit_version) ||
        expected_edit_version < 0
      ) {
        return res
          .status(400)
          .json({ error: 'expected_edit_version must be a non-negative integer' });
      }

      const hasQuantity = quantity !== undefined;
      if (hasQuantity === (replacement !== undefined)) {
        return res.status(400).json({ error: 'Provide either quantity or replacement' });
      }
      if (reason !== undefined && (typeof reason !== 'string' || reason.length > 200)) {
        return res.status(400).json({ error: 'reason must be a string of at most 200 characters' });
      }
      if (hasQuantity) {
        const parsedQty = Number(quantity);
        if (!Number.isFinite(parsedQty) || parsedQty <= 0) {
          return res.status(400).json({ error: 'quantity must be a positive number' });
        }
      } else if (!replacement || typeof replacement !== 'object' || Array.isArray(replacement)) {
        return res.status(400).json({ error: 'replacement must be an item object' });
      }

      const requestHash = buildOrderItemEditRequestHash({
        orderId,
        itemId,
        expectedEditVersion: expected_edit_version,
        hasQuantity,
        quantity,
        replacement,
        reason,
      });

      const db = getDatabase();
      const preReplay = getStoredOrderReplay(db, actorId, idempotencyKey, requestHash) as {
        order: Record<string, unknown>;
      } | null;
      if (preReplay) {
        return res.status(200).json({ order: preReplay.order });
      }

      const result = withTxn(() => {
        const txReplay = getStoredOrderReplay(db, actorId, idempotencyKey, requestHash) as {
          order: Record<string, unknown>;
        } | null;
        if (txReplay) {
          return {
            order: txReplay.order,
            idempotentReplay: true,
          };
        }

        const currentOrder = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId) as
          | EditableOrderRow
          | undefined;
        if (!currentOrder) throw Object.assign(new Error('Order not found'), { statusCode: 404 });
        const oldItem = db
          .prepare('SELECT * FROM order_items WHERE id = ? AND order_id = ?')
          .get(itemId, orderId) as OrderItemRow | undefined;
        if (!oldItem) {
          throw Object.assign(new Error('Item not found in this order'), { statusCode: 404 });
        }

        const currentEditVersion = getOrderItemEditVersion(db, orderId, oldItem.id);
        if (expected_edit_version !== currentEditVersion) {
          throw Object.assign(
            new Error('Order item was modified by another request; refresh and try again'),
            { statusCode: 409 },
          );
        }

        if (isTerminalItemStatus(oldItem.status)) {
          throw Object.assign(new Error('This item can no longer be edited'), { statusCode: 400 });
        }
        if (['completed', 'cancelled'].includes(currentOrder.status)) {
          throw Object.assign(new Error('Cannot edit items on completed or cancelled orders'), {
            statusCode: 400,
          });
        }
        assertScheduledOrderUnpaidForEdit(db, orderId, currentOrder);

        const bills = db.prepare('SELECT * FROM bills WHERE order_id = ?').all(orderId) as {
          split_group_id: string | null;
          payment_status: string;
          paid_amount: number | null;
        }[];
        if (bills.some((bill) => bill.split_group_id)) {
          throw Object.assign(new Error('Items cannot be changed after a check has been split'), {
            statusCode: 409,
          });
        }
        if (
          bills.some((bill) =>
            ['paid', 'refunded', 'partially_refunded'].includes(bill.payment_status),
          )
        ) {
          throw Object.assign(new Error('Cannot edit items on a paid or refunded order'), {
            statusCode: 409,
          });
        }
        const deferUnreleased = isUnreleasedOrderRow(currentOrder);

        const tenantInfo = {
          country: getSettingValue('country') || '',
          business_type: getSettingValue('business_type') || 'restaurant',
          state_code: getSettingValue('state_code') || '',
          currency: getTenantCurrency(),
          taxes_enabled: getSettingValue('taxes_enabled') === 'true',
        };
        const decimals = getCurrencyFractionDigits(tenantInfo.currency);
        const customer = currentOrder.customer_id
          ? (db
              .prepare('SELECT * FROM customers WHERE id = ?')
              .get(currentOrder.customer_id) as TaxCustomerRow)
          : null;
        const oldAddons = db
          .prepare('SELECT * FROM order_item_addons WHERE order_item_id = ? ORDER BY id')
          .all(oldItem.id) as {
          id: number;
          addon_id: string | null;
          addon_name: string;
          price: number;
          quantity: number;
          inventory_deducted_quantity: number;
        }[];

        const oldQuantity = Number(oldItem.quantity);
        const newQuantity = hasQuantity ? Number(quantity) : 0;
        if (hasQuantity && newQuantity === oldQuantity) {
          throw Object.assign(new Error('Quantity is unchanged'), { statusCode: 400 });
        }

        const isUnpaidReadyMade =
          isServedReadyMadeLine(oldItem) && !orderHasRecordedPayment(db, orderId);
        // Nobody prepared these lines, so an edit supersedes them and returns their stock.
        const isUnstartedLine = oldItem.status === 'pending' || isUnpaidReadyMade;
        const isStartedQuantityDecrease =
          hasQuantity && newQuantity < oldQuantity && !isUnstartedLine;
        const isStartedQuantityIncrease =
          hasQuantity && newQuantity > oldQuantity && !isUnstartedLine;

        let newItemId: number | bigint | null = null;
        let superseded = false;
        let wastedQuantity: number | undefined;

        if (!hasQuantity && !isUnstartedLine) {
          throw Object.assign(
            new Error(
              'Cannot replace an item once kitchen preparation has started; reduce quantity or void instead',
            ),
            { statusCode: 400 },
          );
        }

        if (isStartedQuantityDecrease) {
          const product = db
            .prepare('SELECT * FROM products WHERE id = ?')
            .get(oldItem.product_id) as ProductRow | undefined;
          if (!product) {
            throw Object.assign(new Error(`Product ${oldItem.product_id} not found`), {
              statusCode: 404,
            });
          }
          validateProductQuantity(product, newQuantity);

          const addonPerUnitTotal = oldAddons.reduce(
            (sum, addon) => sum + Number(addon.price || 0) * Number(addon.quantity || 1),
            0,
          );
          const unitPrice = Number(oldItem.unit_price);
          const itemBaseTotal = (unitPrice + addonPerUnitTotal) * newQuantity;
          const itemDiscount = resolveEditedItemDiscountAmount(
            db,
            oldItem,
            itemBaseTotal,
            newQuantity,
            oldQuantity,
            decimals,
          );
          const itemSubtotal = Math.max(
            0,
            Number((itemBaseTotal - itemDiscount).toFixed(decimals)),
          );
          const taxResult = calculateItemTax(tenantInfo, product, itemSubtotal, customer);
          const itemTotal =
            itemSubtotal + (taxResult.tax_type === 'inclusive' ? 0 : taxResult.tax_amount);
          const itemTaxSnapshotJson = taxResult.tax_snapshot
            ? JSON.stringify(taxResult.tax_snapshot)
            : null;

          // The dropped units are waste that stays out of stock, so the line's
          // held deduction, add-on snapshot, and recipe snapshot shrink to the
          // remaining quantity. A later cancel restores exactly what the line
          // still holds instead of the original deduction (regression: wasted
          // stock returning to available when a back-to-pending line is edited).
          const heldRatio = newQuantity / oldQuantity;
          const heldRecipeSnapshot = parseRecipeSnapshot(oldItem.recipe_snapshot);
          const scaledRecipeSnapshot = heldRecipeSnapshot
            ? scaleRecipeSnapshot(heldRecipeSnapshot, heldRatio, decimals)
            : null;
          const {
            ingredientCost: scaledIngredientCost,
            ingredientCostKnown: scaledIngredientCostKnown,
          } = extractOrderItemCostFromSnapshot(scaledRecipeSnapshot);

          db.prepare(`
            UPDATE order_items
            SET quantity = ?,
                inventory_deducted_quantity = ?,
                recipe_snapshot = ?,
                ingredient_cost = ?,
                ingredient_cost_known = ?,
                subtotal = ?,
                tax_amount = ?,
                tax_breakdown = ?,
                tax_snapshot = ?,
                tax_type = ?,
                discount_amount = ?,
                total = ?,
                updated_at = ?
            WHERE id = ?
          `).run(
            newQuantity,
            Number((Number(oldItem.inventory_deducted_quantity) * heldRatio).toFixed(6)),
            scaledRecipeSnapshot ? JSON.stringify(scaledRecipeSnapshot) : oldItem.recipe_snapshot,
            scaledIngredientCost,
            scaledIngredientCostKnown,
            itemSubtotal,
            taxResult.tax_amount,
            JSON.stringify(taxResult.tax_breakdown),
            itemTaxSnapshotJson,
            taxResult.tax_type,
            itemDiscount,
            itemTotal,
            now(),
            oldItem.id,
          );

          for (const addon of oldAddons) {
            db.prepare(
              'UPDATE order_item_addons SET inventory_deducted_quantity = ? WHERE id = ?',
            ).run(
              Number((Number(addon.inventory_deducted_quantity || 0) * heldRatio).toFixed(6)),
              addon.id,
            );
          }

          superseded = false;
          wastedQuantity = Number((oldQuantity - newQuantity).toFixed(6));
        } else {
          let newItem: OrderItemInput;
          const preserveUnitPrice = hasQuantity;
          const preserveStoredSelections = hasQuantity && newQuantity < oldQuantity;
          if (hasQuantity) {
            const lineQuantity = isStartedQuantityIncrease
              ? Number((newQuantity - oldQuantity).toFixed(6))
              : newQuantity;
            const parsedOld = parseItemJson(oldItem);
            newItem = {
              product_id: oldItem.product_id,
              variant_id: oldItem.variant_id,
              quantity: lineQuantity,
              unit_price: oldItem.unit_price,
              variant_selection: parsedOld.variant_selection,
              modifier_selection: parsedOld.modifier_selection,
              special_instructions: oldItem.special_instructions,
              addons: oldAddons.map((addon) => ({
                id: addon.addon_id ?? undefined,
                name: addon.addon_name,
                price: addon.price,
                quantity: addon.quantity,
              })),
            };
          } else {
            newItem = { ...replacement };
          }

          if (isStartedQuantityIncrease) {
            superseded = false;
          } else if (isUnstartedLine) {
            cancelOrderItemAndRestoreStock(db, oldItem, actorId, reason, {
              skipStockRestore: deferUnreleased,
            });
            superseded = true;
          } else {
            // Started replacement: void original line without restoring stock.
            db.prepare(
              "UPDATE order_items SET status = 'voided', voided_at = ?, updated_at = ? WHERE id = ?",
            ).run(now(), now(), oldItem.id);
            superseded = true;
            wastedQuantity = oldQuantity;
          }

          try {
            validateItemNotes(db, newItem.special_instructions);
            if (preserveStoredSelections) {
              // A reduction needs no extra units, so the stored selections stay
              // authoritative even when the catalog has since disabled the sold
              // variant or add-on; their held stock scales with the line.
              const heldRatio = newQuantity / oldQuantity;
              newItem.addons = oldAddons.map((addon) => ({
                id: addon.addon_id ?? undefined,
                name: addon.addon_name,
                price: addon.price,
                quantity: addon.quantity,
                inventory_deducted_quantity: Number(
                  (Number(addon.inventory_deducted_quantity || 0) * heldRatio).toFixed(6),
                ),
              }));
              const heldRecipeSnapshot = parseRecipeSnapshot(oldItem.recipe_snapshot);
              newItem.recipe_snapshot = heldRecipeSnapshot
                ? scaleRecipeSnapshot(heldRecipeSnapshot, heldRatio, decimals)
                : null;
              const oldTarget = orderItemInventoryTarget(db, oldItem);
              newItem.inventory_deducted_quantity = Number(
                (Number(oldItem.inventory_deducted_quantity || 0) * heldRatio).toFixed(6),
              );
              newItem.inventory_target_product_id = oldTarget?.productId ?? null;
              newItem.inventory_target_variant_id = oldTarget?.variantId ?? null;
            } else {
              const resolved = resolveItemAddons(
                db,
                newItem.product_id,
                newItem.addons,
                newItem.quantity,
                { deferStockDeduction: deferUnreleased },
              );
              if (preserveUnitPrice && Array.isArray(resolved)) {
                const originalPrice = new Map(oldAddons.map((a) => [a.addon_id, a.price]));
                for (const addon of resolved) {
                  const original = originalPrice.get(addon.id);
                  if (original !== undefined) addon.price = original;
                }
              }
              newItem.addons = resolved;
            }
          } catch (err: unknown) {
            throw Object.assign(new Error(err instanceof Error ? err.message : 'Invalid item'), {
              statusCode: 400,
            });
          }

          const carriedDiscountDetails = preserveUnitPrice
            ? getAppliedItemDiscountDetails(db, oldItem.id)
            : null;
          if (preserveUnitPrice) {
            const addonPerUnitTotal = (newItem.addons || []).reduce(
              (sum, addon) => sum + Number(addon?.price || 0) * Number(addon?.quantity || 1),
              0,
            );
            const itemBaseTotal =
              (Number(newItem.unit_price) + addonPerUnitTotal) * Number(newItem.quantity);
            newItem.discount_amount = resolveEditedItemDiscountAmount(
              db,
              oldItem,
              itemBaseTotal,
              Number(newItem.quantity),
              oldQuantity,
              decimals,
              isStartedQuantityIncrease,
            );
          }

          const [insertedId] = insertOrderItems(db, orderId, [newItem], {
            tenantInfo,
            customer,
            isOnlineOrder: !!currentOrder.online_platform,
            actorUserId: actorId,
            addedBy: hasQuantity && !isStartedQuantityIncrease ? oldItem.added_by : actorId,
            initialStatus: 'pending',
            preserveUnitPrice,
            preserveSelections: preserveStoredSelections,
            deferStockDeduction: deferUnreleased,
            keepReadyMade: hasQuantity && isUnpaidReadyMade,
          });
          newItemId = insertedId;
          if (preserveUnitPrice) carryPriceOverride(db, oldItem.id, insertedId);
          if (
            carriedDiscountDetails &&
            Number(newItem.discount_amount || 0) > 0 &&
            (!isStartedQuantityIncrease || carriedDiscountDetails.discount_type === 'percentage')
          ) {
            recordOrderAudit(db, {
              orderId,
              orderItemId: String(insertedId),
              actorUserId: actorId,
              action: 'item_discount_applied',
              details: carriedDiscountDetails,
            });
          }
        }

        const orderTotals = calculateOrderTotals(db, orderId);
        const { subtotal } = orderTotals;
        const newDiscountAmount = resolveOrderLevelDiscountAmount(currentOrder, subtotal, decimals);
        const engineCharges = resolveEngineCharges(currentOrder, subtotal, newDiscountAmount);
        const { taxRollup, total, roundOff } = recomputeOrderTotals({
          tenantInfo,
          chargeContext: currentOrder,
          customer,
          totals: orderTotals,
          discountAmount: newDiscountAmount,
          taxScaling: 'when-discounted',
          appliedCharges: engineCharges ? engineCharges.appliedCharges : null,
          chargeColumnOverrides: engineCharges?.chargeColumnOverrides,
        });

        const { total: payableTotal } = applyPayableRounding(
          total,
          getActiveCountryPack(tenantInfo.country),
          tenantInfo.currency,
        );
        const collected = bills.reduce((sum, bill) => sum + Number(bill.paid_amount || 0), 0);
        if (payableTotal < collected) {
          throw Object.assign(
            new Error(
              'The new total is below the amount already collected; refund the difference first',
            ),
            { statusCode: 409 },
          );
        }

        const serviceCharge = engineCharges
          ? engineCharges.columns.service_charge
          : currentOrder.service_charge || 0;
        const packagingCharge = engineCharges
          ? engineCharges.columns.packaging_charge
          : currentOrder.packaging_charge || 0;
        const chargesJson = engineCharges
          ? engineCharges.chargesJson
          : (currentOrder.charges_breakdown ?? null);
        db.prepare(`
          UPDATE orders SET subtotal = ?, tax_amount = ?, tax_breakdown = ?, tax_snapshot = ?, discount_amount = ?, total = ?,
            service_charge = ?, packaging_charge = ?, charges_breakdown = ?, round_off = ?, updated_at = ? WHERE id = ?
        `).run(
          subtotal,
          taxRollup.taxAmount,
          JSON.stringify(taxRollup.breakdowns),
          taxRollup.snapshotJson,
          newDiscountAmount,
          total,
          serviceCharge,
          packagingCharge,
          chargesJson,
          roundOff,
          now(),
          orderId,
        );
        syncUnpaidBillsForOrder(
          db,
          orderId,
          {
            subtotal,
            taxAmount: taxRollup.taxAmount,
            taxBreakdown: JSON.stringify(taxRollup.breakdowns),
            taxSnapshot: taxRollup.snapshotJson,
            discountAmount: newDiscountAmount,
            deliveryCharge: currentOrder.delivery_charge || 0,
            packagingCharge,
            serviceCharge,
            chargesBreakdown: chargesJson,
            total,
          },
          tenantInfo.country,
        );

        recordOrderAudit(db, {
          orderId,
          orderItemId: itemId,
          actorUserId: actorId,
          action: 'item_edited',
          details: {
            kind: hasQuantity ? 'quantity' : 'replacement',
            from_quantity: oldItem.quantity,
            from_product_id: oldItem.product_id,
            superseded,
            ...(newItemId !== null ? { new_item_id: Number(newItemId) } : {}),
            ...(hasQuantity ? { to_quantity: newQuantity } : {}),
            ...(wastedQuantity !== undefined ? { wasted_quantity: wastedQuantity } : {}),
            ...(reason ? { reason } : {}),
          },
        });

        reconcileActiveOrderStatusFromItems(db, orderId, actorId);

        const updatedOrder = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId) as Record<
          string,
          unknown
        >;
        const items = attachEffectiveAddons(
          db,
          db
            .prepare('SELECT * FROM order_items WHERE order_id = ?')
            .all(orderId)
            .map(parseItemJson) as { id: number }[],
        );
        const response = { order: { ...updatedOrder, items } };
        db.prepare(
          'INSERT INTO order_idempotency (user_id, idempotency_key, request_hash, response_json, created_at) VALUES (?, ?, ?, ?, ?)',
        ).run(actorId, idempotencyKey, requestHash, JSON.stringify(response), now());
        return { order: response.order, idempotentReplay: false };
      });

      if (!result.idempotentReplay) {
        if (isUnreleasedOrderRow(result.order as { release_status?: unknown })) {
          notifyOrderUpdated();
        } else {
          notifyKdsUpdate();
        }
      }
      res.json({ order: result.order });
    } catch (err) {
      res.locals.postHogError = err;
      const error = err as { statusCode?: number; message?: string; code?: string };
      console.error('[Orders] Edit item error:', error);
      res.status(error.statusCode || 500).json({
        error: error.statusCode ? error.message : 'Internal server error',
        ...(error.code ? { code: error.code } : {}),
      });
    }
  },
);

// Restore cancelled order item (frontend calls this)
router.patch(
  '/:orderId/items/:itemId/restore',
  orderWriteRateLimit,
  (req: Request, res: Response) => {
    try {
      const orderId = String(req.params.orderId);
      const itemId = String(req.params.itemId);

      // requireAuth (main/server.ts) already verified the token and attached
      // the user's current DB role to req.user — use that, not the JWT claim.
      const actorId = String((req as any).user?.userId || '');
      if (!actorId) return res.status(403).json({ error: 'Authentication required' });

      const db = getDatabase();
      // Keep these lookups only for the inexpensive not-found response. The
      // transaction repeats all mutable state and policy checks authoritatively.
      const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId) as any;
      if (!order) {
        return res.status(404).json({ error: 'Order not found' });
      }

      const item = db
        .prepare('SELECT * FROM order_items WHERE id = ? AND order_id = ?')
        .get(itemId, orderId) as any;
      if (!item) {
        return res.status(404).json({ error: 'Item not found in this order' });
      }

      // BUG #17 FIX: Wrap restore + total recalc in transaction
      const result = withTxn(() => {
        const currentOrder = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId) as any;
        const currentItem = db
          .prepare('SELECT * FROM order_items WHERE id = ? AND order_id = ?')
          .get(itemId, orderId) as any;
        if (!currentItem || !currentOrder) {
          throw Object.assign(new Error('Item or order not found'), { statusCode: 404 });
        }
        const actor = db
          .prepare('SELECT id FROM users WHERE id = ? AND is_active = 1')
          .get(actorId) as { id: string } | undefined;
        if (!actor || !hasPermission(actorId, 'orders.item.restore')) {
          throw Object.assign(new Error('Only owner or manager can restore items'), {
            statusCode: 403,
          });
        }

        if (['completed', 'cancelled'].includes(currentOrder.status)) {
          throw Object.assign(new Error('Cannot restore items on completed or cancelled orders'), {
            statusCode: 400,
          });
        }
        assertScheduledOrderUnpaidForEdit(db, orderId, currentOrder);
        if (
          db
            .prepare(
              `SELECT id FROM bills
               WHERE order_id = ?
                 AND (
                   payment_status IN ('partial', 'partially_paid', 'partially_refunded', 'refunded')
                   OR COALESCE(paid_amount, 0) > 0
                   OR (payment_status = 'paid' AND (split_group_id IS NULL OR COALESCE(total, 0) > 0))
                 )
               LIMIT 1`,
            )
            .get(orderId)
        ) {
          throw Object.assign(new Error('Cannot restore items on a paid order'), {
            statusCode: 400,
          });
        }

        if (
          currentItem.status === 'cancelled' &&
          isOrderItemSuperseded(db, orderId, currentItem.id)
        ) {
          throw Object.assign(new Error('Superseded order items cannot be restored'), {
            statusCode: 400,
          });
        }

        // Only cancelled items can be restored; ignore if already active or voided
        if (currentItem.status !== 'cancelled') {
          const items = attachEffectiveAddons(
            db,
            db
              .prepare('SELECT * FROM order_items WHERE order_id = ?')
              .all(orderId)
              .map(parseItemJson) as any[],
          );
          return { updatedOrder: currentOrder, items, kitchenItemIds: [], changed: false };
        }
        assertMayAddToOrder(actorId, {
          id: currentItem.product_id,
          name: currentItem.product_name,
        });

        if (!isUnreleasedOrderRow(currentOrder)) {
          // Re-deduct the inventory quantity originally consumed by the item
          const inventoryTarget =
            currentItem.inventory_deducted_quantity > 0
              ? orderItemInventoryTarget(db, currentItem)
              : null;
          if (inventoryTarget) {
            adjustProductStock(db, {
              productId: inventoryTarget.productId,
              variantId: inventoryTarget.variantId,
              quantityDelta: -currentItem.inventory_deducted_quantity,
              movementType: 'cancel_restore',
              referenceType: 'order_item',
              referenceId: `${currentItem.id}:${currentItem.updated_at}`,
              reason: 'Cancelled item restored',
              actorUserId: actorId,
            });
          }
          // The add-on snapshot, not a recomputation from the current catalog: the
          // merchant may have changed the add-on since the order was placed.
          moveOrderItemAddonStock(db, orderItemAddonStockLines(db, currentItem.id), {
            direction: 'deplete',
            actorUserId: actorId,
            referenceId: `${currentItem.id}:${currentItem.updated_at}`,
            reason: 'Cancelled item restored',
          });
          const recipeSnapshot = parseRecipeSnapshot(currentItem.recipe_snapshot);
          if (recipeSnapshot) {
            applyRecipeSnapshot(db, recipeSnapshot, {
              direction: 'deplete',
              actorUserId: actorId,
              referenceId: `${currentItem.id}:${currentItem.updated_at}`,
            });
          }
        }

        // Restore - mark as pending
        db.prepare(
          "UPDATE order_items SET status = CASE WHEN requires_kitchen = 0 THEN 'served' ELSE 'pending' END, updated_at = ? WHERE id = ?",
        ).run(now(), itemId);

        // Recalculate order totals
        const orderTotals = calculateOrderTotals(db, orderId);
        const { subtotal } = orderTotals;
        // BUG #13 FIX: Preserve order-level discount (scale percentage proportionally)
        const currency = getTenantCurrency();
        const decimals = getCurrencyFractionDigits(currency);
        const newDiscountAmount = resolveOrderLevelDiscountAmount(currentOrder, subtotal, decimals);

        const tenantInfo = {
          country: getSettingValue('country') || '',
          business_type: getSettingValue('business_type') || 'restaurant',
          state_code: getSettingValue('state_code') || '',
          currency: getTenantCurrency(),
          taxes_enabled: getSettingValue('taxes_enabled') === 'true',
        };
        const customer = currentOrder.customer_id
          ? (db
              .prepare('SELECT * FROM customers WHERE id = ?')
              .get(currentOrder.customer_id) as any)
          : null;
        // BUG #5 FIX: Correct round-off formula; BUG #24 FIX: include delivery_charge (was missing, causing total mismatch with bill generation)
        const engineCharges = resolveEngineCharges(order, subtotal, newDiscountAmount);
        const { taxRollup, total, roundOff } = recomputeOrderTotals({
          tenantInfo,
          chargeContext: currentOrder,
          customer,
          totals: orderTotals,
          discountAmount: newDiscountAmount,
          taxScaling: 'when-discounted',
          appliedCharges: engineCharges ? engineCharges.appliedCharges : null,
          chargeColumnOverrides: engineCharges?.chargeColumnOverrides,
        });

        const syncedServiceCharge = engineCharges
          ? engineCharges.columns.service_charge
          : order.service_charge || 0;
        const syncedPackagingCharge = engineCharges
          ? engineCharges.columns.packaging_charge
          : order.packaging_charge || 0;
        const syncedChargesJson = engineCharges
          ? engineCharges.chargesJson
          : (order.charges_breakdown ?? null);

        db.prepare(`
        UPDATE orders SET subtotal = ?, tax_amount = ?, tax_breakdown = ?, tax_snapshot = ?, discount_amount = ?, total = ?,
          service_charge = ?, packaging_charge = ?, charges_breakdown = ?, round_off = ?, updated_at = ? WHERE id = ?
      `).run(
          subtotal,
          taxRollup.taxAmount,
          JSON.stringify(taxRollup.breakdowns),
          taxRollup.snapshotJson,
          newDiscountAmount,
          total,
          syncedServiceCharge,
          syncedPackagingCharge,
          syncedChargesJson,
          roundOff,
          now(),
          orderId,
        );

        syncUnpaidBillsForOrder(
          db,
          orderId,
          {
            subtotal,
            taxAmount: taxRollup.taxAmount,
            taxBreakdown: JSON.stringify(taxRollup.breakdowns),
            taxSnapshot: taxRollup.snapshotJson,
            discountAmount: newDiscountAmount,
            deliveryCharge: order.delivery_charge || 0,
            packagingCharge: syncedPackagingCharge,
            serviceCharge: syncedServiceCharge,
            chargesBreakdown: syncedChargesJson,
            total,
          },
          tenantInfo.country,
        );

        recordOrderAudit(db, {
          orderId,
          orderItemId: itemId,
          actorUserId: actorId,
          action: 'item_restored',
        });

        reconcileActiveOrderStatusFromItems(db, orderId, actorId);

        const updatedOrder = db.prepare('SELECT * FROM orders WHERE id = ?').get(orderId) as any;
        const items = attachEffectiveAddons(
          db,
          db
            .prepare('SELECT * FROM order_items WHERE order_id = ?')
            .all(orderId)
            .map(parseItemJson) as any[],
        );
        const restored = items.filter((row) => row.id === currentItem.id);
        const kitchenItemIds = kitchenNoticeItemIds(currentOrder, restored);
        return { updatedOrder, items, kitchenItemIds, changed: true };
      });

      if (result.changed) {
        if (isUnreleasedOrderRow(result.updatedOrder)) {
          notifyOrderUpdated();
        } else {
          notifyKdsUpdate();
        }
      }
      res.json({
        order: { ...result.updatedOrder, items: result.items },
        kitchen_ticket_item_ids: result.kitchenItemIds,
      });
    } catch (error: any) {
      res.locals.postHogError = error;
      console.error('[Orders] Restore item error:', error);
      console.error('[API] Internal error:', error);
      res.status(error.statusCode || 500).json({
        error: error.statusCode ? error.message : 'Internal server error',
        ...(error.code ? { code: error.code } : {}),
      });
    }
  },
);

export const orderRoutes = router;
