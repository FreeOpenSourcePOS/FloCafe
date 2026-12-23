/** Coupon rules: what a code is worth on an order, who may use it, and which uses count. */
import Decimal from 'decimal.js';
import { randomUUID } from 'crypto';
import { getDatabase, getSettingValue, now, recordOrderAudit } from '../db';
import { normalizeCouponCode } from '../../shared/coupons';
import type {
  AvailableCoupon,
  CouponDiscountType,
  CouponQuote,
  CouponRefusal,
  CouponSummary,
  OrderCouponState,
} from '../../shared/coupons';
import { parsePhoneE164, stripPhoneDigits } from '../lib/phone';
import { getContextUserId } from './change-context';
import { findCustomerByCanonicalOrLegacyPhone } from './customer-writes';
import { currentBusinessDate } from './expenses';
import { calculateOrderTotals } from './orders';

type Db = ReturnType<typeof getDatabase>;

export type CouponCustomer = { id?: string | null; phone_digits?: string | null };

type Terms = {
  discount_type: CouponDiscountType;
  value: number;
  max_discount: number | null;
  min_subtotal: number;
};

type CodeRow = Terms & {
  code_id: string;
  coupon_id: string;
  code: string;
  name: string;
  phone_digits: string | null;
  max_uses: number | null;
  revoked_at: string | null;
  starts_on: string | null;
  ends_on: string | null;
  total_limit: number | null;
  per_customer_limit: number | null;
  is_active: number;
  archived_at: string | null;
};

type RedemptionRow = Terms & {
  id: string;
  coupon_id: string;
  code_id: string;
  code: string;
  name: string;
  ends_on: string | null;
  order_id: number;
  phone_digits: string | null;
  applied_by: string;
  released_at: string | null;
  release_reason: string | null;
};

export class CouponError extends Error {
  readonly statusCode = 409;
  constructor(
    readonly diagnosticCode: CouponRefusal,
    message: string,
    readonly couponDetails: { shortfall?: number; starts_on?: string; ends_on?: string } = {},
  ) {
    super(message);
  }
}

/** A cancelled order, or one refunded in full, hands its use back. */
export const COUNTED_USE = `r.released_at IS NULL
  AND NOT EXISTS (SELECT 1 FROM orders o WHERE o.id = r.order_id AND o.status = 'cancelled')
  AND NOT (
    EXISTS (SELECT 1 FROM bills b WHERE b.order_id = r.order_id)
    AND NOT EXISTS (
      SELECT 1 FROM bills b WHERE b.order_id = r.order_id AND b.payment_status != 'refunded'
    )
  )`;

const CODE_COLUMNS = `cc.id AS code_id, cc.coupon_id, cc.code, cc.phone_digits, cc.max_uses,
  cc.revoked_at, c.name, c.discount_type, c.value, c.max_discount, c.min_subtotal, c.starts_on,
  c.ends_on, c.total_limit, c.per_customer_limit, c.is_active, c.archived_at`;

function countUses(db: Db, where: string, params: unknown[], exceptOrder: number | null): number {
  const row = db
    .prepare(
      `SELECT COUNT(*) AS n FROM coupon_redemptions r
       WHERE ${where} AND r.order_id IS NOT ? AND ${COUNTED_USE}`,
    )
    .get(...params, exceptOrder) as { n: number };
  return row.n;
}

/** Lines that already carry their own discount earn nothing more from a coupon. */
function eligibleSubtotal(db: Db, orderId: number): number {
  const items = calculateOrderTotals(db, orderId).activeItems as {
    subtotal: number | null;
    discount_amount?: number | null;
  }[];
  return items
    .filter((item) => !(Number(item.discount_amount) > 0))
    .reduce((sum, item) => sum.plus(item.subtotal || 0), new Decimal(0))
    .toNumber();
}

export function couponDiscount(terms: Terms, eligible: number, decimals: number): number {
  if (eligible <= 0) return 0;
  let amount = new Decimal(terms.value);
  if (terms.discount_type === 'percentage') {
    amount = amount.mul(eligible).div(100);
    if (terms.max_discount !== null) amount = Decimal.min(amount, terms.max_discount);
  }
  return Decimal.min(amount, eligible).toDecimalPlaces(decimals, Decimal.ROUND_HALF_UP).toNumber();
}

function shortfall(terms: Terms, eligible: number): number {
  return Decimal.max(0, new Decimal(terms.min_subtotal).minus(eligible)).toNumber();
}

