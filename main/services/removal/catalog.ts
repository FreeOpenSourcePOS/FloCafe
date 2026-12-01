/** Products, variants, categories, add-ons, supplies and recipes. */
import type Database from 'better-sqlite3';
import type { RemovalAction, RemovalBlocker } from '../../../shared/removal';
import { now } from '../../db';
import { validateSelectionBounds, wouldBreakMinSelection } from '../../routes/addon-groups';
import { findDuplicateSiblingCategory } from '../../routes/categories';
import { emitDomainEvent } from '../domain-events';
import {
  RemovalError,
  assessRemoval,
  countRows,
  dependencies,
  registerRemovalAdapter,
  type Assessment,
} from './engine';
import { discardHeldCarts, heldTablesContaining } from './held-carts';

function blocker(
  key: RemovalBlocker['key'],
  count: number,
  actions: RemovalAction[],
  resolutions: RemovalBlocker['resolutions'] = [],
): RemovalBlocker {
  return { key, count, actions, resolutions };
}

/** Never-used records may be removed for good; the rest can only be archived. */
function lifecycle(archived: boolean, used: boolean): RemovalAction[] {
  const actions: RemovalAction[] = [archived ? 'restore' : 'archive'];
  if (!used) actions.push('delete');
  return actions;
}

function placeholders(values: readonly unknown[]): string {
  return values.map(() => '?').join(', ');
}

function normalizeBarcode(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed || null;
}

function barcodeInUse(
  db: Database.Database,
  barcodes: (string | null | undefined)[],
  exclude: { excludeProductId?: string | null; excludeVariantId?: string | null } = {},
): number {
  const normalized = [
    ...new Set(
      barcodes.map(normalizeBarcode).filter((barcode): barcode is string => Boolean(barcode)),
    ),
  ];
  if (normalized.length === 0) return 0;
  const marks = placeholders(normalized);
  const excludeProductId = exclude.excludeProductId ?? null;
  const excludeVariantId = exclude.excludeVariantId ?? null;

  const productFilter = excludeProductId ? 'AND id != ?' : '';
  const productParams = excludeProductId ? [excludeProductId, ...normalized] : normalized;

  const variantFilters: string[] = [];
  const variantParams: unknown[] = [];
  if (excludeProductId) {
    variantFilters.push('AND v.product_id != ?');
    variantParams.push(excludeProductId);
  }
  if (excludeVariantId) {
    variantFilters.push('AND v.id != ?');
    variantParams.push(excludeVariantId);
  }
  variantParams.push(...normalized);

  return (
    countRows(
      db,
      `SELECT COUNT(*) AS n FROM products
       WHERE deleted_at IS NULL ${productFilter} AND TRIM(barcode) IN (${marks})`,
      ...productParams,
    ) +
    countRows(
      db,
      `SELECT COUNT(*) AS n FROM product_variants v JOIN products p ON p.id = v.product_id
       WHERE v.is_active = 1 AND p.deleted_at IS NULL ${variantFilters.join(' ')} AND TRIM(v.barcode) IN (${marks})`,
      ...variantParams,
    )
  );
}

// ── Products ────────────────────────────────────────────────────────────────

type ProductRow = {
  id: string;
  name: string;
  sku: string | null;
  price: number;
  barcode: string | null;
  category_id: string | null;
  inventory_product_id: string | null;
  deleted_at: string | null;
};

function productRow(db: Database.Database, id: string): ProductRow | undefined {
  return db.prepare('SELECT * FROM products WHERE id = ?').get(id) as ProductRow | undefined;
}

function variantIds(db: Database.Database, productId: string): string[] {
  return (
    db.prepare('SELECT id FROM product_variants WHERE product_id = ?').all(productId) as {
      id: string;
    }[]
  ).map((row) => row.id);
}

