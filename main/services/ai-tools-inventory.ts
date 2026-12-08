import { getDatabase } from '../db';
import { AiError } from './ai-error';
import { hasPermission } from './authorization';
import {
  parseBoundedLimit,
  parseOptionalString,
  roundMoney,
  stockStatus,
  type AiToolExecutionContext,
} from './ai-tools-shared';

function allocateFairLimits(counts: readonly number[], totalLimit: number): number[] {
  const allocations = counts.map(() => 0);
  let remaining = Math.max(0, totalLimit);
  while (remaining > 0) {
    const active: number[] = [];
    for (let i = 0; i < counts.length; i += 1) {
      if (allocations[i] < counts[i]) active.push(i);
    }
    if (active.length === 0) break;
    const share = Math.max(1, Math.floor(remaining / active.length));
    let allocatedAny = false;
    for (const idx of active) {
      if (remaining <= 0) break;
      const take = Math.min(share, counts[idx] - allocations[idx], remaining);
      if (take > 0) {
        allocations[idx] += take;
        remaining -= take;
        allocatedAny = true;
      }
    }
    if (!allocatedAny) break;
  }
  return allocations;
}

export function executeInventoryStatus(ctx: AiToolExecutionContext, args: Record<string, unknown>) {
  const db = getDatabase();
  const canManageSupplies = hasPermission(ctx.userId, 'supplies.manage');
  const search = parseOptionalString(args.search, 'search', 100);
  const limit = parseBoundedLimit(args.limit, 30);

  const rawFilter = args.filter === undefined ? 'all' : args.filter;
  if (rawFilter !== 'all' && rawFilter !== 'low_stock' && rawFilter !== 'out_of_stock') {
    throw new AiError(400, 'filter must be one of: all, low_stock, out_of_stock');
  }

  // Summary counts cover direct, independent stock pools only (never double-counting linked items).
  const productSummary = db
    .prepare(
      `
      SELECT
        COUNT(*) AS tracked_count,
        SUM(CASE WHEN COALESCE(stock_quantity, 0) <= 0 THEN 1 ELSE 0 END) AS out_of_stock_count,
        SUM(CASE WHEN COALESCE(stock_quantity, 0) > 0 AND low_stock_threshold IS NOT NULL AND stock_quantity <= low_stock_threshold THEN 1 ELSE 0 END) AS low_stock_count
      FROM products
      WHERE deleted_at IS NULL AND track_inventory = 1 AND inventory_product_id IS NULL
      `,
    )
    .get() as { tracked_count: number; out_of_stock_count: number; low_stock_count: number };

  const variantSummary = db
    .prepare(
      `
      SELECT
        COUNT(*) AS tracked_count,
        SUM(CASE WHEN COALESCE(pv.stock_quantity, 0) <= 0 THEN 1 ELSE 0 END) AS out_of_stock_count,
        SUM(CASE WHEN COALESCE(pv.stock_quantity, 0) > 0 AND pv.low_stock_threshold IS NOT NULL AND pv.stock_quantity <= pv.low_stock_threshold THEN 1 ELSE 0 END) AS low_stock_count
      FROM product_variants pv
      JOIN products p ON p.id = pv.product_id
      WHERE p.deleted_at IS NULL AND pv.is_active = 1 AND pv.track_inventory = 1 AND pv.inventory_product_id IS NULL
      `,
    )
    .get() as { tracked_count: number; out_of_stock_count: number; low_stock_count: number };

  const supplySummary = canManageSupplies
    ? (db
        .prepare(
          `
          SELECT
            COUNT(*) AS tracked_count,
            SUM(CASE WHEN COALESCE(stock_quantity, 0) <= 0 THEN 1 ELSE 0 END) AS out_of_stock_count,
            SUM(CASE WHEN COALESCE(stock_quantity, 0) > 0 AND low_stock_threshold IS NOT NULL AND stock_quantity <= low_stock_threshold THEN 1 ELSE 0 END) AS low_stock_count
          FROM supplies
          WHERE deleted_at IS NULL AND is_active = 1
          `,
        )
        .get() as { tracked_count: number; out_of_stock_count: number; low_stock_count: number })
    : null;

  const addonSummary = db
    .prepare(
      `
      SELECT
        COUNT(*) AS tracked_count,
        SUM(CASE WHEN COALESCE(a.stock_quantity, 0) <= 0 THEN 1 ELSE 0 END) AS out_of_stock_count,
        SUM(CASE WHEN COALESCE(a.stock_quantity, 0) > 0 AND a.low_stock_threshold IS NOT NULL AND a.stock_quantity <= a.low_stock_threshold THEN 1 ELSE 0 END) AS low_stock_count
      FROM addons a
      JOIN addon_groups ag ON ag.id = a.addon_group_id AND ag.is_active = 1
      WHERE a.is_active = 1 AND a.track_inventory = 1
      `,
    )
    .get() as { tracked_count: number; out_of_stock_count: number; low_stock_count: number };

  const stockFilterSql = (prefix: string): string | null => {
    if (rawFilter === 'out_of_stock') return `COALESCE(${prefix}stock_quantity, 0) <= 0`;
    if (rawFilter === 'low_stock') {
      return `(COALESCE(${prefix}stock_quantity, 0) <= 0 OR (${prefix}low_stock_threshold IS NOT NULL AND ${prefix}stock_quantity <= ${prefix}low_stock_threshold))`;
    }
    return null;
  };

  const searchPattern = search ? `%${search.toLowerCase()}%` : null;

  const productClauses = [
    'p.deleted_at IS NULL',
    'p.track_inventory = 1',
    'p.inventory_product_id IS NULL',
  ];
  const productParams: unknown[] = [];
  const productStockClause = stockFilterSql('p.');
  if (productStockClause) productClauses.push(productStockClause);
  if (searchPattern) {
    productClauses.push('lower(p.name) LIKE ?');
    productParams.push(searchPattern);
  }
  const productMatchCount = Number(
    (
      db
        .prepare(`SELECT COUNT(*) AS n FROM products p WHERE ${productClauses.join(' AND ')}`)
        .get(...productParams) as { n: number }
    ).n || 0,
  );

  const variantClauses = [
    'p.deleted_at IS NULL',
    'pv.is_active = 1',
    'pv.track_inventory = 1',
    'pv.inventory_product_id IS NULL',
  ];
  const variantParams: unknown[] = [];
  const variantStockClause = stockFilterSql('pv.');
  if (variantStockClause) variantClauses.push(variantStockClause);
  if (searchPattern) {
    variantClauses.push('(lower(p.name) LIKE ? OR lower(pv.name) LIKE ?)');
    variantParams.push(searchPattern, searchPattern);
  }
  const variantMatchCount = Number(
    (
      db
        .prepare(
          `SELECT COUNT(*) AS n FROM product_variants pv JOIN products p ON p.id = pv.product_id WHERE ${variantClauses.join(' AND ')}`,
        )
        .get(...variantParams) as { n: number }
    ).n || 0,
  );

  const supplyClauses = ['deleted_at IS NULL', 'is_active = 1'];
  const supplyParams: unknown[] = [];
  const supplyStockClause = stockFilterSql('');
  if (supplyStockClause) supplyClauses.push(supplyStockClause);
  if (searchPattern) {
    supplyClauses.push('lower(name) LIKE ?');
    supplyParams.push(searchPattern);
  }
  const supplyMatchCount = canManageSupplies
    ? Number(
        (
          db
            .prepare(`SELECT COUNT(*) AS n FROM supplies WHERE ${supplyClauses.join(' AND ')}`)
            .get(...supplyParams) as { n: number }
        ).n || 0,
      )
    : 0;

  const addonClauses = ['a.is_active = 1', 'a.track_inventory = 1'];
  const addonParams: unknown[] = [];
  const addonStockClause = stockFilterSql('a.');
  if (addonStockClause) addonClauses.push(addonStockClause);
  if (searchPattern) {
    addonClauses.push('lower(a.name) LIKE ?');
    addonParams.push(searchPattern);
  }
  const addonMatchCount = Number(
    (
      db
        .prepare(
          `SELECT COUNT(*) AS n FROM addons a JOIN addon_groups ag ON ag.id = a.addon_group_id AND ag.is_active = 1 WHERE ${addonClauses.join(' AND ')}`,
        )
        .get(...addonParams) as { n: number }
    ).n || 0,
  );

  // Resolve saleable products and variants linked to another product's stock pool.
  const linkedPoolStockClause = stockFilterSql('tp.');
  const linkedProdClauses = [
    'p.deleted_at IS NULL',
    'p.inventory_product_id IS NOT NULL',
    'tp.deleted_at IS NULL',
    'tp.track_inventory = 1',
  ];
  const linkedProdParams: unknown[] = [];
  if (linkedPoolStockClause) linkedProdClauses.push(linkedPoolStockClause);
  if (searchPattern) {
    linkedProdClauses.push('(lower(p.name) LIKE ? OR lower(tp.name) LIKE ?)');
    linkedProdParams.push(searchPattern, searchPattern);
  }
  const linkedVarClauses = [
    'p.deleted_at IS NULL',
    'pv.is_active = 1',
    'pv.inventory_product_id IS NOT NULL',
    'tp.deleted_at IS NULL',
    'tp.track_inventory = 1',
  ];
  const linkedVarParams: unknown[] = [];
  if (linkedPoolStockClause) linkedVarClauses.push(linkedPoolStockClause);
  if (searchPattern) {
    linkedVarClauses.push(
      '(lower(p.name) LIKE ? OR lower(pv.name) LIKE ? OR lower(tp.name) LIKE ?)',
    );
    linkedVarParams.push(searchPattern, searchPattern, searchPattern);
  }
  const linkedProdCount = Number(
    (
      db
        .prepare(
          `SELECT COUNT(*) AS n FROM products p JOIN products tp ON tp.id = p.inventory_product_id WHERE ${linkedProdClauses.join(' AND ')}`,
        )
        .get(...linkedProdParams) as { n: number }
    ).n || 0,
  );
  const linkedVarCount = Number(
    (
      db
        .prepare(
          `SELECT COUNT(*) AS n FROM product_variants pv JOIN products p ON p.id = pv.product_id JOIN products tp ON tp.id = pv.inventory_product_id WHERE ${linkedVarClauses.join(' AND ')}`,
        )
        .get(...linkedVarParams) as { n: number }
    ).n || 0,
  );
  const linkedMatchCount = linkedProdCount + linkedVarCount;

  const [productLimit, variantLimit, supplyLimit, addonLimit, linkedLimit] = allocateFairLimits(
    [productMatchCount, variantMatchCount, supplyMatchCount, addonMatchCount, linkedMatchCount],
    limit,
  );

  const products =
    productLimit > 0
      ? (
          db
            .prepare(
              `
              SELECT
                p.id,
                p.name,
                COALESCE(c.name, 'Uncategorized') AS category_name,
                COALESCE(p.stock_quantity, 0) AS stock_quantity,
                p.low_stock_threshold,
                p.sale_unit,
                p.is_active
              FROM products p
              LEFT JOIN categories c ON c.id = p.category_id
              WHERE ${productClauses.join(' AND ')}
              ORDER BY p.stock_quantity ASC, p.name ASC
              LIMIT ?
              `,
            )
            .all(...productParams, productLimit) as {
            id: string;
            name: string;
            category_name: string;
            stock_quantity: number;
            low_stock_threshold: number | null;
            sale_unit: string;
            is_active: number;
          }[]
        ).map((row) => ({
          id: row.id,
          name: row.name,
          categoryName: row.category_name,
          stockQuantity: Number(row.stock_quantity || 0),
          lowStockThreshold:
            row.low_stock_threshold === null ? null : Number(row.low_stock_threshold),
          unit: row.sale_unit,
          isAvailable: Boolean(row.is_active),
          status: stockStatus(
            Number(row.stock_quantity || 0),
            row.low_stock_threshold === null ? null : Number(row.low_stock_threshold),
          ),
        }))
      : [];

  const variants =
    variantLimit > 0
      ? (
          db
            .prepare(
              `
              SELECT
                pv.id,
                pv.product_id,
                p.name AS product_name,
                pv.name AS variant_name,
                COALESCE(pv.stock_quantity, 0) AS stock_quantity,
                pv.low_stock_threshold,
                p.sale_unit,
                pv.is_active
              FROM product_variants pv
              JOIN products p ON p.id = pv.product_id
              WHERE ${variantClauses.join(' AND ')}
              ORDER BY pv.stock_quantity ASC, p.name ASC, pv.name ASC
              LIMIT ?
              `,
            )
            .all(...variantParams, variantLimit) as {
            id: string;
            product_id: string;
            product_name: string;
            variant_name: string;
            stock_quantity: number;
            low_stock_threshold: number | null;
            sale_unit: string;
            is_active: number;
          }[]
        ).map((row) => ({
          id: row.id,
          productId: row.product_id,
          productName: row.product_name,
          variantName: row.variant_name,
          stockQuantity: Number(row.stock_quantity || 0),
          lowStockThreshold:
            row.low_stock_threshold === null ? null : Number(row.low_stock_threshold),
          unit: row.sale_unit,
          isAvailable: Boolean(row.is_active),
          status: stockStatus(
            Number(row.stock_quantity || 0),
            row.low_stock_threshold === null ? null : Number(row.low_stock_threshold),
          ),
        }))
      : [];

  const supplies =
    canManageSupplies && supplyLimit > 0
      ? (
          db
            .prepare(
              `
              SELECT id, name, base_unit, stock_quantity, low_stock_threshold
              FROM supplies
              WHERE ${supplyClauses.join(' AND ')}
              ORDER BY stock_quantity ASC, name ASC
              LIMIT ?
              `,
            )
            .all(...supplyParams, supplyLimit) as {
            id: string;
            name: string;
            base_unit: string;
            stock_quantity: number;
            low_stock_threshold: number | null;
          }[]
        ).map((row) => ({
          id: row.id,
          name: row.name,
          unit: row.base_unit,
          stockQuantity: Number(row.stock_quantity || 0),
          lowStockThreshold:
            row.low_stock_threshold === null ? null : Number(row.low_stock_threshold),
          status: stockStatus(
            Number(row.stock_quantity || 0),
            row.low_stock_threshold === null ? null : Number(row.low_stock_threshold),
          ),
        }))
      : [];

  const addons =
    addonLimit > 0
      ? (
          db
            .prepare(
              `
              SELECT a.id, a.name, COALESCE(a.stock_quantity, 0) AS stock_quantity, a.low_stock_threshold
              FROM addons a
              JOIN addon_groups ag ON ag.id = a.addon_group_id AND ag.is_active = 1
              WHERE ${addonClauses.join(' AND ')}
              ORDER BY a.stock_quantity ASC, a.name ASC
              LIMIT ?
              `,
            )
            .all(...addonParams, addonLimit) as {
            id: string;
            name: string;
            stock_quantity: number;
            low_stock_threshold: number | null;
          }[]
        ).map((row) => ({
          id: row.id,
          name: row.name,
          stockQuantity: Number(row.stock_quantity || 0),
          lowStockThreshold:
            row.low_stock_threshold === null ? null : Number(row.low_stock_threshold),
          status: stockStatus(
            Number(row.stock_quantity || 0),
            row.low_stock_threshold === null ? null : Number(row.low_stock_threshold),
          ),
        }))
      : [];

  const linkedItems: {
    kind: 'product' | 'variant';
    id: string;
    name: string;
    poolProductId: string;
    poolProductName: string;
    deductionQuantity: number;
    poolStockQuantity: number;
    effectiveAvailableUnits: number;
    status: 'out_of_stock' | 'low_stock' | 'ok';
  }[] = [];

  if (linkedLimit > 0) {
    const [linkedProdLimit, linkedVarLimit] = allocateFairLimits(
      [linkedProdCount, linkedVarCount],
      linkedLimit,
    );
    if (linkedProdLimit > 0) {
      const rows = db
        .prepare(
          `
          SELECT
            p.id,
            p.name,
            p.inventory_product_id AS pool_id,
            tp.name AS pool_name,
            COALESCE(p.inventory_deduction_quantity, 1) AS deduction_qty,
            COALESCE(tp.stock_quantity, 0) AS pool_stock,
            tp.low_stock_threshold AS pool_threshold
          FROM products p
          JOIN products tp ON tp.id = p.inventory_product_id
          WHERE ${linkedProdClauses.join(' AND ')}
          ORDER BY tp.stock_quantity ASC, p.name ASC
          LIMIT ?
          `,
        )
        .all(...linkedProdParams, linkedProdLimit) as {
        id: string;
        name: string;
        pool_id: string;
        pool_name: string;
        deduction_qty: number;
        pool_stock: number;
        pool_threshold: number | null;
      }[];
      for (const row of rows) {
        const deduction = Number(row.deduction_qty) > 0 ? Number(row.deduction_qty) : 1;
        const poolStock = Number(row.pool_stock || 0);
        const poolThreshold = row.pool_threshold === null ? null : Number(row.pool_threshold);
        linkedItems.push({
          kind: 'product',
          id: row.id,
          name: row.name,
          poolProductId: row.pool_id,
          poolProductName: row.pool_name,
          deductionQuantity: deduction,
          poolStockQuantity: poolStock,
          effectiveAvailableUnits: roundMoney(poolStock / deduction, 4),
          status: stockStatus(poolStock, poolThreshold),
        });
      }
    }
    if (linkedVarLimit > 0) {
      const rows = db
        .prepare(
          `
          SELECT
            pv.id,
            p.name || ' - ' || pv.name AS display_name,
            pv.inventory_product_id AS pool_id,
            tp.name AS pool_name,
            COALESCE(pv.inventory_deduction_quantity, 1) AS deduction_qty,
            COALESCE(tp.stock_quantity, 0) AS pool_stock,
            tp.low_stock_threshold AS pool_threshold
          FROM product_variants pv
          JOIN products p ON p.id = pv.product_id
          JOIN products tp ON tp.id = pv.inventory_product_id
          WHERE ${linkedVarClauses.join(' AND ')}
          ORDER BY tp.stock_quantity ASC, p.name ASC, pv.name ASC
          LIMIT ?
          `,
        )
        .all(...linkedVarParams, linkedVarLimit) as {
        id: string;
        display_name: string;
        pool_id: string;
        pool_name: string;
        deduction_qty: number;
        pool_stock: number;
        pool_threshold: number | null;
      }[];
      for (const row of rows) {
        const deduction = Number(row.deduction_qty) > 0 ? Number(row.deduction_qty) : 1;
        const poolStock = Number(row.pool_stock || 0);
        const poolThreshold = row.pool_threshold === null ? null : Number(row.pool_threshold);
        linkedItems.push({
          kind: 'variant',
          id: row.id,
          name: row.display_name,
          poolProductId: row.pool_id,
          poolProductName: row.pool_name,
          deductionQuantity: deduction,
          poolStockQuantity: poolStock,
          effectiveAvailableUnits: roundMoney(poolStock / deduction, 4),
          status: stockStatus(poolStock, poolThreshold),
        });
      }
    }
  }

  return {
    data: {
      filter: rawFilter,
      summary: {
        products: {
          tracked: Number(productSummary.tracked_count || 0),
          lowStock: Number(productSummary.low_stock_count || 0),
          outOfStock: Number(productSummary.out_of_stock_count || 0),
        },
        variants: {
          tracked: Number(variantSummary.tracked_count || 0),
          lowStock: Number(variantSummary.low_stock_count || 0),
          outOfStock: Number(variantSummary.out_of_stock_count || 0),
        },
        ...(supplySummary
          ? {
              supplies: {
                tracked: Number(supplySummary.tracked_count || 0),
                lowStock: Number(supplySummary.low_stock_count || 0),
                outOfStock: Number(supplySummary.out_of_stock_count || 0),
              },
            }
          : {}),
        addons: {
          tracked: Number(addonSummary.tracked_count || 0),
          lowStock: Number(addonSummary.low_stock_count || 0),
          outOfStock: Number(addonSummary.out_of_stock_count || 0),
        },
      },
      products,
      ...(productMatchCount > products.length ? { productsTruncated: true } : {}),
      variants,
      ...(variantMatchCount > variants.length ? { variantsTruncated: true } : {}),
      ...(canManageSupplies
        ? {
            supplies,
            ...(supplyMatchCount > supplies.length ? { suppliesTruncated: true } : {}),
          }
        : {}),
      addons,
      ...(addonMatchCount > addons.length ? { addonsTruncated: true } : {}),
      ...(linkedItems.length > 0 || linkedMatchCount > 0
        ? {
            linkedItems,
            ...(linkedMatchCount > linkedItems.length ? { linkedItemsTruncated: true } : {}),
          }
        : {}),
    },
  };
}
