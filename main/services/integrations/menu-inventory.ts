/** Inventory links, recipes and add-on stock, kept out of reach of menu keys. */
import type { PermissionId } from '../../../shared/permissions';
import { getDatabase, now } from '../../db';
import { applyAddonStockAdjustment } from '../../routes/addon-groups';
import { recordAudit } from '../audit-log';
import { hasPermission } from '../authorization';
import { getRecipeByProduct, RecipeServiceError, saveRecipe } from '../recipes';
import { IntegrationError } from './errors';
import type { Input } from './input';
import { invokeProductWrite } from './menu-catalog';
import {
  changedAt,
  Checks,
  commitOrPreview,
  invalid,
  isAmount,
  referenceInput,
  referencedRow,
  referencesById,
  refuseOlder,
  requiredReference,
  stampRecord,
  strictInput,
  type Row,
} from './menu-common';
import type { WriteContext } from './orders';
import { isoTime } from './read';

/** A key's inventory scope never exceeds what its owner may do on the matching screen. */
export function requireStaffPermission(userId: string, permission: PermissionId): void {
  if (!hasPermission(userId, permission)) {
    throw new IntegrationError(
      403,
      'missing_permission',
      `The staff member behind this key lacks ${permission}`,
      { permission },
    );
  }
}

const positive = (value: unknown) =>
  typeof value === 'number' && Number.isFinite(value) && value > 0;

function productByReference(system: string, rawReference: string): Row {
  const reference = referenceInput(rawReference, 'external_reference');
  return requiredReference(system, 'product', reference, 'external_reference', 404);
}

/** A variant is addressed by its mapped reference, or by its FloCafe id. */
function variantOf(system: string, product: Row, reference: string): Row {
  const db = getDatabase();
  const row =
    referencedRow(system, 'product_variant', reference) ??
    (db
      .prepare('SELECT * FROM product_variants WHERE id = ? AND archived_at IS NULL')
      .get(reference) as Row | undefined);
  if (!row || row.product_id !== product.id) {
    throw invalid(
      'variant_reference',
      'This product has no such variant',
      { external_reference: reference },
      'reference_not_found',
      404,
    );
  }
  return row;
}

function linkModel(system: string, row: Row) {
  const id = row.inventory_product_id ?? null;
  return {
    inventory_product_id: id,
    inventory_product_external_reference: id
      ? (referencesById(system, 'product').get(id) ?? null)
      : null,
    deduction_quantity: id ? Number(row.inventory_deduction_quantity ?? 1) : null,
  };
}

export function listSupplies() {
  const rows = getDatabase()
    .prepare('SELECT * FROM supplies WHERE deleted_at IS NULL ORDER BY rowid')
    .all() as Row[];
  return {
    data: rows.map((row) => ({
      id: row.id,
      name: row.name,
      base_unit: row.base_unit,
      stock_quantity: Number(row.stock_quantity),
      low_stock_threshold: row.low_stock_threshold,
      available: row.is_active === 1,
      updated_at: isoTime(row.updated_at),
    })),
  };
}

export function readAssociation(system: string, rawReference: string) {
  const product = productByReference(system, rawReference);
  const references = referencesById(system, 'product_variant');
  const variants = getDatabase()
    .prepare(
      'SELECT * FROM product_variants WHERE product_id = ? AND archived_at IS NULL ORDER BY sort_order, rowid',
    )
    .all(product.id) as Row[];
  return {
    id: product.id,
    external_reference: rawReference,
    ...linkModel(system, product),
    updated_at: isoTime(product.updated_at),
    variants: variants.map((variant) => ({
      id: variant.id,
      external_reference: references.get(variant.id) ?? null,
      ...linkModel(system, variant),
      recipe_multiplier: Number(variant.recipe_multiplier),
      updated_at: isoTime(variant.updated_at),
    })),
  };
}