function overCustomerLimit(
  db: Db,
  coupon: { coupon_id: string; per_customer_limit: number | null },
  phone: string,
  orderId: number | null,
): boolean {
  return (
    coupon.per_customer_limit !== null &&
    countUses(db, 'r.coupon_id = ? AND r.phone_digits = ?', [coupon.coupon_id, phone], orderId) >=
      coupon.per_customer_limit
  );
}

/** Throws a `CouponError` naming the first reason this code cannot be used. */
function assertUsable(
  db: Db,
  row: CodeRow | undefined,
  use: { phone: string | null; eligible: number; orderId: number | null },
): asserts row is CodeRow {
  if (!row) throw new CouponError('coupon_not_found', 'No coupon has this code');
  if (row.revoked_at || row.archived_at || !row.is_active) {
    throw new CouponError('coupon_inactive', 'This coupon has been switched off');
  }
  const today = currentBusinessDate();
  if (row.starts_on && today < row.starts_on) {
    throw new CouponError('coupon_not_started', 'This coupon is not valid yet', {
      starts_on: row.starts_on,
    });
  }
  if (row.ends_on && today > row.ends_on) {
    throw new CouponError('coupon_expired', 'This coupon has expired', { ends_on: row.ends_on });
  }
  if (!use.phone && (row.phone_digits || row.per_customer_limit !== null)) {
    throw new CouponError('coupon_customer_required', "This coupon needs the customer's phone");
  }
  if (row.phone_digits && row.phone_digits !== use.phone) {
    throw new CouponError('coupon_wrong_customer', 'This coupon belongs to another phone number');
  }
  if (
    row.max_uses !== null &&
    countUses(db, 'r.code_id = ?', [row.code_id], use.orderId) >= row.max_uses
  ) {
    throw new CouponError('coupon_used', 'This coupon has already been used');
  }
  if (
    row.total_limit !== null &&
    countUses(db, 'r.coupon_id = ?', [row.coupon_id], use.orderId) >= row.total_limit
  ) {
    throw new CouponError('coupon_used_up', 'This coupon has reached its total use limit');
  }
  if (use.phone && overCustomerLimit(db, row, use.phone, use.orderId)) {
    throw new CouponError('coupon_customer_limit', 'This customer has used this coupon already');
  }
  if (use.eligible <= 0) {
    throw new CouponError('coupon_no_items', 'No item on this order can take a coupon');
  }
  const missing = shortfall(row, use.eligible);
  if (missing > 0) {
    throw new CouponError('coupon_minimum', 'The order is below the minimum for this coupon', {
      shortfall: missing,
    });
  }
}

function findCode(db: Db, code: string): CodeRow | undefined {
  return db
    .prepare(
      `SELECT ${CODE_COLUMNS} FROM coupon_codes cc JOIN coupons c ON c.id = cc.coupon_id
       WHERE cc.code = ?`,
    )
    .get(normalizeCouponCode(code)) as CodeRow | undefined;
}

function summary(row: CodeRow | RedemptionRow): CouponSummary {
  return {
    coupon_id: row.coupon_id,
    code: row.code,
    name: row.name,
    discount_type: row.discount_type,
    value: row.value,
    max_discount: row.max_discount,
    min_subtotal: row.min_subtotal,
    ends_on: row.ends_on,
  };
}

export function customerPhone(db: Db, customerId: unknown): string | null {
  if (!customerId) return null;
  const row = db.prepare('SELECT phone_digits FROM customers WHERE id = ?').get(customerId) as
    | { phone_digits: string | null }
    | undefined;
  return row?.phone_digits || null;
}

/** The digits a typed number is matched by: the saved customer's own, or the full number. */
export function typedPhone(db: Db, input: unknown): { digits: string; e164: string } | null {
  const raw = typeof input === 'string' ? input.trim() : '';
  const parsed = raw ? parsePhoneE164(raw, getSettingValue('country') || '') : null;
  if (!parsed) return null;
  const customer = findCustomerByCanonicalOrLegacyPhone(db, parsed.e164, raw);
  const digits = customerPhone(db, customer?.id) || stripPhoneDigits(parsed.e164);
  return { digits, e164: parsed.e164 };
}

/** What a code would take off a cart that is not an order yet. Reserves nothing. */
export function quoteCoupon(
  db: Db,
  input: { code: string; phone: string | null; subtotal: number; decimals: number },
): CouponQuote {
  const row = findCode(db, input.code);
  assertUsable(db, row, { phone: input.phone, eligible: input.subtotal, orderId: null });
  return { ...summary(row), discount_amount: couponDiscount(row, input.subtotal, input.decimals) };
}

