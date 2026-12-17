/**
 * Cash a rider brings back for a delivery order, as drawer pay-ins and pay-outs.
 *
 * The drawer holds the returned amount minus the cash already recorded as payments
 * on the order's bills, so money is never counted twice. Every change posts only the
 * difference to what was posted before; earlier movements and closed days never change.
 */
import {
  getDatabase,
  localDateInTimezone,
  now,
  tenantBusinessDayStartTime,
  withTxn,
} from '../../db';
import { getCurrencyMinorUnitFactor } from '../../countries';
import { recordAudit } from '../audit-log';
import { fromMinorUnits } from '../audit-amount';
import {
  closedDayExists,
  insertCashDrawerMovement,
  tenantTimezone,
} from '../cash-drawer-movements';
import { getTenantCurrency } from '../refund';
import {
  getOpenSession,
  NO_CASH_SESSION_ID,
  requireOpenSessionForCash,
} from '../shift-session-gate';
import { PartnerError } from './credentials';
import { setPartnerOrderMoney } from './money';

type Db = ReturnType<typeof getDatabase>;

export interface RiderCashState {
  eligible: boolean;
  amount_minor: number;
  /** Cash already recorded as payments on the order's bills. */
  paid_cash_minor: number;
  /** Net rider cash movements posted to the drawer for this order. */
  drawer_minor: number;
  /** An amount saved before rider cash moved the drawer; saving it again posts it. */
  recorded_only: boolean;
}

function cashPaidMinor(db: Db, orderId: number): number {
  const factor = getCurrencyMinorUnitFactor(getTenantCurrency(db));
  const row = db
    .prepare(
      `SELECT COALESCE(SUM(ROUND(CAST(json_extract(je.value, '$.amount') AS REAL) * ?)), 0) AS paid
       FROM bills b
       JOIN json_each(CASE
         WHEN json_valid(b.payment_details) AND json_type(b.payment_details) = 'array' THEN b.payment_details
         WHEN json_valid(b.payment_details) THEN json_array(b.payment_details)
         ELSE '[]' END) je
       LEFT JOIN payment_methods pm
         ON pm.id = CAST(json_extract(je.value, '$.payment_method_id') AS INTEGER)
         AND lower(trim(pm.name)) = 'cash'
       WHERE b.order_id = ? AND json_type(je.value) = 'object'
         AND (lower(trim(json_extract(je.value, '$.method'))) = 'cash' OR pm.id IS NOT NULL)`,
    )
    .get(factor, orderId) as { paid: number };
  return Math.round(row.paid);
}

function postedMinor(db: Db, orderId: number): number {
  const row = db
    .prepare(
      `SELECT COALESCE(SUM(CASE m.movement_type WHEN 'pay_in' THEN m.amount_cents ELSE -m.amount_cents END), 0) AS posted
       FROM partner_rider_cash_movements r JOIN cash_drawer_movements m ON m.id = r.cash_movement_id
       WHERE r.order_id = ? AND m.voided_at IS NULL`,
    )
    .get(orderId) as { posted: number };
  return row.posted;
}

function declaredMinor(db: Db, orderId: number): number | null {
  const row = db
    .prepare('SELECT amount_minor FROM partner_rider_cash WHERE order_id = ?')
    .get(orderId) as { amount_minor: number } | undefined;
  return row?.amount_minor ?? null;
}

/** Partner orders, and the store's own orders sent out with a partner's rider. */
function eligibleOrder(db: Db, orderId: number) {
  return db
    .prepare(
      `SELECT o.order_number AS orderNumber FROM orders o
       WHERE o.id = ? AND (
         EXISTS (SELECT 1 FROM channel_orders c WHERE c.order_id = o.id AND c.source LIKE 'partner:%')
         OR EXISTS (SELECT 1 FROM delivery_jobs j WHERE j.order_id = o.id))`,
    )
    .get(orderId) as { orderNumber: string } | undefined;
}

export function riderCashState(db: Db, orderId: number): RiderCashState {
  const declared = declaredMinor(db, orderId);
  const legacy =
    declared === null
      ? ((
          db
            .prepare(
              `SELECT m.rider_cash_returned_minor AS amount FROM partner_order_money m
               JOIN channel_orders c ON c.id = m.channel_order_id WHERE c.order_id = ?`,
            )
            .get(orderId) as { amount: number } | undefined
        )?.amount ?? 0)
      : 0;
  return {
    eligible: Boolean(eligibleOrder(db, orderId)),
    amount_minor: declared ?? legacy,
    paid_cash_minor: cashPaidMinor(db, orderId),
    drawer_minor: postedMinor(db, orderId),
    recorded_only: legacy > 0,
  };
}

