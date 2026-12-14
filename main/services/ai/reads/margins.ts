import { getDatabase } from '../../../db';
import { listRecipes } from '../../recipes';
import { AiError } from '../../ai-error';
import { currencyMeta, resolveBoundedDateRange, roundMoney } from '../../ai-tools-shared';
import { parseBoundedLimit, withContract, type ToolArgs } from './common';
import { safeText } from './privacy';

const MARGIN_BASIS_NOTE =
  'Estimate from recorded costs: ingredient cost stored on each sold line (recipe quantities times supply unit costs when sold) against net revenue excluding tax. Only lines with a costed recipe count; products without cost data are listed under missingCost and never guessed. menuMargins uses the current price and current recipe cost.';

const SORTS = ['margin_percent', 'profit'] as const;

type SoldRow = {
  product_id: string;
  product_name: string;
  quantity: number;
  net_revenue: number;
  known_quantity: number;
  unknown_quantity: number;
  known_revenue: number;
  known_cost: number;
};

const percent = (part: number, whole: number) =>
  whole > 0 ? Math.round((part / whole) * 10000) / 100 : null;

/**
 * Margins from recorded costs only: the ingredient cost stored on each sold line (recipe quantities
 * times supply unit costs at the time of sale), and the current recipe cost for unsold items.
 * A product without a costed recipe is listed as missing cost, never given a guessed margin.
 */
export function productMargins(_ctx: unknown, args: ToolArgs) {
  const db = getDatabase();
  const range = resolveBoundedDateRange(db, args, { defaultLookbackDays: 29 });
  const { currency, fractionDigits } = currencyMeta(db);
  const limit = parseBoundedLimit(args.limit, 10);
  const sort = args.sort === undefined ? 'margin_percent' : String(args.sort);
  if (!(SORTS as readonly string[]).includes(sort)) throw new AiError(400, 'Unknown sort');
  const money = (value: number) => roundMoney(value, fractionDigits);

  const exTax = `(oi.subtotal - CASE WHEN oi.tax_type = 'inclusive' THEN COALESCE(oi.tax_amount, 0) ELSE 0 END)`;
  const known = `(oi.ingredient_cost_known = 1 AND oi.ingredient_cost IS NOT NULL)`;
  const rows = db
    .prepare(
      `SELECT oi.product_id, MAX(oi.product_name) AS product_name,
        SUM(oi.quantity) AS quantity, SUM(${exTax}) AS net_revenue,
        SUM(CASE WHEN ${known} THEN oi.quantity ELSE 0 END) AS known_quantity,
        SUM(CASE WHEN ${known} THEN 0 ELSE oi.quantity END) AS unknown_quantity,
        SUM(CASE WHEN ${known} THEN ${exTax} ELSE 0 END) AS known_revenue,
        SUM(CASE WHEN ${known} THEN oi.ingredient_cost ELSE 0 END) AS known_cost
       FROM order_items oi JOIN orders o ON o.id = oi.order_id
       WHERE o.created_at >= ? AND o.created_at < ? AND o.status != 'cancelled'
         AND COALESCE(oi.status, 'active') NOT IN ('cancelled', 'voided', 'void_adjustment', 'refunded')
       GROUP BY oi.product_id`,
    )
    .all(range.windowStart, range.windowEnd) as SoldRow[];

  const sold = rows.map((row) => {
    const knownQty = Number(row.known_quantity || 0);
    const unknownQty = Number(row.unknown_quantity || 0);
    const revenue = Number(row.known_revenue || 0);
    const cost = Number(row.known_cost || 0);
    return {
      productId: row.product_id,
      name: safeText(row.product_name),
      quantitySold: Number(row.quantity || 0),
      netRevenue: money(Number(row.net_revenue || 0)),
      costStatus: knownQty <= 0 ? 'unknown' : unknownQty > 0 ? 'partial' : 'known',
      costedQuantity: knownQty,
      uncostedQuantity: unknownQty,
      ingredientCost: knownQty > 0 ? money(cost) : null,
      profit: knownQty > 0 ? money(revenue - cost) : null,
      marginPercent: knownQty > 0 ? percent(revenue - cost, revenue) : null,
    };
  });
  const costed = sold.filter((row) => row.marginPercent !== null);
  costed.sort((a, b) =>
    sort === 'profit'
      ? (b.profit ?? 0) - (a.profit ?? 0)
      : (b.marginPercent ?? 0) - (a.marginPercent ?? 0) || (b.profit ?? 0) - (a.profit ?? 0),
  );
  const missingCost = sold
    .filter((row) => row.costStatus !== 'known')
    .sort((a, b) => b.uncostedQuantity - a.uncostedQuantity)
    .slice(0, limit)
    .map((row) => ({
      productId: row.productId,
      name: row.name,
      costStatus: row.costStatus,
      uncostedQuantity: row.uncostedQuantity,
      quantitySold: row.quantitySold,
    }));

  const totalQty = sold.reduce((sum, row) => sum + row.quantitySold, 0);
  const costedQty = sold.reduce((sum, row) => sum + row.costedQuantity, 0);
  const costedRevenue = rows.reduce((sum, row) => sum + Number(row.known_revenue || 0), 0);
  const costedCost = rows.reduce((sum, row) => sum + Number(row.known_cost || 0), 0);

  // Current price against current recipe cost, for items with a fully costed recipe.
  const prices = new Map(
    (
      db
        .prepare(
          `SELECT id, price, tax_type, tax_rate FROM products WHERE deleted_at IS NULL AND is_active = 1`,
        )
        .all() as { id: string; price: number; tax_type: string; tax_rate: number }[]
    ).map((p) => [p.id, p]),
  );
  const menu = listRecipes(db)
    .filter((recipe) => recipe.is_active === 1 && recipe.cost_known && recipe.unit_cost !== null)
    .flatMap((recipe) => {
      const product = prices.get(recipe.product_id);
      if (!product) return [];
      const rate = Number(product.tax_rate || 0);
      const exTaxPrice =
        product.tax_type === 'inclusive' && rate > 0
          ? Number(product.price) / (1 + rate / 100)
          : Number(product.price);
      const unitCost = recipe.unit_cost as number;
      return [
        {
          productId: recipe.product_id,
          name: safeText(recipe.product_name ?? ''),
          price: money(Number(product.price)),
          recipeCost: money(unitCost),
          profit: money(exTaxPrice - unitCost),
          marginPercent: percent(exTaxPrice - unitCost, exTaxPrice),
        },
      ];
    })
    .sort((a, b) => (b.marginPercent ?? 0) - (a.marginPercent ?? 0))
    .slice(0, limit);

  const hasCost = costed.length > 0 || menu.length > 0;
  return {
    data: withContract(
      {
        currency,
        timezone: range.timezone,
        startDate: range.startDate,
        endDate: range.endDate,
        costDataMissing: !hasCost,
        ...(hasCost
          ? {}
          : {
              message:
                'No recorded costs: no recipe has supply unit costs, so margins cannot be worked out. Add supply costs and recipes first.',
            }),
        costCoverage: {
          quantitySold: totalQty,
          costedQuantity: costedQty,
          costedPercent: percent(costedQty, totalQty),
        },
        totals: {
          costedNetRevenue: money(costedRevenue),
          ingredientCost: money(costedCost),
          profit: money(costedRevenue - costedCost),
          marginPercent: percent(costedRevenue - costedCost, costedRevenue),
        },
        sort,
        soldProducts: costed.slice(0, limit),
        missingCost,
        menuMargins: menu,
      },
      { basis: 'estimate', basisNote: MARGIN_BASIS_NOTE },
    ),
  };
}
