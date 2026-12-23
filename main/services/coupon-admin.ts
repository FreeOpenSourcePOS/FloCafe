/** Managing coupons: creating them, issuing codes to customers, and reporting what they cost. */
import { randomInt, randomUUID } from 'crypto';
import { getDatabase, now, withTxn } from '../db';
import {
  COUPON_BATCH_MAX,
  isValidCouponCode,
  normalizeCouponCode,
  type Coupon,
  type CouponReport,
  type IssuedCouponCode,
} from '../../shared/coupons';
import { recordAudit } from './audit-log';
import { COUNTED_USE, typedPhone } from './coupons';
import { isValidBusinessDate } from './expenses';

type Db = ReturnType<typeof getDatabase>;
type Body = Record<string, unknown>;

export class CouponInputError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
    readonly invalid?: string[],
  ) {
    super(message);
  }
}

const NAME_MAX = 80;
// No 0/O, 1/I/L or U/V pairs, so a code survives being read aloud or copied by hand.
const RANDOM_ALPHABET = '23456789ABCDEFGHJKMNPQRSTWXYZ';
const RANDOM_LENGTH = 8;

const FIELDS = [
  'name',
  'discount_type',
  'value',
  'max_discount',
  'min_subtotal',
  'starts_on',
  'ends_on',
  'total_limit',
  'per_customer_limit',
  'is_active',
] as const;

function bad(code: string, message: string): never {
  throw new CouponInputError(400, code, message);
}

function amount(value: unknown, field: string, min: 'positive' | 'zero'): number {
  const number = typeof value === 'number' ? value : NaN;
  if (!Number.isFinite(number) || number < 0 || (min === 'positive' && number === 0)) {
    bad(
      `invalid_${field}`,
      `${field} must be a ${min === 'zero' ? 'non-negative' : 'positive'} number`,
    );
  }
  return number;
}

function limit(value: unknown, field: string): number | null {
  if (value === null || value === undefined) return null;
  if (!Number.isSafeInteger(value) || (value as number) < 1) {
    bad(`invalid_${field}`, `${field} must be a whole number of at least 1`);
  }
  return value as number;
}

function date(value: unknown, field: string): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string' || !isValidBusinessDate(value)) {
    bad(`invalid_${field}`, `${field} must be a date like 2026-01-31`);
  }
  return value;
}

function parseFields(body: Body): Record<(typeof FIELDS)[number], string | number | null> {
  const name = typeof body.name === 'string' ? body.name.trim() : '';
  if (!name || name.length > NAME_MAX) bad('invalid_name', `Name must be 1-${NAME_MAX} characters`);
  const type = body.discount_type;
  if (type !== 'percentage' && type !== 'amount') {
    bad('invalid_discount_type', 'discount_type must be "percentage" or "amount"');
  }
  const value = amount(body.value, 'value', 'positive');
  if (type === 'percentage' && value > 100) bad('invalid_value', 'A percentage cannot exceed 100');
  const startsOn = date(body.starts_on, 'starts_on');
  const endsOn = date(body.ends_on, 'ends_on');
  if (startsOn && endsOn && endsOn < startsOn) {
    bad('invalid_dates', 'The end date cannot be before the start date');
  }
  const capped = type === 'percentage' && body.max_discount != null;
  return {
    name,
    discount_type: type,
    value,
    max_discount: capped ? amount(body.max_discount, 'max_discount', 'positive') : null,
    min_subtotal: amount(body.min_subtotal ?? 0, 'min_subtotal', 'zero'),
    starts_on: startsOn,
    ends_on: endsOn,
    total_limit: limit(body.total_limit, 'total_limit'),
    per_customer_limit: limit(body.per_customer_limit, 'per_customer_limit'),
    is_active: body.is_active === false || body.is_active === 0 ? 0 : 1,
  };
}

const COUPON_SELECT = `SELECT c.*,
  (SELECT code FROM coupon_codes cc
   WHERE cc.coupon_id = c.id AND cc.max_uses IS NULL AND cc.revoked_at IS NULL
   ORDER BY cc.created_at DESC LIMIT 1) AS shared_code,
  (SELECT COUNT(*) FROM coupon_codes cc WHERE cc.coupon_id = c.id AND cc.max_uses IS NOT NULL) AS issued,
  (SELECT COUNT(*) FROM coupon_redemptions r WHERE r.coupon_id = c.id AND ${COUNTED_USE}) AS uses
  FROM coupons c`;

