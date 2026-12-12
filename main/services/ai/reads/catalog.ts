import { AI_TOOL_MAX_ROWS } from '../../../../shared/ai';
import { getDatabase } from '../../../db';
import { AiError } from '../../ai-error';
import { listCatalogCategories, listCatalogProducts } from '../../ai-tools-catalog';
import { currencyMeta, parseOptionalBoolean, roundMoney } from '../../ai-tools-shared';
import { parseBoundedLimit, parseIdArg, parseOptionalString, type ToolArgs } from './common';
import { safeText } from './privacy';

export function catalogSearch(_ctx: unknown, args: ToolArgs) {
  const db = getDatabase();
  const { currency, fractionDigits } = currencyMeta(db);
  const limit = parseBoundedLimit(args.limit, 20);
  const products = listCatalogProducts(
    db,
    {
      search: parseOptionalString(args.query, 'query', 100),
      categoryId: parseIdArg(args.category_id, 'category_id'),
      gap: 'all',
      includeInactive: parseOptionalBoolean(args.include_unavailable, 'include_unavailable', false),
      limit: limit + 1,
    },
    fractionDigits,
  );
  return {
    truncated: products.length > limit,
    data: {
      currency,
      products: products.slice(0, limit).map((product) => ({
        id: product.id,
        name: safeText(product.name),
        categoryName: safeText(product.categoryName),
        price: product.price,
        isAvailable: product.isAvailable,
        saleUnit: product.saleUnit,
        sku: product.sku,
      })),
    },
  };
}

export function catalogProductGet(_ctx: unknown, args: ToolArgs) {
  const db = getDatabase();
  const { currency, fractionDigits } = currencyMeta(db);
  const id = parseIdArg(args.product_id, 'product_id');
  if (!id) throw new AiError(400, 'product_id is required');
  const product = db
    .prepare(
      `SELECT p.id, p.name, p.description, p.price, p.sku, p.sale_unit, p.is_active, p.tax_type,
        p.tax_rate, p.track_inventory, p.stock_quantity, p.low_stock_threshold, p.dietary_tags,
        p.tags, p.updated_at, c.name AS category_name,
        CASE WHEN p.image_url IS NOT NULL AND trim(p.image_url) != '' THEN 1 ELSE 0 END AS has_image
       FROM products p LEFT JOIN categories c ON c.id = p.category_id
       WHERE p.id = ? AND p.deleted_at IS NULL`,
    )
    .get(id) as Record<string, unknown> | undefined;
  if (!product) throw new AiError(404, 'Product not found');
  const variants = db
    .prepare(
      `SELECT id, name, price, sku, is_active FROM product_variants
       WHERE product_id = ? ORDER BY sort_order, name LIMIT ?`,
    )
    .all(id, AI_TOOL_MAX_ROWS + 1) as Record<string, unknown>[];
  const tracked = Boolean(product.track_inventory);
  const list = (raw: unknown): string[] => {
    try {
      const parsed: unknown = JSON.parse(String(raw || '[]'));
      return Array.isArray(parsed)
        ? parsed
            .filter((v): v is string => typeof v === 'string')
            .map((v) => safeText(v, 60))
            .slice(0, 20)
        : [];
    } catch {
      return [];
    }
  };
  return {
    truncated: variants.length > AI_TOOL_MAX_ROWS,
    data: {
      currency,
      product: {
        id: product.id,
        name: safeText(product.name),
        categoryName: product.category_name ? safeText(product.category_name) : null,
        description: product.description ? safeText(product.description, 500) : null,
        price: roundMoney(Number(product.price || 0), fractionDigits),
        saleUnit: product.sale_unit,
        sku: product.sku,
        isAvailable: Boolean(product.is_active),
        hasImage: Boolean(product.has_image),
        taxType: product.tax_type,
        taxRate: Number(product.tax_rate || 0),
        dietaryTags: list(product.dietary_tags),
        tags: list(product.tags),
        stock: tracked
          ? {
              quantity: Number(product.stock_quantity || 0),
              lowStockThreshold: product.low_stock_threshold ?? null,
            }
          : null,
        updatedAt: product.updated_at,
      },
      variants: variants.slice(0, AI_TOOL_MAX_ROWS).map((variant) => ({
        id: variant.id,
        name: safeText(variant.name),
        price: roundMoney(Number(variant.price || 0), fractionDigits),
        sku: variant.sku,
        isAvailable: Boolean(variant.is_active),
      })),
    },
  };
}

export function catalogCategoriesList(_ctx: unknown, _args: ToolArgs) {
  const categories = listCatalogCategories(getDatabase());
  return {
    truncated: categories.length >= AI_TOOL_MAX_ROWS,
    data: {
      categories: categories.map((category) => ({ ...category, name: safeText(category.name) })),
    },
  };
}
