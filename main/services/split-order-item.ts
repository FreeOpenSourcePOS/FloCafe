import type Database from 'better-sqlite3';
import Decimal from 'decimal.js';
import { allocateSignedMinorUnits } from './bill-item-projection';
import {
  extractOrderItemCostFromSnapshot,
  scaleRecipeSnapshot,
  type RecipeSnapshot,
} from './recipes';

/** Order line and add-on rows are copied whole, so their columns stay loosely typed. */
type Row = Record<string, any>;

/** How one line divides: integer weights for the moved and kept quantities. */
type Share = { ratio: number; weights: [number, number]; decimals: number };

const round6 = (value: number) => Number(value.toFixed(6));

/** Splits an amount into moved and kept parts that add up to it exactly. */
function splitAmount(value: unknown, share: Share): [number, number] {
  const stored = new Decimal(String(value || 0));
  const factor = 10 ** Math.min(6, Math.max(share.decimals, stored.decimalPlaces()));
  const [moved, kept] = allocateSignedMinorUnits(
    stored.mul(factor).toDecimalPlaces(0).toNumber(),
    share.weights,
  );
  return [moved / factor, kept / factor];
}

/** As `splitAmount`, keeping a snapshot's string or number form. */
function splitField(value: unknown, share: Share): [unknown, unknown] {
  if (typeof value !== 'string' && typeof value !== 'number') return [value, value];
  const parts = splitAmount(value, share);
  if (typeof value === 'number') return parts;
  const places = Math.max(share.decimals, new Decimal(value).decimalPlaces());
  return [parts[0].toFixed(places), parts[1].toFixed(places)];
}

const sumOf = (entries: Row[]) =>
  entries.reduce<Decimal>((sum, entry) => sum.plus(String(entry.amount || 0)), new Decimal(0));

