import Decimal from 'decimal.js';
import type Database from 'better-sqlite3';
import { getOrderWithItems } from '../../routes/bills';
import { parseVariantSelection } from '../../printers/formatting-helpers';
import { isTerminalItemStatus } from '../../../shared/order-item-status';
import { parseAppliedCharges } from '../../../shared/charges';
import { parseTaxSnapshot } from '../bill-item-projection';
import { sumExclusiveTaxFromSnapshotLines } from '../refund';
import { FelBuildError, type FelSourceBill, type FelSourceLine } from './types';

type Db = Database.Database;

const CENTS_PER_UNIT = 100;

/** Largest per-document gap attributed to minor-unit rounding before refusing the bill. */
const ROUNDING_TOLERANCE_CENTS = 2;

const STANDARD_CHARGE_IDS = new Set(['service_charge', 'packaging_charge', 'delivery_charge']);

interface BillRow {
  id: number;
  order_id: number;
  total: number;
  discount_amount: number | null;
  delivery_charge: number | null;
  packaging_charge: number | null;
  service_charge: number | null;
  round_off: number | null;
  charges_breakdown: string | null;
  tax_snapshot: string | null;
}

interface SourceLine extends FelSourceLine {
  orderItemId: number | null;
}

function toCents(value: unknown): number {
  const amount = Number(value ?? 0);
  if (!Number.isFinite(amount)) return 0;
  return new Decimal(String(value ?? 0))
    .times(CENTS_PER_UNIT)
    .toDecimalPlaces(0, Decimal.ROUND_HALF_UP)
    .toNumber();
}

function quantityString(value: unknown): string {
  return new Decimal(String(value ?? 0)).toFixed();
}

function itemDescription(item: Record<string, unknown>): string {
  const name = String(item.product_name ?? '').trim();
  const variantName = String(parseVariantSelection(item.variant_selection)?.name ?? '').trim();
  return variantName ? `${name} (${variantName})` : name;
}

/** Exclusive tax per charge kind (delivery, packaging, service_charge) recorded on the bill snapshot. */
function chargeExclusiveTaxCents(taxSnapshot: unknown): Map<string, number> {
  const result = new Map<string, number>();
  const parsed = parseTaxSnapshot(taxSnapshot);
  const entries = Array.isArray(parsed) ? parsed : parsed ? [parsed] : [];
  for (const entry of entries) {
    if (!entry || typeof entry !== 'object') continue;
    const { chargeKind, lines } = entry as {
      chargeKind?: unknown;
      lines?: unknown;
    };
    if (typeof chargeKind !== 'string' || !Array.isArray(lines)) continue;
    const tax = sumExclusiveTaxFromSnapshotLines(lines, CENTS_PER_UNIT);
    result.set(chargeKind, (result.get(chargeKind) ?? 0) + tax);
  }
  return result;
}

function largestLineIndex(lines: SourceLine[]): number {
  return lines.reduce(
    (best, line, index) => (line.grossCents > lines[best].grossCents ? index : best),
    0,
  );
}

/**
 * Reads a persisted bill as FEL source lines. Item gross is what the customer pays for the
 * line before the bill discount, tax included; the tip (service charge) stays off the document.
 */
export function loadFelSourceBill(
  db: Db,
  billId: number,
  opts: { afterRefunds?: boolean } = {},
): FelSourceBill {
  return loadFelSourceBillWithResidue(db, billId, opts).source;
}