function inventoryLinks(db: Database.Database, id: string, activeOnly: boolean): number {
  return (
    countRows(
      db,
      `SELECT COUNT(*) AS n FROM products WHERE inventory_product_id = ? AND id != ?
       ${activeOnly ? 'AND deleted_at IS NULL' : ''}`,
      id,
      id,
    ) +
    countRows(
      db,
      `SELECT COUNT(*) AS n FROM product_variants v JOIN products p ON p.id = v.product_id
       WHERE v.inventory_product_id = ? AND v.product_id != ?
       ${activeOnly ? 'AND v.is_active = 1 AND p.deleted_at IS NULL' : ''}`,
      id,
      id,
    )
  );
}

function invalidVariantInventoryLink(
  db: Database.Database,
  productId: string,
  inventoryProductId: string | null | undefined,
): boolean {
  if (!inventoryProductId) return false;
  if (inventoryProductId === productId) return true;
  const target = db
    .prepare('SELECT id, inventory_product_id FROM products WHERE id = ? AND deleted_at IS NULL')
    .get(inventoryProductId) as { id: string; inventory_product_id?: string | null } | undefined;
  return !target || Boolean(target.inventory_product_id);
}

function invalidProductInventoryLink(
  db: Database.Database,
  productId: string,
  inventoryProductId: string | null,
): boolean {
  if (inventoryProductId) {
    if (inventoryProductId === productId) return true;
    const target = db
      .prepare('SELECT id, inventory_product_id FROM products WHERE id = ? AND deleted_at IS NULL')
      .get(inventoryProductId) as { id: string; inventory_product_id?: string | null } | undefined;
    if (!target || target.inventory_product_id) return true;
    const incomingLink = db
      .prepare(
        'SELECT id FROM products WHERE inventory_product_id = ? AND deleted_at IS NULL AND id != ? LIMIT 1',
      )
      .get(productId, productId) as { id: string } | undefined;
    if (incomingLink) return true;
    const incomingVariantLink = db
      .prepare(
        `SELECT v.id FROM product_variants v
         JOIN products p ON p.id = v.product_id
         WHERE v.inventory_product_id = ? AND v.is_active = 1 AND p.deleted_at IS NULL LIMIT 1`,
      )
      .get(productId) as { id: string } | undefined;
    if (incomingVariantLink) return true;
    const otherLink = db
      .prepare(
        'SELECT id FROM products WHERE inventory_product_id = ? AND deleted_at IS NULL AND id != ? LIMIT 1',
      )
      .get(inventoryProductId, productId) as { id: string } | undefined;
    if (otherLink) return true;
  }

  const activeVariantLinks = db
    .prepare(
      `SELECT inventory_product_id FROM product_variants
       WHERE product_id = ? AND is_active = 1 AND inventory_product_id IS NOT NULL AND inventory_product_id != ''`,
    )
    .all(productId) as { inventory_product_id: string }[];
  for (const variantLink of activeVariantLinks) {
    if (invalidVariantInventoryLink(db, productId, variantLink.inventory_product_id)) {
      return true;
    }
  }
  return false;
}