export function listCoupons(): Coupon[] {
  return getDatabase()
    .prepare(
      `${COUPON_SELECT} WHERE c.archived_at IS NULL ORDER BY c.created_at DESC, c.rowid DESC`,
    )
    .all() as Coupon[];
}

/** Whether checkout has any reason to offer the coupon field. */
export function hasUsableCoupons(): boolean {
  return (
    getDatabase()
      .prepare('SELECT 1 FROM coupons WHERE is_active = 1 AND archived_at IS NULL LIMIT 1')
      .get() !== undefined
  );
}

function getCoupon(db: Db, id: string): Coupon {
  const row = db.prepare(`${COUPON_SELECT} WHERE c.id = ?`).get(id) as Coupon | undefined;
  if (!row || row.archived_at) {
    throw new CouponInputError(404, 'coupon_not_found', 'Coupon not found');
  }
  return row;
}

function codeExists(db: Db, code: string): boolean {
  return db.prepare('SELECT 1 FROM coupon_codes WHERE code = ?').get(code) !== undefined;
}

function randomCode(db: Db): string {
  for (;;) {
    let code = '';
    for (let i = 0; i < RANDOM_LENGTH; i += 1) {
      code += RANDOM_ALPHABET[randomInt(RANDOM_ALPHABET.length)];
    }
    if (!codeExists(db, code)) return code;
  }
}

