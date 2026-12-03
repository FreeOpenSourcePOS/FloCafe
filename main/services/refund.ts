/** Bill-level cash-back and item-level refund processing for paid bills. */
import {
  getDatabase,
  getSettingValue,
  now,
  parseDbTimestamp,
  verifyPin,
  dayBoundsInTimezone,
  localDateInTimezone,
  tenantBusinessDayStartTime,
  recordOrderAudit,
} from '../db';
import { invertTaxBreakdown, invertTaxSnapshot } from './tax';
import { adjustProductStock } from './inventory';
import { reconcileActiveOrderStatusFromItems } from './orders';
import {
  getOpenSession,
  NO_CASH_SESSION_ID,
  requireOpenSessionForCashTender,
} from './shift-session-gate';
import { ROLE_ACCESS } from '../../shared/role-permissions';
import {
  getCurrencyFractionDigits,
  getCurrencyMinorUnitFactor,
  resolveRegionalSnapshot,
  resolveTenantCurrency,
} from '../countries';
import { allocateMinorUnits, parseTaxSnapshot, snapshotMinorAmount } from './bill-item-projection';
import { parseAppliedCharges, toStandardChargeColumns } from './charges';
import './order-events';

type Database = ReturnType<typeof getDatabase>;

// Kept in sync with the 1:1 rate in main/routes/bills.ts — loyalty points equal currency units.
const LOYALTY_REDEMPTION_RATE = 1;
const REFUND_ITEM_ELIGIBLE_STATUSES = ['preparing', 'ready', 'served', 'completed'];

export const REFUND_MANAGER_WINDOWS = ['30m', '1h', '2h', '4h', 'same_business_day'] as const;
export type RefundManagerWindow = (typeof REFUND_MANAGER_WINDOWS)[number];

export const REFUND_MANAGER_WINDOW_MS: Record<
  Exclude<RefundManagerWindow, 'same_business_day'>,
  number
> = {
  '30m': 30 * 60 * 1000,
  '1h': 60 * 60 * 1000,
  '2h': 2 * 60 * 60 * 1000,
  '4h': 4 * 60 * 60 * 1000,
};

export function isRefundManagerWindow(value: unknown): value is RefundManagerWindow {
  return typeof value === 'string' && (REFUND_MANAGER_WINDOWS as readonly string[]).includes(value);
}

function readSetting(db: Database | undefined, key: string): string | null {
  if (db) {
    try {
      const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as
        | { value?: string | null }
        | undefined;
      return row?.value ?? null;
    } catch {
      return getSettingValue(key);
    }
  }
  return getSettingValue(key);
}

export function getRefundPolicySettings(db?: Database): {
  refund_manager_enabled: boolean;
  refund_manager_window: RefundManagerWindow;
} {
  const rawEnabled = readSetting(db, 'refund_manager_enabled');
  const rawWindow = readSetting(db, 'refund_manager_window');
  return {
    refund_manager_enabled: rawEnabled !== 'false',
    refund_manager_window: isRefundManagerWindow(rawWindow) ? rawWindow : '1h',
  };
}

export function getTenantCurrency(db?: Database): string {
  const explicit = db
    ? (db.prepare("SELECT value FROM settings WHERE key = 'currency'").get() as any)?.value
    : getSettingValue('currency');
  const country = db
    ? (db.prepare("SELECT value FROM settings WHERE key = 'country'").get() as any)?.value
    : getSettingValue('country');
  return resolveTenantCurrency(explicit, country || '');
}

export interface PreVerifiedRefundApprover {
  id: string;
  verifiedPinHash: string;
  lateRefund: boolean;
}

export interface RefundRequest {
  billId: string | number;
  orderItemId?: number | null;
  amountCents?: number;
  method?: string;
  reason?: string | null;
  shiftId?: string | null;
  overridePin?: string;
  approverId?: string | null;
  createdByUserId: string;
  clientIp: string;
  checkPinRateLimit: (key: string) => boolean;
  isPinRateLimited: (key: string) => boolean;
  clearPinRateLimit: (key: string) => void;
  idempotencyKey?: string | null;
  requestHash?: string;
  preVerifiedApprover?: PreVerifiedRefundApprover | null;
  /** The instant the late-refund decision was made, so a slow void cannot flip it. */
  decisionNowMs?: number;
}

