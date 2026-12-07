import {
  assertOnlineAllowed,
  getOfflineModeAbortSignal,
  isOfflineMode,
  OfflineModeError,
} from '../services/offline-mode';
import { Router, Request, Response } from 'express';
import { getDatabase, now, generateShortId, getSettingValue, withTxn } from '../db';
import { isBlockedSsrfTarget } from '../middleware/security';
import { hasPermission, requirePermission } from '../services/authorization';
import { getHttpRequestSignal } from '../shutdown';
import { getActiveCountryPack, hasConfiguredTaxCategories } from '../services/tax';
import { adjustProductStock } from '../services/inventory';
import { cloudSync } from '../services/cloud-sync';
import { serializeOperationFailure } from '../lib/operation-failure';
import * as crypto from 'crypto';
import * as dns from 'dns';
import * as https from 'https';
import * as net from 'net';
import { asyncHandler } from '../middleware/async-handler';
import { ACTIVE_CATEGORIES_CTE_CLAUSES } from './categories';
import { recordAudit } from '../services/audit-log';
import type { DomainEventType } from '../../shared/domain-events';

const MAX_FETCH_BYTES = 10 * 1024 * 1024;
export const MAX_IMAGE_DATA_URI_LENGTH = 50_000;
export const MAX_IMAGE_BYTES = 37_500;

function captureProductValidation(
  capturePoint: 'fc.backend.product.create.validation' | 'fc.backend.product.update.validation',
  validationCode:
    | 'required_fields'
    | 'numeric_fields'
    | 'weighted_fields'
    | 'cashback_invalid'
    | 'tax_behavior_invalid'
    | 'tax_category_invalid'
    | 'image_url_invalid'
    | 'inventory_link_invalid'
    | 'category_invalid'
    | 'dietary_tags_invalid'
    | 'variants_invalid'
    | 'barcode_conflict'
    | 'addon_groups_invalid',
): void {
  const failure = serializeOperationFailure({
    capture_point: capturePoint,
    outcome: 'not_applied',
    facts: { validation_code: validationCode },
  });
  try {
    if (failure) cloudSync.captureOperationFailure(failure);
  } catch {
    // Diagnostics cannot change product validation responses.
  }
}

function captureProductStockValidation(
  validationCode: 'action_required' | 'action_invalid' | 'quantity_invalid',
): void {
  const failure = serializeOperationFailure({
    capture_point: 'fc.backend.product.stock.validation',
    outcome: 'not_applied',
    facts: { validation_code: validationCode },
  });
  try {
    if (failure) cloudSync.captureOperationFailure(failure);
  } catch {
    // Diagnostics cannot change stock validation responses.
  }
}