function parseJson<T = Row>(raw: unknown): T | null {
  if (typeof raw !== 'string') return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function splitComponents(components: Row[], share: Share): [Row[], Row[]] {
  const moved: Row[] = [];
  const kept: Row[] = [];
  for (const component of components) {
    const [movedAmount, keptAmount] = splitField(component.amount, share);
    const parts: [Row, Row] = [
      { ...component, amount: movedAmount },
      { ...component, amount: keptAmount },
    ];
    // Document-scoped rounding rebuilds the raw tax from amount plus remainder.
    if (component.roundingRemainder !== undefined) {
      const raw = new Decimal(component.amount || 0).plus(component.roundingRemainder || 0);
      const movedRaw = raw.mul(share.ratio).toDecimalPlaces(12);
      parts[0].roundingRemainder = movedRaw.minus(String(movedAmount)).toString();
      parts[1].roundingRemainder = raw.minus(movedRaw).minus(String(keptAmount)).toString();
    }
    moved.push(parts[0]);
    kept.push(parts[1]);
  }
  return [moved, kept];
}

function splitSnapshotLine(line: Row, share: Share): [Row, Row] {
  const parts: [Row, Row] = [{ ...line }, { ...line }];
  const assign = (field: string, values: [unknown, unknown]) => {
    if (line[field] === undefined) return;
    parts[0][field] = values[0];
    parts[1][field] = values[1];
  };
  assign('grossAmount', splitField(line.grossAmount, share));
  assign('taxableBase', splitField(line.taxableBase, share));
  assign('taxAmount', splitField(line.taxAmount, share));
  if (!Array.isArray(line.components)) return parts;
  const [moved, kept] = splitComponents(line.components, share);
  parts[0].components = moved;
  parts[1].components = kept;
  if (line.taxAmount === undefined || !sumOf(line.components).eq(line.taxAmount || 0)) return parts;
  const inclusive =
    line.grossAmount !== undefined &&
    line.taxableBase !== undefined &&
    new Decimal(line.grossAmount).minus(line.taxAmount).eq(line.taxableBase);
  for (const part of parts) {
    const tax = sumOf(part.components);
    const format = (value: Decimal) =>
      typeof line.taxAmount === 'number' ? value.toNumber() : value.toFixed(share.decimals);
    part.taxAmount = format(tax);
    if (inclusive) part.taxableBase = format(new Decimal(part.grossAmount).minus(tax));
  }
  return parts;
}

function splitTaxSnapshot(raw: unknown, share: Share): [unknown, unknown] {
  const snapshot = parseJson(raw);
  if (!snapshot || !Array.isArray(snapshot.lines)) return [raw, raw];
  const lines = snapshot.lines.map((line: Row) => splitSnapshotLine(line, share));
  return [0, 1].map((side) =>
    JSON.stringify({ ...snapshot, lines: lines.map((pair: Row[]) => pair[side]) }),
  ) as [string, string];
}

function splitRecipeSnapshot(raw: unknown, share: Share): [unknown, unknown] {
  const snapshot = parseJson<RecipeSnapshot>(raw);
  if (!snapshot || !Array.isArray(snapshot.components)) return [raw, raw];
  const moved = scaleRecipeSnapshot(snapshot, share.ratio, share.decimals);
  const minus = (total: number, part: number) => new Decimal(total).minus(part).toNumber();
  const components = snapshot.components.map((component, index) => {
    const part = moved.components[index];
    return {
      ...component,
      quantity: minus(component.quantity, part.quantity),
      ...(typeof component.line_cost === 'number' && typeof part.line_cost === 'number'
        ? { line_cost: minus(component.line_cost, part.line_cost) }
        : {}),
    };
  });
  const totalCost = snapshot.total_ingredient_cost;
  const kept = {
    ...snapshot,
    components,
    ...(typeof totalCost === 'number' && typeof moved.total_ingredient_cost === 'number'
      ? { total_ingredient_cost: minus(totalCost, moved.total_ingredient_cost) }
      : {}),
  };
  return [JSON.stringify(moved), JSON.stringify(kept)];
}

/** The money, stock and tax columns of each part of a line split by quantity. */
function splitColumns(item: Row, share: Share): [Row, Row] {
  const moved: Row = {};
  const kept: Row = {};
  const set = (column: string, [a, b]: [unknown, unknown]) => {
    moved[column] = a;
    kept[column] = b;
  };
  const difference = (a: number, b: number) => new Decimal(a).minus(b).toNumber();

  const gross = splitAmount(
    new Decimal(item.subtotal || 0).plus(item.discount_amount || 0).toDecimalPlaces(6),
    share,
  );
  const discount = splitAmount(item.discount_amount, share);
  set('discount_amount', discount);
  set('subtotal', [difference(gross[0], discount[0]), difference(gross[1], discount[1])]);

  const breakdown = parseJson(item.tax_breakdown);
  let tax = splitAmount(item.tax_amount, share);
  if (Array.isArray(breakdown)) {
    const parts = splitComponents(breakdown, share);
    set('tax_breakdown', [JSON.stringify(parts[0]), JSON.stringify(parts[1])]);
    if (sumOf(breakdown).eq(item.tax_amount || 0))
      tax = [sumOf(parts[0]).toNumber(), sumOf(parts[1]).toNumber()];
  }
  set('tax_amount', tax);

  const added = item.tax_type === 'inclusive' ? 0 : item.tax_amount || 0;
  const derived = new Decimal(item.subtotal || 0).plus(added).minus(item.total || 0);
  if (derived.abs().lt(0.000001)) {
    const total = (part: Row) =>
      new Decimal(part.subtotal)
        .plus(item.tax_type === 'inclusive' ? 0 : part.tax_amount)
        .toNumber();
    set('total', [total(moved), total(kept)]);
  } else {
    set('total', splitAmount(item.total, share));
  }

  set('tax_snapshot', splitTaxSnapshot(item.tax_snapshot, share));
  set('recipe_snapshot', splitRecipeSnapshot(item.recipe_snapshot, share));
  if (item.ingredient_cost !== null && item.ingredient_cost !== undefined) {
    const snapshot = parseJson<RecipeSnapshot>(moved.recipe_snapshot);
    const fromRecipe = extractOrderItemCostFromSnapshot(snapshot).ingredientCost;
    set(
      'ingredient_cost',
      fromRecipe === null
        ? splitAmount(item.ingredient_cost, share)
        : [fromRecipe, difference(item.ingredient_cost, fromRecipe)],
    );
  }
  const held = Number(item.inventory_deducted_quantity || 0);
  const movedHeld = round6(held * share.ratio);
  set('inventory_deducted_quantity', [movedHeld, round6(held - movedHeld)]);
  return [moved, kept];
}

function insertRow(db: Database.Database, table: string, row: Row): number {
  const columns = Object.keys(row);
  return Number(
    db
      .prepare(
        `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`,
      )
      .run(...columns.map((column) => row[column])).lastInsertRowid,
  );
}

function updateRow(db: Database.Database, table: string, id: number, values: Row): void {
  const columns = Object.keys(values);
  db.prepare(
    `UPDATE ${table} SET ${columns.map((column) => `${column} = ?`).join(', ')} WHERE id = ?`,
  ).run(...columns.map((column) => values[column]), id);
}

/**
 * Splits `quantity` off a line onto `targetOrderId` and returns the new row's id. Both parts keep
 * the line's prices, state and timestamps. No stock moves. Call in a transaction.
 */
export function splitOrderItem(
  db: Database.Database,
  item: Row,
  quantity: number,
  targetOrderId: number,
  decimals: number,
): number {
  const keptQuantity = Number((item.quantity - quantity).toFixed(4));
  const share: Share = {
    ratio: quantity / item.quantity,
    weights: [Math.round(quantity * 10000), Math.round(keptQuantity * 10000)],
    decimals,
  };
  const [moved, kept] = splitColumns(item, share);
  const { id: _id, ...copy } = item;
  const newId = insertRow(db, 'order_items', {
    ...copy,
    ...moved,
    order_id: targetOrderId,
    quantity,
  });
  updateRow(db, 'order_items', item.id, { ...kept, quantity: keptQuantity });

  const addons = db
    .prepare('SELECT * FROM order_item_addons WHERE order_item_id = ? ORDER BY id')
    .all(item.id) as Row[];
  for (const addon of addons) {
    const held = Number(addon.inventory_deducted_quantity || 0);
    const movedHeld = round6(held * share.ratio);
    const { id: _addonId, ...addonCopy } = addon;
    insertRow(db, 'order_item_addons', {
      ...addonCopy,
      order_item_id: newId,
      inventory_deducted_quantity: movedHeld,
    });
    updateRow(db, 'order_item_addons', addon.id, {
      inventory_deducted_quantity: round6(held - movedHeld),
    });
  }
  return newId;
}