export function readRecipe(system: string, rawReference: string) {
  const product = productByReference(system, rawReference);
  const recipe = getRecipeByProduct(getDatabase(), product.id);
  return {
    id: product.id,
    external_reference: rawReference,
    recipe: recipe && {
      id: recipe.id,
      yield_quantity: recipe.yield_quantity,
      active: recipe.is_active === 1,
      items: recipe.items.map(({ supply_id, supply_name, quantity, unit }) => ({
        supply_id,
        supply_name,
        quantity,
        unit,
      })),
      updated_at: isoTime(recipe.updated_at),
    },
  };
}

function addonByReference(system: string, rawReference: string): Row {
  const reference = referenceInput(rawReference, 'external_reference');
  return requiredReference(system, 'addon', reference, 'external_reference', 404);
}

function stockSettings(row: Row, reference: string) {
  return {
    id: row.id,
    external_reference: reference,
    track_inventory: row.track_inventory === 1,
    stock_quantity: Number(row.stock_quantity ?? 0),
    low_stock_threshold: row.low_stock_threshold,
    updated_at: isoTime(row.updated_at),
  };
}

export function readAddonStock(system: string, rawReference: string) {
  return stockSettings(addonByReference(system, rawReference), rawReference);
}

/** The product id a link request names; undefined leaves the stored link alone. */
function linkTarget(system: string, input: Input): string | null | undefined {
  const reference = input.inventory_product_external_reference;
  const id = input.inventory_product_id;
  if (reference !== undefined && id !== undefined) {
    throw invalid(
      'inventory_product_id',
      'Send the reference or the id of the inventory product, not both',
    );
  }
  if (reference === null || id === null) return null;
  if (reference !== undefined) {
    return requiredReference(
      system,
      'product',
      referenceInput(reference, 'inventory_product_external_reference'),
      'inventory_product_external_reference',
    ).id;
  }
  return id === undefined ? undefined : referenceInput(id, 'inventory_product_id');
}

const LINK_FIELDS = [
  'inventory_product_external_reference',
  'inventory_product_id',
  'deduction_quantity',
  'updated_at',
];

function checkDeduction(input: Input, checks: Checks): void {
  if (input.deduction_quantity !== undefined) {
    checks.add(positive(input.deduction_quantity), 'deduction_quantity', 'a positive number');
  }
}

export function linkProductInventory(
  context: WriteContext,
  rawReference: string,
  body: unknown,
  validateOnly: boolean,
) {
  const system = context.key.externalSystem;
  return commitOrPreview(validateOnly, rawReference, () => {
    requireStaffPermission(context.userId, 'catalog.manage');
    const input = strictInput(body, LINK_FIELDS);
    const product = productByReference(system, rawReference);
    const checks = new Checks();
    checkDeduction(input, checks);
    checks.throwIfAny();
    const wanted = linkTarget(system, input);
    const target = wanted === undefined ? (product.inventory_product_id ?? null) : wanted;
    const quantity = target
      ? ((input.deduction_quantity as number | undefined) ??
        product.inventory_deduction_quantity ??
        1)
      : null;
    if (
      target !== (product.inventory_product_id ?? null) ||
      (target && quantity !== product.inventory_deduction_quantity)
    ) {
      const before = changedAt('product', product.id, product.updated_at);
      if (input.updated_at !== undefined) refuseOlder(input.updated_at, before, rawReference);
      try {
        invokeProductWrite(context, product.id, {
          inventory_product_id: target,
          inventory_deduction_quantity: quantity,
        });
      } catch (error) {
        if (!(error instanceof IntegrationError) || error.statusCode >= 500) throw error;
        throw invalid('inventory_product_id', error.message);
      }
      const saved = getDatabase()
        .prepare('SELECT updated_at FROM products WHERE id = ?')
        .get(product.id) as Row;
      stampRecord('product', product.id, input.updated_at ?? before, saved.updated_at);
    }
    return readAssociation(system, rawReference);
  });
}