/** Resolves hostname and rejects loopback/private/metadata/reserved IPs (SSRF guard). */
async function resolvePublicHostname(hostname: string, signal: AbortSignal): Promise<string> {
  const directAddress = hostname.replace(/^\[|\]$/g, '');
  if (net.isIP(directAddress)) {
    if (isBlockedSsrfTarget(directAddress)) throw new Error('URL resolves to a disallowed address');
    return directAddress;
  }
  let addresses: dns.LookupAddress[];
  const resolver = new dns.promises.Resolver();
  const createAbortError = () => {
    const error = new Error('Hostname resolution aborted');
    error.name = 'AbortError';
    return error;
  };
  if (signal.aborted) {
    throw createAbortError();
  }
  let onAbort: (() => void) | undefined;
  const aborted = new Promise<never>((_resolve, reject) => {
    onAbort = () => {
      resolver.cancel();
      reject(createAbortError());
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
  const lookup = (async () => {
    const results = await Promise.allSettled([
      resolver.resolve4(hostname),
      resolver.resolve6(hostname),
    ]);
    if (signal.aborted) {
      throw createAbortError();
    }
    const resolvedAddresses: dns.LookupAddress[] = [];
    let firstError: { code?: string } | undefined;
    for (const [index, result] of results.entries()) {
      if (result.status === 'fulfilled') {
        const family: 4 | 6 = index === 0 ? 4 : 6;
        resolvedAddresses.push(...result.value.map((address) => ({ address, family })));
      } else {
        const error = result.reason as { code?: string } | undefined;
        if (error?.code !== 'ENODATA' && error?.code !== 'ENOTFOUND') {
          firstError ??= error;
        }
      }
    }
    if (resolvedAddresses.length > 0) {
      return resolvedAddresses;
    }
    if (firstError) {
      throw firstError;
    }
    const error = new Error('Hostname not found');
    (error as NodeJS.ErrnoException).code = 'ENOTFOUND';
    throw error;
  })();
  try {
    addresses = await Promise.race([lookup, aborted]);
  } catch (error: any) {
    if (error?.name === 'AbortError' || error?.code === 'ENOTFOUND') {
      throw error;
    }
    throw new Error('Could not resolve hostname');
  } finally {
    if (onAbort) signal.removeEventListener('abort', onAbort);
  }
  if (addresses.length === 0) {
    throw new Error('Could not resolve hostname');
  }
  for (const { address } of addresses) {
    if (isBlockedSsrfTarget(address)) {
      throw new Error('URL resolves to a disallowed address');
    }
  }
  return addresses[0].address;
}

export function fetchPinnedHttps(
  rawUrl: string,
  resolvedAddress: string,
  signal?: AbortSignal,
): Promise<{ status: number; headers: Headers; body: Buffer }> {
  try {
    assertOnlineAllowed('Image import');
  } catch (error) {
    return Promise.reject(error);
  }
  const parsedUrl = new URL(rawUrl);
  const offlineSignal = getOfflineModeAbortSignal();
  const effectiveSignal = signal ? AbortSignal.any([signal, offlineSignal]) : offlineSignal;
  if (effectiveSignal.aborted) {
    if (isOfflineMode() || offlineSignal.aborted) {
      return Promise.reject(new OfflineModeError('Image import'));
    }
    const abortError = new Error('The operation was aborted');
    abortError.name = 'AbortError';
    return Promise.reject(abortError);
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error?: Error, result?: { status: number; headers: Headers; body: Buffer }) => {
      if (settled) return;
      settled = true;
      effectiveSignal.removeEventListener('abort', onAbort);
      if (error) {
        if (isOfflineMode() || offlineSignal.aborted) {
          reject(new OfflineModeError('Image import'));
        } else {
          reject(error);
        }
      } else if (isOfflineMode() || offlineSignal.aborted) {
        reject(new OfflineModeError('Image import'));
      } else {
        resolve(result!);
      }
    };

    const onAbort = () => {
      request.destroy();
      if (isOfflineMode() || offlineSignal.aborted) {
        finish(new OfflineModeError('Image import'));
        return;
      }
      const abortError = new Error('The operation was aborted');
      abortError.name = 'AbortError';
      finish(abortError);
    };

    const request = https.request(
      {
        hostname: parsedUrl.hostname,
        port: parsedUrl.port || 443,
        path: `${parsedUrl.pathname}${parsedUrl.search}`,
        method: 'GET',
        headers: { 'User-Agent': 'FloCafe-ImageProxy/1.0' },
        servername: parsedUrl.hostname,
        signal: effectiveSignal,
        lookup: ((_hostname, options, callback) => {
          const family = net.isIP(resolvedAddress);
          // Restrict lookup strictly to the verified SSRF-safe address.
          if (options.all) {
            callback(null, [{ address: resolvedAddress, family }]);
            return;
          }
          callback(null, resolvedAddress, family);
        }) as net.LookupFunction,
      },
      (response) => {
        const chunks: Buffer[] = [];
        let totalBytes = 0;

        response.on('data', (chunk: Buffer) => {
          if (isOfflineMode() || offlineSignal.aborted) {
            response.destroy();
            request.destroy();
            finish(new OfflineModeError('Image import'));
            return;
          }
          totalBytes += chunk.length;
          if (totalBytes > MAX_FETCH_BYTES) {
            response.destroy();
            request.destroy();
            finish(new Error('Image too large'));
            return;
          }
          chunks.push(chunk);
        });
        response.on('end', () =>
          finish(undefined, {
            status: response.statusCode || 502,
            headers: new Headers(response.headers as Record<string, string>),
            body: Buffer.concat(chunks),
          }),
        );
        response.on('error', (error) => finish(error));
      },
    );

    request.on('error', (error) => finish(error));
    if (effectiveSignal.aborted) {
      onAbort();
      return;
    }
    effectiveSignal.addEventListener('abort', onAbort, { once: true });
    request.end();
  });
}

/** Validates image data URI format (webp/png/jpeg) and length limit. */
export function validateImageUrl(imageUrl: any): { valid: boolean; error?: string } {
  if (imageUrl === null || imageUrl === undefined) {
    return { valid: true }; // null means "clear the image"
  }
  if (typeof imageUrl !== 'string') {
    return { valid: false, error: 'image_url must be a string or null' };
  }
  if (!imageUrl.startsWith('data:image/')) {
    return { valid: false, error: 'image_url must be a Base64 data URI' };
  }
  const formatMatch = imageUrl.match(/^data:image\/(webp|png|jpeg|jpg);base64,/);
  if (!formatMatch) {
    return { valid: false, error: 'Invalid image format. Supported: webp, png, jpeg' };
  }
  if (imageUrl.length > MAX_IMAGE_DATA_URI_LENGTH) {
    return { valid: false, error: 'Image too large (max 50,000 characters)' };
  }
  return { valid: true };
}

/** Batch loads category and addon group relations for a list of products. */
export function loadProductRelationsBatch(
  db: any,
  products: any[],
  options: { includeInactiveVariants?: boolean } = {},
) {
  if (products.length === 0) return new Map();

  const productIds = products.map((p: any) => p.id);
  const categoryIds = [...new Set(products.map((p: any) => p.category_id).filter(Boolean))];

  // 1. Load ONLY referenced categories
  const categoryMap = new Map<string, any>();
  if (categoryIds.length > 0) {
    const catPlaceholders = categoryIds.map(() => '?').join(',');
    const categoryRows = db
      .prepare(`SELECT * FROM categories WHERE id IN (${catPlaceholders})`)
      .all(...categoryIds) as any[];
    for (const c of categoryRows) {
      categoryMap.set(c.id, c);
    }
  }

  // 2. Load all addon_group ↔ product mappings for these products
  const placeholders = productIds.map(() => '?').join(',');
  const agpRows = db
    .prepare(
      `SELECT product_id, addon_group_id FROM addon_group_product WHERE product_id IN (${placeholders})`,
    )
    .all(...productIds) as any[];

  // 3. Load all addon_group ↔ category mappings for these products' categories
  const categoryAddonGroupRows =
    categoryIds.length > 0
      ? (db
          .prepare(
            `SELECT category_id, addon_group_id FROM category_addon_groups WHERE category_id IN (${categoryIds.map(() => '?').join(',')})`,
          )
          .all(...categoryIds) as { category_id: string; addon_group_id: string }[])
      : [];

  const addonGroupIdsByCategory = new Map<string, string[]>();
  for (const row of categoryAddonGroupRows) {
    const ids = addonGroupIdsByCategory.get(row.category_id) || [];
    ids.push(row.addon_group_id);
    addonGroupIdsByCategory.set(row.category_id, ids);
  }

  // 4. Group addon_group_ids by product_id
  const addonGroupIdsByProduct = new Map<string, string[]>();
  for (const row of agpRows) {
    const ids = addonGroupIdsByProduct.get(row.product_id) || [];
    ids.push(row.addon_group_id);
    addonGroupIdsByProduct.set(row.product_id, ids);
  }

  // 5. Load all referenced addon groups in one query
  const allAddonGroupIds = [
    ...new Set([
      ...agpRows.map((row: any) => row.addon_group_id),
      ...categoryAddonGroupRows.map((row) => row.addon_group_id),
    ]),
  ];
  const addonGroupMap = new Map<string, any>();
  if (allAddonGroupIds.length > 0) {
    const agPlaceholders = allAddonGroupIds.map(() => '?').join(',');
    const addonGroups = db
      .prepare(
        `SELECT * FROM addon_groups WHERE is_active = 1 AND id IN (${agPlaceholders}) ORDER BY sort_order, name`,
      )
      .all(...allAddonGroupIds) as any[];
    for (const ag of addonGroups) {
      addonGroupMap.set(ag.id, ag);
    }
  }

  // 6. Load all addons for these groups in one query
  const addonMap = new Map<string, any[]>();
  if (allAddonGroupIds.length > 0) {
    const agPlaceholders = allAddonGroupIds.map(() => '?').join(',');
    const addons = db
      .prepare(`SELECT * FROM addons WHERE is_active = 1 AND addon_group_id IN (${agPlaceholders})`)
      .all(...allAddonGroupIds) as any[];
    for (const addon of addons) {
      const list = addonMap.get(addon.addon_group_id) || [];
      list.push(addon);
      addonMap.set(addon.addon_group_id, list);
    }
  }

  // 7. Load variants for these products in one query
  const variantRows = db
    .prepare(
      `SELECT * FROM product_variants WHERE product_id IN (${placeholders}) AND archived_at IS NULL${options.includeInactiveVariants ? '' : ' AND is_active = 1'}
     ORDER BY product_id, sort_order, name`,
    )
    .all(...productIds);
  const variantsByProduct = new Map<string, Record<string, unknown>[]>();
  for (const variant of variantRows) {
    const list = variantsByProduct.get(variant.product_id) || [];
    list.push(variant);
    variantsByProduct.set(variant.product_id, list);
  }

  // 8. Assemble results
  const result = new Map<
    string,
    {
      category: any;
      addon_groups: any[];
      addon_group_ids: string[];
      variants: Record<string, unknown>[];
    }
  >();
  for (const p of products) {
    const category = p.category_id ? categoryMap.get(p.category_id) || null : null;

    const addon_group_ids = addonGroupIdsByProduct.get(p.id) || [];
    const effectiveGroupIds = new Set([
      ...(p.category_id ? addonGroupIdsByCategory.get(p.category_id) || [] : []),
      ...addon_group_ids,
    ]);
    const addon_groups = [...addonGroupMap.values()]
      .filter((group) => effectiveGroupIds.has(group.id))
      .map((group) => ({ ...group, addons: addonMap.get(group.id) || [] }));

    result.set(p.id, {
      category,
      addon_groups,
      addon_group_ids,
      variants: variantsByProduct.get(p.id) || [],
    });
  }

  return result;
}

const VALID_TAX_BEHAVIORS = ['country_default', 'inclusive', 'exclusive', 'exempt'];
const VALID_SALE_UNITS = ['each', 'kg', 'g', 'lb', 'ml', 'cl', 'l', 'fl oz', 'oz'] as const;

const router = Router();

function hasOwn(body: Record<string, unknown>, field: string): boolean {
  return Object.prototype.hasOwnProperty.call(body, field);
}

/**
 * The back office needs deactivated variants to reactivate them; sellable
 * reads stay active-only. Mirrors the add-on groups `include_inactive` gate.
 */
function wantsInactiveVariants(req: Request): boolean {
  return (
    req.query.include_inactive_variants === 'true' &&
    hasPermission(
      (req as Request & { user?: { userId?: string } }).user?.userId || '',
      'catalog.manage',
    )
  );
}

function stockReason(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback;
  const reason = value.trim();
  return reason.length > 0 && reason.length <= 500 ? reason : fallback;
}

function toBoolean(value: unknown): boolean {
  return value === true || value === 1;
}

function serializeCategory(category: any): any {
  if (!category) return category;
  return { ...category, is_active: toBoolean(category.is_active) };
}

function serializeAddon(addon: any): any {
  if (!addon) return addon;
  return {
    ...addon,
    is_active: toBoolean(addon.is_active),
    inherit_parent_tax_category: toBoolean(addon.inherit_parent_tax_category),
    track_inventory: toBoolean(addon.track_inventory),
    stock_quantity: Number(addon.stock_quantity ?? 0),
    low_stock_threshold: Number(addon.low_stock_threshold ?? 0),
  };
}

function serializeAddonGroup(group: any): any {
  if (!group) return group;
  return {
    ...group,
    is_required: toBoolean(group.is_required),
    allow_multiple_quantities: toBoolean(group.allow_multiple_quantities),
    is_active: toBoolean(group.is_active),
    addons: Array.isArray(group.addons) ? group.addons.map(serializeAddon) : group.addons,
  };
}

function serializeVariant(variant: Record<string, unknown>): Record<string, unknown> {
  if (!variant) return variant;
  return {
    ...variant,
    track_inventory: toBoolean(variant.track_inventory),
    is_active: toBoolean(variant.is_active),
  };
}

function serializeProduct(product: any): any {
  if (!product) return product;
  return {
    ...product,
    is_active: toBoolean(product.is_active),
    track_inventory: toBoolean(product.track_inventory),
    allow_fractional_quantity: toBoolean(product.allow_fractional_quantity),
    ...(product.requires_kitchen !== undefined && {
      requires_kitchen: product.requires_kitchen !== 0 && product.requires_kitchen !== false,
    }),
    has_image: toBoolean(product.has_image),
    dietary_tags: parseTags(product.dietary_tags),
    category: serializeCategory(product.category),
    addon_groups: Array.isArray(product.addon_groups)
      ? product.addon_groups.map(serializeAddonGroup)
      : product.addon_groups,
    variants: Array.isArray(product.variants)
      ? product.variants.map(serializeVariant)
      : (product.variants ?? null),
  };
}

const PRODUCT_NUMERIC_FIELDS = [
  ['price', 0, Number.POSITIVE_INFINITY],
  ['cost_price', 0, Number.POSITIVE_INFINITY],
  ['cb_percent', 0, 100],
  ['stock_quantity', 0, Number.POSITIVE_INFINITY],
  ['low_stock_threshold', 0, Number.POSITIVE_INFINITY],
] as const;

function validateProductNumericFields(
  values: Record<string, unknown>,
  requirePrice: boolean,
): string | null {
  if (requirePrice && (typeof values.price !== 'number' || !Number.isFinite(values.price))) {
    return 'price must be a finite non-negative number';
  }
  for (const [field, minimum, maximum] of PRODUCT_NUMERIC_FIELDS) {
    const value = values[field];
    if (value === undefined || value === null) continue;
    if (
      typeof value !== 'number' ||
      !Number.isFinite(value) ||
      value < minimum ||
      value > maximum
    ) {
      return `${field} must be a finite number between ${minimum} and ${maximum === Number.POSITIVE_INFINITY ? 'the maximum supported value' : maximum}`;
    }
  }
  return null;
}

function normalizeSaleUnit(value: unknown): (typeof VALID_SALE_UNITS)[number] {
  return VALID_SALE_UNITS.includes(value as any)
    ? (value as (typeof VALID_SALE_UNITS)[number])
    : 'each';
}

function validateWeightedProductFields(
  values: Record<string, unknown>,
  current?: { sale_unit?: string; allow_fractional_quantity?: boolean | number },
): string | null {
  if (values.sale_unit !== undefined && !VALID_SALE_UNITS.includes(values.sale_unit as any)) {
    return `sale_unit must be one of: ${VALID_SALE_UNITS.join(', ')}`;
  }
  if (
    values.allow_fractional_quantity !== undefined &&
    typeof values.allow_fractional_quantity !== 'boolean'
  ) {
    return 'allow_fractional_quantity must be a boolean';
  }
  if (values.weight_precision !== undefined) {
    if (
      !Number.isSafeInteger(values.weight_precision) ||
      (values.weight_precision as number) < 0 ||
      (values.weight_precision as number) > 4
    ) {
      return 'weight_precision must be an integer between 0 and 4';
    }
  }
  const effectiveSaleUnit =
    values.sale_unit !== undefined ? values.sale_unit : (current?.sale_unit ?? 'each');
  const effectiveAllowFractional =
    values.allow_fractional_quantity !== undefined
      ? values.allow_fractional_quantity
      : Number(current?.allow_fractional_quantity) === 1;
  if (effectiveSaleUnit === 'each' && effectiveAllowFractional === true) {
    return 'allow_fractional_quantity requires a weighted sale_unit';
  }
  return null;
}

function validateInventoryLinkFields(
  db: ReturnType<typeof getDatabase>,
  values: Record<string, unknown>,
  productId?: string,
): string | null {
  const linkProvided = hasOwn(values, 'inventory_product_id');
  const quantityProvided = hasOwn(values, 'inventory_deduction_quantity');
  if (!linkProvided && !quantityProvided) return null;

  const rawLink = values.inventory_product_id;
  const link = rawLink === null || rawLink === undefined || rawLink === '' ? null : rawLink;
  if (link !== null && typeof link !== 'string') {
    return 'inventory_product_id must be a product id string or null';
  }

  let effectiveLink: string | null = link as string | null;
  if (!linkProvided && productId) {
    const current = db
      .prepare('SELECT inventory_product_id FROM products WHERE id = ?')
      .get(productId) as { inventory_product_id?: string | null } | undefined;
    effectiveLink = current?.inventory_product_id ?? null;
  }

  if (quantityProvided) {
    if (values.inventory_deduction_quantity === null && !effectiveLink) {
      return null;
    }
    if (
      typeof values.inventory_deduction_quantity !== 'number' ||
      !Number.isFinite(values.inventory_deduction_quantity) ||
      values.inventory_deduction_quantity <= 0
    ) {
      return 'inventory_deduction_quantity must be a positive finite number';
    }
  } else if (!effectiveLink) {
    return null;
  }

  if (!effectiveLink) return null;
  if (productId && effectiveLink === productId) {
    return 'inventory_product_id cannot reference the product itself';
  }

  const target = db
    .prepare('SELECT id, inventory_product_id FROM products WHERE id = ? AND deleted_at IS NULL')
    .get(effectiveLink) as { id: string; inventory_product_id?: string | null } | undefined;
  if (!target) {
    return 'inventory_product_id must reference an existing product';
  }
  if (target.inventory_product_id) {
    return 'inventory_product_id target cannot itself be linked to another product';
  }
  if (productId && linkProvided) {
    const incomingLink = db
      .prepare(
        'SELECT id FROM products WHERE inventory_product_id = ? AND deleted_at IS NULL LIMIT 1',
      )
      .get(productId) as { id: string } | undefined;
    // A live recipe variant makes this product an inventory target too: linking
    // it onward would chain variant -> product -> product, which the resolver
    // never reconciles.
    const incomingVariantLink = db
      .prepare(
        `SELECT v.id FROM product_variants v
       JOIN products p ON p.id = v.product_id
       WHERE v.inventory_product_id = ? AND v.is_active = 1 AND p.deleted_at IS NULL LIMIT 1`,
      )
      .get(productId) as { id: string } | undefined;
    if (incomingLink || incomingVariantLink) {
      return 'A product that is already an inventory target cannot be linked to another product';
    }
  }
  const otherLink = db
    .prepare(
      'SELECT id FROM products WHERE inventory_product_id = ? AND deleted_at IS NULL AND id != ?',
    )
    .get(effectiveLink, productId || '') as { id: string } | undefined;
  if (otherLink) {
    return 'inventory_product_id target is already linked by another product';
  }
  return null;
}

function validateTaxCategoryId(categoryId: unknown): string | null {
  if (categoryId === null || categoryId === undefined || categoryId === '') return null;
  if (typeof categoryId !== 'string') return 'tax_category_id must be a string or null';

  const country = getSettingValue('country') || '';
  const businessType = getSettingValue('business_type') || 'restaurant';
  const pack = getActiveCountryPack(country);
  if (!hasConfiguredTaxCategories(pack, businessType)) {
    return `No configured tax categories are available for country ${country} and business type ${businessType}`;
  }
  if (!pack.categories.some((category) => category.id === categoryId)) {
    return `Unknown tax_category_id "${categoryId}" for country ${country}`;
  }
  return null;
}

function parseTags(raw: any): string[] {
  if (Array.isArray(raw)) return raw;
  if (typeof raw === 'string' && raw) {
    try {
      return JSON.parse(raw);
    } catch {
      return [];
    }
  }
  return [];
}

function normalizeBarcode(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return trimmed || null;
}

function normalizeNullableString(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== 'string') return String(raw);
  const trimmed = raw.trim();
  return trimmed || null;
}

