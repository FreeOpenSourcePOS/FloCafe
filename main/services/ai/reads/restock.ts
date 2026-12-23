import { getDatabase } from '../../../db';
import { currencyMeta, hasToolPermission, roundMoney } from '../../ai-tools-shared';
import type { ToolContext } from '../tools/types';
import {
  businessDayStart,
  parseBoundedLimit,
  parseIntArg,
  shiftDate,
  storeTime,
  withContract,
  type ToolArgs,
} from './common';
import { safeText } from './privacy';

type StockRow = {
  id: string;
  name: string;
  stock: number;
  threshold: number | null;
  used: number | null;
  unit_cost?: number | null;
  unit?: string;
};

const round3 = (value: number) => Math.round(value * 1000) / 1000;

function classify(row: StockRow, lookbackDays: number, coverDays: number) {
  const stock = Number(row.stock || 0);
  const used = Math.max(0, Number(row.used || 0));
  const daily = used / lookbackDays;
  const cover = daily > 0 ? stock / daily : null;
  const reasons: string[] = [];
  if (stock <= 0) reasons.push('out_of_stock');
  else if (row.threshold !== null && stock <= Number(row.threshold))
    reasons.push('at_or_below_threshold');
  if (cover !== null && cover < coverDays && stock > 0) reasons.push('short_cover');
  const target = daily * coverDays;
  const need = Math.max(
    target - stock,
    row.threshold !== null && stock <= Number(row.threshold)
      ? Number(row.threshold) * 2 - stock
      : 0,
    0,
  );
  return {
    stock: round3(stock),
    lowStockThreshold: row.threshold === null ? null : Number(row.threshold),
    averageDailyUse: round3(daily),
    daysOfCover: cover === null ? null : Math.round(cover * 10) / 10,
    reasons,
    suggestedOrderQuantity: reasons.length > 0 ? Math.ceil(need) : 0,
  };
}

const urgency = (a: { stock: number; daysOfCover: number | null }) =>
  a.stock <= 0 ? -1 : (a.daysOfCover ?? Number.POSITIVE_INFINITY);

/** What to restock: items out, at their threshold or about to run out at the recent usage rate. */
export function restockSuggestions(ctx: ToolContext, args: ToolArgs) {
  const db = getDatabase();
  const lookbackDays = parseIntArg(args.lookback_days, 'lookback_days', 14, 1, 90);
  const coverDays = parseIntArg(args.cover_days, 'cover_days', 7, 1, 60);
  const limit = parseBoundedLimit(args.limit, 20);
  const { currency, fractionDigits } = currencyMeta(db);
  const { timezone, today } = storeTime(db);
  const from = businessDayStart(db, shiftDate(today, -lookbackDays));
  const to = businessDayStart(db, today);

  const products = (
    db
      .prepare(
        `SELECT p.id, p.name, p.stock_quantity AS stock, p.low_stock_threshold AS threshold,
          (SELECT -SUM(m.quantity_delta) FROM inventory_movements m
            WHERE m.product_id = p.id AND m.movement_type IN ('sale', 'cancel_restore')
              AND m.created_at >= ? AND m.created_at < ?) AS used
         FROM products p WHERE p.deleted_at IS NULL AND p.is_active = 1 AND p.track_inventory = 1`,
      )
      .all(from, to) as StockRow[]
  )
    .map((row) => ({
      kind: 'product' as const,
      id: row.id,
      name: safeText(row.name),
      ...classify(row, lookbackDays, coverDays),
    }))
    .filter((row) => row.reasons.length > 0);

  const canSeeSupplies = hasToolPermission(ctx, 'supplies.manage');
  const supplies = canSeeSupplies
    ? (
        db
          .prepare(
            `SELECT s.id, s.name, s.stock_quantity AS stock, s.low_stock_threshold AS threshold,
              s.unit_cost, s.base_unit AS unit,
              (SELECT -SUM(m.quantity_delta) FROM supply_movements m
                WHERE m.supply_id = s.id AND m.movement_type IN ('recipe_depletion', 'recipe_restore', 'waste', 'consumption')
                  AND m.created_at >= ? AND m.created_at < ?) AS used
             FROM supplies s WHERE s.deleted_at IS NULL AND s.is_active = 1`,
          )
          .all(from, to) as StockRow[]
      )
        .map((row) => {
          const base = classify(row, lookbackDays, coverDays);
          const unitCost =
            row.unit_cost === null || row.unit_cost === undefined ? null : Number(row.unit_cost);
          return {
            kind: 'supply' as const,
            id: row.id,
            name: safeText(row.name),
            unit: row.unit,
            ...base,
            estimatedCost:
              unitCost === null || base.suggestedOrderQuantity <= 0
                ? null
                : roundMoney(base.suggestedOrderQuantity * unitCost, fractionDigits),
            costMissing: unitCost === null,
          };
        })
        .filter((row) => row.reasons.length > 0)
    : [];

  const all = [...products, ...supplies].sort((a, b) => urgency(a) - urgency(b));
  const costed = supplies.filter((row) => row.estimatedCost !== null);
  return {
    truncated: all.length > limit,
    data: withContract(
      {
        currency,
        timezone,
        startDate: shiftDate(today, -lookbackDays),
        endDate: shiftDate(today, -1),
        lookbackDays,
        coverDays,
        totalItems: all.length,
        suppliesIncluded: canSeeSupplies,
        items: all.slice(0, limit),
        estimatedSupplyCost: costed.length
          ? roundMoney(
              costed.reduce((sum, row) => sum + (row.estimatedCost ?? 0), 0),
              fractionDigits,
            )
          : null,
        suppliesWithoutCost: supplies.filter((row) => row.costMissing).length,
      },
      {
        basis: 'estimate',
        basisNote: `Stock and thresholds are recorded. Suggested quantities are estimates: average daily use over the ${lookbackDays} full business days before today, topped up to ${coverDays} days of cover (or twice the threshold when at it). Costs use each supply's recorded unit cost and are null where none is recorded.`,
      },
    ),
  };
}