export function linkVariantInventory(
  context: WriteContext,
  rawReference: string,
  variantReference: string,
  body: unknown,
  validateOnly: boolean,
) {
  const system = context.key.externalSystem;
  return commitOrPreview(validateOnly, rawReference, () => {
    requireStaffPermission(context.userId, 'catalog.manage');
    const db = getDatabase();
    const input = strictInput(body, [...LINK_FIELDS, 'recipe_multiplier']);
    const product = productByReference(system, rawReference);
    const variant = variantOf(system, product, variantReference);
    const checks = new Checks();
    checkDeduction(input, checks);
    if (input.recipe_multiplier !== undefined) {
      checks.add(positive(input.recipe_multiplier), 'recipe_multiplier', 'a positive number');
    }
    checks.throwIfAny();
    const wanted = linkTarget(system, input);
    const target = wanted === undefined ? (variant.inventory_product_id ?? null) : wanted;
    if (target && target !== variant.inventory_product_id) {
      const row = db
        .prepare('SELECT inventory_product_id FROM products WHERE id = ? AND deleted_at IS NULL')
        .get(target) as Row | undefined;
      if (!row || row.inventory_product_id || target === product.id) {
        throw invalid(
          'inventory_product_id',
          'The inventory product must exist, be another product and not be linked itself',
        );
      }
    }
    const next = {
      inventory_product_id: target,
      inventory_deduction_quantity: target
        ? ((input.deduction_quantity as number | undefined) ??
          variant.inventory_deduction_quantity ??
          1)
        : null,
      recipe_multiplier:
        (input.recipe_multiplier as number | undefined) ?? Number(variant.recipe_multiplier),
    };
    const changed = (Object.keys(next) as (keyof typeof next)[]).some(
      (column) => next[column] !== (variant[column] ?? null),
    );
    if (changed) {
      const before = changedAt('product_variant', variant.id, variant.updated_at);
      if (input.updated_at !== undefined) refuseOlder(input.updated_at, before, rawReference);
      const at = now();
      db.prepare(
        `UPDATE product_variants SET inventory_product_id = ?, inventory_deduction_quantity = ?,
           recipe_multiplier = ?, updated_at = ? WHERE id = ?`,
      ).run(
        next.inventory_product_id,
        next.inventory_deduction_quantity,
        next.recipe_multiplier,
        at,
        variant.id,
      );
      stampRecord('product_variant', variant.id, input.updated_at ?? before, at);
      recordAudit({
        action: 'product.updated',
        entityId: product.id,
        entityName: product.name,
        details: { variant_id: variant.id, ...next },
      });
    }
    return readAssociation(system, rawReference);
  });
}

export function upsertRecipe(
  context: WriteContext,
  rawReference: string,
  body: unknown,
  validateOnly: boolean,
) {
  const system = context.key.externalSystem;
  return commitOrPreview(validateOnly, rawReference, () => {
    requireStaffPermission(context.userId, 'supplies.manage');
    const db = getDatabase();
    const input = strictInput(body, ['yield_quantity', 'active', 'items', 'updated_at']);
    const product = productByReference(system, rawReference);
    const before = getRecipeByProduct(db, product.id);
    const checks = new Checks();
    if (input.yield_quantity !== undefined) {
      checks.add(positive(input.yield_quantity), 'yield_quantity', 'a positive number');
    }
    if (input.active !== undefined)
      checks.add(typeof input.active === 'boolean', 'active', 'a boolean');
    if (!before) checks.add(input.items !== undefined, 'items', 'present when creating');
    let items = before?.items.map(({ supply_id, quantity, unit }) => ({
      supply_id,
      quantity,
      unit: unit as string,
    }));
    if (input.items !== undefined) {
      const list = Array.isArray(input.items) ? input.items : [];
      checks.add(list.length > 0 && list.length <= 100, 'items', 'a list of 1 to 100 lines');
      items = list.map((entry, index) => {
        const item = strictInput(entry, ['supply_id', 'quantity', 'unit'], `items.${index}`);
        const supply = db
          .prepare('SELECT 1 FROM supplies WHERE id = ? AND deleted_at IS NULL')
          .get(String(item.supply_id));
        checks.add(Boolean(supply), `items.${index}.supply_id`, 'the id of an existing supply');
        checks.add(positive(item.quantity), `items.${index}.quantity`, 'a positive number');
        return {
          supply_id: String(item.supply_id),
          quantity: item.quantity as number,
          unit: String(item.unit),
        };
      });
    }
    checks.throwIfAny();
    const beforeTime = before ? changedAt('recipe', product.id, before.updated_at) : undefined;
    if (beforeTime !== undefined && input.updated_at !== undefined) {
      refuseOlder(input.updated_at, beforeTime, rawReference);
    }
    const next = {
      yieldQuantity: (input.yield_quantity as number | undefined) ?? before?.yield_quantity,
      isActive: (input.active as boolean | undefined) ?? (before ? before.is_active === 1 : true),
      items: items!,
    };
    const same =
      before &&
      next.yieldQuantity === before.yield_quantity &&
      next.isActive === (before.is_active === 1) &&
      JSON.stringify(next.items) ===
        JSON.stringify(
          before.items.map(({ supply_id, quantity, unit }) => ({ supply_id, quantity, unit })),
        );
    if (!same) {
      try {
        const saved = saveRecipe(db, { productId: product.id, ...next });
        const at = getRecipeByProduct(db, product.id)!.updated_at;
        stampRecord('recipe', product.id, input.updated_at ?? beforeTime, at);
        recordAudit({
          action: 'recipe.updated',
          entityId: product.id,
          entityName: product.name,
          details: { recipe_id: saved.id },
        });
      } catch (error) {
        if (!(error instanceof RecipeServiceError) || error.statusCode >= 500) throw error;
        throw invalid('items', error.message);
      }
    }
    return { ...readRecipe(system, rawReference), created: !before };
  });
}