function assessProduct(db: Database.Database, id: string): Assessment | null {
  const product = productRow(db, id);
  if (!product) return null;
  const variants = variantIds(db, id);
  const marks = variants.length ? placeholders(variants) : 'NULL';
  const orderLines = countRows(
    db,
    `SELECT COUNT(*) AS n FROM order_items
     WHERE product_id = ? OR inventory_product_id = ?
        OR variant_id IN (${marks}) OR inventory_variant_id IN (${marks})`,
    id,
    id,
    ...variants,
    ...variants,
  );
  const movements = countRows(
    db,
    `SELECT COUNT(*) AS n FROM inventory_movements
     WHERE product_id = ? OR variant_id IN (${marks})`,
    id,
    ...variants,
  );
  const archived = Boolean(product.deleted_at);
  const actions = lifecycle(archived, orderLines + movements > 0);

  const blockers: RemovalBlocker[] = [];
  const activeLinks = archived ? 0 : inventoryLinks(db, id, true);
  if (activeLinks > 0) {
    blockers.push(blocker('inventory_link', activeLinks, ['archive', 'delete'], ['unlink']));
  } else {
    blockers.push(blocker('inventory_link', inventoryLinks(db, id, false), ['delete'], ['unlink']));
  }
  blockers.push(
    blocker(
      'held_orders',
      heldTablesContaining(db, 'product', [id]).length,
      ['delete'],
      ['discard_held_orders'],
    ),
  );
  if (archived) {
    const categoryArchived = product.category_id
      ? countRows(
          db,
          'SELECT COUNT(*) AS n FROM categories WHERE id = ? AND deleted_at IS NOT NULL',
          product.category_id,
        )
      : 0;
    blockers.push(blocker('category_archived', categoryArchived, ['restore']));
    const barcodes = (
      db
        .prepare(
          `SELECT barcode FROM product_variants
           WHERE product_id = ? AND is_active = 1 AND barcode IS NOT NULL AND TRIM(barcode) != ''`,
        )
        .all(id) as { barcode: string }[]
    ).map((row) => row.barcode);
    if (product.barcode) barcodes.push(product.barcode);
    blockers.push(
      blocker('barcode_in_use', barcodeInUse(db, barcodes, { excludeProductId: id }), ['restore']),
      blocker(
        'inventory_link',
        invalidProductInventoryLink(db, id, product.inventory_product_id) ? 1 : 0,
        ['restore'],
      ),
    );
  }

  return {
    name: product.name,
    state: archived ? 'archived' : 'active',
    history: dependencies({ order_lines: orderLines, inventory_movements: movements }),
    linked: dependencies({
      variants: variants.length,
      recipes: countRows(db, 'SELECT COUNT(*) AS n FROM recipes WHERE product_id = ?', id),
      category_links: countRows(
        db,
        'SELECT COUNT(*) AS n FROM addon_group_product WHERE product_id = ?',
        id,
      ),
    }),
    blockers,
    actions,
  };
}

function deleteRecipeRows(db: Database.Database, productId: string): void {
  db.prepare(
    'DELETE FROM recipe_items WHERE recipe_id IN (SELECT id FROM recipes WHERE product_id = ?)',
  ).run(productId);
  db.prepare('DELETE FROM recipes WHERE product_id = ?').run(productId);
}

registerRemovalAdapter('product', {
  assess: ({ db }, id) => assessProduct(db, id),
  resolve: {
    unlink: ({ db }, id) => {
      const timestamp = now();
      db.prepare(
        'UPDATE products SET inventory_product_id = NULL, updated_at = ? WHERE inventory_product_id = ? AND id != ?',
      ).run(timestamp, id, id);
      db.prepare(
        'UPDATE product_variants SET inventory_product_id = NULL, updated_at = ? WHERE inventory_product_id = ? AND product_id != ?',
      ).run(timestamp, id, id);
    },
    discard_held_orders: ({ db }, id) =>
      discardHeldCarts(db, heldTablesContaining(db, 'product', [id])),
  },
  apply: ({ db }, id, action) => {
    const product = productRow(db, id)!;
    const timestamp = now();
    if (action === 'delete') {
      deleteRecipeRows(db, id);
      db.prepare('DELETE FROM addon_group_product WHERE product_id = ?').run(id);
      // A product may point at itself or its variants may point back at it.
      db.prepare('UPDATE products SET inventory_product_id = NULL WHERE id = ?').run(id);
      db.prepare('DELETE FROM product_variants WHERE product_id = ?').run(id);
      db.prepare('DELETE FROM products WHERE id = ?').run(id);
    } else {
      db.prepare('UPDATE products SET deleted_at = ?, updated_at = ? WHERE id = ?').run(
        action === 'archive' ? timestamp : null,
        timestamp,
        id,
      );
    }
    return {
      snapshot: { sku: product.sku, price: product.price, category_id: product.category_id },
    };
  },
  listArchived: (db) =>
    db
      .prepare(
        `SELECT p.id, p.name, c.name AS detail FROM products p
         LEFT JOIN categories c ON c.id = p.category_id
         WHERE p.deleted_at IS NOT NULL ORDER BY p.deleted_at DESC, p.name`,
      )
      .all() as { id: string; name: string; detail: string | null }[],
});