/** The unused coupons issued to one phone number, usable ones first. */
export function couponsForPhone(
  db: Db,
  phone: string,
  subtotal: number,
  orderId: number | null,
): AvailableCoupon[] {
  const eligible = orderId === null ? subtotal : eligibleSubtotal(db, orderId);
  const rows = db
    .prepare(
      `SELECT ${CODE_COLUMNS} FROM coupon_codes cc JOIN coupons c ON c.id = cc.coupon_id
       WHERE cc.phone_digits = ? AND cc.revoked_at IS NULL AND c.archived_at IS NULL
       ORDER BY c.ends_on IS NULL, c.ends_on, cc.created_at LIMIT 100`,
    )
    .all(phone) as CodeRow[];
  const coupons: AvailableCoupon[] = [];
  for (const row of rows) {
    let refusal: CouponRefusal | null = null;
    let missing: number | null = null;
    try {
      assertUsable(db, row, { phone, eligible, orderId });
    } catch (error) {
      if (!(error instanceof CouponError)) throw error;
      refusal = error.diagnosticCode;
      missing = error.couponDetails.shortfall ?? null;
    }
    if (refusal === 'coupon_used') continue;
    coupons.push({ ...summary(row), refusal, shortfall: missing });
  }
  return coupons.sort((a, b) => Number(a.refusal !== null) - Number(b.refusal !== null));
}

function activeRedemption(db: Db, orderId: number): RedemptionRow | undefined {
  return db
    .prepare(
      `SELECT r.*, c.name, c.ends_on FROM coupon_redemptions r JOIN coupons c ON c.id = r.coupon_id
       WHERE r.order_id = ? AND r.released_at IS NULL`,
    )
    .get(orderId) as RedemptionRow | undefined;
}

export function orderCouponState(db: Db, orderId: number): OrderCouponState {
  const active = activeRedemption(db, orderId);
  if (active) {
    const order = db.prepare('SELECT discount_amount FROM orders WHERE id = ?').get(orderId) as {
      discount_amount: number | null;
    };
    const discount_amount = Number(order.discount_amount || 0);
    return { applied: { ...summary(active), discount_amount }, removed: null };
  }
  const last = db
    .prepare(
      `SELECT code, release_reason FROM coupon_redemptions WHERE order_id = ? ORDER BY rowid DESC LIMIT 1`,
    )
    .get(orderId) as { code: string; release_reason: string } | undefined;
  const reason = last?.release_reason;
  return {
    applied: null,
    removed:
      last && (reason === 'below_minimum' || reason === 'customer_changed')
        ? { code: last.code, reason }
        : null,
  };
}

type OrderRow = {
  id: number | string;
  customer_id: string | null;
  coupon_code?: string | null;
  discount_amount: number | null;
  discount_value: number | null;
};

