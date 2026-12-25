import { Router, type Request, type Response } from 'express';
import { getDatabase, getSettingValue, now, withTxn } from '../db';
import { requirePermission } from '../services/authorization';
import { recordAudit } from '../services/audit-log';
import { notifyOrderUpdated } from '../services/kds';
import { getTenantCurrency } from '../services/refund';
import { getActiveCountryPack } from '../services/tax';
import { applyPayableRounding } from '../services/tax-engine';
import { isFullySettledSplit, isSettledCheck } from '../../shared/split-check';

type Db = ReturnType<typeof getDatabase>;

type SplitBill = {
  id: number;
  bill_number: string;
  order_id: number;
  split_group_id: string | null;
  payment_status: string;
  paid_amount: number | null;
  payment_details: string | null;
  printed_at: string | null;
  total: number;
};

/** Rows that prove money or loyalty moved through a check. */
const FINANCIAL_TABLES = [
  'refunds',
  'loyalty_ledger',
  'payment_transaction_refs',
  'payment_transaction_ref_conflicts',
  'payment_idempotency',
  'refund_idempotency',
] as const;

/** Rows about a check that move to the merged bill, so no history is lost. */
const HISTORY_TABLES = ['print_logs', 'whatsapp_messages'] as const;

const fail = (statusCode: number, message: string) =>
  Object.assign(new Error(message), { statusCode });

function hasFinancialRows(db: Db, billId: number): boolean {
  return FINANCIAL_TABLES.some((table) =>
    db.prepare(`SELECT 1 FROM ${table} WHERE bill_id = ? LIMIT 1`).get(billId),
  );
}

/** Merges an unpaid split group back into its first bill, using the order's current totals. */
function undoSplit(db: Db, billId: string): number {
  const source = db.prepare('SELECT * FROM bills WHERE id = ?').get(billId) as
    | SplitBill
    | undefined;
  if (!source) throw fail(404, 'Bill not found');
  if (!source.split_group_id) throw fail(409, 'This check is not split');

  const order = db.prepare('SELECT * FROM orders WHERE id = ?').get(source.order_id) as any;
  if (!order) throw fail(404, 'Order not found');
  if (['completed', 'cancelled'].includes(order.status))
    throw fail(409, 'Cannot undo a split on a completed or cancelled order');

  const bills = db
    .prepare('SELECT * FROM bills WHERE order_id = ? ORDER BY id')
    .all(source.order_id) as SplitBill[];
  if (bills.some((bill) => bill.split_group_id !== source.split_group_id))
    throw fail(409, 'This order has another bill, so its split cannot be undone');
  if (
    isFullySettledSplit(bills) ||
    bills.some(
      (bill) => isSettledCheck(bill) || bill.payment_details || hasFinancialRows(db, bill.id),
    )
  )
    throw fail(409, 'A split can only be undone before any payment is recorded');

  const [kept, ...removed] = bills;
  const { total, adjustment } = applyPayableRounding(
    order.total || 0,
    getActiveCountryPack(getSettingValue('country') || ''),
    getTenantCurrency(),
  );
  const timestamp = now();
  const printedAt = bills.reduce<string | null>(
    (latest, bill) =>
      bill.printed_at && bill.printed_at > (latest ?? '') ? bill.printed_at : latest,
    null,
  );

  for (const bill of removed) {
    for (const table of HISTORY_TABLES)
      db.prepare(`UPDATE ${table} SET bill_id = ? WHERE bill_id = ?`).run(kept.id, bill.id);
    db.prepare('DELETE FROM bill_items WHERE bill_id = ?').run(bill.id);
    db.prepare('INSERT INTO retired_bill_numbers (bill_number) VALUES (?)').run(bill.bill_number);
    db.prepare('DELETE FROM bills WHERE id = ?').run(bill.id);
  }
  db.prepare('DELETE FROM bill_items WHERE bill_id = ?').run(kept.id);
  db.prepare(`
    UPDATE bills SET split_group_id = NULL, split_label = NULL, subtotal = ?, tax_amount = ?,
      tax_breakdown = ?, tax_snapshot = ?, discount_amount = ?, discount_type = ?,
      discount_value = ?, discount_reason = ?, delivery_charge = ?, packaging_charge = ?,
      service_charge = ?, charges_breakdown = ?, round_off = ?, total = ?, balance = ?,
      payment_status = 'unpaid', paid_at = NULL, printed_at = ?, updated_at = ?
    WHERE id = ?
  `).run(
    order.subtotal || 0,
    order.tax_amount || 0,
    order.tax_breakdown,
    order.tax_snapshot,
    order.discount_amount || 0,
    order.discount_type,
    order.discount_value,
    order.discount_reason,
    order.delivery_charge || 0,
    order.packaging_charge || 0,
    order.service_charge || 0,
    order.charges_breakdown ?? null,
    adjustment,
    total,
    total,
    printedAt,
    timestamp,
    kept.id,
  );

  recordAudit({
    action: 'bill.split_undone',
    entityId: kept.id,
    entityName: kept.bill_number,
    amount: total,
    details: {
      order_id: kept.order_id,
      split_group_id: source.split_group_id,
      removed_bills: removed.map((bill) => ({
        id: bill.id,
        bill_number: bill.bill_number,
        total: bill.total,
      })),
    },
    eventData: { order_id: String(kept.order_id) },
  });
  return kept.id;
}

const router = Router();

router.post(
  '/:id/undo-split',
  requirePermission('bills.generate'),
  (req: Request, res: Response) => {
    try {
      const db = getDatabase();
      const billId = withTxn(() => undoSplit(db, String(req.params.id)));
      notifyOrderUpdated();
      return res.json({ bill_id: billId });
    } catch (error: any) {
      res.locals.postHogError = error;
      return res
        .status(error.statusCode || 500)
        .json({ error: error.statusCode ? error.message : 'Unable to undo the split' });
    }
  },
);

export const billSplitUndoRoutes = router;