/** Same as loadFelSourceBill, also reporting the rounding residue moved onto the largest line. */
export function loadFelSourceBillWithResidue(
  db: Db,
  billId: number,
  opts: { afterRefunds?: boolean } = {},
): { source: FelSourceBill; residueCents: number } {
  const bill = db.prepare('SELECT * FROM bills WHERE id = ?').get(billId) as BillRow | undefined;
  if (!bill)
    throw Object.assign(new Error(`Bill ${billId} not found`), {
      statusCode: 404,
    });

  const order = getOrderWithItems(db, Number(bill.order_id), Number(bill.id));
  // Refunds never rewrite the bill, so refunded items stay in the sale; afterRefunds removes them.
  const items = ((order?.items ?? []) as Record<string, unknown>[])
    .filter((item) => item.status === 'refunded' || !isTerminalItemStatus(item.status))
    .filter((item) => Number(item.quantity) > 0)
    .sort((a, b) => Number(a.id) - Number(b.id));

  const lines: SourceLine[] = [];
  // Bill discounts also lower exclusive tax, so the discount in gross terms carries that tax.
  let exclusiveTaxDiscountCents = 0;
  for (const item of items) {
    const subtotalCents = toCents(item.subtotal);
    const exclusive = item.tax_type !== 'inclusive';
    const undiscountedTaxCents = exclusive ? toCents(item.total) - subtotalCents : 0;
    if (exclusive) exclusiveTaxDiscountCents += undiscountedTaxCents - toCents(item.tax_amount);
    lines.push({
      orderItemId: Number(item.id),
      code: String(item.product_sku || item.product_id || ''),
      description: itemDescription(item),
      quantity: quantityString(item.quantity),
      grossCents: subtotalCents + undiscountedTaxCents,
      kind: 'B',
    });
  }

  const chargeTax = chargeExclusiveTaxCents(bill.tax_snapshot);
  const chargeLine = (code: string, description: string, grossCents: number) => {
    if (grossCents > 0) {
      lines.push({
        orderItemId: null,
        code,
        description,
        quantity: '1',
        grossCents,
        kind: 'S',
      });
    }
  };
  chargeLine('ENVIO', 'Envío', toCents(bill.delivery_charge) + (chargeTax.get('delivery') ?? 0));
  chargeLine(
    'EMPAQUE',
    'Empaque',
    toCents(bill.packaging_charge) + (chargeTax.get('packaging') ?? 0),
  );
  for (const charge of parseAppliedCharges(bill.charges_breakdown)) {
    if (STANDARD_CHARGE_IDS.has(charge.id) || charge.waived) continue;
    chargeLine(charge.id, charge.name, toCents(charge.amount));
  }

  let billDiscountCents = toCents(bill.discount_amount) + exclusiveTaxDiscountCents;
  // Tax on the tip belongs to the tip and stays off the document with it.
  let expectedTotalCents =
    toCents(bill.total) -
    toCents(bill.service_charge) -
    (chargeTax.get('service_charge') ?? 0) -
    toCents(bill.round_off);

  let residueCents = 0;
  if (lines.length > 0) {
    const residue =
      expectedTotalCents -
      (lines.reduce((sum, line) => sum + line.grossCents, 0) - billDiscountCents);
    if (residue !== 0) {
      const target = lines[largestLineIndex(lines)];
      if (Math.abs(residue) > ROUNDING_TOLERANCE_CENTS || target.grossCents + residue < 0) {
        throw new FelBuildError(
          'fel_total_mismatch',
          `Bill ${billId} lines differ from its total by ${residue} cents`,
        );
      }
      target.grossCents += residue;
      residueCents = residue;
    }
  }

  if (opts.afterRefunds) {
    const refunds = db
      .prepare('SELECT order_item_id, amount_cents FROM refunds WHERE bill_id = ? ORDER BY id')
      .all(billId) as { order_item_id: number | null; amount_cents: number }[];
    let amountRefundCents = 0;
    for (const refund of refunds) {
      const amount = Number(refund.amount_cents) || 0;
      expectedTotalCents -= amount;
      const index =
        refund.order_item_id === null
          ? -1
          : lines.findIndex((line) => line.orderItemId === Number(refund.order_item_id));
      if (index === -1) {
        amountRefundCents += amount;
        continue;
      }
      const line = lines[index];
      line.grossCents -= amount;
      // Item refunds return the whole line net of its bill-discount share; that share leaves the discount with it.
      billDiscountCents -= line.grossCents;
      lines.splice(index, 1);
    }
    billDiscountCents += amountRefundCents;
    if (billDiscountCents < 0) {
      throw new FelBuildError(
        'fel_total_mismatch',
        `Bill ${billId} refunds exceed the remaining lines by ${-billDiscountCents} cents`,
      );
    }
  }

  return {
    source: {
      billId: Number(bill.id),
      lines: lines.map(({ orderItemId: _orderItemId, ...line }) => line),
      billDiscountCents,
      expectedTotalCents,
    },
    residueCents,
  };
}