/** Reserves one use for the order. Run inside the transaction that writes the discount. */
export function reserveCoupon(
  db: Db,
  order: OrderRow,
  input: { code: string; phone?: unknown; replaceDiscount: boolean; actorUserId: string },
  decimals: number,
): { type: CouponDiscountType; value: number; amount: number } {
  const orderId = Number(order.id);
  const row = findCode(db, input.code);
  if (order.coupon_code && order.coupon_code !== row?.code) {
    throw new CouponError('coupon_on_order', 'This order already has a coupon. Remove it first.');
  }
  const eligible = eligibleSubtotal(db, orderId);
  // The customer on the order is who gets the coupon; a typed number only fills a gap.
  const phone = customerPhone(db, order.customer_id) ?? typedPhone(db, input.phone)?.digits ?? null;
  if (!order.coupon_code) {
    assertUsable(db, row, { phone, eligible, orderId });
    const hasManual = Number(order.discount_amount) > 0 || Number(order.discount_value) > 0;
    if (hasManual && !input.replaceDiscount) {
      throw new CouponError(
        'coupon_replaces_discount',
        'This order has a manual discount. Confirm before replacing it with the coupon.',
      );
    }
    db.prepare(
      `INSERT INTO coupon_redemptions (id, coupon_id, code_id, code, order_id, phone_digits,
         discount_type, value, max_discount, min_subtotal, applied_by, applied_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      randomUUID(),
      row.coupon_id,
      row.code_id,
      row.code,
      orderId,
      phone,
      row.discount_type,
      row.value,
      row.max_discount,
      row.min_subtotal,
      input.actorUserId,
      now(),
    );
    db.prepare('UPDATE orders SET coupon_code = ? WHERE id = ?').run(row.code, orderId);
    db.prepare(
      `UPDATE bills SET coupon_code = ? WHERE order_id = ? AND payment_status IN ('unpaid', 'partial', 'partially_paid')`,
    ).run(row.code, orderId);
  }
  const terms = activeRedemption(db, orderId)!;
  return {
    type: terms.discount_type,
    value: terms.value,
    amount: couponDiscount(terms, eligible, decimals),
  };
}

export type ReleaseReason = 'removed' | 'replaced' | 'below_minimum' | 'customer_changed';

/** Takes the coupon off the order and hands the use back. The caller rewrites the totals. */
export function releaseCoupon(db: Db, orderId: number, reason: ReleaseReason): void {
  const active = activeRedemption(db, orderId);
  if (active) {
    db.prepare(
      'UPDATE coupon_redemptions SET released_at = ?, release_reason = ? WHERE id = ?',
    ).run(now(), reason, active.id);
  }
  const clear =
    'coupon_code = NULL, discount_type = NULL, discount_value = NULL, discount_reason = NULL';
  db.prepare(`UPDATE orders SET ${clear} WHERE id = ?`).run(orderId);
  db.prepare(
    `UPDATE bills SET ${clear} WHERE order_id = ? AND payment_status IN ('unpaid', 'partial', 'partially_paid')`,
  ).run(orderId);
  if (active) {
    recordOrderAudit(db, {
      orderId,
      actorUserId: getContextUserId() ?? active.applied_by,
      action: 'coupon_removed',
      details: { code: active.code, reason },
    });
  }
}

/** Never both: a manual discount replaces a coupon only after the cashier confirms it. */
export function clearCouponForManualDiscount(
  db: Db,
  order: { id: number | string; coupon_code?: string | null },
  value: number,
  confirmed: unknown,
): void {
  if (!order.coupon_code) return;
  if (value > 0 && confirmed !== true) {
    throw new CouponError(
      'coupon_on_order',
      'This order has a coupon. Confirm before replacing it with a manual discount.',
    );
  }
  releaseCoupon(db, Number(order.id), value > 0 ? 'replaced' : 'removed');
}

function orderCustomerId(db: Db, orderId: number): string | null {
  const order = db.prepare('SELECT customer_id FROM orders WHERE id = ?').get(orderId) as
    | { customer_id: string | null }
    | undefined;
  return order?.customer_id ?? null;
}

/** Keeps the coupon on an edited order under the terms it was given, or drops it. */
export function keepOrderCoupon(
  orderId: number,
  decimals: number,
  nextCustomer?: CouponCustomer | null,
): number {
  const db = getDatabase();
  const active = activeRedemption(db, orderId);
  if (!active) return 0;
  // Clearing the customer of an order that has none leaves the phone the cashier typed.
  const unchanged =
    nextCustomer === undefined || (nextCustomer === null && !orderCustomerId(db, orderId));
  const phone = unchanged ? active.phone_digits : nextCustomer?.phone_digits || null;
  if (phone !== active.phone_digits) {
    const code = db
      .prepare(
        `SELECT cc.phone_digits, cc.coupon_id, c.per_customer_limit
         FROM coupon_codes cc JOIN coupons c ON c.id = cc.coupon_id WHERE cc.id = ?`,
      )
      .get(active.code_id) as {
      phone_digits: string | null;
      coupon_id: string;
      per_customer_limit: number | null;
    };
    const belongsToOther = code.phone_digits !== null && code.phone_digits !== phone;
    const overLimit = phone
      ? overCustomerLimit(db, code, phone, orderId)
      : code.per_customer_limit !== null;
    if (belongsToOther || overLimit) {
      releaseCoupon(db, orderId, 'customer_changed');
      return 0;
    }
    db.prepare('UPDATE coupon_redemptions SET phone_digits = ? WHERE id = ?').run(phone, active.id);
  }
  const eligible = eligibleSubtotal(db, orderId);
  if (eligible <= 0 || shortfall(active, eligible) > 0) {
    releaseCoupon(db, orderId, 'below_minimum');
    return 0;
  }
  return couponDiscount(active, eligible, decimals);
}

/** Erases a customer's number. Their unused codes are withdrawn, never left open to anyone. */
export function eraseCouponPhone(db: Db, phone: string | null): void {
  const digits = stripPhoneDigits(phone || '');
  if (!digits) return;
  db.prepare(
    `UPDATE coupon_codes SET phone = NULL, phone_digits = '', revoked_at = COALESCE(revoked_at, ?)
     WHERE phone_digits = ?`,
  ).run(now(), digits);
  db.prepare('UPDATE coupon_redemptions SET phone_digits = NULL WHERE phone_digits = ?').run(
    digits,
  );
}
