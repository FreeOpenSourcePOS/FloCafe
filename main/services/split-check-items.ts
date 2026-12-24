import { getCurrencyMinorUnitFactor } from '../countries';
import { getDatabase, getSettingValue, now } from '../db';
import { isSettledCheck } from '../../shared/split-check';
import { parseAppliedCharges } from '../../shared/charges';
import {
  allocateTaxBreakdown,
  allocateTaxSnapshotsWithTax,
  getBillItemWeights,
  getSplitBillAllocationWeights,
  getTaxBreakdownWeights,
  syncUnpaidBillsForOrder,
  type OrderBillSyncValues,
} from '../routes/bills';
import {
  allocateMinorUnits,
  formatSnapshotMinorAmount,
  getTaxDiscountRatio,
  hasSnapshotLines,
  parseTaxSnapshot,
  snapshotMinorAmount,
} from './bill-item-projection';
import { getTenantCurrency } from './refund';
import { getActiveCountryPack } from './tax';
import { applyPayableRounding } from './tax-engine';

type Db = ReturnType<typeof getDatabase>;

/** Bill and order rows are read whole, so the columns stay loosely typed. */
type Row = Record<string, any>;
type TaxComponent = { amount?: unknown };
type SnapshotLine = { components?: TaxComponent[]; taxAmount?: unknown };

const OPEN_STATUSES = ['unpaid', 'partial', 'partially_paid'];
const TERMINAL_ITEM_STATUSES = ['cancelled', 'voided', 'void_adjustment', 'refunded'];

const conflict = (message: string, extra: Record<string, unknown> = {}) =>
  Object.assign(new Error(message), { statusCode: 409, ...extra });

/**
 * The check that new items go on: null for an unsplit order, the only open check when one is left,
 * otherwise the check the caller names. Without a usable name the error lists the open checks.
 */
export function resolveSplitTarget(
  db: Db,
  orderId: string | number,
  requested: unknown,
): number | null {
  const bills = db
    .prepare('SELECT * FROM bills WHERE order_id = ? ORDER BY id')
    .all(orderId) as Row[];
  if (!bills.some((bill) => bill.split_group_id)) return null;
  if (bills.some((bill) => ['refunded', 'partially_refunded'].includes(bill.payment_status)))
    throw conflict('Cannot add items to a refunded order');
  const open = bills.filter(
    (bill) => bill.split_group_id && OPEN_STATUSES.includes(bill.payment_status),
  );
  if (open.length === 0) throw conflict('Cannot add items to a paid order');
  const named = requested !== undefined && requested !== null;
  const match = open.find((bill) => Number(bill.id) === Number(requested));
  if (named && match) return Number(match.id);
  if (!named && open.length === 1) return Number(open[0].id);
  throw conflict('Choose which split check the new items go on', {
    code: 'SPLIT_CHECK_REQUIRED',
    splitChecks: open.map((bill) => ({
      id: Number(bill.id),
      bill_number: bill.bill_number,
      label: bill.split_label,
      total: bill.total,
      balance: bill.balance,
    })),
  });
}

/** Rescales a document's component amounts so they add up to exactly `targetMinor`. */
function settleComponents(
  components: TaxComponent[],
  targetMinor: number,
  minorFactor: number,
): void {
  const minors = components.map((entry) => snapshotMinorAmount(entry.amount, minorFactor) ?? 0);
  if (minors.some((minor) => minor < 0) || !minors.some((minor) => minor > 0)) return;
  if (minors.reduce((sum, minor) => sum + minor, 0) === targetMinor) return;
  const settled = allocateMinorUnits(targetMinor, minors);
  components.forEach((entry, index) => {
    entry.amount = formatSnapshotMinorAmount(entry.amount, settled[index], minorFactor);
  });
}

const snapshotLines = (raw: unknown): SnapshotLine[] => {
  const parsed = parseTaxSnapshot(raw);
  return (Array.isArray(parsed) ? parsed : [parsed]).flatMap((entry: { lines?: unknown } | null) =>
    Array.isArray(entry?.lines) ? entry.lines : [],
  );
};

