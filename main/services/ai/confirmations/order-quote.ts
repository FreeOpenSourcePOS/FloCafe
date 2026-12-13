import { getCurrencyFractionDigits, getCurrencyMinorUnitFactor } from '../../../countries';
import { getDatabase } from '../../../db';
import { validateProductQuantity } from '../../../routes/orders-validation';
import { AiError } from '../../ai-error';
import { buildAppliedCharges } from '../../charges';
import { resolveOrderItemVariant, variantUnitPrice } from '../../product-variants';
import { getTenantCurrency } from '../../refund';
import {
  calculateDocumentTaxes,
  combineItemAndChargeTaxes,
  getConfiguredChargeTaxCategories,
} from '../../tax';

export type QuoteInput = {
  type: 'dine_in' | 'takeaway';
  customerId?: string | null;
  items: { product_id: string; variant_id?: string | null; quantity: number }[];
};

export type OrderQuote = {
  currency: string;
  lines: {
    name: string;
    variantName: string | null;
    quantity: number;
    unitPrice: number;
    lineTotal: number;
  }[];
  subtotal: number;
  tax: number;
  charges: number;
  total: number;
  taxesIncludedInPrices: boolean;
};

/**
 * The server-side price of an order exactly as `POST /api/orders` would price it for the same
 * lines: menu prices, the tax engine and the configured charges. The model supplies no money.
 */
export function quoteOrder(input: QuoteInput): OrderQuote {
  const db = getDatabase();
  const settings: Record<string, string> = {};
  for (const row of db.prepare('SELECT key, value FROM settings').all() as {
    key: string;
    value: string;
  }[]) {
    settings[row.key] = row.value;
  }
  const currency = getTenantCurrency();
  const decimals = getCurrencyFractionDigits(currency);
  const minorFactor = getCurrencyMinorUnitFactor(currency);
  const tenantInfo = {
    country: settings.country || '',
    business_type: settings.business_type || 'restaurant',
    state_code: settings.state_code || '',
    currency,
    taxes_enabled: settings.taxes_enabled === 'true',
  };
  const customer = input.customerId
    ? (db
        .prepare('SELECT * FROM customers WHERE id = ? AND is_active = 1 AND anonymized_at IS NULL')
        .get(input.customerId) as Record<string, unknown> | undefined)
    : undefined;
  if (input.customerId && !customer) throw new AiError(409, 'That customer is not available');

  const lines = input.items.map((item, index) => {
    const product = db.prepare('SELECT * FROM products WHERE id = ?').get(item.product_id) as
      | (Record<string, any> & { id: string })
      | undefined;
    if (!product) throw new AiError(404, `Product ${item.product_id} was not found`);
    if (product.deleted_at || Number(product.is_active) !== 1) {
      throw new AiError(409, `"${product.name}" is not available for sale`);
    }
    try {
      validateProductQuantity(product as never, item.quantity);
      const variant = resolveOrderItemVariant(db, product, item, false);
      const unitPrice = variant ? variantUnitPrice(variant, false) : parseFloat(product.price);
      if (!Number.isFinite(unitPrice) || unitPrice < 0) throw new Error('Invalid price');
      return {
        index,
        product,
        variantName: (variant?.name as string | undefined) ?? null,
        quantity: item.quantity,
        unitPrice,
        subtotal: unitPrice * item.quantity,
      };
    } catch (err) {
      throw new AiError(400, err instanceof Error ? err.message : 'Invalid order line');
    }
  });

  const subtotal = lines.reduce((sum, line) => sum + line.subtotal, 0);
  const categories = getConfiguredChargeTaxCategories(tenantInfo.country);
  const resolved = buildAppliedCharges({
    currency,
    orderType: input.type,
    subtotal,
    discountAmount: 0,
    waivedIds: [],
    optedInIds: [],
  });
  const columns = resolved.configured ? resolved.columns : null;
  const service = resolved.ownsServiceChargeColumn ? resolved.columns.service_charge : 0;
  const packaging = resolved.ownsPackagingChargeColumn ? resolved.columns.packaging_charge : 0;
  const other = columns ? columns.other_charges : 0;
  const { itemResults, chargeTaxes } = calculateDocumentTaxes(tenantInfo, {
    items: lines.map((line) => ({
      lineId: `line-${String(line.index + 1).padStart(4, '0')}:${line.product.id}`,
      product: line.product as never,
      taxableAmount: line.subtotal,
    })),
    chargeContext: {
      packaging_charge: packaging,
      delivery_charge: 0,
      service_charge: service,
      packaging_tax_category_id: categories.packaging?.categoryId || null,
      delivery_tax_category_id: categories.delivery?.categoryId || null,
      service_charge_tax_category_id: categories.service_charge?.categoryId || null,
    },
    customer: (customer ?? null) as never,
  });
  let itemTax = 0;
  let exclusiveTax = 0;
  for (const result of itemResults) {
    itemTax += result.tax_amount;
    if (result.tax_type !== 'inclusive') exclusiveTax += result.tax_amount;
  }
  const rollup = combineItemAndChargeTaxes({
    itemTaxAmount: itemTax,
    itemExclusiveTaxAmount: exclusiveTax,
    itemBreakdowns: itemResults.map((result) => result.tax_breakdown).filter(Boolean) as never,
    itemSnapshots: itemResults.map((result) =>
      result.tax_snapshot ? JSON.stringify(result.tax_snapshot) : null,
    ),
    itemTaxRatio: 1,
    chargeTaxes,
    minorFactor,
  });
  const charges = service + packaging + other;
  const round = (value: number) => Number(value.toFixed(decimals));
  return {
    currency,
    lines: lines.map((line) => ({
      name: line.product.name as string,
      variantName: line.variantName,
      quantity: line.quantity,
      unitPrice: round(line.unitPrice),
      lineTotal: round(line.subtotal),
    })),
    subtotal: round(subtotal),
    tax: round(rollup.taxAmount),
    charges: round(charges),
    total: round(subtotal + rollup.exclusiveTaxAmount + charges),
    taxesIncludedInPrices: rollup.taxAmount > 0 && rollup.exclusiveTaxAmount === 0,
  };
}