export interface RefundResult {
  refund: any;
  bill: any;
}

function httpError(message: string, statusCode: number, diagnosticCode?: string): Error {
  return Object.assign(new Error(message), {
    statusCode,
    ...(diagnosticCode ? { diagnosticCode } : {}),
  });
}

/** Returns the refundable balance for a bill in integer minor units. */
export function getRefundableBalance(
  db: Database,
  billId: string | number,
  currency?: string,
): {
  paidCents: number;
  refundedCents: number;
  refundableCents: number;
} {
  const effectiveCurrency = currency || getTenantCurrency(db);
  const minorFactor = getCurrencyMinorUnitFactor(effectiveCurrency);
  const bill = db.prepare('SELECT paid_amount FROM bills WHERE id = ?').get(billId) as
    | { paid_amount: number }
    | undefined;
  const paidCents = Math.round(Number(bill?.paid_amount || 0) * minorFactor);
  const refundedRow = db
    .prepare('SELECT COALESCE(SUM(amount_cents), 0) AS total FROM refunds WHERE bill_id = ?')
    .get(billId) as { total: number };
  const refundedCents = Number(refundedRow.total || 0);
  return { paidCents, refundedCents, refundableCents: paidCents - refundedCents };
}

export function sumExclusiveTaxFromSnapshotLines(lines: unknown[], minorFactor: number): number {
  let totalMinor = 0;
  for (const line of lines) {
    if (!line || typeof line !== 'object') continue;
    const taxLine = line as {
      taxBehavior?: unknown;
      components?: unknown[];
      taxAmount?: unknown;
    };
    if (taxLine.taxBehavior === 'inclusive' || taxLine.taxBehavior === 'exempt') continue;
    if (Array.isArray(taxLine.components) && taxLine.components.length > 0) {
      for (const comp of taxLine.components) {
        if (!comp || typeof comp !== 'object') continue;
        const amount = snapshotMinorAmount((comp as { amount?: unknown }).amount, minorFactor);
        if (amount !== null) totalMinor += amount;
      }
    } else if (taxLine.taxAmount !== undefined) {
      const amount = snapshotMinorAmount(taxLine.taxAmount, minorFactor);
      if (amount !== null) totalMinor += amount;
    }
  }
  return totalMinor;
}

function computeSnapshotExclusiveTaxes(
  taxSnapshotRaw: unknown,
  minorFactor: number,
): {
  hasChargeEntries: boolean;
  chargeExclusiveTaxMinor: number;
  hasItemEntries: boolean;
  itemExclusiveTaxMinor: number;
} {
  const parsed = parseTaxSnapshot(taxSnapshotRaw);
  if (!parsed) {
    return {
      hasChargeEntries: false,
      chargeExclusiveTaxMinor: 0,
      hasItemEntries: false,
      itemExclusiveTaxMinor: 0,
    };
  }
  const entries = Array.isArray(parsed) ? parsed : [parsed];
  let hasChargeEntries = false;
  let chargeTotalMinor = 0;
  let hasItemEntries = false;
  let itemTotalMinor = 0;
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') continue;
    const record = entry as Record<string, unknown>;
    if (!Array.isArray(record.lines)) continue;
    if (typeof record.chargeKind === 'string') {
      hasChargeEntries = true;
      chargeTotalMinor += sumExclusiveTaxFromSnapshotLines(record.lines, minorFactor);
    } else if (record.lines.length > 0) {
      hasItemEntries = true;
      itemTotalMinor += sumExclusiveTaxFromSnapshotLines(record.lines, minorFactor);
    }
  }
  return {
    hasChargeEntries,
    chargeExclusiveTaxMinor: Math.max(0, chargeTotalMinor),
    hasItemEntries,
    itemExclusiveTaxMinor: Math.max(0, itemTotalMinor),
  };
}