const componentTotal = (components: TaxComponent[], minorFactor: number): number =>
  components.reduce(
    (sum, entry) => sum + (snapshotMinorAmount(entry?.amount, minorFactor) ?? 0),
    0,
  );

/** Copies the new items' entries into a sibling's array, which keeps every entry it already has. */
function insertEntries(storedRaw: unknown, allocatedRaw: unknown, at: number, count: number) {
  const stored = parseTaxSnapshot(storedRaw);
  const allocated = parseTaxSnapshot(allocatedRaw);
  if (count === 0 || !Array.isArray(stored) || !Array.isArray(allocated)) return storedRaw;
  return JSON.stringify([
    ...stored.slice(0, at),
    ...allocated.slice(at, at + count),
    ...stored.slice(at),
  ]);
}

/**
 * Puts the new items on one check and brings the split up to date. While nobody has paid, every
 * check is shared out again from the order. Once a check holds money, only the chosen check changes,
 * by exactly the amount the order changed.
 */
export function addItemsToSplitCheck(
  db: Db,
  args: {
    order: Row;
    checkId: number;
    itemIds: Array<number | bigint>;
    source: OrderBillSyncValues;
  },
): void {
  const { order, checkId, itemIds, source } = args;
  const country = getSettingValue('country') || '';
  const bills = db
    .prepare('SELECT * FROM bills WHERE order_id = ? ORDER BY id')
    .all(order.id) as Row[];
  const insert = db.prepare(
    'INSERT INTO bill_items (bill_id, order_item_id, quantity) SELECT ?, id, quantity FROM order_items WHERE id = ?',
  );
  for (const itemId of itemIds) insert.run(checkId, itemId);

  if (!bills.some(isSettledCheck)) {
    syncUnpaidBillsForOrder(db, order.id, source, country);
    return;
  }

  const currency = getTenantCurrency();
  const minorFactor = getCurrencyMinorUnitFactor(currency);
  const minor = (value: unknown) => Math.round(Number(value || 0) * minorFactor);
  const pack = getActiveCountryPack(country);
  const before = applyPayableRounding(Number(order.total || 0), pack, currency);
  const after = applyPayableRounding(source.total, pack, currency);
  const targetIndex = bills.findIndex((bill) => Number(bill.id) === checkId);
  const target = bills[targetIndex];
  const moved = (stored: unknown, next: unknown, previous: unknown) =>
    minor(stored) + minor(next) - minor(previous);

  const subtotal = moved(target.subtotal, source.subtotal, order.subtotal);
  const tax = moved(target.tax_amount, source.taxAmount, order.tax_amount);
  const discount = moved(target.discount_amount, source.discountAmount, order.discount_amount);
  const delivery = moved(target.delivery_charge, source.deliveryCharge, order.delivery_charge);
  const packaging = moved(target.packaging_charge, source.packagingCharge, order.packaging_charge);
  const service = moved(target.service_charge, source.serviceCharge, order.service_charge);
  const roundOff = moved(target.round_off, after.adjustment, before.adjustment);
  const total = moved(target.total, after.total, before.total);
  const paid = minor(target.paid_amount);
  if (
    [subtotal, tax, discount, delivery, packaging, service].some((value) => value < 0) ||
    total < paid
  )
    throw conflict('These items change what the paid checks owe, so they cannot be added');

  const previousCharges = parseAppliedCharges(order.charges_breakdown);
  const targetCharges = parseAppliedCharges(target.charges_breakdown);
  const amountOf = (charges: typeof previousCharges, id: string) =>
    charges.find((charge) => charge.id === id)?.amount;
  const charges = parseAppliedCharges(source.chargesBreakdown).map((charge) => ({
    ...charge,
    amount:
      moved(
        amountOf(targetCharges, charge.id),
        charge.amount,
        amountOf(previousCharges, charge.id),
      ) / minorFactor,
  }));

  const { weights, snapshotWeights, snapshotExclusions } = getSplitBillAllocationWeights(
    db,
    order.id,
    bills,
    getTaxDiscountRatio(source.subtotal, source.discountAmount),
    source.taxBreakdown,
    minorFactor,
  );
  const items = db
    .prepare('SELECT * FROM order_items WHERE order_id = ? ORDER BY id')
    .all(order.id) as Row[];
  const snapshots = allocateTaxSnapshotsWithTax(
    source.taxSnapshot,
    weights,
    snapshotWeights,
    snapshotExclusions,
    minorFactor,
  ).snapshots;
  const breakdowns = allocateTaxBreakdown(
    source.taxBreakdown,
    allocateMinorUnits(minor(source.taxAmount), weights),
    weights,
    getTaxBreakdownWeights(source.taxBreakdown, items, (item) =>
      getBillItemWeights(db, bills, Number(item.id)),
    ),
    minorFactor,
  );

  // Items priced without a tax snapshot are only in the breakdown, so the snapshot cannot carry
  // the whole tax amount there.
  const snapshot = parseTaxSnapshot(snapshots[targetIndex]);
  const sourceSnapshotTax = componentTotal(
    snapshotLines(source.taxSnapshot).flatMap((line) => line.components || []),
    minorFactor,
  );
  if (sourceSnapshotTax === minor(source.taxAmount)) {
    const lines = snapshotLines(snapshot);
    settleComponents(
      lines.flatMap((line) => line.components || []),
      tax,
      minorFactor,
    );
    for (const line of lines)
      if (Array.isArray(line.components))
        line.taxAmount = formatSnapshotMinorAmount(
          line.taxAmount,
          componentTotal(line.components, minorFactor),
          minorFactor,
        );
  }
  const breakdown = parseTaxSnapshot(breakdowns[targetIndex]);
  if (Array.isArray(breakdown)) settleComponents(breakdown.flat(), tax, minorFactor);

  const timestamp = now();
  db.prepare(`
    UPDATE bills SET subtotal = ?, tax_amount = ?, tax_breakdown = ?, tax_snapshot = ?,
      discount_amount = ?, delivery_charge = ?, packaging_charge = ?, service_charge = ?,
      charges_breakdown = ?, round_off = ?, total = ?, balance = ?, updated_at = ?
    WHERE id = ?
  `).run(
    subtotal / minorFactor,
    tax / minorFactor,
    breakdown === null ? null : JSON.stringify(breakdown),
    snapshot === null || snapshot === undefined ? null : JSON.stringify(snapshot),
    discount / minorFactor,
    delivery / minorFactor,
    packaging / minorFactor,
    service / minorFactor,
    charges.length > 0 ? JSON.stringify(charges) : null,
    roundOff / minorFactor,
    total / minorFactor,
    (total - paid) / minorFactor,
    timestamp,
    checkId,
  );

  // Tax entries are matched to order items by position, so the other open checks need the new
  // items' (zero) entries as well before they can be split again.
  const added = new Set(itemIds.map(Number));
  const active = items.filter((item) => !TERMINAL_ITEM_STATUSES.includes(item.status));
  const withSnapshot = active.filter((item) => hasSnapshotLines(item.tax_snapshot));
  const withBreakdown = active.filter((item) => {
    const parsed = parseTaxSnapshot(item.tax_breakdown);
    return Array.isArray(parsed) && parsed.length > 0;
  });
  const countNew = (rows: Row[]) => rows.filter((item) => added.has(Number(item.id))).length;
  const newSnapshots = countNew(withSnapshot);
  const newBreakdowns = countNew(withBreakdown);
  const align = db.prepare('UPDATE bills SET tax_snapshot = ?, tax_breakdown = ? WHERE id = ?');
  bills.forEach((bill, index) => {
    if (index === targetIndex || isSettledCheck(bill)) return;
    align.run(
      insertEntries(
        bill.tax_snapshot,
        snapshots[index],
        withSnapshot.length - newSnapshots,
        newSnapshots,
      ),
      insertEntries(
        bill.tax_breakdown,
        breakdowns[index],
        withBreakdown.length - newBreakdowns,
        newBreakdowns,
      ),
      bill.id,
    );
  });
}