function normalizeRequiredName(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return trimmed || null;
}

const MAX_DIETARY_TAGS = 32;
// Each variant costs a bound parameter in the per-write statements (the
// soft-deactivation id list and the barcode conflict scan), so an unbounded
// array eventually trips SQLite's variable limit and fails the whole request
// with a 500 instead of the 400 every other rejected payload gets. 64 matches
// the repo's other client-input caps (template labels 64, held order items
// 100, order items 200) and is already far past any real menu of sizes or
// flavours.
const MAX_PRODUCT_VARIANTS = 64;

function normalizeDietaryTags(raw: unknown): { tags?: string[] | null; error?: string } {
  if (raw === undefined) return {};
  if (raw === null) return { tags: null };
  if (!Array.isArray(raw) || raw.length > MAX_DIETARY_TAGS) {
    return {
      error: `dietary_tags must be an array of at most ${MAX_DIETARY_TAGS} strings or null`,
    };
  }
  const tags: string[] = [];
  for (const entry of raw) {
    if (typeof entry !== 'string') return { error: 'dietary_tags must contain only strings' };
    const trimmed = entry.trim();
    if (trimmed.length === 0 || trimmed.length > 32) {
      return { error: 'dietary_tags entries must be non-empty strings of at most 32 characters' };
    }
    if (!tags.includes(trimmed)) tags.push(trimmed);
  }
  return { tags };
}

type NormalizedVariant = {
  id: string | null;
  name: string;
  sku: string | null;
  barcode: string | null;
  price: number;
  online_price: number | null;
  cost_price: number | null;
  track_inventory: number;
  stock_quantity: number | null;
  low_stock_threshold: number | null;
  inventory_product_id: string | null;
  inventory_deduction_quantity: number | null;
  /** Portions of the product's own recipe this variant consumes; never the linked-stock factor. */
  recipe_multiplier: number;
  is_active: number;
  sort_order: number;
};

function normalizeOptionalAmount(
  value: unknown,
  field: string,
): { value?: number | null; error?: string } {
  if (value === undefined) return {};
  if (value === null) return { value: null };
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    return { error: `${field} must be a non-negative finite number or null` };
  }
  return { value };
}

/**
 * Validates the client variant array and normalizes it for writing.
 * `productId` is set on update so an existing variant can only be edited
 * through the product that owns it.
 */
function normalizeVariants(
  db: ReturnType<typeof getDatabase>,
  raw: unknown,
  productId?: string,
): { variants?: NormalizedVariant[]; error?: string } {
  if (!Array.isArray(raw)) {
    return { error: 'variants must be an array' };
  }
  if (raw.length > MAX_PRODUCT_VARIANTS) {
    return { error: `variants must contain at most ${MAX_PRODUCT_VARIANTS} entries` };
  }

  const variants: NormalizedVariant[] = [];
  const seenIds = new Set<string>();
  for (const [index, entry] of raw.entries()) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      return { error: `variants[${index}] must be an object` };
    }
    const candidate = entry as Record<string, unknown>;
    const name = normalizeRequiredName(candidate.name);
    if (!name) return { error: `variants[${index}].name is required` };

    if (
      typeof candidate.price !== 'number' ||
      !Number.isFinite(candidate.price) ||
      candidate.price < 0
    ) {
      return { error: `variants[${index}].price must be a non-negative finite number` };
    }

    let id: string | null = null;
    let storedRecipeMultiplier: number | null = null;
    if (candidate.id !== undefined && candidate.id !== null) {
      if (typeof candidate.id !== 'string' || candidate.id.trim().length === 0) {
        return { error: `variants[${index}].id must be a variant id string` };
      }
      id = candidate.id.trim();
      if (seenIds.has(id)) return { error: `variants[${index}].id is duplicated in the request` };
      seenIds.add(id);
      const owner = db
        .prepare('SELECT product_id, recipe_multiplier FROM product_variants WHERE id = ?')
        .get(id) as { product_id: string; recipe_multiplier: number } | undefined;
      if (!owner || owner.product_id !== productId) {
        return { error: `variants[${index}].id does not belong to this product` };
      }
      storedRecipeMultiplier = Number(owner.recipe_multiplier);
    }

    if (candidate.track_inventory !== undefined && typeof candidate.track_inventory !== 'boolean') {
      return { error: `variants[${index}].track_inventory must be a boolean` };
    }
    if (candidate.is_active !== undefined && typeof candidate.is_active !== 'boolean') {
      return { error: `variants[${index}].is_active must be a boolean` };
    }
    if (candidate.sort_order !== undefined) {
      const sortOrder = candidate.sort_order as number;
      if (!Number.isSafeInteger(sortOrder) || sortOrder < 0) {
        return { error: `variants[${index}].sort_order must be a non-negative integer` };
      }
    }

    const onlinePrice = normalizeOptionalAmount(
      candidate.online_price,
      `variants[${index}].online_price`,
    );
    if (onlinePrice.error) return { error: onlinePrice.error };
    const costPrice = normalizeOptionalAmount(
      candidate.cost_price,
      `variants[${index}].cost_price`,
    );
    if (costPrice.error) return { error: costPrice.error };
    const stockQuantity = normalizeOptionalAmount(
      candidate.stock_quantity,
      `variants[${index}].stock_quantity`,
    );
    if (stockQuantity.error) return { error: stockQuantity.error };
    const lowStockThreshold = normalizeOptionalAmount(
      candidate.low_stock_threshold,
      `variants[${index}].low_stock_threshold`,
    );
    if (lowStockThreshold.error) return { error: lowStockThreshold.error };

    const rawRecipeLink = candidate.inventory_product_id;
    let inventoryProductId: string | null = null;
    if (rawRecipeLink !== undefined && rawRecipeLink !== null && rawRecipeLink !== '') {
      if (typeof rawRecipeLink !== 'string') {
        return {
          error: `variants[${index}].inventory_product_id must be a product id string or null`,
        };
      }
      const recipeTarget = db
        .prepare(
          'SELECT id, inventory_product_id FROM products WHERE id = ? AND deleted_at IS NULL',
        )
        .get(rawRecipeLink) as { id: string; inventory_product_id?: string | null } | undefined;
      if (!recipeTarget) {
        return {
          error: `variants[${index}].inventory_product_id must reference an existing product`,
        };
      }
      if (recipeTarget.inventory_product_id) {
        return {
          error: `variants[${index}].inventory_product_id target cannot itself be linked to another product`,
        };
      }
      if (productId && rawRecipeLink === productId) {
        return {
          error: `variants[${index}].inventory_product_id cannot reference the product itself`,
        };
      }
      inventoryProductId = rawRecipeLink;
    }

    let inventoryDeductionQuantity: number | null = null;
    if (
      candidate.inventory_deduction_quantity !== undefined &&
      candidate.inventory_deduction_quantity !== null
    ) {
      if (
        typeof candidate.inventory_deduction_quantity !== 'number' ||
        !Number.isFinite(candidate.inventory_deduction_quantity) ||
        candidate.inventory_deduction_quantity <= 0
      ) {
        return {
          error: `variants[${index}].inventory_deduction_quantity must be a positive finite number`,
        };
      }
      inventoryDeductionQuantity = candidate.inventory_deduction_quantity;
    }
    if (inventoryProductId && inventoryDeductionQuantity === null) inventoryDeductionQuantity = 1;

    // The portion is optional on the wire so a client that does not know about
    // it keeps working: absent means one portion for a new variant and "keep
    // the stored value" for an existing one. A supplied value must be a
    // positive finite number - no zero portion and no half of a stock factor.
    let recipeMultiplier = 1;
    if (candidate.recipe_multiplier !== undefined) {
      if (
        typeof candidate.recipe_multiplier !== 'number' ||
        !Number.isFinite(candidate.recipe_multiplier) ||
        candidate.recipe_multiplier <= 0
      ) {
        return { error: `variants[${index}].recipe_multiplier must be a positive finite number` };
      }
      recipeMultiplier = candidate.recipe_multiplier;
    } else if (
      storedRecipeMultiplier !== null &&
      Number.isFinite(storedRecipeMultiplier) &&
      storedRecipeMultiplier > 0
    ) {
      recipeMultiplier = storedRecipeMultiplier;
    }

    variants.push({
      id,
      name,
      sku: normalizeNullableString(candidate.sku),
      barcode: normalizeBarcode(candidate.barcode),
      price: candidate.price,
      online_price: onlinePrice.value ?? null,
      cost_price: costPrice.value ?? null,
      track_inventory: candidate.track_inventory === true ? 1 : 0,
      stock_quantity: stockQuantity.value ?? null,
      low_stock_threshold: lowStockThreshold.value ?? null,
      inventory_product_id: inventoryProductId,
      inventory_deduction_quantity: inventoryDeductionQuantity,
      recipe_multiplier: recipeMultiplier,
      is_active: candidate.is_active === false ? 0 : 1,
      sort_order: typeof candidate.sort_order === 'number' ? candidate.sort_order : index,
    });
  }

  return { variants };
}

/**
 * A scanned barcode must resolve to exactly one sellable thing: one product or
 * one active variant.
 *
 * `payloadVariantIds` are the variants this request names: they may keep or
 * claim their own barcode (duplicates inside one payload are caught above).
 * `deactivatedVariantIds` are the ones this write turns off, which releases
 * their barcode for the product to take.
 */
