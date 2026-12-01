import { Router, type ErrorRequestHandler, type Request } from 'express';
import { getCurrencyMinorUnitFactor, RegionalNotConfiguredError } from '../countries';
import { getDatabase, now, recordOrderAudit } from '../db';
import { requirePermission } from '../services/authorization';
import { getTenantCurrency } from '../services/refund';
import type { BillRetentionImpact } from '../../shared/bill-retention';

type Db = ReturnType<typeof getDatabase>;
type RetentionBill = {
  id: number;
  bill_number: string;
  order_id: number;
  customer_id: string | null;
  order_customer_id: string | null;
  order_status: string;
  archived_at: string | null;
  loyalty_reversed_at: string | null;
  paid_amount: number;
  paid_at: string | null;
  printed_at: string | null;
  payment_details: string | null;
  payment_status: string;
  split_group_id: string | null;
};

const router = Router();
const permission = requirePermission('bills.delete');
const readPermission = requirePermission('bills.read');

function assess(db: Db, id: string) {
  const bill = db
    .prepare(`
    SELECT b.*, o.status AS order_status, o.customer_id AS order_customer_id
    FROM bills b JOIN orders o ON o.id = b.order_id WHERE b.id = ?
  `)
    .get(id) as RetentionBill | undefined;
  if (!bill) return null;

  const count = (sql: string, ...params: (string | number)[]) =>
    (db.prepare(sql).get(...params) as { n: number }).n;
  const countBillRows = (table: string) =>
    count(`SELECT COUNT(*) AS n FROM ${table} WHERE bill_id = ?`, bill.id);
  const countMovements = (table: string) =>
    count(
      `
    SELECT COUNT(*) AS n FROM ${table}
    WHERE reference_type = 'order_item'
      AND reference_id IN (SELECT CAST(id AS TEXT) FROM order_items WHERE order_id = ?)
  `,
      bill.order_id,
    );
  const payments = count(
    `
    SELECT CASE WHEN trim(details) = '' THEN 0
      WHEN json_valid(details) THEN CASE WHEN json_type(details) = 'array' THEN json_array_length(details) ELSE 1 END
      ELSE 1 END AS n
    FROM (SELECT ? AS details)
  `,
    bill.payment_details ?? '',
  );
  const counts = {
    billItems: countBillRows('bill_items'),
    payments,
    refunds: countBillRows('refunds'),
    loyalty: countBillRows('loyalty_ledger'),
    prints: countBillRows('print_logs'),
    whatsApp: countBillRows('whatsapp_messages'),
    inventory: countMovements('inventory_movements'),
    supplies: countMovements('supply_movements'),
  };

  const customerId = bill.customer_id ?? bill.order_customer_id;
  const customer = customerId
    ? (db
        .prepare(`
    SELECT name, is_active, (SELECT COALESCE(SUM(CASE type
      WHEN 'credit' THEN amount WHEN 'debit' THEN -amount ELSE 0 END), 0)
      FROM loyalty_ledger WHERE customer_id = customers.id) AS balance,
      EXISTS(SELECT 1 FROM orders WHERE customer_id = customers.id AND id <> ?)
      OR EXISTS(SELECT 1 FROM bills WHERE customer_id = customers.id AND id <> ?)
      OR EXISTS(SELECT 1 FROM held_orders WHERE customer_id = customers.id)
      OR EXISTS(SELECT 1 FROM tables WHERE reservation_customer_id = customers.id) AS has_other_links
    FROM customers WHERE id = ?
  `)
        .get(bill.order_id, bill.id, customerId) as
        | { name: string; is_active: number; balance: number; has_other_links: number }
        | undefined)
    : undefined;

  const minorUnitFactor = getCurrencyMinorUnitFactor(getTenantCurrency(db));
  const toMinorUnits = (value: number): number => Math.round(value * minorUnitFactor);
  const balanceMinor = customer ? toMinorUnits(customer.balance) : 0;

  let reversiblePoints = 0;
  if (
    customer &&
    customerId &&
    bill.payment_status === 'paid' &&
    !bill.loyalty_reversed_at &&
    !counts.refunds
  ) {
    const { amount } = db
      .prepare(`
      SELECT COALESCE(SUM(amount), 0) AS amount FROM loyalty_ledger
      WHERE bill_id = ? AND customer_id = ? AND type = 'credit' AND description = ?
    `)
      .get(bill.id, customerId, `Cashback on bill ${bill.bill_number}`) as { amount: number };
    const amountMinor = toMinorUnits(amount);
    if (amountMinor > 0 && balanceMinor >= amountMinor) reversiblePoints = amount;
  }

  const canDeactivate = Boolean(
    customer?.is_active &&
    !customer.has_other_links &&
    (!bill.customer_id || !bill.order_customer_id || bill.customer_id === bill.order_customer_id),
  );
  const canArchive =
    bill.order_status === 'cancelled' ||
    (bill.order_status === 'completed' &&
      ['paid', 'refunded', 'partially_refunded'].includes(bill.payment_status));
  const canDelete =
    bill.order_status === 'cancelled' &&
    bill.payment_status === 'unpaid' &&
    bill.paid_amount === 0 &&
    !bill.paid_at &&
    !bill.printed_at &&
    !bill.split_group_id &&
    !payments &&
    !counts.refunds &&
    !counts.loyalty &&
    !counts.prints &&
    !counts.whatsApp &&
    !countBillRows('payment_transaction_refs') &&
    !countBillRows('payment_transaction_ref_conflicts') &&
    !countBillRows('payment_idempotency') &&
    !countBillRows('refund_idempotency') &&
    count('SELECT COUNT(*) AS n FROM bills WHERE order_id = ?', bill.order_id) === 1;
  const reversibleMinor = toMinorUnits(reversiblePoints);
  const impact: BillRetentionImpact = {
    archived: Boolean(bill.archived_at),
    canArchive,
    canDelete,
    customer: customer
      ? {
          name: customer.name,
          canDeactivate: canDeactivate && balanceMinor === 0,
          canDeactivateAfterReversal:
            canDeactivate && reversibleMinor > 0 && balanceMinor === reversibleMinor,
        }
      : null,
    reversiblePoints,
    counts,
  };
  return { bill, impact, customerId };
}