/**
 * Computes deterministic, order-independent net refundable amounts (in minor units) for
 * every billed item on a bill using largest-remainder allocation over the bill's net
 * item total (accounting for order/bill discounts, inclusive/exclusive tax, payable
 * rounding, split allocations, and currency precision, while excluding non-item charges
 * and their exclusive tax).
 */
export function computeBillItemRefundAllocations(
  db: Database,
  bill: RefundBillRecord,
  currency?: string,
): Map<number, number> {
  const effectiveCurrency = currency || getTenantCurrency(db);
  const minorFactor = getCurrencyMinorUnitFactor(effectiveCurrency);
  const decimals = getCurrencyFractionDigits(effectiveCurrency);

  const billedRows = bill.split_group_id
    ? (db
        .prepare(`
          SELECT oi.id, oi.quantity, oi.subtotal, oi.tax_amount, oi.tax_type, oi.total, SUM(bi.quantity) AS bill_quantity
          FROM bill_items bi
          JOIN order_items oi ON oi.id = bi.order_item_id
          WHERE bi.bill_id = ?
            AND oi.status NOT IN ('cancelled', 'voided', 'void_adjustment')
          GROUP BY oi.id
          ORDER BY oi.id ASC
        `)
        .all(bill.id as string | number) as Array<{
        id: number | string;
        quantity: number;
        subtotal: number;
        tax_amount: number | null;
        tax_type: string | null;
        total: number;
        bill_quantity: number;
      }>)
    : (db
        .prepare(`
          SELECT oi.id, oi.quantity, oi.subtotal, oi.tax_amount, oi.tax_type, oi.total, oi.quantity AS bill_quantity
          FROM order_items oi
          WHERE oi.order_id = ?
            AND oi.status NOT IN ('cancelled', 'voided', 'void_adjustment')
          ORDER BY oi.id ASC
        `)
        .all(bill.order_id as string | number) as Array<{
        id: number | string;
        quantity: number;
        subtotal: number;
        tax_amount: number | null;
        tax_type: string | null;
        total: number;
        bill_quantity: number;
      }>);

  const result = new Map<number, number>();
  if (billedRows.length === 0) return result;

  const weights = billedRows.map((row) => {
    const itemQty = Number(row.quantity || 0);
    const billQty = Number(row.bill_quantity || 0);
    const itemTotal = Number(row.total || 0);
    const scaledTotal =
      itemQty > 0 && billQty !== itemQty ? itemTotal * (billQty / itemQty) : itemTotal;
    return Math.max(0, Math.round(scaledTotal * minorFactor));
  });
  const totalWeight = weights.reduce((sum, w) => sum + w, 0);

  const billTotalMinor = Math.max(0, Math.round(Number(bill.total || 0) * minorFactor));
  const standardChargesMinor =
    Math.round(Number(bill.delivery_charge || 0) * minorFactor) +
    Math.round(Number(bill.packaging_charge || 0) * minorFactor) +
    Math.round(Number(bill.service_charge || 0) * minorFactor);
  const appliedCharges = parseAppliedCharges(bill.charges_breakdown);
  const otherChargesMinor =
    appliedCharges.length > 0
      ? Math.round(toStandardChargeColumns(appliedCharges, decimals).other_charges * minorFactor)
      : 0;
  const baseChargesMinor = Math.max(0, standardChargesMinor + otherChargesMinor);

  let chargeExclusiveTaxMinor = 0;
  if (baseChargesMinor > 0) {
    const snapshotTax = computeSnapshotExclusiveTaxes(bill.tax_snapshot, minorFactor);
    if (snapshotTax.hasChargeEntries) {
      chargeExclusiveTaxMinor = snapshotTax.chargeExclusiveTaxMinor;
    } else if (Math.round(Number(bill.tax_amount || 0) * minorFactor) > 0) {
      let rawItemSubtotal = 0;
      let rawItemExclusiveTax = 0;
      if (!(Number(bill.subtotal || 0) > 0) || !snapshotTax.hasItemEntries) {
        for (const row of billedRows) {
          const itemQty = Number(row.quantity || 0);
          const billQty = Number(row.bill_quantity || 0);
          const ratio = itemQty > 0 && billQty !== itemQty ? billQty / itemQty : 1;
          rawItemSubtotal += Number(row.subtotal || 0) * ratio;
          if (!snapshotTax.hasItemEntries && row.tax_type !== 'inclusive') {
            rawItemExclusiveTax += Number(row.tax_amount || 0) * ratio;
          }
        }
      }
      const billSubtotal = Number(bill.subtotal || 0) > 0 ? Number(bill.subtotal) : rawItemSubtotal;
      const billDiscount = Math.max(0, Math.min(Number(bill.discount_amount || 0), billSubtotal));
      const expectedItemExclusiveTaxMinor = snapshotTax.hasItemEntries
        ? snapshotTax.itemExclusiveTaxMinor
        : Math.round(
            rawItemExclusiveTax *
              (billSubtotal > 0 ? (billSubtotal - billDiscount) / billSubtotal : 1) *
              minorFactor,
          );
      const roundOffMinor = Math.round(Number(bill.round_off || 0) * minorFactor);
      const billDiscountedSubtotalMinor = Math.max(
        0,
        Math.round((billSubtotal - billDiscount) * minorFactor),
      );
      const impliedTotalExclusiveTaxMinor = Math.max(
        0,
        billTotalMinor - roundOffMinor - baseChargesMinor - billDiscountedSubtotalMinor,
      );
      chargeExclusiveTaxMinor = Math.max(
        0,
        impliedTotalExclusiveTaxMinor - expectedItemExclusiveTaxMinor,
      );
    }
  }

  const nonItemChargesMinor = baseChargesMinor + chargeExclusiveTaxMinor;
  const netItemsPoolMinor = Math.max(0, billTotalMinor - nonItemChargesMinor);

  if (totalWeight <= 0 || netItemsPoolMinor <= 0) {
    for (const row of billedRows) result.set(Number(row.id), 0);
    return result;
  }

  const allocated = allocateMinorUnits(netItemsPoolMinor, weights);
  billedRows.forEach((row, index) => {
    result.set(Number(row.id), allocated[index]);
  });
  return result;
}