function validateCatalogBarcodes(
  db: ReturnType<typeof getDatabase>,
  input: {
    productId: string | null;
    productBarcode: string | null;
    variantBarcodes: (string | null)[];
    payloadVariantIds: string[];
    deactivatedVariantIds: string[];
  },
): string | null {
  const { productId, productBarcode, payloadVariantIds, deactivatedVariantIds } = input;
  const present = input.variantBarcodes.filter((barcode): barcode is string => !!barcode);
  const duplicateMessage = 'A barcode may be used only once across a product and its variants';
  if (productBarcode && present.includes(productBarcode)) return duplicateMessage;
  if (new Set(present).size !== present.length) return duplicateMessage;

  const findConflict = (
    barcode: string,
    excludedVariantIds: string[],
  ): 'product' | 'variant' | null => {
    if (
      db
        .prepare(
          `SELECT id FROM products WHERE barcode = ? AND deleted_at IS NULL AND (? IS NULL OR id != ?)`,
        )
        .get(barcode, productId, productId)
    )
      return 'product';
    const exclusion =
      excludedVariantIds.length > 0
        ? `AND NOT (v.product_id = ? AND v.id IN (${excludedVariantIds.map(() => '?').join(',')}))`
        : '';
    if (
      db
        .prepare(
          `SELECT v.id FROM product_variants v
       JOIN products p ON p.id = v.product_id
       WHERE v.barcode = ? AND v.is_active = 1 AND p.deleted_at IS NULL ${exclusion}`,
        )
        .get(barcode, ...(excludedVariantIds.length > 0 ? [productId, ...excludedVariantIds] : []))
    )
      return 'variant';
    return null;
  };
  const conflictMessage = (holder: 'product' | 'variant') =>
    holder === 'variant'
      ? 'A product variant already uses this barcode'
      : 'Another product already uses this barcode';

  if (productBarcode) {
    const holder = findConflict(productBarcode, deactivatedVariantIds);
    if (holder) return conflictMessage(holder);
  }
  for (const barcode of present) {
    const holder = findConflict(barcode, payloadVariantIds);
    if (holder) return conflictMessage(holder);
  }
  return null;
}

/**
 * Writes the client's variant list: upserts each entry, then soft-deactivates
 * the active variants the client omitted so historical order lines keep their
 * reference. Callers provide the transaction boundary.
 */