function postDifference(db: Db, orderId: number, userId: string, sessionHint?: unknown): void {
  const declared = declaredMinor(db, orderId);
  if (declared === null) return;
  const delta = Math.max(0, declared - cashPaidMinor(db, orderId)) - postedMinor(db, orderId);
  if (delta === 0) return;
  const hinted = db
    .prepare("SELECT id FROM cash_sessions WHERE id = ? AND status = 'open'")
    .get(Number(sessionHint) || 0) as { id: number } | undefined;
  const orderNumber = (
    db.prepare('SELECT order_number AS n FROM orders WHERE id = ?').get(orderId) as { n: string }
  ).n;
  const movementType = delta > 0 ? 'pay_in' : 'pay_out';
  const businessDate = localDateInTimezone(
    new Date(),
    tenantTimezone(),
    tenantBusinessDayStartTime(db),
  );
  const reason = `Rider cash: order ${orderNumber}`;
  const movementId = insertCashDrawerMovement(db, {
    businessDate,
    movementType,
    amountCents: Math.abs(delta),
    reason,
    createdBy: userId,
    cashSessionId: hinted?.id ?? getOpenSession(db, userId)?.id ?? NO_CASH_SESSION_ID,
  });
  db.prepare(
    'INSERT INTO partner_rider_cash_movements (cash_movement_id, order_id) VALUES (?, ?)',
  ).run(movementId, orderId);
  recordAudit({
    action: 'cash_movement.recorded',
    entityId: movementId,
    amount: fromMinorUnits(Math.abs(delta)),
    details: {
      movement_type: movementType,
      amount_cents: Math.abs(delta),
      business_date: businessDate,
      reason,
    },
  });
}

/**
 * Staff entry of the cash a rider returned. A change to the drawer follows the manual
 * cash movement rules: open shift when the store requires one, never on a closed day.
 */
export function setRiderCash(
  db: Db,
  orderId: number,
  amountMinor: unknown,
  userId: string,
): RiderCashState {
  if (!Number.isSafeInteger(amountMinor) || (amountMinor as number) < 0) {
    throw new PartnerError(400, 'amount_minor must be a non-negative integer', 'invalid_input');
  }
  if (!eligibleOrder(db, orderId)) {
    throw new PartnerError(404, 'No rider delivers this order', 'not_partner_order');
  }
  return withTxn(() => {
    db.prepare(
      `INSERT INTO partner_rider_cash (order_id, amount_minor, updated_by, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT(order_id) DO UPDATE SET amount_minor = excluded.amount_minor,
         updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
    ).run(orderId, amountMinor, userId, now());
    // Sales reports by partner read the amount from the partner money row.
    if (
      db
        .prepare("SELECT 1 FROM channel_orders WHERE order_id = ? AND source LIKE 'partner:%'")
        .get(orderId)
    ) {
      setPartnerOrderMoney(db, orderId, { rider_cash_returned_minor: amountMinor });
    }
    const before = postedMinor(db, orderId);
    const wanted = Math.max(0, (amountMinor as number) - cashPaidMinor(db, orderId));
    if (wanted !== before) {
      try {
        requireOpenSessionForCash(db, userId);
        postDifference(db, orderId, userId);
      } catch (error) {
        const failure = error as Error & {
          statusCode?: number;
          code?: string;
          diagnosticCode?: string;
        };
        if (failure.statusCode !== 409) throw error;
        throw new PartnerError(
          409,
          failure.message,
          failure.code === 'day_closed' ? 'day_already_closed' : 'cash_session_required',
        );
      }
    }
    return riderCashState(db, orderId);
  });
}

/**
 * Keeps the drawer right after the order's cash payments change. Runs inside the payment
 * transaction and never blocks it: on a closed day nothing is posted.
 */
export function reconcileRiderCash(
  db: Db,
  orderId: number | string,
  userId: string,
  sessionHint?: unknown,
): void {
  // Almost every payment has no rider cash; leave the payment path untouched for those.
  if (declaredMinor(db, Number(orderId)) === null) return;
  const today = localDateInTimezone(new Date(), tenantTimezone(), tenantBusinessDayStartTime(db));
  if (closedDayExists(db, today)) return;
  postDifference(db, Number(orderId), userId, sessionHint);
}