/** `ownerOnly` narrows the approving PIN to owner accounts when manager approval is disabled or the manager window has elapsed. */
function resolveRefundApprover(
  db: Database,
  overridePin: string,
  approverId: string | null | undefined,
  ownerOnly: boolean,
): { id: string } | null {
  const allowedRoles = ownerOnly ? ROLE_ACCESS.owner : ROLE_ACCESS.ownerManager;
  const placeholders = allowedRoles.map(() => '?').join(', ');
  if (!approverId) return null;
  const candidate = db
    .prepare(
      `SELECT * FROM users WHERE id = ? AND pin_hash IS NOT NULL AND role IN (${placeholders}) AND is_active = 1`,
    )
    .get(approverId, ...allowedRoles) as any;
  return candidate && verifyPin(candidate.pin_hash, overridePin) ? candidate : null;
}

export interface RefundBillRecord {
  id: string | number;
  order_id: string | number;
  customer_id?: string | null;
  bill_number?: string | null;
  split_group_id?: string | null;
  payment_status?: string | null;
  [key: string]: unknown;
}

export interface RefundOrderItemRecord {
  id: string | number;
  order_id: string | number;
  product_id?: string | number | null;
  product_name?: string | null;
  product_sku?: string | null;
  unit_price: number;
  quantity: number;
  subtotal: number;
  tax_amount?: number | null;
  tax_breakdown?: string | null;
  tax_snapshot?: string | null;
  tax_type?: string | null;
  discount_amount?: number | null;
  total: number;
  variant_selection?: string | null;
  modifier_selection?: string | null;
  status: string;
  [key: string]: unknown;
}