// ── Variants ────────────────────────────────────────────────────────────────

type VariantRow = {
  id: string;
  product_id: string;
  name: string;
  sku: string | null;
  price: number;
  barcode: string | null;
  inventory_product_id: string | null;
  archived_at: string | null;
};

function variantRow(db: Database.Database, id: string): VariantRow | undefined {
  return db.prepare('SELECT * FROM product_variants WHERE id = ?').get(id) as
    | VariantRow
    | undefined;
}

registerRemovalAdapter('product_variant', {
  assess: ({ db }, id) => {
    const variant = variantRow(db, id);
    if (!variant) return null;
    const orderLines = countRows(
      db,
      'SELECT COUNT(*) AS n FROM order_items WHERE variant_id = ? OR inventory_variant_id = ?',
      id,
      id,
    );
    const movements = countRows(
      db,
      'SELECT COUNT(*) AS n FROM inventory_movements WHERE variant_id = ?',
      id,
    );
    const archived = Boolean(variant.archived_at);
    const blockers = [
      blocker(
        'held_orders',
        heldTablesContaining(db, 'variant', [id]).length,
        ['delete'],
        ['discard_held_orders'],
      ),
    ];
    if (archived) {
      blockers.push(
        blocker(
          'product_archived',
          countRows(
            db,
            'SELECT COUNT(*) AS n FROM products WHERE id = ? AND deleted_at IS NOT NULL',
            variant.product_id,
          ),
          ['restore'],
        ),
        blocker('barcode_in_use', barcodeInUse(db, [variant.barcode], { excludeVariantId: id }), [
          'restore',
        ]),
        blocker(
          'inventory_link',
          invalidVariantInventoryLink(db, variant.product_id, variant.inventory_product_id) ? 1 : 0,
          ['restore'],
        ),
      );
    }
    return {
      name: variant.name,
      state: archived ? 'archived' : 'active',
      history: dependencies({ order_lines: orderLines, inventory_movements: movements }),
      linked: [],
      blockers,
      actions: lifecycle(archived, orderLines + movements > 0),
    };
  },
  resolve: {
    discard_held_orders: ({ db }, id) =>
      discardHeldCarts(db, heldTablesContaining(db, 'variant', [id])),
  },
  apply: ({ db }, id, action) => {
    const variant = variantRow(db, id)!;
    const timestamp = now();
    if (action === 'delete') {
      db.prepare('DELETE FROM product_variants WHERE id = ?').run(id);
    } else {
      db.prepare(
        'UPDATE product_variants SET is_active = ?, archived_at = ?, updated_at = ? WHERE id = ?',
      ).run(action === 'restore' ? 1 : 0, action === 'archive' ? timestamp : null, timestamp, id);
    }
    emitDomainEvent('menu.product.updated', {
      entity_type: 'product',
      entity_id: variant.product_id,
    });
    return {
      snapshot: { product_id: variant.product_id, sku: variant.sku, price: variant.price },
    };
  },
  listArchived: (db) =>
    db
      .prepare(
        `SELECT v.id, v.name, p.name AS detail FROM product_variants v
         JOIN products p ON p.id = v.product_id
         WHERE v.archived_at IS NOT NULL ORDER BY v.archived_at DESC, v.name`,
      )
      .all() as { id: string; name: string; detail: string | null }[],
});

// ── Categories ──────────────────────────────────────────────────────────────

type CategoryRow = {
  id: string;
  name: string;
  parent_id: string | null;
  deleted_at: string | null;
};

function categoryRow(db: Database.Database, id: string): CategoryRow | undefined {
  return db.prepare('SELECT * FROM categories WHERE id = ?').get(id) as CategoryRow | undefined;
}