export function updateAddonStock(
  context: WriteContext,
  rawReference: string,
  body: unknown,
  validateOnly: boolean,
) {
  const system = context.key.externalSystem;
  return commitOrPreview(validateOnly, rawReference, () => {
    const db = getDatabase();
    const input = strictInput(body, [
      'track_inventory',
      'stock_quantity',
      'low_stock_threshold',
      'updated_at',
    ]);
    const addon = addonByReference(system, rawReference);
    const checks = new Checks();
    if (input.track_inventory !== undefined) {
      checks.add(typeof input.track_inventory === 'boolean', 'track_inventory', 'a boolean');
    }
    for (const field of ['stock_quantity', 'low_stock_threshold']) {
      if (input[field] !== undefined)
        checks.add(isAmount(input[field]), field, 'a non-negative number');
    }
    checks.throwIfAny();
    const before = changedAt('addon', addon.id, addon.updated_at);
    if (input.updated_at !== undefined) refuseOlder(input.updated_at, before, rawReference);
    const tracked =
      input.track_inventory === undefined ? addon.track_inventory : input.track_inventory ? 1 : 0;
    const threshold = input.low_stock_threshold ?? addon.low_stock_threshold;
    const settingsChanged =
      tracked !== addon.track_inventory || threshold !== addon.low_stock_threshold;
    const stockChanged =
      input.stock_quantity !== undefined &&
      input.stock_quantity !== Number(addon.stock_quantity ?? 0);
    if (settingsChanged) {
      db.prepare(
        'UPDATE addons SET track_inventory = ?, low_stock_threshold = ?, updated_at = ? WHERE id = ?',
      ).run(tracked, threshold, now(), addon.id);
    }
    if (stockChanged) {
      applyAddonStockAdjustment(
        db,
        addon.id,
        input.stock_quantity as number,
        context.userId,
        'manual_adjustment',
      );
    }
    if (settingsChanged || stockChanged) {
      const saved = db.prepare('SELECT updated_at FROM addons WHERE id = ?').get(addon.id) as Row;
      stampRecord('addon', addon.id, input.updated_at ?? before, saved.updated_at);
      recordAudit({
        action: 'addon_group.updated',
        entityId: addon.addon_group_id,
        entityName: addon.name,
        details: { addon_id: addon.id, stock_settings: true },
      });
    }
    return stockSettings(
      db.prepare('SELECT * FROM addons WHERE id = ?').get(addon.id) as Row,
      rawReference,
    );
  });
}