export interface ValidatedRefundPreconditions {
  lateRefund: boolean;
  bill: RefundBillRecord;
  item: RefundOrderItemRecord | null;
  amountCents: number;
  currency: string;
}

/** Check whether a bill/order requires owner PIN approval (outside manager window or manager approvals disabled). */
export function checkIsLateRefund(
  db: Database,
  billId: string | number,
  nowMs: number = Date.now(),
): { lateRefund: boolean; bill: RefundBillRecord } {
  const bill = db.prepare('SELECT * FROM bills WHERE id = ?').get(billId) as
    | RefundBillRecord
    | undefined;
  if (!bill) throw httpError('Bill not found', 404, 'bill_unavailable');
  const order = db
    .prepare('SELECT created_at, release_status, released_at FROM orders WHERE id = ?')
    .get(bill.order_id as string | number) as
    | { created_at: string; release_status?: string | null; released_at?: string | null }
    | undefined;
  if (!order) throw httpError('Order not found', 404, 'order_unavailable');

  const { refund_manager_enabled, refund_manager_window } = getRefundPolicySettings(db);
  if (!refund_manager_enabled) {
    return { lateRefund: true, bill };
  }
  if (order.release_status && order.release_status !== 'released') {
    return { lateRefund: false, bill };
  }
  const anchorTimestamp = order.released_at || order.created_at;
  const orderAnchorMs = parseDbTimestamp(anchorTimestamp).getTime();
  if (!Number.isFinite(orderAnchorMs)) throw httpError('Order creation time is invalid', 500);

  if (
    refund_manager_window !== 'same_business_day' &&
    nowMs - orderAnchorMs > REFUND_MANAGER_WINDOW_MS[refund_manager_window]
  ) {
    return { lateRefund: true, bill };
  }

  const timezone = resolveRegionalSnapshot({
    country: readSetting(db, 'country') ?? undefined,
    currency: readSetting(db, 'currency') ?? undefined,
    timezone: readSetting(db, 'timezone') ?? undefined,
  }).timezone;
  const startTime = tenantBusinessDayStartTime(db);
  const orderBusinessDate = localDateInTimezone(new Date(orderAnchorMs), timezone, startTime);
  const [, businessDayEnd] = dayBoundsInTimezone(orderBusinessDate, timezone, startTime);
  if (nowMs >= parseDbTimestamp(businessDayEnd).getTime()) {
    return { lateRefund: true, bill };
  }
  return { lateRefund: false, bill };
}