function externalCategoryInventoryLinks(db: Database.Database, categoryId: string): number {
  return (
    countRows(
      db,
      `SELECT COUNT(*) AS n
       FROM products dep
       JOIN products target ON target.id = dep.inventory_product_id
       WHERE target.category_id = ?
         AND target.deleted_at IS NULL
         AND dep.deleted_at IS NULL
         AND (dep.category_id IS NULL OR dep.category_id != ?)`,
      categoryId,
      categoryId,
    ) +
    countRows(
      db,
      `SELECT COUNT(*) AS n
       FROM product_variants v
       JOIN products owner ON owner.id = v.product_id
       JOIN products target ON target.id = v.inventory_product_id
       WHERE target.category_id = ?
         AND target.deleted_at IS NULL
         AND v.is_active = 1
         AND owner.deleted_at IS NULL
         AND (owner.category_id IS NULL OR owner.category_id != ?)`,
      categoryId,
      categoryId,
    )
  );
}

registerRemovalAdapter('category', {
  assess: ({ db }, id) => {
    const category = categoryRow(db, id);
    if (!category) return null;
    const archived = Boolean(category.deleted_at);
    const products = (activeOnly: boolean) =>
      countRows(
        db,
        `SELECT COUNT(*) AS n FROM products WHERE category_id = ?
         ${activeOnly ? 'AND deleted_at IS NULL' : ''}`,
        id,
      );
    const children = (activeOnly: boolean) =>
      countRows(
        db,
        `SELECT COUNT(*) AS n FROM categories WHERE parent_id = ?
         ${activeOnly ? 'AND deleted_at IS NULL' : ''}`,
        id,
      );
    const orderLines = countRows(
      db,
      `SELECT COUNT(*) AS n FROM order_items i JOIN products p ON p.id = i.product_id
       WHERE p.category_id = ?`,
      id,
    );
    const activeProducts = archived ? 0 : products(true);
    const activeChildren = archived ? 0 : children(true);
    const blockers: RemovalBlocker[] = [
      activeChildren > 0
        ? blocker('subcategories', activeChildren, ['archive', 'delete'])
        : blocker('subcategories', children(false), ['delete']),
      blocker('products', activeProducts, ['archive'], ['reassign', 'archive_products']),
      blocker('products', products(false), ['delete'], ['reassign']),
    ];
    if (archived) {
      const parent = category.parent_id ? categoryRow(db, category.parent_id) : undefined;
      blockers.push(
        blocker('parent_archived', parent?.deleted_at ? 1 : 0, ['restore']),
        blocker(
          'name_in_use',
          findDuplicateSiblingCategory(db, category.name, category.parent_id || null, id) ? 1 : 0,
          ['restore'],
        ),
      );
    }
    return {
      name: category.name,
      state: archived ? 'archived' : 'active',
      history: dependencies({ order_lines: orderLines }),
      linked: dependencies({
        products: products(false),
        category_links: countRows(
          db,
          'SELECT COUNT(*) AS n FROM category_addon_groups WHERE category_id = ?',
          id,
        ),
      }),
      blockers,
      actions: lifecycle(archived, orderLines > 0),
      targets: db
        .prepare(
          `SELECT id, name FROM categories
           WHERE deleted_at IS NULL AND id != ? AND COALESCE(parent_id, '') != ?
           ORDER BY sort_order, name`,
        )
        .all(id, id) as { id: string; name: string }[],
    };
  },
  resolve: {
    reassign: ({ db, targetId }, id, action) => {
      const target = targetId ? categoryRow(db, targetId) : undefined;
      if (!target || target.deleted_at || target.id === id) {
        throw new RemovalError('invalid_removal_request', 'Choose another category', 400);
      }
      // Archived products keep their category until it is about to disappear.
      const scope = action === 'delete' ? '' : 'AND deleted_at IS NULL';
      const moved = db
        .prepare(`SELECT id FROM products WHERE category_id = ? ${scope}`)
        .all(id) as { id: string }[];
      db.prepare(
        `UPDATE products SET category_id = ?, updated_at = ? WHERE category_id = ? ${scope}`,
      ).run(target.id, now(), id);
      for (const product of moved) {
        emitDomainEvent('menu.product.updated', { entity_type: 'product', entity_id: product.id });
      }
    },
    archive_products: ({ db, actorId }, id) => {
      const externalLinks = externalCategoryInventoryLinks(db, id);
      if (externalLinks > 0) {
        const currentImpact = assessRemoval('category', id, actorId, db);
        throw new RemovalError(
          'removal_blocked',
          'Other items outside this category take their stock from products in this category',
          409,
          {
            ...currentImpact,
            blockers: [
              ...currentImpact.blockers,
              blocker('inventory_link', externalLinks, ['archive']),
            ],
          },
        );
      }
      const moved = db
        .prepare('SELECT id FROM products WHERE category_id = ? AND deleted_at IS NULL')
        .all(id) as { id: string }[];
      const timestamp = now();
      db.prepare(
        'UPDATE products SET deleted_at = ?, updated_at = ? WHERE category_id = ? AND deleted_at IS NULL',
      ).run(timestamp, timestamp, id);
      for (const product of moved) {
        emitDomainEvent('menu.product.archived', { entity_type: 'product', entity_id: product.id });
      }
    },
  },
  apply: ({ db }, id, action) => {
    const category = categoryRow(db, id)!;
    const timestamp = now();
    if (action === 'delete') {
      db.prepare('DELETE FROM category_addon_groups WHERE category_id = ?').run(id);
      db.prepare('DELETE FROM categories WHERE id = ?').run(id);
    } else {
      db.prepare('UPDATE categories SET deleted_at = ?, updated_at = ? WHERE id = ?').run(
        action === 'archive' ? timestamp : null,
        timestamp,
        id,
      );
    }
    return { snapshot: { parent_id: category.parent_id } };
  },
  listArchived: (db) =>
    db
      .prepare(
        `SELECT c.id, c.name, p.name AS detail FROM categories c
         LEFT JOIN categories p ON p.id = c.parent_id
         WHERE c.deleted_at IS NOT NULL ORDER BY c.deleted_at DESC, c.name`,
      )
      .all() as { id: string; name: string; detail: string | null }[],
});