function writeProductVariants(
  db: ReturnType<typeof getDatabase>,
  productId: string,
  variants: NormalizedVariant[],
  actorUserId: string,
  reason: string,
): void {
  const timestamp = now();
  const insertVariant = db.prepare(`
    INSERT INTO product_variants (
      id, product_id, name, sku, barcode, price, online_price, cost_price,
      track_inventory, stock_quantity, low_stock_threshold, inventory_product_id,
      inventory_deduction_quantity, recipe_multiplier, is_active, sort_order, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const updateVariant = db.prepare(`
    UPDATE product_variants SET
      name = ?, sku = ?, barcode = ?, price = ?, online_price = ?, cost_price = ?,
      track_inventory = ?, low_stock_threshold = ?, inventory_product_id = ?,
      inventory_deduction_quantity = ?, recipe_multiplier = ?, is_active = ?, sort_order = ?, updated_at = ?,
      archived_at = CASE WHEN ? THEN NULL ELSE archived_at END
    WHERE id = ? AND product_id = ?
  `);

  const retainedIds: string[] = [];
  for (const variant of variants) {
    const variantId = variant.id ?? generateShortId('product_variants');
    if (variant.id) {
      updateVariant.run(
        variant.name,
        variant.sku,
        variant.barcode,
        variant.price,
        variant.online_price,
        variant.cost_price,
        variant.track_inventory,
        variant.low_stock_threshold,
        variant.inventory_product_id,
        variant.inventory_deduction_quantity,
        variant.recipe_multiplier,
        variant.is_active,
        variant.sort_order,
        timestamp,
        variant.is_active,
        variantId,
        productId,
      );
    } else {
      insertVariant.run(
        variantId,
        productId,
        variant.name,
        variant.sku,
        variant.barcode,
        variant.price,
        variant.online_price,
        variant.cost_price,
        variant.track_inventory,
        variant.low_stock_threshold,
        variant.inventory_product_id,
        variant.inventory_deduction_quantity,
        variant.recipe_multiplier,
        variant.is_active,
        variant.sort_order,
        timestamp,
        timestamp,
      );
    }
    retainedIds.push(variantId);

    if (variant.stock_quantity !== null) {
      const current = db
        .prepare('SELECT stock_quantity FROM product_variants WHERE id = ?')
        .get(variantId) as { stock_quantity?: number } | undefined;
      const quantityDelta = variant.stock_quantity - Number(current?.stock_quantity ?? 0);
      if (quantityDelta !== 0) {
        adjustProductStock(db, {
          productId,
          variantId,
          quantityDelta,
          movementType: 'adjustment',
          referenceType: 'manual_adjustment',
          referenceId: variantId,
          reason,
          actorUserId,
        });
      }
    }
  }

  if (retainedIds.length > 0) {
    const placeholders = retainedIds.map(() => '?').join(',');
    db.prepare(
      `UPDATE product_variants SET is_active = 0, updated_at = ?
       WHERE product_id = ? AND is_active = 1 AND id NOT IN (${placeholders})`,
    ).run(timestamp, productId, ...retainedIds);
  } else {
    db.prepare(
      'UPDATE product_variants SET is_active = 0, updated_at = ? WHERE product_id = ? AND is_active = 1',
    ).run(timestamp, productId);
  }
}

function validateCategoryId(
  db: ReturnType<typeof getDatabase>,
  categoryId: unknown,
  retainedCategoryId?: string | null,
): string | null {
  if (categoryId === null || categoryId === undefined || categoryId === '') return null;
  if (typeof categoryId !== 'string') return 'category_id must be a string or null';
  const normalizedCategoryId = categoryId.trim();
  if (!normalizedCategoryId) return null;
  const selectCategory = db.prepare(
    'SELECT id, is_active, parent_id FROM categories WHERE id = ? AND deleted_at IS NULL',
  );
  const category = selectCategory.get(normalizedCategoryId) as
    | { id: string; is_active: number | boolean; parent_id: string | null }
    | undefined;
  if (!category) return 'Category not found or inactive';
  if (normalizedCategoryId === (retainedCategoryId ?? null)) return null;
  if (!category.is_active) return 'Category not found or inactive';
  const seen = new Set<string>([category.id]);
  let nextParentId = category.parent_id ? category.parent_id.trim() || null : null;
  while (nextParentId && !seen.has(nextParentId)) {
    seen.add(nextParentId);
    const ancestor = selectCategory.get(nextParentId) as
      | { id: string; is_active: number | boolean; parent_id: string | null }
      | undefined;
    if (!ancestor || !ancestor.is_active) return 'Category not found or inactive';
    nextParentId = ancestor.parent_id ? ancestor.parent_id.trim() || null : null;
  }
  return null;
}

function validateAddonGroupIds(
  db: any,
  rawIds: unknown,
  productId?: string,
): { ids?: string[]; error?: string } {
  if (rawIds === undefined) return {};
  if (!Array.isArray(rawIds)) {
    return { error: 'addon_group_ids must be an array' };
  }

  const ids = rawIds.map((id) => (typeof id === 'string' ? id.trim() : id));
  if (ids.some((id) => typeof id !== 'string' || id.length === 0)) {
    return { error: 'addon_group_ids must contain non-empty string IDs' };
  }

  const uniqueIds = [...new Set(ids as string[])];
  if (uniqueIds.length !== ids.length) {
    return { error: 'addon_group_ids must not contain duplicates' };
  }
  if (uniqueIds.length === 0) {
    return { ids: [] };
  }

  const placeholders = uniqueIds.map(() => '?').join(',');
  const activeRows = db
    .prepare(`SELECT id FROM addon_groups WHERE is_active = 1 AND id IN (${placeholders})`)
    .all(...uniqueIds) as Array<{ id: string }>;
  const activeIds = new Set(activeRows.map((row) => row.id));
  const retainedRows = productId
    ? (db
        .prepare(
          `SELECT addon_group_id FROM addon_group_product WHERE product_id = ? AND addon_group_id IN (${placeholders})`,
        )
        .all(productId, ...uniqueIds) as Array<{ addon_group_id: string }>)
    : [];
  const retainedIds = new Set(retainedRows.map((row) => row.addon_group_id));
  const missingIds = uniqueIds.filter((id) => !activeIds.has(id) && !retainedIds.has(id));
  if (missingIds.length > 0) {
    return { error: `Unknown or inactive addon_group_ids: ${missingIds.join(', ')}` };
  }

  return { ids: uniqueIds };
}

// Bulk product list; computes has_image in SQL to avoid loading Base64 blobs into memory.
router.get('/', requirePermission('catalog.view'), (req: Request, res: Response) => {
  try {
    const db = getDatabase();
    const includeInactiveVariants = wantsInactiveVariants(req);
    const activeOnly = req.query.active === 'true' || req.query.active === '1';
    const ctePrefix = activeOnly ? `WITH RECURSIVE ${ACTIVE_CATEGORIES_CTE_CLAUSES} ` : '';
    let query = `${ctePrefix}SELECT p.id, p.category_id, p.name, p.description, p.price, p.cost, p.sku, p.barcode,
      p.sale_unit, p.allow_fractional_quantity, p.weight_precision, p.requires_kitchen,
      p.inventory_product_id, p.inventory_deduction_quantity,
      p.is_active, p.sort_order, p.track_inventory, p.stock_quantity, p.low_stock_threshold,
      p.tax_type, p.tax_rate, p.tax_category_id, p.tax_behavior, p.cb_percent, p.tags, p.dietary_tags, p.deleted_at, p.created_at, p.updated_at,
      CASE WHEN p.image_url IS NULL OR p.image_url = '' THEN 0 ELSE 1 END AS has_image
      FROM products p
      LEFT JOIN categories c ON p.category_id = c.id AND c.deleted_at IS NULL
      WHERE p.deleted_at IS NULL`;
    const params: any[] = [];

    if (req.query.category_id !== undefined) {
      if (typeof req.query.category_id !== 'string') {
        return res.status(400).json({ error: 'category_id must be a single string value' });
      }
      if (req.query.category_id) {
        query += ' AND p.category_id = ?';
        params.push(req.query.category_id);
      }
    }
    if (activeOnly) {
      query +=
        " AND p.is_active = 1 AND (NULLIF(TRIM(p.category_id), '') IS NULL OR c.id IN (SELECT id FROM active_categories))";
    }
    if (req.query.search !== undefined) {
      if (typeof req.query.search !== 'string') {
        return res.status(400).json({ error: 'search must be a single string value' });
      }
      if (req.query.search) {
        query += ' AND (p.name LIKE ? OR p.sku LIKE ?)';
        const searchTerm = `%${req.query.search}%`;
        params.push(searchTerm, searchTerm);
      }
    }
    if (req.query.barcode) {
      // Exact match — this is the scan-to-lookup path, not a fuzzy search.
      const barcode = normalizeBarcode(req.query.barcode);
      if (!barcode) {
        return res.json({ products: [] });
      }
      query += ' AND p.barcode = ?';
      params.push(barcode);
    }
    if (req.query.low_stock === 'true') {
      query += ' AND p.track_inventory = 1 AND p.stock_quantity <= p.low_stock_threshold';
    }

    query += ' ORDER BY p.sort_order, p.name';

    const products = db.prepare(query).all(...params);

    // Batch-load relations
    const relations = loadProductRelationsBatch(db, products as any[], { includeInactiveVariants });

    const productsWithRelations = (products as any[]).map((product: any) => {
      const rel = relations.get(product.id) || {
        category: null,
        addon_groups: [],
        addon_group_ids: [],
        variants: [],
      };
      return serializeProduct({
        ...product,
        tags: parseTags(product.tags),
        category: rel.category,
        addon_groups: rel.addon_groups,
        addon_group_ids: rel.addon_group_ids,
        variants: rel.variants,
      });
    });

    res.json({ products: productsWithRelations });
  } catch (error: any) {
    res.locals.postHogError = error;
    console.error('[API] Internal error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// GET /:id/image — serves decoded image data URI.
router.get(
  '/:id/image',
  asyncHandler(async (req: Request, res: Response) => {
    try {
      const db = getDatabase();
      const row = db
        .prepare('SELECT image_url FROM products WHERE id = ? AND deleted_at IS NULL')
        .get(req.params.id) as any;

      if (!row || !row.image_url) {
        return res.status(404).json({ error: 'No image' });
      }

      const imageUrl = row.image_url as string;

      // Reject non-data URIs to prevent open redirects on public image route.
      if (!imageUrl.startsWith('data:')) {
        return res.status(404).json({ error: 'No image' });
      }

      // Parse data URI and restrict to permitted image mime types.
      const match = imageUrl.match(/^data:(image\/(webp|png|jpeg|jpg));base64,(.+)$/);
      if (!match) {
        return res.status(404).json({ error: 'No image' });
      }

      const contentType = match[1]; // e.g., "image/webp"
      const base64Data = match[3]; // group 2 is the extension, group 3 is the base64 data
      const maxEncodedLength = Math.ceil((MAX_IMAGE_BYTES * 4) / 3) + 4;
      if (
        imageUrl.length > MAX_IMAGE_DATA_URI_LENGTH ||
        base64Data.length > maxEncodedLength ||
        base64Data.replace(/[\r\n=]/g, '').length < 2
      ) {
        return res.status(404).json({ error: 'No image' });
      }

      // ETag based on SHA-256 content hash (same perf as MD5 at this size,
      // avoids future "why MD5?" questions in code review)
      const etag = crypto.createHash('sha256').update(base64Data).digest('hex');

      // If client already has this version, return 304 before decoding Base64
      if (req.headers['if-none-match'] === `"${etag}"`) {
        return res.status(304).end();
      }

      const buffer = Buffer.from(base64Data, 'base64');
      if (buffer.length === 0 || buffer.length > MAX_IMAGE_BYTES) {
        return res.status(404).json({ error: 'No image' });
      }

      res.set({
        'Content-Type': contentType,
        'Content-Length': buffer.length,
        ETag: `"${etag}"`,
        'Cache-Control': 'no-cache', // Always revalidate — instant cross-terminal updates
      });
      res.send(buffer);
    } catch (error: any) {
      res.locals.postHogError = error;
      console.error('[API] Internal error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  }),
);

router.get('/:id', requirePermission('catalog.view'), (req: Request, res: Response) => {
  try {
    const db = getDatabase();
    const product = db
      .prepare('SELECT * FROM products WHERE id = ? AND deleted_at IS NULL')
      .get(req.params.id);
    if (!product) {
      return res.status(404).json({ error: 'Product not found' });
    }

    // Single-product query — still batch-style for consistency
    const relations = loadProductRelationsBatch(db, [product as any], {
      includeInactiveVariants: wantsInactiveVariants(req),
    });
    const rel = relations.get((product as any).id) || {
      category: null,
      addon_groups: [],
      addon_group_ids: [],
      variants: [],
    };

    res.json({
      product: serializeProduct({
        ...(product as any),
        tags: parseTags((product as any).tags),
        category: rel.category,
        addon_groups: rel.addon_groups,
        addon_group_ids: rel.addon_group_ids,
        variants: rel.variants,
      }),
    });
  } catch (error: any) {
    res.locals.postHogError = error;
    console.error('[API] Internal error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// Fetches external https image URL and returns Base64 data URI.
router.post(
  '/fetch-url',
  requirePermission('catalog.manage'),
  asyncHandler(async (req: Request, res: Response) => {
    try {
      const { url } = req.body;

      if (!url || typeof url !== 'string') {
        return res.status(400).json({ error: 'URL is required' });
      }
      if (isOfflineMode()) {
        return res.status(503).json({ error: 'offline_mode' });
      }

      // HTTPS only — prevents MITM and mixed-content issues
      if (!url.startsWith('https://')) {
        return res.status(400).json({ error: 'Only HTTPS URLs are supported' });
      }

      // Follow redirects manually to re-validate host and IP on each hop.
      const MAX_REDIRECTS = 5;
      let currentUrl = url;
      // Named to avoid colliding with Express's Response type imported above.
      let response: { status: number; headers: Headers; body: Buffer } | undefined;
      const controller = new AbortController();
      const requestSignal = getHttpRequestSignal(req);
      const offlineSignal = getOfflineModeAbortSignal();
      const abortForShutdown = () => controller.abort();
      if (requestSignal?.aborted || offlineSignal.aborted) controller.abort();
      else {
        requestSignal?.addEventListener('abort', abortForShutdown, { once: true });
        offlineSignal.addEventListener('abort', abortForShutdown, { once: true });
      }
      const timeout = setTimeout(() => controller.abort(), 15_000); // 15s timeout

      try {
        for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
          if (isOfflineMode() || offlineSignal.aborted) {
            return res.status(503).json({ error: 'offline_mode' });
          }
          let parsedUrl: URL;
          try {
            parsedUrl = new URL(currentUrl);
          } catch {
            return res.status(400).json({ error: 'Invalid URL' });
          }
          if (parsedUrl.protocol !== 'https:') {
            return res.status(400).json({ error: 'Only HTTPS URLs are supported' });
          }
          if (parsedUrl.username || parsedUrl.password) {
            return res.status(400).json({ error: 'URLs with user credentials are not allowed' });
          }
          if (parsedUrl.port && parsedUrl.port !== '443') {
            return res.status(400).json({ error: 'Non-standard ports are not allowed' });
          }

          let resolvedAddress: string;
          try {
            resolvedAddress = await resolvePublicHostname(parsedUrl.hostname, controller.signal);
          } catch (error: any) {
            res.locals.postHogError = error;
            if (error?.code === 'offline_mode' || isOfflineMode() || offlineSignal.aborted) {
              return res.status(503).json({ error: 'offline_mode' });
            }
            if (error?.name === 'AbortError') {
              return res.status(504).json({ error: 'Request timed out' });
            }
            if (error?.code === 'ENOTFOUND') {
              return res.status(502).json({ error: 'Could not resolve hostname' });
            }
            return res.status(400).json({ error: 'URL is not allowed' });
          }

          if (isOfflineMode() || offlineSignal.aborted) {
            return res.status(503).json({ error: 'offline_mode' });
          }

          let hopResponse: { status: number; headers: Headers; body: Buffer };
          try {
            hopResponse = await fetchPinnedHttps(currentUrl, resolvedAddress, controller.signal);
          } catch (fetchError: any) {
            res.locals.postHogError = fetchError;
            if (fetchError?.code === 'offline_mode' || isOfflineMode() || offlineSignal.aborted) {
              return res.status(503).json({ error: 'offline_mode' });
            }
            if (fetchError.name === 'AbortError') {
              return res.status(504).json({ error: 'Request timed out' });
            }
            if (fetchError.message === 'Image too large') {
              return res.status(413).json({ error: 'Image too large (max 10 MB)' });
            }
            return res.status(502).json({ error: 'Could not fetch the image' });
          }

          // "manual" redirect mode surfaces 3xx as an opaqueredirect/redirect
          // response instead of following it — inspect Location ourselves.
          if (hopResponse.status >= 300 && hopResponse.status < 400) {
            const location = hopResponse.headers.get('location');
            if (!location) {
              return res.status(502).json({ error: 'Could not fetch the image' });
            }
            if (hop === MAX_REDIRECTS) {
              return res.status(502).json({ error: 'Too many redirects' });
            }
            currentUrl = new URL(location, currentUrl).toString();
            continue;
          }

          response = hopResponse;
          break;
        }

        if (isOfflineMode() || offlineSignal.aborted) {
          return res.status(503).json({ error: 'offline_mode' });
        }

        if (!response) {
          return res.status(502).json({ error: 'Could not fetch the image' });
        }

        try {
          if (response.status < 200 || response.status >= 300) {
            return res.status(502).json({ error: 'Could not fetch the image' });
          }

          // Content-Type check — must be an image
          const contentType = response.headers.get('content-type') || '';
          if (!contentType.startsWith('image/')) {
            return res.status(400).json({ error: 'URL does not point to an image' });
          }

          // Size limit (header) — fast rejection of obviously huge files
          const contentLength = parseInt(response.headers.get('content-length') || '0', 10);
          if (contentLength > MAX_FETCH_BYTES) {
            return res.status(413).json({ error: 'Image too large (max 10 MB)' });
          }

          // Convert to Base64 data URI
          const base64 = response.body.toString('base64');
          const detectedType = contentType.split(';')[0].trim(); // e.g., "image/jpeg"
          const dataUri = `data:${detectedType};base64,${base64}`;

          res.json({ data: dataUri });
        } catch (error) {
          res.locals.postHogError = error;
          return res.status(502).json({ error: 'Could not fetch the image' });
        }
      } finally {
        clearTimeout(timeout);
        requestSignal?.removeEventListener('abort', abortForShutdown);
        offlineSignal.removeEventListener('abort', abortForShutdown);
      }
    } catch (error: any) {
      res.locals.postHogError = error;
      console.error('[API] Internal error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  }),
);

function auditVariantSnapshot(db: ReturnType<typeof getDatabase>, productId: string) {
  return db
    .prepare(
      'SELECT id, name, price, is_active FROM product_variants WHERE product_id = ? ORDER BY id',
    )
    .all(productId) as { id: string; name: string; price: number; is_active: number }[];
}

/** One audit entry per product save, named after the most consequential change. */
function recordProductUpdate(
  db: ReturnType<typeof getDatabase>,
  productId: string,
  before: Record<string, unknown>,
  variantsBefore: ReturnType<typeof auditVariantSnapshot> | null,
  addonGroupIds: string[] | undefined,
): void {
  const after = db.prepare('SELECT * FROM products WHERE id = ?').get(productId) as Record<
    string,
    unknown
  >;
  const variantsAfter = variantsBefore ? auditVariantSnapshot(db, productId) : null;
  const variantsChanged = JSON.stringify(variantsBefore) !== JSON.stringify(variantsAfter);
  const variantPriceChanged =
    variantsChanged &&
    (variantsAfter || []).some((variant) =>
      (variantsBefore || []).some(
        (previous) => previous.id === variant.id && previous.price !== variant.price,
      ),
    );
  const priceChanged = Number(before.price) !== Number(after.price) || variantPriceChanged;
  const availabilityChanged = Number(before.is_active) !== Number(after.is_active);
  const events: DomainEventType[] = ['menu.product.updated'];
  if (priceChanged) events.push('menu.product.price_changed');
  if (availabilityChanged) events.push('menu.product.availability_changed');
  recordAudit({
    action: priceChanged
      ? 'product.price_changed'
      : availabilityChanged
        ? 'product.availability_changed'
        : 'product.updated',
    entityId: productId,
    entityName: String(after.name ?? ''),
    before: variantsChanged ? { ...before, variants: variantsBefore } : before,
    after: variantsChanged ? { ...after, variants: variantsAfter } : after,
    details: addonGroupIds !== undefined ? { addon_group_ids: addonGroupIds } : undefined,
    events,
    eventData: { price: after.price, is_active: Boolean(after.is_active) },
  });
}

/** Updates price and/or availability of a single variant without touching sibling variants. */
export function updateSingleProductVariant(
  db: ReturnType<typeof getDatabase>,
  input: { productId: string; variantId: string; price?: number; isActive?: boolean },
): void {
  const { productId, variantId, price, isActive } = input;
  db.transaction(() => {
    const product = db
      .prepare('SELECT * FROM products WHERE id = ? AND deleted_at IS NULL')
      .get(productId) as Record<string, unknown> | undefined;
    if (!product) {
      throw Object.assign(new Error('Product not found'), {
        statusCode: 404,
        code: 'product_not_found',
      });
    }
    const variant = db
      .prepare(
        'SELECT * FROM product_variants WHERE id = ? AND product_id = ? AND archived_at IS NULL',
      )
      .get(variantId, productId) as
      | { id: string; barcode: string | null; is_active: number }
      | undefined;
    if (!variant) {
      throw Object.assign(new Error('Variant not found'), {
        statusCode: 404,
        code: 'variant_not_found',
      });
    }
    if (isActive === true && variant.is_active !== 1 && variant.barcode) {
      const barcodeError = validateCatalogBarcodes(db, {
        productId,
        productBarcode: normalizeBarcode(product.barcode),
        variantBarcodes: [variant.barcode],
        payloadVariantIds: [variantId],
        deactivatedVariantIds: [],
      });
      if (barcodeError) {
        throw Object.assign(new Error(barcodeError), { statusCode: 400, code: 'barcode_conflict' });
      }
    }
    const variantsBefore = auditVariantSnapshot(db, productId);
    const nextActive = isActive === undefined ? null : isActive ? 1 : 0;
    const timestamp = now();
    db.prepare(
      `UPDATE product_variants
       SET price = COALESCE(?, price),
           is_active = COALESCE(?, is_active),
           updated_at = ?
       WHERE id = ? AND product_id = ? AND archived_at IS NULL`,
    ).run(price ?? null, nextActive, timestamp, variantId, productId);
    db.prepare('UPDATE products SET updated_at = ? WHERE id = ?').run(timestamp, productId);
    recordProductUpdate(db, productId, product, variantsBefore, undefined);
  })();
}

router.post('/', requirePermission('catalog.manage'), (req: Request, res: Response) => {
  try {
    const {
      category_id,
      name,
      sku,
      barcode,
      description,
      price,
      cost_price,
      sale_unit,
      allow_fractional_quantity,
      requires_kitchen,
      weight_precision,
      inventory_product_id,
      inventory_deduction_quantity,
      tax_category_id,
      tax_behavior,
      track_inventory,
      stock_quantity,
      low_stock_threshold,
      is_active,
      image_url,
      sort_order,
      cb_percent,
      tags,
      dietary_tags,
      variants,
      addon_group_ids,
      reason,
    } = req.body;
    if (requires_kitchen !== undefined && typeof requires_kitchen !== 'boolean') {
      return res.status(400).json({ error: 'requires_kitchen must be a boolean' });
    }
    const normalizedBarcode = normalizeBarcode(barcode);
    const productName = normalizeRequiredName(name);

    if (!productName || price === undefined) {
      captureProductValidation('fc.backend.product.create.validation', 'required_fields');
      return res.status(400).json({ error: 'Name and price are required' });
    }
    const numericError = validateProductNumericFields(req.body, true);
    if (numericError) {
      captureProductValidation('fc.backend.product.create.validation', 'numeric_fields');
      return res.status(400).json({ error: numericError });
    }
    const weightedFieldError = validateWeightedProductFields(req.body);
    if (weightedFieldError) {
      captureProductValidation('fc.backend.product.create.validation', 'weighted_fields');
      return res.status(400).json({ error: weightedFieldError });
    }

    if (cb_percent !== undefined && cb_percent !== null) {
      if (
        typeof cb_percent !== 'number' ||
        !Number.isFinite(cb_percent) ||
        cb_percent < 0 ||
        cb_percent > 100
      ) {
        captureProductValidation('fc.backend.product.create.validation', 'cashback_invalid');
        return res.status(400).json({ error: 'cb_percent must be a number between 0 and 100' });
      }
    }

    if (
      tax_behavior !== undefined &&
      tax_behavior !== null &&
      !VALID_TAX_BEHAVIORS.includes(tax_behavior)
    ) {
      captureProductValidation('fc.backend.product.create.validation', 'tax_behavior_invalid');
      return res
        .status(400)
        .json({ error: `tax_behavior must be one of: ${VALID_TAX_BEHAVIORS.join(', ')}` });
    }
    const taxCategoryError = validateTaxCategoryId(tax_category_id);
    if (taxCategoryError) {
      captureProductValidation('fc.backend.product.create.validation', 'tax_category_invalid');
      return res.status(400).json({ error: taxCategoryError });
    }

    // Validate image_url at write time (server-side security boundary)
    const imageValidation = validateImageUrl(image_url);
    if (!imageValidation.valid) {
      captureProductValidation('fc.backend.product.create.validation', 'image_url_invalid');
      return res.status(400).json({ error: imageValidation.error });
    }

    const db = getDatabase();
    const inventoryLinkError = validateInventoryLinkFields(db, req.body);
    if (inventoryLinkError) {
      captureProductValidation('fc.backend.product.create.validation', 'inventory_link_invalid');
      return res.status(400).json({ error: inventoryLinkError });
    }
    const categoryError = validateCategoryId(db, category_id);
    if (categoryError) {
      captureProductValidation('fc.backend.product.create.validation', 'category_invalid');
      return res.status(400).json({ error: categoryError });
    }

    // validateCatalogBarcodes also rejects a barcode another product already
    // uses: a scan must resolve to exactly one sellable thing.
    const dietaryTagValidation = normalizeDietaryTags(dietary_tags);
    if (dietaryTagValidation.error) {
      captureProductValidation('fc.backend.product.create.validation', 'dietary_tags_invalid');
      return res.status(400).json({ error: dietaryTagValidation.error });
    }
    const normalizedVariants = variants === undefined ? undefined : normalizeVariants(db, variants);
    if (normalizedVariants?.error) {
      captureProductValidation('fc.backend.product.create.validation', 'variants_invalid');
      return res.status(400).json({ error: normalizedVariants.error });
    }
    const barcodeError = validateCatalogBarcodes(db, {
      productId: null,
      productBarcode: normalizedBarcode,
      // Only rows that stay sellable claim a barcode; an inactive variant
      // releases the one it holds.
      variantBarcodes: (normalizedVariants?.variants || [])
        .filter((variant) => variant.is_active === 1)
        .map((variant) => variant.barcode),
      payloadVariantIds: [],
      deactivatedVariantIds: [],
    });
    if (barcodeError) {
      captureProductValidation('fc.backend.product.create.validation', 'barcode_conflict');
      return res.status(400).json({ error: barcodeError });
    }

    const id = generateShortId('products');
    const initialStock = stock_quantity ?? 0;
    const actorUserId = String(
      (req as Request & { user?: { userId?: string } }).user?.userId || '',
    );
    const addonGroupValidation = validateAddonGroupIds(db, addon_group_ids);
    if (addonGroupValidation.error) {
      captureProductValidation('fc.backend.product.create.validation', 'addon_groups_invalid');
      return res.status(400).json({ error: addonGroupValidation.error });
    }
    const normalizedAddonGroupIds = addonGroupValidation.ids;

    // Wrap product INSERT + addon_group INSERTs in a transaction
    // so a partial failure doesn't leave orphaned records
    const insertProduct = db.transaction(() => {
      db.prepare(`
        INSERT INTO products (id, category_id, name, sku, barcode, description, price, cost,
          sale_unit, allow_fractional_quantity, requires_kitchen, weight_precision,
          inventory_product_id, inventory_deduction_quantity,
          tax_type, tax_rate, tax_category_id, tax_behavior, track_inventory, stock_quantity, low_stock_threshold,
          is_active, image_url, sort_order, cb_percent, tags, dietary_tags, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        id,
        normalizeNullableString(category_id),
        productName,
        normalizeNullableString(sku),
        normalizedBarcode,
        normalizeNullableString(description),
        price,
        cost_price || 0,
        normalizeSaleUnit(sale_unit),
        allow_fractional_quantity ? 1 : 0,
        requires_kitchen === false ? 0 : 1,
        weight_precision ?? 3,
        inventory_product_id || null,
        inventory_product_id
          ? typeof inventory_deduction_quantity === 'number' &&
            Number.isFinite(inventory_deduction_quantity) &&
            inventory_deduction_quantity > 0
            ? inventory_deduction_quantity
            : 1
          : null,
        'none',
        0,
        normalizeNullableString(tax_category_id),
        tax_behavior || 'country_default',
        track_inventory ? 1 : 0,
        0,
        low_stock_threshold || 0,
        is_active !== false ? 1 : 0,
        normalizeNullableString(image_url),
        sort_order || 0,
        cb_percent !== undefined ? cb_percent : null,
        JSON.stringify(tags || []),
        dietaryTagValidation.tags === undefined ? null : JSON.stringify(dietaryTagValidation.tags),
        now(),
        now(),
      );

      if (normalizedAddonGroupIds && normalizedAddonGroupIds.length > 0) {
        const insertAgp = db.prepare(
          'INSERT INTO addon_group_product (addon_group_id, product_id) VALUES (?, ?)',
        );
        for (const agId of normalizedAddonGroupIds) {
          insertAgp.run(agId, id);
        }
      }

      if (initialStock !== 0) {
        adjustProductStock(db, {
          productId: id,
          quantityDelta: initialStock,
          movementType: 'adjustment',
          referenceType: 'opening_balance',
          referenceId: id,
          reason: stockReason(reason, 'opening'),
          actorUserId,
        });
      }

      if (normalizedVariants) {
        writeProductVariants(
          db,
          id,
          normalizedVariants.variants || [],
          actorUserId,
          stockReason(reason, 'Variant opening balance'),
        );
      }
      recordAudit({
        action: 'product.created',
        entityId: id,
        entityName: productName,
        details: { price, category_id: normalizeNullableString(category_id) },
        eventData: { price },
      });
    });
    insertProduct();

    const product = db.prepare('SELECT * FROM products WHERE id = ?').get(id);
    const created = loadProductRelationsBatch(db, [product]).get(id);
    res.status(201).json({
      product: serializeProduct({
        ...(product as Record<string, unknown>),
        variants: created?.variants || [],
      }),
    });
  } catch (error: any) {
    res.locals.postHogError = error;
    console.error('[API] Internal error:', error);
    const statusCode = Number.isInteger(error?.statusCode) ? error.statusCode : 500;
    res
      .status(statusCode)
      .json({ error: statusCode >= 500 ? 'Internal server error' : error.message });
  }
});