/** Validates refund preconditions before PIN verification and write transaction. */
export function validateRefundPreconditions(
  db: Database,
  req: {
    billId: string | number;
    method?: string;
    amountCents?: number;
    orderItemId?: number | null;
    createdByUserId?: string;
  },
  nowMs: number = Date.now(),
): ValidatedRefundPreconditions {
  requireOpenSessionForCashTender(db, [{ method: req.method }], req.createdByUserId);

  const { lateRefund, bill } = checkIsLateRefund(db, req.billId, nowMs);

  const currency = getTenantCurrency(db);

  let amountCents = req.amountCents;
  let item: RefundOrderItemRecord | null = null;
  if (req.orderItemId != null) {
    item =
      (db.prepare('SELECT * FROM order_items WHERE id = ?').get(req.orderItemId) as
        | RefundOrderItemRecord
        | undefined) ?? null;
    if (!item) throw httpError('Order item not found', 404, 'item_unavailable');
    if (String(item.order_id) !== String(bill.order_id)) {
      throw httpError("Item does not belong to this bill's order", 400, 'item_bill_mismatch');
    }
    if (bill.split_group_id) {
      const allocation = db
        .prepare(`
        SELECT quantity FROM bill_items WHERE bill_id = ? AND order_item_id = ?
      `)
        .get(bill.id as string | number, item.id as string | number) as
        | { quantity: number }
        | undefined;
      if (!allocation) {
        throw httpError('Item is not allocated to this split bill', 400, 'split_item_unallocated');
      }
      if (Number(allocation.quantity) !== Number(item.quantity)) {
        throw httpError(
          'Partially allocated split items cannot be refunded as a whole item',
          409,
          'split_item_partial',
        );
      }
    }
    if (!REFUND_ITEM_ELIGIBLE_STATUSES.includes(item.status as string)) {
      throw httpError('Item is not eligible for refund', 409, 'item_status_ineligible');
    }
    const itemAllocations = computeBillItemRefundAllocations(db, bill, currency);
    const itemAmountCents = itemAllocations.get(Number(item.id));
    if (itemAmountCents === undefined) {
      throw httpError("Item does not belong to this bill's order", 400, 'item_bill_mismatch');
    }
    if (amountCents !== undefined && amountCents !== itemAmountCents) {
      throw httpError(
        "Refund amount does not match the item's refundable total",
        400,
        'item_amount_mismatch',
      );
    }
    amountCents = itemAmountCents;
  }

  if (amountCents === undefined || !Number.isSafeInteger(amountCents) || amountCents <= 0) {
    throw httpError('Refund amount is required', 400, 'amount_required');
  }
  if (!req.method || typeof req.method !== 'string' || req.method.length > 60) {
    throw httpError('Refund method is required', 400, 'method_required');
  }
  const isStoreCreditRefund = req.method === 'wallet';
  if (isStoreCreditRefund) {
    const loyaltyEnabled = ['true', '1'].includes(getSettingValue('loyalty_enabled') || '');
    if (!loyaltyEnabled) throw httpError('Store credit is not enabled', 400, 'wallet_disabled');
    if (!bill.customer_id)
      throw httpError(
        'Customer association is required for a store-credit refund',
        400,
        'wallet_customer_required',
      );
  }

  const { refundableCents } = getRefundableBalance(db, req.billId, currency);
  if (refundableCents <= 0)
    throw httpError('Bill has nothing left to refund', 400, 'nothing_to_refund');
  if (amountCents > refundableCents)
    throw httpError(
      'Refund amount exceeds the refundable balance',
      400,
      'amount_exceeds_refundable',
    );

  return { lateRefund, bill, item, amountCents, currency };
}