router.get('/:id/retention', permission, readPermission, (req, res) => {
  const assessment = assess(getDatabase(), String(req.params.id));
  if (!assessment) return res.status(404).json({ error: 'Bill not found' });
  return res.json(assessment.impact);
});

router.post('/:id/retention', permission, readPermission, (req, res) => {
  const {
    action,
    confirmation,
    deactivateCustomer = false,
    reversePoints = false,
  } = req.body ?? {};
  if (
    !['archive', 'restore', 'delete'].includes(action) ||
    typeof deactivateCustomer !== 'boolean' ||
    typeof reversePoints !== 'boolean' ||
    (action === 'restore' && (deactivateCustomer || reversePoints))
  )
    return res.status(400).json({ error: 'Invalid bill retention action' });

  const actor = (req as Request & { user: { userId: string } }).user.userId;
  const db = getDatabase();
  const status = db
    .transaction(() => {
      const assessment = assess(db, String(req.params.id));
      if (!assessment) return 404;
      const { bill, impact, customerId } = assessment;
      if (action === 'archive' && impact.archived) return 409;
      if (action === 'restore' && !impact.archived) return 409;
      if (action === 'archive' && !impact.canArchive) return 409;
      if (action === 'delete' && (!impact.canDelete || confirmation !== bill.bill_number))
        return 409;
      if (reversePoints && (action !== 'archive' || !impact.reversiblePoints)) return 409;
      if (
        deactivateCustomer &&
        !(
          impact.customer?.canDeactivate ||
          (reversePoints && impact.customer?.canDeactivateAfterReversal)
        )
      )
        return 409;

      const timestamp = now();
      if (reversePoints) {
        db.prepare(`
        INSERT INTO loyalty_ledger (customer_id, type, amount, description, created_at, updated_at)
        VALUES (?, 'debit', ?, ?, ?, ?)
      `).run(
          customerId,
          impact.reversiblePoints,
          `Cashback reversal on bill ${bill.bill_number}`,
          timestamp,
          timestamp,
        );
        db.prepare('UPDATE bills SET loyalty_reversed_at = ? WHERE id = ?').run(timestamp, bill.id);
      }
      if (deactivateCustomer) {
        db.prepare('UPDATE customers SET is_active = 0, updated_at = ? WHERE id = ?').run(
          timestamp,
          customerId,
        );
      }
      if (action === 'delete') {
        db.prepare('INSERT INTO retired_bill_numbers (bill_number) VALUES (?)').run(
          bill.bill_number,
        );
        db.prepare('DELETE FROM bills WHERE id = ?').run(bill.id);
      } else {
        db.prepare('UPDATE bills SET archived_at = ?, updated_at = ? WHERE id = ?').run(
          action === 'archive' ? timestamp : null,
          timestamp,
          bill.id,
        );
      }

      recordOrderAudit(db, {
        orderId: bill.order_id,
        actorUserId: actor,
        action: `bill_${action}`,
        details: {
          bill_id: bill.id,
          bill_number: bill.bill_number,
          customer_deactivated: deactivateCustomer,
          loyalty_points_reversed: reversePoints ? impact.reversiblePoints : 0,
        },
      });
      return 200;
    })
    .immediate();
  if (status === 404) return res.status(status).json({ error: 'Bill not found' });
  if (status === 409) {
    return res.status(status).json({ error: 'Bill retention action is no longer available' });
  }
  return res.json({ success: true });
});

const handleRetentionError: ErrorRequestHandler = (error, _req, res, _next) => {
  res.locals.postHogError = error;
  if (error instanceof RegionalNotConfiguredError) {
    res.status(409).json({ error: 'regional_not_configured' });
    return;
  }
  console.error('[Bill Retention] Internal error:', error);
  res.status(500).json({ error: 'Internal server error' });
};

router.use(handleRetentionError);

export const billRetentionRoutes = router;