function insertCode(
  db: Db,
  couponId: string,
  actorId: string,
  entry: { code?: string; phone?: string | null; digits?: string | null; maxUses: number | null },
): string {
  const id = randomUUID();
  db.prepare(
    `INSERT INTO coupon_codes (id, coupon_id, code, phone, phone_digits, max_uses, created_by, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    id,
    couponId,
    entry.code ?? randomCode(db),
    entry.phone ?? null,
    entry.digits ?? null,
    entry.maxUses,
    actorId,
    now(),
  );
  return id;
}

/** Everyone may use a shared code; the coupon's own limits still apply. */
function addSharedCode(db: Db, couponId: string, actorId: string, typed: unknown): void {
  const code = normalizeCouponCode(typed);
  if (code && !isValidCouponCode(code)) {
    bad('invalid_code', 'Use 3-20 letters (A-Z), numbers, dashes or underscores');
  }
  if (code && codeExists(db, code)) {
    throw new CouponInputError(409, 'code_taken', 'Another coupon already uses this code');
  }
  insertCode(db, couponId, actorId, { code: code || undefined, maxUses: null });
}

export function createCoupon(body: Body, actorId: string): Coupon {
  const fields = parseFields(body);
  return withTxn(() => {
    const db = getDatabase();
    const id = randomUUID();
    db.prepare(
      `INSERT INTO coupons (id, ${FIELDS.join(', ')}, created_by, created_at, updated_at)
       VALUES (?, ${FIELDS.map(() => '?').join(', ')}, ?, ?, ?)`,
    ).run(id, ...FIELDS.map((field) => fields[field]), actorId, now(), now());
    if (body.shared === true) addSharedCode(db, id, actorId, body.code);
    recordAudit({
      action: 'coupon.created',
      entityId: id,
      entityName: String(fields.name),
      after: fields,
    });
    return getCoupon(db, id);
  });
}

/** Orders that already carry the coupon keep the terms they were given. */
export function updateCoupon(id: string, body: Body): Coupon {
  return withTxn(() => {
    const db = getDatabase();
    const before = getCoupon(db, id);
    const fields = parseFields({ ...before, ...body });
    db.prepare(
      `UPDATE coupons SET ${FIELDS.map((field) => `${field} = ?`).join(', ')}, updated_at = ? WHERE id = ?`,
    ).run(...FIELDS.map((field) => fields[field]), now(), id);
    recordAudit({
      action: 'coupon.updated',
      entityId: id,
      entityName: String(fields.name),
      before: Object.fromEntries(FIELDS.map((field) => [field, before[field]])),
      after: fields,
    });
    return getCoupon(db, id);
  });
}

/** Deletes a coupon nobody has used; a used one is archived so past orders keep their record. */
export function removeCoupon(id: string): { archived: boolean } {
  return withTxn(() => {
    const db = getDatabase();
    const coupon = getCoupon(db, id);
    const used = db.prepare('SELECT 1 FROM coupon_redemptions WHERE coupon_id = ?').get(id);
    if (used) {
      db.prepare('UPDATE coupons SET archived_at = ?, updated_at = ? WHERE id = ?').run(
        now(),
        now(),
        id,
      );
    } else {
      db.prepare('DELETE FROM coupon_codes WHERE coupon_id = ?').run(id);
      db.prepare('DELETE FROM coupons WHERE id = ?').run(id);
    }
    recordAudit({
      action: used ? 'coupon.archived' : 'coupon.deleted',
      entityId: id,
      entityName: coupon.name,
    });
    return { archived: Boolean(used) };
  });
}

const CODE_USED = `(cc.max_uses IS NOT NULL AND (SELECT COUNT(*) FROM coupon_redemptions r
  WHERE r.code_id = cc.id AND ${COUNTED_USE}) >= cc.max_uses)`;

const CODE_SELECT = `SELECT cc.id, cc.code, cc.phone, cc.created_at, cu.name AS customer_name,
  COALESCE(cu.marketing_consent, 0) AS marketing_consent,
  CASE WHEN ${CODE_USED} THEN 'used' WHEN cc.revoked_at IS NOT NULL THEN 'withdrawn'
    ELSE 'unused' END AS status
  FROM coupon_codes cc
  LEFT JOIN customers cu ON cu.phone_digits = cc.phone_digits AND cc.phone_digits != ''`;

type Recipient = { digits: string; phone: string };

function recipients(db: Db, body: Body): Recipient[] {
  const byDigits = new Map<string, Recipient>();
  const invalid: string[] = [];
  for (const customerId of Array.isArray(body.customer_ids) ? body.customer_ids : []) {
    const row = db
      .prepare(
        `SELECT phone, phone_digits FROM customers
         WHERE id = ? AND is_active = 1 AND anonymized_at IS NULL`,
      )
      .get(String(customerId)) as { phone: string | null; phone_digits: string | null } | undefined;
    if (!row?.phone || !row.phone_digits) invalid.push(String(customerId));
    else byDigits.set(row.phone_digits, { digits: row.phone_digits, phone: row.phone });
  }
  for (const input of Array.isArray(body.phones) ? body.phones : []) {
    const typed = typedPhone(db, input);
    if (typed) byDigits.set(typed.digits, { digits: typed.digits, phone: typed.e164 });
    else invalid.push(String(input));
  }
  if (invalid.length > 0) {
    throw new CouponInputError(400, 'invalid_phone', 'Some phone numbers are not valid', invalid);
  }
  return [...byDigits.values()];
}

/** Issues single-use codes: one per customer, or a batch that anyone holding a code can use. */
export function issueCodes(
  id: string,
  body: Body,
  actorId: string,
): { codes: IssuedCouponCode[]; skipped: number } {
  return withTxn(() => {
    const db = getDatabase();
    const coupon = getCoupon(db, id);
    const people = recipients(db, body);
    const count = people.length || Number(body.count);
    if (!Number.isSafeInteger(count) || count < 1 || count > COUPON_BATCH_MAX) {
      bad('invalid_count', `Issue between 1 and ${COUPON_BATCH_MAX} codes at a time`);
    }
    const holds = db.prepare(
      `SELECT 1 FROM coupon_codes cc WHERE cc.coupon_id = ? AND cc.phone_digits = ?
       AND cc.revoked_at IS NULL AND NOT ${CODE_USED}`,
    );
    const ids: string[] = [];
    if (people.length > 0) {
      for (const person of people) {
        if (holds.get(id, person.digits)) continue;
        ids.push(insertCode(db, id, actorId, { ...person, maxUses: 1 }));
      }
    } else {
      for (let i = 0; i < count; i += 1) ids.push(insertCode(db, id, actorId, { maxUses: 1 }));
    }
    if (ids.length > 0) {
      recordAudit({
        action: 'coupon.codes_issued',
        entityId: id,
        entityName: coupon.name,
        details: { count: ids.length, to_customers: people.length > 0 },
      });
    }
    const codes = db
      .prepare(`${CODE_SELECT} WHERE cc.id IN (SELECT value FROM json_each(?)) ORDER BY cc.rowid`)
      .all(JSON.stringify(ids)) as IssuedCouponCode[];
    return { codes, skipped: people.length > 0 ? people.length - ids.length : 0 };
  });
}

export function listCodes(
  id: string,
  query: { search?: unknown; limit?: unknown; offset?: unknown },
): { codes: IssuedCouponCode[]; total: number } {
  const db = getDatabase();
  getCoupon(db, id);
  const search = typeof query.search === 'string' ? query.search.trim() : '';
  const like = `%${search.replace(/[\\%_]/g, '\\$&')}%`;
  const digits = search.replace(/\D/g, '');
  const where = `cc.coupon_id = ? AND cc.max_uses IS NOT NULL
    AND (? = '' OR cc.code LIKE ? ESCAPE '\\' OR cu.name LIKE ? ESCAPE '\\'
      OR (? != '' AND cc.phone_digits LIKE ?))`;
  const params = [id, search, like, like, digits, `%${digits}%`];
  const limitRows = Math.min(200, Math.max(1, Math.floor(Number(query.limit)) || 50));
  const offset = Math.max(0, Math.floor(Number(query.offset)) || 0);
  const codes = db
    .prepare(`${CODE_SELECT} WHERE ${where} ORDER BY cc.rowid DESC LIMIT ? OFFSET ?`)
    .all(...params, limitRows, offset) as IssuedCouponCode[];
  const total = db
    .prepare(
      `SELECT COUNT(*) AS n FROM coupon_codes cc
       LEFT JOIN customers cu ON cu.phone_digits = cc.phone_digits AND cc.phone_digits != ''
       WHERE ${where}`,
    )
    .get(...params) as { n: number };
  return { codes, total: total.n };
}

export function withdrawCode(couponId: string, codeId: string): { withdrawn: true } {
  return withTxn(() => {
    const db = getDatabase();
    const coupon = getCoupon(db, couponId);
    const { changes } = db
      .prepare(
        'UPDATE coupon_codes SET revoked_at = ? WHERE id = ? AND coupon_id = ? AND revoked_at IS NULL',
      )
      .run(now(), codeId, couponId);
    if (changes === 0) throw new CouponInputError(404, 'code_not_found', 'Code not found');
    recordAudit({ action: 'coupon.code_withdrawn', entityId: couponId, entityName: coupon.name });
    return { withdrawn: true as const };
  });
}

/**
 * Paid bills only, by business day. Bills refunded in full gave nothing away. Split checks can be
 * paid on different days, so the one use counts on the day of the order's first paid check.
 */
export function couponReport(from: string, to: string, bounds: [string, string]): CouponReport {
  const db = getDatabase();
  const source = `FROM bills b JOIN coupon_redemptions r ON r.order_id = b.order_id AND r.released_at IS NULL
    WHERE b.coupon_code IS NOT NULL AND b.payment_status IN ('paid', 'partially_refunded')
      AND b.paid_at >= @from AND b.paid_at < @until`;
  const range = { from: bounds[0], until: bounds[1] };
  const totals = `COUNT(DISTINCT CASE WHEN NOT EXISTS (
      SELECT 1 FROM bills f WHERE f.order_id = b.order_id AND f.paid_at < @from
        AND f.payment_status IN ('paid', 'partially_refunded')
    ) THEN b.order_id END) AS uses, SUM(b.discount_amount) AS discount_total`;
  const coupons = db
    .prepare(
      `SELECT r.coupon_id, (SELECT name FROM coupons c WHERE c.id = r.coupon_id) AS name, ${totals},
         SUM(b.total) AS sales_total
       ${source} GROUP BY r.coupon_id ORDER BY discount_total DESC, name`,
    )
    .all(range) as CouponReport['coupons'];
  const staff = db
    .prepare(
      `SELECT r.applied_by AS staff_id, (SELECT name FROM users u WHERE u.id = r.applied_by) AS name,
         ${totals}
       ${source} GROUP BY r.applied_by ORDER BY uses DESC, name`,
    )
    .all(range) as CouponReport['staff'];
  return { from, to, coupons, staff };
}