/** Validates, authorizes, and persists a refund inside an active transaction. */
export function createRefund(db: Database, req: RefundRequest): RefundResult {
  if (req.idempotencyKey) {
    const prior = db
      .prepare(`
      SELECT bill_id, request_hash, response_json
      FROM refund_idempotency
      WHERE user_id = ? AND idempotency_key = ?
    `)
      .get(req.createdByUserId, req.idempotencyKey) as
      | { bill_id: string; request_hash: string; response_json: string }
      | undefined;
    if (prior) {
      if (String(prior.bill_id) !== String(req.billId) || prior.request_hash !== req.requestHash) {
        throw httpError(
          'Idempotency-Key was already used for a different refund request',
          409,
          'idempotency_conflict',
        );
      }
      try {
        return JSON.parse(prior.response_json);
      } catch {
        throw httpError('Stored refund response is invalid', 500);
      }
    }
  }

  const nowMs = req.decisionNowMs ?? Date.now();
  const { lateRefund, bill, item, amountCents, currency } = validateRefundPreconditions(
    db,
    req,
    nowMs,
  );
  const minorFactor = getCurrencyMinorUnitFactor(currency);
  const isStoreCreditRefund = req.method === 'wallet';
  const { paidCents, refundedCents } = getRefundableBalance(db, req.billId, currency);

  let approver: { id: string } | null = null;
  if (req.preVerifiedApprover) {
    if (req.preVerifiedApprover.id !== req.approverId) {
      throw httpError('Pre-verified approver mismatch', 403, 'approver_pin_invalid');
    }
    if (lateRefund && !req.preVerifiedApprover.lateRefund) {
      throw httpError(
        'Owner PIN required to process a refund on a completed order',
        403,
        'approver_pin_invalid',
      );
    }
    const allowedRoles = lateRefund ? ROLE_ACCESS.owner : ROLE_ACCESS.ownerManager;
    const placeholders = allowedRoles.map(() => '?').join(', ');
    const candidate = db
      .prepare(
        `SELECT id, pin_hash, role, is_active FROM users WHERE id = ? AND pin_hash IS NOT NULL AND role IN (${placeholders}) AND is_active = 1`,
      )
      .get(req.preVerifiedApprover.id, ...allowedRoles) as
      | { id: string; pin_hash: string; role: string; is_active: number }
      | undefined;
    if (!candidate || candidate.pin_hash !== req.preVerifiedApprover.verifiedPinHash) {
      throw httpError(
        lateRefund ? 'Invalid owner PIN' : 'Invalid manager PIN',
        403,
        'approver_pin_invalid',
      );
    }
    approver = candidate;
  } else {
    if (!req.overridePin) {
      throw httpError(
        lateRefund
          ? 'Owner PIN required to process a refund on a completed order'
          : 'Manager PIN required to process a refund',
        400,
        'approver_pin_required',
      );
    }
    const rateLimitKey = `pin:${req.clientIp}:refund`;
    if (req.isPinRateLimited(rateLimitKey)) {
      throw httpError('Too many PIN attempts. Try again in 15 minutes.', 429, 'pin_rate_limited');
    }
    approver = resolveRefundApprover(db, req.overridePin, req.approverId, lateRefund);
    if (!approver) {
      req.checkPinRateLimit(rateLimitKey);
      throw httpError(
        lateRefund ? 'Invalid owner PIN' : 'Invalid manager PIN',
        403,
        'approver_pin_invalid',
      );
    }
    req.clearPinRateLimit(rateLimitKey);
  }

  if (!approver) {
    throw httpError(
      lateRefund ? 'Invalid owner PIN' : 'Invalid manager PIN',
      403,
      'approver_pin_invalid',
    );
  }

  const timestamp = now();

  if (item) {
    // Insert negative void_adjustment row to reverse item cost while preserving audit trail.
    const reversedIngredientCost =
      Number(item.ingredient_cost_known) === 1 &&
      typeof item.ingredient_cost === 'number' &&
      Number.isFinite(item.ingredient_cost)
        ? item.ingredient_cost === 0
          ? 0
          : -item.ingredient_cost
        : null;
    const reversedIngredientCostKnown = reversedIngredientCost !== null ? 1 : 0;
    const adjustmentResult = db
      .prepare(`
      INSERT INTO order_items (
        order_id, product_id, product_name, product_sku, unit_price, quantity,
        subtotal, tax_amount, tax_breakdown, tax_snapshot, tax_type, discount_amount, total,
        variant_selection, modifier_selection, ingredient_cost, ingredient_cost_known, requires_kitchen, status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 'void_adjustment', ?, ?)
    `)
      .run(
        item.order_id,
        item.product_id,
        `Refund: ${item.product_name}`,
        item.product_sku,
        -item.unit_price,
        item.quantity,
        -item.subtotal,
        -(item.tax_amount || 0),
        invertTaxBreakdown(item.tax_breakdown),
        invertTaxSnapshot(item.tax_snapshot),
        item.tax_type,
        -(item.discount_amount || 0),
        -item.total,
        item.variant_selection,
        item.modifier_selection,
        reversedIngredientCost,
        reversedIngredientCostKnown,
        timestamp,
        timestamp,
      );
    if (bill.split_group_id) {
      db.prepare('INSERT INTO bill_items (bill_id, order_item_id, quantity) VALUES (?, ?, ?)').run(
        bill.id,
        adjustmentResult.lastInsertRowid,
        item.quantity,
      );
    }
    db.prepare(
      "UPDATE order_items SET status = 'refunded', voided_at = ?, updated_at = ? WHERE id = ?",
    ).run(timestamp, timestamp, item.id);
    const addonDeductions = db
      .prepare(`
        SELECT addon_id, addon_name, inventory_deducted_quantity
        FROM order_item_addons
        WHERE order_item_id = ? AND inventory_deducted_quantity > 0
      `)
      .all(item.id) as {
      addon_id: string | null;
      addon_name: string;
      inventory_deducted_quantity: number;
    }[];
    for (const addon of addonDeductions) {
      const quantity = Number(addon.inventory_deducted_quantity) || 0;
      const addonId = addon.addon_id ? String(addon.addon_id) : null;
      if (quantity <= 0 || !addonId) continue;
      const catalogAddon = db.prepare('SELECT id FROM addons WHERE id = ?').get(addonId) as
        | { id: string }
        | undefined;
      if (!catalogAddon) continue;
      adjustProductStock(db, {
        productId: null,
        addonId: catalogAddon.id,
        quantityDelta: quantity,
        movementType: 'cancel_restore',
        referenceType: 'order_item',
        referenceId: `${item.id}:${timestamp}`,
        reason: req.reason || 'Item refunded',
        actorUserId: req.createdByUserId,
        createdAt: timestamp,
      });
    }
  }

  const cashSessionId = getOpenSession(db, req.createdByUserId)?.id ?? NO_CASH_SESSION_ID;
  const insertResult = db
    .prepare(`
    INSERT INTO refunds (bill_id, order_item_id, amount_cents, method, reason, shift_id, approved_by, created_by, created_at, cash_session_id)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `)
    .run(
      req.billId,
      req.orderItemId ?? null,
      amountCents,
      req.method,
      req.reason ?? null,
      req.shiftId ?? null,
      approver.id,
      req.createdByUserId,
      timestamp,
      cashSessionId,
    );

  const newRefundedCents = refundedCents + amountCents;
  const paymentStatus = newRefundedCents >= paidCents ? 'refunded' : 'partially_refunded';
  db.prepare('UPDATE bills SET payment_status = ?, updated_at = ? WHERE id = ?').run(
    paymentStatus,
    timestamp,
    req.billId,
  );

  if (isStoreCreditRefund) {
    // A plain 'credit' row — wallet-funded spend is already excluded from the cashback base.
    const creditAmount = (amountCents / minorFactor) * LOYALTY_REDEMPTION_RATE;
    db.prepare(`
      INSERT INTO loyalty_ledger (customer_id, bill_id, type, amount, description, created_at, updated_at)
      VALUES (?, ?, 'credit', ?, ?, ?, ?)
    `).run(
      bill.customer_id,
      req.billId,
      creditAmount,
      `Refund credit for bill ${bill.bill_number}`,
      timestamp,
      timestamp,
    );
  }

  recordOrderAudit(db, {
    orderId: bill.order_id,
    orderItemId: req.orderItemId ?? null,
    actorUserId: req.createdByUserId,
    action: 'refund_issued',
    details: {
      refundId: insertResult.lastInsertRowid,
      billId: req.billId,
      amountCents,
      method: req.method,
      lateRefund,
      approvedBy: approver.id,
      reason: req.reason ?? null,
    },
  });

  if (item) {
    reconcileActiveOrderStatusFromItems(db, bill.order_id, req.createdByUserId);
  }

  const refund = db.prepare('SELECT * FROM refunds WHERE id = ?').get(insertResult.lastInsertRowid);
  const freshBill = db.prepare('SELECT * FROM bills WHERE id = ?').get(req.billId);
  const result: RefundResult = { refund, bill: freshBill };

  if (req.idempotencyKey && req.requestHash) {
    db.prepare(
      'INSERT INTO refund_idempotency (user_id, idempotency_key, bill_id, request_hash, response_json, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(
      req.createdByUserId,
      req.idempotencyKey,
      String(req.billId),
      req.requestHash,
      JSON.stringify(result),
      timestamp,
    );
  }

  return result;
}