// ── Add-on groups and add-ons ───────────────────────────────────────────────

function addonUsage(db: Database.Database, where: string, id: string) {
  return {
    order_lines: countRows(
      db,
      `SELECT COUNT(*) AS n FROM order_item_addons WHERE addon_id IN
       (SELECT id FROM addons WHERE ${where} = ?)`,
      id,
    ),
    inventory_movements: countRows(
      db,
      `SELECT COUNT(*) AS n FROM inventory_movements WHERE addon_id IN
       (SELECT id FROM addons WHERE ${where} = ?)`,
      id,
    ),
  };
}

function groupAddonIds(db: Database.Database, groupId: string): string[] {
  return (
    db.prepare('SELECT id FROM addons WHERE addon_group_id = ?').all(groupId) as { id: string }[]
  ).map((row) => row.id);
}

registerRemovalAdapter('addon_group', {
  assess: ({ db }, id) => {
    const group = db.prepare('SELECT * FROM addon_groups WHERE id = ?').get(id) as
      | {
          name: string;
          is_active: number;
          is_required: number;
          min_selection: number | null;
          max_selection: number | null;
        }
      | undefined;
    if (!group) return null;
    const usage = addonUsage(db, 'addon_group_id', id);
    const archived = group.is_active === 0;
    const blockers: RemovalBlocker[] = [
      blocker(
        'held_orders',
        heldTablesContaining(db, 'addon', groupAddonIds(db, id)).length,
        ['delete'],
        ['discard_held_orders'],
      ),
    ];
    if (archived) {
      const activeAddons = countRows(
        db,
        'SELECT COUNT(*) AS n FROM addons WHERE addon_group_id = ? AND is_active = 1',
        id,
      );
      blockers.push(
        blocker(
          'min_selection',
          validateSelectionBounds(
            group.min_selection ?? 0,
            group.max_selection ?? 1,
            activeAddons,
            group.is_required,
          )
            ? 1
            : 0,
          ['restore'],
        ),
      );
    }
    return {
      name: group.name,
      state: archived ? 'archived' : 'active',
      history: dependencies(usage),
      linked: dependencies({
        addons: groupAddonIds(db, id).length,
        category_links: countRows(
          db,
          'SELECT COUNT(*) AS n FROM category_addon_groups WHERE addon_group_id = ?',
          id,
        ),
        product_links: countRows(
          db,
          'SELECT COUNT(*) AS n FROM addon_group_product WHERE addon_group_id = ?',
          id,
        ),
      }),
      blockers,
      actions: lifecycle(archived, usage.order_lines + usage.inventory_movements > 0),
    };
  },
  resolve: {
    discard_held_orders: ({ db }, id) =>
      discardHeldCarts(db, heldTablesContaining(db, 'addon', groupAddonIds(db, id))),
  },
  apply: ({ db }, id, action) => {
    const addons = groupAddonIds(db, id).length;
    if (action === 'delete') {
      db.prepare('DELETE FROM category_addon_groups WHERE addon_group_id = ?').run(id);
      db.prepare('DELETE FROM addon_group_product WHERE addon_group_id = ?').run(id);
      db.prepare('DELETE FROM addons WHERE addon_group_id = ?').run(id);
      db.prepare('DELETE FROM addon_groups WHERE id = ?').run(id);
    } else {
      db.prepare('UPDATE addon_groups SET is_active = ?, updated_at = ? WHERE id = ?').run(
        action === 'restore' ? 1 : 0,
        now(),
        id,
      );
    }
    return { snapshot: { addon_count: addons } };
  },
  listArchived: (db) =>
    db
      .prepare(
        `SELECT id, name, NULL AS detail FROM addon_groups WHERE is_active = 0
         ORDER BY updated_at DESC, name`,
      )
      .all() as { id: string; name: string; detail: string | null }[],
});