router.put('/:id', requirePermission('catalog.manage'), (req: Request, res: Response) => {
  try {
    const db = getDatabase();
    const product = db
      .prepare('SELECT * FROM products WHERE id = ? AND deleted_at IS NULL')
      .get(req.params.id) as
      | {
          category_id?: string | null;
          sale_unit?: string;
          allow_fractional_quantity?: number;
          stock_quantity?: number;
        }
      | undefined;
    if (!product) {
      return res.status(404).json({ error: 'Product not found' });
    }

    const {
      category_id,
      name,
      sku,
      barcode,
      description,
      price,
      cost_price,
      sale_unit,
      allow_fractional_quantity,
      requires_kitchen,
      weight_precision,
      inventory_product_id,
      inventory_deduction_quantity,
      tax_category_id,
      tax_behavior,
      track_inventory,
      stock_quantity,
      low_stock_threshold,
      is_active,
      image_url,
      sort_order,
      cb_percent,
      tags,
      dietary_tags,
      variants,
      addon_group_ids,
    } = req.body;
    if (requires_kitchen !== undefined && typeof requires_kitchen !== 'boolean') {
      return res.status(400).json({ error: 'requires_kitchen must be a boolean' });
    }
    const normalizedBarcode = normalizeBarcode(barcode);
    const hasName = hasOwn(req.body, 'name');
    const productName = hasName ? normalizeRequiredName(name) : null;
    if (hasName && !productName) {
      captureProductValidation('fc.backend.product.update.validation', 'required_fields');
      return res.status(400).json({ error: 'Name is required' });
    }

    const numericError = validateProductNumericFields(req.body, false);
    if (numericError) {
      captureProductValidation('fc.backend.product.update.validation', 'numeric_fields');
      return res.status(400).json({ error: numericError });
    }
    const weightedFieldError = validateWeightedProductFields(req.body, product);
    if (weightedFieldError) {
      captureProductValidation('fc.backend.product.update.validation', 'weighted_fields');
      return res.status(400).json({ error: weightedFieldError });
    }
    const inventoryLinkError = validateInventoryLinkFields(db, req.body, String(req.params.id));
    if (inventoryLinkError) {
      captureProductValidation('fc.backend.product.update.validation', 'inventory_link_invalid');
      return res.status(400).json({ error: inventoryLinkError });
    }

    if (
      tax_behavior !== undefined &&
      tax_behavior !== null &&
      !VALID_TAX_BEHAVIORS.includes(tax_behavior)
    ) {
      captureProductValidation('fc.backend.product.update.validation', 'tax_behavior_invalid');
      return res
        .status(400)
        .json({ error: `tax_behavior must be one of: ${VALID_TAX_BEHAVIORS.join(', ')}` });
    }

    if (cb_percent !== undefined && cb_percent !== null) {
      if (
        typeof cb_percent !== 'number' ||
        !Number.isFinite(cb_percent) ||
        cb_percent < 0 ||
        cb_percent > 100
      ) {
        captureProductValidation('fc.backend.product.update.validation', 'cashback_invalid');
        return res.status(400).json({ error: 'cb_percent must be a number between 0 and 100' });
      }
    }
    const taxCategoryError = validateTaxCategoryId(tax_category_id);
    if (taxCategoryError) {
      captureProductValidation('fc.backend.product.update.validation', 'tax_category_invalid');
      return res.status(400).json({ error: taxCategoryError });
    }
    if (hasOwn(req.body, 'category_id')) {
      const categoryError = validateCategoryId(
        db,
        category_id,
        normalizeNullableString(product.category_id),
      );
      if (categoryError) {
        captureProductValidation('fc.backend.product.update.validation', 'category_invalid');
        return res.status(400).json({ error: categoryError });
      }
    }

    // Validate image_url at write time (server-side security boundary)
    if ('image_url' in req.body) {
      const imageValidation = validateImageUrl(image_url);
      if (!imageValidation.valid) {
        captureProductValidation('fc.backend.product.update.validation', 'image_url_invalid');
        return res.status(400).json({ error: imageValidation.error });
      }
    }

    const dietaryTagValidation = normalizeDietaryTags(dietary_tags);
    if (dietaryTagValidation.error) {
      captureProductValidation('fc.backend.product.update.validation', 'dietary_tags_invalid');
      return res.status(400).json({ error: dietaryTagValidation.error });
    }
    const normalizedVariants = hasOwn(req.body, 'variants')
      ? normalizeVariants(db, variants, String(req.params.id))
      : {};
    if (normalizedVariants.error) {
      captureProductValidation('fc.backend.product.update.validation', 'variants_invalid');
      return res.status(400).json({ error: normalizedVariants.error });
    }
    // A barcode held by a variant this write deactivates becomes free. The
    // product's stored barcode still counts when the client omits the key, so a
    // variant cannot claim the barcode of the product it belongs to.
    const payloadVariants = normalizedVariants.variants || [];
    const payloadVariantIds = payloadVariants
      .map((variant) => variant.id)
      .filter((id): id is string => !!id);
    // Every active variant of this product is either rewritten or deactivated by
    // this write, so an omitted variant releases its barcode here as well.
    const ownActiveVariantIds = hasOwn(req.body, 'variants')
      ? (
          db
            .prepare('SELECT id FROM product_variants WHERE product_id = ? AND is_active = 1')
            .all(String(req.params.id)) as { id: string }[]
        ).map((row) => row.id)
      : [];
    const payloadIdSet = new Set(payloadVariantIds);
    const barcodeError = validateCatalogBarcodes(db, {
      productId: String(req.params.id),
      productBarcode: hasOwn(req.body, 'barcode')
        ? normalizedBarcode
        : normalizeBarcode((product as { barcode?: unknown }).barcode),
      // Only rows that stay sellable claim a barcode; an inactive variant
      // releases the one it holds, even when the editor resubmits its row.
      variantBarcodes: payloadVariants
        .filter((variant) => variant.is_active === 1)
        .map((variant) => variant.barcode),
      payloadVariantIds: [...new Set([...payloadVariantIds, ...ownActiveVariantIds])],
      deactivatedVariantIds: [
        ...payloadVariants
          .filter((variant) => variant.is_active === 0 && variant.id)
          .map((variant) => variant.id as string),
        ...ownActiveVariantIds.filter((id) => !payloadIdSet.has(id)),
      ],
    });
    if (barcodeError) {
      captureProductValidation('fc.backend.product.update.validation', 'barcode_conflict');
      return res.status(400).json({ error: barcodeError });
    }

    // Detect whether client explicitly sent image_url (even as null/undefined)
    // so we can distinguish "don't touch image_url" from "clear image_url"
    const hasImageUrl = 'image_url' in req.body;
    const hasTaxCategoryId = 'tax_category_id' in req.body;
    const hasCbPercent = 'cb_percent' in req.body;
    const hasCategoryId = hasOwn(req.body, 'category_id');
    const hasSku = hasOwn(req.body, 'sku');
    const hasBarcode = hasOwn(req.body, 'barcode');
    const hasDescription = hasOwn(req.body, 'description');
    const hasCostPrice = hasOwn(req.body, 'cost_price');
    const hasTags = hasOwn(req.body, 'tags');
    const hasVariants = hasOwn(req.body, 'variants');
    const hasDietaryTags = hasOwn(req.body, 'dietary_tags');
    const hasSaleUnit = hasOwn(req.body, 'sale_unit');
    const hasAllowFractionalQuantity = hasOwn(req.body, 'allow_fractional_quantity');
    const hasRequiresKitchen = hasOwn(req.body, 'requires_kitchen');
    const hasWeightPrecision = hasOwn(req.body, 'weight_precision');
    const hasInventoryProductId = hasOwn(req.body, 'inventory_product_id');
    const hasInventoryDeductionQuantity = hasOwn(req.body, 'inventory_deduction_quantity');
    const hasStockQuantity =
      hasOwn(req.body, 'stock_quantity') && stock_quantity !== null && stock_quantity !== undefined;
    const stockAdjustmentReason = stockReason(req.body.reason, 'Manual product stock update');
    const actorUserId = String(
      (req as Request & { user?: { userId?: string } }).user?.userId || '',
    );
    let normalizedInventoryDeductionQuantity: number | null = null;
    if (hasInventoryDeductionQuantity) {
      if (inventory_deduction_quantity === null) {
        normalizedInventoryDeductionQuantity = null;
      } else if (
        typeof inventory_deduction_quantity === 'number' &&
        Number.isFinite(inventory_deduction_quantity) &&
        inventory_deduction_quantity > 0
      ) {
        normalizedInventoryDeductionQuantity = inventory_deduction_quantity;
      } else {
        normalizedInventoryDeductionQuantity = 1;
      }
    }

    const addonGroupValidation = validateAddonGroupIds(db, addon_group_ids, String(req.params.id));
    if (addonGroupValidation.error) {
      captureProductValidation('fc.backend.product.update.validation', 'addon_groups_invalid');
      return res.status(400).json({ error: addonGroupValidation.error });
    }
    const normalizedAddonGroupIds = addonGroupValidation.ids;

    // Update product fields and add-on links atomically.
    const updateProduct = db.transaction(() => {
      const variantsBefore = hasVariants ? auditVariantSnapshot(db, String(req.params.id)) : null;
      db.prepare(`
        UPDATE products SET
          category_id = CASE WHEN @has_category_id = 1 THEN @category_id ELSE category_id END,
          name = CASE WHEN @has_name = 1 THEN @name ELSE name END,
          sku = CASE WHEN @has_sku = 1 THEN @sku ELSE sku END,
          barcode = CASE WHEN @has_barcode = 1 THEN @barcode ELSE barcode END,
          sale_unit = CASE WHEN @has_sale_unit = 1 THEN @sale_unit ELSE sale_unit END,
          allow_fractional_quantity = CASE WHEN @has_allow_fractional_quantity = 1 THEN @allow_fractional_quantity ELSE allow_fractional_quantity END,
          requires_kitchen = CASE WHEN @has_requires_kitchen = 1 THEN @requires_kitchen ELSE requires_kitchen END,
          weight_precision = CASE WHEN @has_weight_precision = 1 THEN @weight_precision ELSE weight_precision END,
          inventory_product_id = CASE WHEN @has_inventory_product_id = 1 THEN @inventory_product_id ELSE inventory_product_id END,
          inventory_deduction_quantity = CASE WHEN @has_inventory_deduction_quantity = 1 THEN @inventory_deduction_quantity ELSE inventory_deduction_quantity END,
          description = CASE WHEN @has_description = 1 THEN @description ELSE description END,
          price = COALESCE(@price, price),
          cost = CASE WHEN @has_cost = 1 THEN @cost ELSE cost END,
          tax_type = 'none',
          tax_rate = 0,
          tax_category_id = CASE WHEN @has_tax_category_id = 1 THEN @tax_category_id ELSE tax_category_id END,
          tax_behavior = COALESCE(@tax_behavior, tax_behavior),
          track_inventory = COALESCE(@track_inventory, track_inventory),
          low_stock_threshold = COALESCE(@low_stock_threshold, low_stock_threshold),
          is_active = COALESCE(@is_active, is_active),
          image_url = CASE WHEN @has_image_url = 1 THEN @image_url ELSE image_url END,
          ai_generated_image = CASE WHEN @has_image_url = 1 THEN 0 ELSE ai_generated_image END,
          sort_order = COALESCE(@sort_order, sort_order),
          cb_percent = CASE WHEN @has_cb_percent = 1 THEN @cb_percent ELSE cb_percent END,
          tags = CASE WHEN @has_tags = 1 THEN @tags ELSE tags END,
          dietary_tags = CASE WHEN @has_dietary_tags = 1 THEN @dietary_tags ELSE dietary_tags END,
          updated_at = @updated_at
        WHERE id = @id
      `).run({
        has_category_id: hasCategoryId ? 1 : 0,
        category_id: normalizeNullableString(category_id),
        has_name: hasName ? 1 : 0,
        name: productName,
        has_sku: hasSku ? 1 : 0,
        sku: normalizeNullableString(sku),
        has_barcode: hasBarcode ? 1 : 0,
        barcode: normalizedBarcode,
        has_sale_unit: hasSaleUnit ? 1 : 0,
        sale_unit: normalizeSaleUnit(sale_unit),
        has_allow_fractional_quantity: hasAllowFractionalQuantity ? 1 : 0,
        allow_fractional_quantity: allow_fractional_quantity ? 1 : 0,
        has_requires_kitchen: hasRequiresKitchen ? 1 : 0,
        requires_kitchen: requires_kitchen === false ? 0 : 1,
        has_weight_precision: hasWeightPrecision ? 1 : 0,
        weight_precision: weight_precision ?? null,
        has_inventory_product_id: hasInventoryProductId ? 1 : 0,
        inventory_product_id: hasInventoryProductId ? inventory_product_id || null : null,
        has_inventory_deduction_quantity: hasInventoryDeductionQuantity ? 1 : 0,
        inventory_deduction_quantity: normalizedInventoryDeductionQuantity,
        has_description: hasDescription ? 1 : 0,
        description: normalizeNullableString(description),
        price: price ?? null,
        has_cost: hasCostPrice ? 1 : 0,
        cost: cost_price ?? null,
        tax_category_id: normalizeNullableString(tax_category_id),
        tax_behavior: tax_behavior ?? null,
        has_tax_category_id: hasTaxCategoryId ? 1 : 0,
        track_inventory: track_inventory
          ? 1
          : track_inventory === 0 || track_inventory === false
            ? 0
            : null,
        low_stock_threshold: low_stock_threshold ?? null,
        is_active: is_active !== undefined ? (is_active ? 1 : 0) : null,
        has_image_url: hasImageUrl ? 1 : 0,
        image_url: hasImageUrl ? normalizeNullableString(image_url) : null,
        sort_order: sort_order ?? null,
        has_cb_percent: hasCbPercent ? 1 : 0,
        cb_percent: hasCbPercent ? cb_percent : null,
        has_tags: hasTags ? 1 : 0,
        tags: hasTags ? JSON.stringify(tags || []) : null,
        has_dietary_tags: hasDietaryTags ? 1 : 0,
        dietary_tags:
          hasDietaryTags && dietaryTagValidation.tags !== null
            ? JSON.stringify(dietaryTagValidation.tags)
            : null,
        updated_at: now(),
        id: req.params.id,
      });

      if (normalizedAddonGroupIds !== undefined) {
        db.prepare('DELETE FROM addon_group_product WHERE product_id = ?').run(req.params.id);
        if (normalizedAddonGroupIds.length > 0) {
          const insertAgp = db.prepare(
            'INSERT INTO addon_group_product (addon_group_id, product_id) VALUES (?, ?)',
          );
          for (const agId of normalizedAddonGroupIds) {
            insertAgp.run(agId, req.params.id);
          }
        }
      }

      if (hasStockQuantity) {
        const currentProduct = db
          .prepare('SELECT stock_quantity FROM products WHERE id = ? AND deleted_at IS NULL')
          .get(req.params.id) as { stock_quantity?: number } | undefined;
        if (!currentProduct)
          throw Object.assign(new Error('Product not found'), { statusCode: 404 });
        const stockDelta = Number(stock_quantity) - Number(currentProduct.stock_quantity ?? 0);
        if (stockDelta !== 0) {
          adjustProductStock(db, {
            productId: String(req.params.id),
            quantityDelta: stockDelta,
            movementType: 'adjustment',
            referenceType: 'manual_adjustment',
            referenceId: String(req.params.id),
            reason: stockAdjustmentReason,
            actorUserId,
          });
        }
      }
      if (hasVariants) {
        writeProductVariants(
          db,
          String(req.params.id),
          normalizedVariants.variants || [],
          actorUserId,
          stockAdjustmentReason,
        );
      }
      recordProductUpdate(
        db,
        String(req.params.id),
        product as Record<string, unknown>,
        variantsBefore,
        normalizedAddonGroupIds,
      );
    });
    updateProduct();

    const updated = db.prepare('SELECT * FROM products WHERE id = ?').get(req.params.id);
    const relations = loadProductRelationsBatch(db, [updated]).get(String(req.params.id));
    res.json({
      product: serializeProduct({
        ...(updated as Record<string, unknown>),
        variants: relations?.variants || [],
      }),
    });
  } catch (error: any) {
    res.locals.postHogError = error;
    console.error('[API] Internal error:', error);
    const statusCode = Number.isInteger(error?.statusCode) ? error.statusCode : 500;
    res
      .status(statusCode)
      .json({ error: statusCode >= 500 ? 'Internal server error' : error.message });
  }
});