type AddonRow = {
  id: string;
  addon_group_id: string;
  name: string;
  price: number;
  is_active: number;
};

function addonRow(db: Database.Database, id: string): AddonRow | undefined {
  return db.prepare('SELECT * FROM addons WHERE id = ?').get(id) as AddonRow | undefined;
}

registerRemovalAdapter('addon', {
  assess: ({ db }, id) => {
    const addon = addonRow(db, id);
    if (!addon) return null;
    const usage = addonUsage(db, 'id', id);
    const archived = addon.is_active === 0;
    const groupActive =
      countRows(
        db,
        'SELECT COUNT(*) AS n FROM addon_groups WHERE id = ? AND is_active = 1',
        addon.addon_group_id,
      ) > 0;
    const blockers = [
      blocker(
        'held_orders',
        heldTablesContaining(db, 'addon', [id]).length,
        ['delete'],
        ['discard_held_orders'],
      ),
      blocker(
        'min_selection',
        !archived && groupActive && wouldBreakMinSelection(db, addon.addon_group_id, id) ? 1 : 0,
        ['archive', 'delete'],
      ),
    ];
    if (archived) blockers.push(blocker('group_archived', groupActive ? 0 : 1, ['restore']));
    return {
      name: addon.name,
      state: archived ? 'archived' : 'active',
      history: dependencies(usage),
      linked: [],
      blockers,
      actions: lifecycle(archived, usage.order_lines + usage.inventory_movements > 0),
    };
  },
  resolve: {
    discard_held_orders: ({ db }, id) =>
      discardHeldCarts(db, heldTablesContaining(db, 'addon', [id])),
  },
  apply: ({ db }, id, action) => {
    const addon = addonRow(db, id)!;
    if (action === 'delete') {
      db.prepare('DELETE FROM addons WHERE id = ?').run(id);
    } else {
      db.prepare('UPDATE addons SET is_active = ?, updated_at = ? WHERE id = ?').run(
        action === 'restore' ? 1 : 0,
        now(),
        id,
      );
    }
    return { snapshot: { addon_group_id: addon.addon_group_id, price: addon.price } };
  },
  listArchived: (db) =>
    db
      .prepare(
        `SELECT a.id, a.name, g.name AS detail FROM addons a
         JOIN addon_groups g ON g.id = a.addon_group_id
         WHERE a.is_active = 0 ORDER BY a.updated_at DESC, a.name`,
      )
      .all() as { id: string; name: string; detail: string | null }[],
});