router.delete('/:id', requirePermission('catalog.manage'), (req: Request, res: Response) => {
  try {
    const db = getDatabase();
    const product = db
      .prepare('SELECT * FROM products WHERE id = ? AND deleted_at IS NULL')
      .get(req.params.id);
    if (!product) {
      return res.status(404).json({ error: 'Product not found' });
    }

    const linkedBy = db
      .prepare(
        'SELECT id FROM products WHERE inventory_product_id = ? AND deleted_at IS NULL LIMIT 1',
      )
      .get(req.params.id);
    const linkedByVariant = db
      .prepare(
        `SELECT v.id FROM product_variants v
       JOIN products p ON p.id = v.product_id
       WHERE v.inventory_product_id = ? AND v.is_active = 1 AND p.deleted_at IS NULL LIMIT 1`,
      )
      .get(req.params.id);
    if (linkedBy || linkedByVariant) {
      const failure = serializeOperationFailure({
        capture_point: 'fc.backend.product.delete.inventory_target',
        outcome: 'not_applied',
      });
      try {
        if (failure) cloudSync.captureOperationFailure(failure);
      } catch {
        // Diagnostics cannot change the inventory-link protection.
      }
      return res.status(409).json({
        error:
          'Cannot delete a product that is the inventory target for another product or product variant. Remove the inventory link first.',
      });
    }

    withTxn(() => {
      db.prepare('UPDATE products SET deleted_at = ? WHERE id = ?').run(now(), req.params.id);
      const removed = product as { name?: string; price?: number; sku?: string | null };
      recordAudit({
        action: 'product.archived',
        entityId: String(req.params.id),
        entityName: removed.name,
        details: { price: removed.price, sku: removed.sku },
      });
    });
    res.json({ message: 'Product deleted' });
  } catch (error: any) {
    res.locals.postHogError = error;
    console.error('[API] Internal error:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
});

router.post('/:id/stock', requirePermission('inventory.manage'), (req: Request, res: Response) => {
  try {
    const { action, quantity } = req.body;
    const rawVariantId = req.body.variant_id;
    const variantId =
      typeof rawVariantId === 'string' && rawVariantId.trim() ? rawVariantId.trim() : null;

    if (!action || quantity === undefined) {
      captureProductStockValidation('action_required');
      return res.status(400).json({ error: 'Action and quantity are required' });
    }

    if (!['set', 'increase', 'decrease'].includes(action)) {
      captureProductStockValidation('action_invalid');
      return res.status(400).json({ error: 'Invalid action. Use: set, increase, decrease' });
    }
    if (typeof quantity !== 'number' || !Number.isFinite(quantity) || quantity < 0) {
      captureProductStockValidation('quantity_invalid');
      return res.status(400).json({ error: 'quantity must be a non-negative number' });
    }
    const adjustmentReason = stockReason(req.body.reason, 'Manual stock adjustment');

    const db = getDatabase();
    const product = db
      .prepare('SELECT * FROM products WHERE id = ? AND deleted_at IS NULL')
      .get(req.params.id);
    if (!product) {
      return res.status(404).json({ error: 'Product not found' });
    }

    const actorUserId = String(
      (req as Request & { user?: { userId?: string } }).user?.userId || '',
    );
    const updated = db.transaction(() => {
      if (variantId) {
        const currentVariant = db
          .prepare(
            'SELECT id, name, stock_quantity FROM product_variants WHERE id = ? AND product_id = ? AND archived_at IS NULL',
          )
          .get(variantId, req.params.id) as
          | { id: string; name?: string; stock_quantity?: number }
          | undefined;
        if (!currentVariant) {
          throw Object.assign(new Error('Variant not found'), {
            statusCode: 404,
            code: 'variant_not_found',
          });
        }
        const currentStock = Number(currentVariant.stock_quantity ?? 0);
        const quantityDelta =
          action === 'set' ? quantity - currentStock : action === 'increase' ? quantity : -quantity;
        if (quantityDelta !== 0) {
          const timestamp = now();
          adjustProductStock(db, {
            productId: String(req.params.id),
            variantId,
            quantityDelta,
            movementType: 'adjustment',
            referenceType: 'manual_adjustment',
            referenceId: `${req.params.id}:${variantId}:${timestamp}`,
            reason: adjustmentReason,
            actorUserId,
            createdAt: timestamp,
          });
          db.prepare('UPDATE products SET updated_at = ? WHERE id = ?').run(
            timestamp,
            req.params.id,
          );
        }
        const savedVariant = db
          .prepare('SELECT stock_quantity FROM product_variants WHERE id = ? AND product_id = ?')
          .get(variantId, req.params.id) as { stock_quantity?: number };
        const savedProduct = db
          .prepare('SELECT * FROM products WHERE id = ?')
          .get(req.params.id) as {
          name?: string;
        };
        if (quantityDelta !== 0) {
          recordAudit({
            action: 'product.stock_adjusted',
            entityId: String(req.params.id),
            entityName: savedProduct.name,
            before: { stock_quantity: currentStock },
            after: { stock_quantity: savedVariant.stock_quantity },
            details: { reason: adjustmentReason, variant_id: variantId },
          });
        }
        return savedProduct;
      }

      const current = db
        .prepare('SELECT stock_quantity FROM products WHERE id = ? AND deleted_at IS NULL')
        .get(req.params.id) as { stock_quantity?: number } | undefined;
      if (!current) throw Object.assign(new Error('Product not found'), { statusCode: 404 });
      const currentStock = Number(current.stock_quantity ?? 0);
      const quantityDelta =
        action === 'set' ? quantity - currentStock : action === 'increase' ? quantity : -quantity;
      if (quantityDelta !== 0) {
        adjustProductStock(db, {
          productId: String(req.params.id),
          quantityDelta,
          movementType: 'adjustment',
          referenceType: 'manual_adjustment',
          referenceId: `${req.params.id}:${now()}`,
          reason: adjustmentReason,
          actorUserId,
        });
      }
      const saved = db.prepare('SELECT * FROM products WHERE id = ?').get(req.params.id) as {
        name?: string;
        stock_quantity?: number;
      };
      if (quantityDelta !== 0) {
        recordAudit({
          action: 'product.stock_adjusted',
          entityId: String(req.params.id),
          entityName: saved.name,
          before: { stock_quantity: currentStock },
          after: { stock_quantity: saved.stock_quantity },
          details: { reason: adjustmentReason },
        });
      }
      return saved;
    })();
    res.json({ product: serializeProduct(updated) });
  } catch (error: any) {
    res.locals.postHogError = error;
    console.error('[API] Internal error:', error);
    const statusCode = Number.isInteger(error?.statusCode) ? error.statusCode : 500;
    res.status(statusCode).json({
      error: statusCode >= 500 ? 'Internal server error' : error.message,
      ...(statusCode < 500 && typeof error?.code === 'string' ? { code: error.code } : {}),
    });
  }
});

// Exposes zero-rate products so the merchant can review and opt into global loyalty.
router.get(
  '/loyalty/global-rate-candidates',
  requirePermission('catalog.manage'),
  (_req: Request, res: Response) => {
    try {
      const row = getDatabase()
        .prepare(
          'SELECT COUNT(*) AS count FROM products WHERE cb_percent = 0 AND deleted_at IS NULL',
        )
        .get() as { count: number };
      res.json({ count: row.count });
    } catch (error: any) {
      res.locals.postHogError = error;
      console.error('[API] Internal error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },
);

router.post(
  '/loyalty/apply-global-rate',
  requirePermission('catalog.manage'),
  (_req: Request, res: Response) => {
    try {
      const updated = withTxn(() => {
        const changes = getDatabase()
          .prepare(
            'UPDATE products SET cb_percent = NULL, updated_at = ? WHERE cb_percent = 0 AND deleted_at IS NULL',
          )
          .run(now()).changes;
        if (changes > 0) {
          recordAudit({
            action: 'product.bulk_updated',
            details: { field: 'cb_percent', product_count: changes },
          });
        }
        return changes;
      });
      res.json({ updated });
    } catch (error: any) {
      res.locals.postHogError = error;
      console.error('[API] Internal error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },
);

export const productRoutes = router;