// ── Supplies and recipes ────────────────────────────────────────────────────

registerRemovalAdapter('supply', {
  assess: ({ db }, id) => {
    const supply = db.prepare('SELECT * FROM supplies WHERE id = ?').get(id) as
      | { name: string; deleted_at: string | null }
      | undefined;
    if (!supply) return null;
    const movements = countRows(
      db,
      'SELECT COUNT(*) AS n FROM supply_movements WHERE supply_id = ?',
      id,
    );
    const archived = Boolean(supply.deleted_at);
    return {
      name: supply.name,
      state: archived ? 'archived' : 'active',
      history: dependencies({ supply_movements: movements }),
      linked: [],
      blockers: [
        blocker(
          'recipe_link',
          countRows(db, 'SELECT COUNT(*) AS n FROM recipe_items WHERE supply_id = ?', id),
          ['archive', 'delete'],
          ['unlink'],
        ),
      ],
      actions: lifecycle(archived, movements > 0),
    };
  },
  resolve: {
    unlink: ({ db }, id) => {
      const recipes = db
        .prepare('SELECT DISTINCT recipe_id FROM recipe_items WHERE supply_id = ?')
        .all(id) as { recipe_id: string }[];
      db.prepare('DELETE FROM recipe_items WHERE supply_id = ?').run(id);
      for (const { recipe_id } of recipes) {
        // A recipe left without ingredients would silently deplete nothing.
        db.prepare(
          `DELETE FROM recipes WHERE id = ?
           AND NOT EXISTS (SELECT 1 FROM recipe_items WHERE recipe_id = recipes.id)`,
        ).run(recipe_id);
      }
    },
  },
  apply: ({ db }, id, action) => {
    const supply = db
      .prepare('SELECT base_unit, stock_quantity FROM supplies WHERE id = ?')
      .get(id);
    const timestamp = now();
    if (action === 'delete') {
      db.prepare('DELETE FROM supplies WHERE id = ?').run(id);
    } else {
      db.prepare('UPDATE supplies SET deleted_at = ?, updated_at = ? WHERE id = ?').run(
        action === 'archive' ? timestamp : null,
        timestamp,
        id,
      );
    }
    return { snapshot: supply as Record<string, unknown> };
  },
  listArchived: (db) =>
    db
      .prepare(
        `SELECT id, name, base_unit AS detail FROM supplies WHERE deleted_at IS NOT NULL
         ORDER BY deleted_at DESC, name`,
      )
      .all() as { id: string; name: string; detail: string | null }[],
});

// A recipe is addressed by its product: there is at most one.
registerRemovalAdapter('recipe', {
  assess: ({ db }, productId) => {
    const row = db
      .prepare(
        `SELECT r.id, p.name FROM recipes r JOIN products p ON p.id = r.product_id
         WHERE r.product_id = ?`,
      )
      .get(productId) as { id: string; name: string } | undefined;
    if (!row) return null;
    return {
      name: row.name,
      state: 'active',
      history: [],
      linked: dependencies({
        recipe_lines: countRows(
          db,
          'SELECT COUNT(*) AS n FROM recipe_items WHERE recipe_id = ?',
          row.id,
        ),
      }),
      blockers: [],
      actions: ['delete'],
    };
  },
  apply: ({ db }, productId) => {
    const lines = countRows(
      db,
      `SELECT COUNT(*) AS n FROM recipe_items WHERE recipe_id IN
       (SELECT id FROM recipes WHERE product_id = ?)`,
      productId,
    );
    deleteRecipeRows(db, productId);
    emitDomainEvent('menu.product.updated', { entity_type: 'product', entity_id: productId });
    return { snapshot: { ingredient_count: lines } };
  },
});
