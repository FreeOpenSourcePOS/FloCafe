/**
 * Read models of the integration API. Each lists the columns it exposes: cost,
 * staff and customer fields leave only where a scope says so.
 */
import { getOrderDriveThrough } from '../drive-through';
import { getCurrencyFractionDigits } from '../../countries';
import { getDatabase, getSettingValue, parseDbTimestamp } from '../../db';
import type { IntegrationScope } from '../../../shared/integrations';
import { getTenantCurrency } from '../refund';
import { IntegrationError } from './errors';

type Row = Record<string, any>;
export type Scopes = ReadonlySet<IntegrationScope>;

export const DEFAULT_PAGE_SIZE = 50;
export const MAX_PAGE_SIZE = 100;

export function isoTime(value: unknown): string | null {
  if (typeof value !== 'string' || !value) return null;
  const parsed = parseDbTimestamp(value);
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString();
}

/** An ISO 8601 instant with a zone, in the stored `YYYY-MM-DD HH:MM:SS` UTC form. */
export function storedTime(value: unknown, field: string): string {
  const text = typeof value === 'string' ? value.trim() : '';
  const zoned = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/.test(text);
  const parsed = zoned ? new Date(text) : null;
  if (!parsed || Number.isNaN(parsed.getTime())) {
    throw new IntegrationError(
      400,
      'invalid_timestamp',
      `${field} must be an ISO 8601 time with a zone`,
    );
  }
  return parsed.toISOString().slice(0, 19).replace('T', ' ');
}

export function money(): { currency: string; fraction_digits: number } {
  const currency = getTenantCurrency();
  return { currency, fraction_digits: getCurrencyFractionDigits(currency) };
}

export type PageQuery = { limit: number; after: number; updatedSince: string | null };

export function parsePage(query: Record<string, unknown>): PageQuery {
  const rawLimit = query.limit === undefined ? DEFAULT_PAGE_SIZE : Number(query.limit);
  if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > MAX_PAGE_SIZE) {
    throw new IntegrationError(400, 'invalid_limit', `limit must be 1 to ${MAX_PAGE_SIZE}`);
  }
  let after = 0;
  if (query.cursor !== undefined) {
    const decoded = Buffer.from(String(query.cursor), 'base64url').toString('utf8');
    after = Number(decoded);
    if (!/^\d{1,15}$/.test(decoded)) {
      throw new IntegrationError(400, 'invalid_cursor', 'cursor is not valid');
    }
  }
  return {
    limit: rawLimit,
    after,
    updatedSince:
      query.updated_since === undefined ? null : storedTime(query.updated_since, 'updated_since'),
  };
}

/** Pages in insertion order, so a row never moves between pages while reading. */
function page(
  table: string,
  where: string[],
  params: unknown[],
  query: PageQuery,
  updatedSinceChild?: { table: string; foreignKey: string },
): { rows: Row[]; next_cursor: string | null } {
  const conditions = [...where, 'rowid > ?'];
  const values = [...params, query.after];
  if (query.updatedSince) {
    if (updatedSinceChild) {
      conditions.push(
        `(${table}.updated_at >= ? OR EXISTS (SELECT 1 FROM ${updatedSinceChild.table} c WHERE c.${updatedSinceChild.foreignKey} = ${table}.id AND c.updated_at >= ?))`,
      );
      values.push(query.updatedSince, query.updatedSince);
    } else {
      conditions.push('updated_at >= ?');
      values.push(query.updatedSince);
    }
  }
  const rows = getDatabase()
    .prepare(
      `SELECT rowid AS page_row, * FROM ${table} WHERE ${conditions.join(' AND ')}
       ORDER BY rowid LIMIT ?`,
    )
    .all(...values, query.limit + 1) as Row[];
  const more = rows.length > query.limit;
  const kept = more ? rows.slice(0, query.limit) : rows;
  return {
    rows: kept,
    next_cursor: more
      ? Buffer.from(String(kept[kept.length - 1].page_row)).toString('base64url')
      : null,
  };
}

function latestUpdatedAt(parentUpdatedAt: unknown, children: Row[]): string | null {
  let latest = typeof parentUpdatedAt === 'string' && parentUpdatedAt ? parentUpdatedAt : null;
  for (const child of children) {
    if (typeof child.updated_at === 'string' && child.updated_at) {
      if (!latest || child.updated_at > latest) latest = child.updated_at;
    }
  }
  return latest;
}

function textList(value: unknown): string[] {
  try {
    const parsed = JSON.parse(String(value ?? '[]'));
    return Array.isArray(parsed) ? parsed.filter((entry) => typeof entry === 'string') : [];
  } catch {
    return [];
  }
}

export function storeInfo() {
  return {
    name: getSettingValue('business_name') ?? '',
    business_type: getSettingValue('business_type') ?? '',
    country: getSettingValue('country') ?? '',
    timezone: getSettingValue('timezone') ?? '',
    business_day_start_time: getSettingValue('business_day_start_time') ?? '00:00',
    ...money(),
  };
}

function categoryModel(row: Row) {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    parent_id: row.parent_id,
    sort_order: row.sort_order,
    available: row.is_active === 1,
    updated_at: isoTime(row.updated_at),
  };
}

export function listCategories(query: PageQuery) {
  const { rows, next_cursor } = page('categories', ['deleted_at IS NULL'], [], query);
  return { data: rows.map(categoryModel), next_cursor };
}

function stockModel(row: Row) {
  return {
    tracked: row.track_inventory === 1,
    quantity: Number(row.stock_quantity ?? 0),
    low_stock_threshold: Number(row.low_stock_threshold ?? 0),
  };
}

export function productModel(row: Row, scopes: Scopes) {
  const db = getDatabase();
  const stock = scopes.has('inventory:read');
  const variants = db
    .prepare(
      'SELECT * FROM product_variants WHERE product_id = ? AND archived_at IS NULL ORDER BY sort_order, rowid',
    )
    .all(row.id) as Row[];
  const groups = db
    .prepare(
      `SELECT addon_group_id AS id FROM addon_group_product WHERE product_id = ?
       UNION SELECT addon_group_id FROM category_addon_groups WHERE category_id = ?`,
    )
    .all(row.id, row.category_id) as { id: string }[];
  return {
    id: row.id,
    category_id: row.category_id,
    name: row.name,
    description: row.description,
    sku: row.sku,
    barcode: row.barcode,
    price: Number(row.price),
    sale_unit: row.sale_unit,
    available: row.is_active === 1,
    tags: textList(row.tags),
    dietary_tags: textList(row.dietary_tags),
    has_image: Boolean(row.image_url),
    addon_group_ids: groups.map((group) => group.id),
    variants: variants.map((variant) => ({
      id: variant.id,
      name: variant.name,
      sku: variant.sku,
      price: Number(variant.price),
      online_price: variant.online_price === null ? null : Number(variant.online_price),
      available: variant.is_active === 1,
      ...(stock ? { stock: stockModel(variant) } : {}),
    })),
    ...(stock ? { stock: stockModel(row) } : {}),
    updated_at: isoTime(latestUpdatedAt(row.updated_at, variants)),
  };
}

export function listProducts(query: PageQuery, scopes: Scopes) {
  const { rows, next_cursor } = page('products', ['deleted_at IS NULL'], [], query, {
    table: 'product_variants',
    foreignKey: 'product_id',
  });
  return { data: rows.map((row) => productModel(row, scopes)), next_cursor, ...money() };
}

export function productRow(id: string): Row {
  const row = getDatabase()
    .prepare('SELECT * FROM products WHERE id = ? AND deleted_at IS NULL')
    .get(id) as Row | undefined;
  if (!row) throw new IntegrationError(404, 'product_not_found', 'Product not found');
  return row;
}

export function productImage(id: string): { type: string; data: Buffer } {
  const match = /^data:(image\/(?:webp|png|jpeg|jpg));base64,([A-Za-z0-9+/=]+)$/.exec(
    String(productRow(id).image_url ?? ''),
  );
  if (!match) throw new IntegrationError(404, 'image_not_found', 'This product has no image');
  return { type: match[1], data: Buffer.from(match[2], 'base64') };
}

export function listAddonGroups(query: PageQuery) {
  const { rows, next_cursor } = page('addon_groups', [], [], query, {
    table: 'addons',
    foreignKey: 'addon_group_id',
  });
  const addons = getDatabase().prepare(
    'SELECT * FROM addons WHERE addon_group_id = ? ORDER BY sort_order, rowid',
  );
  return {
    data: rows.map((group) => {
      const groupAddons = addons.all(group.id) as Row[];
      return {
        id: group.id,
        name: group.name,
        description: group.description,
        required: group.is_required === 1,
        min_selection: group.min_selection,
        max_selection: group.max_selection,
        allow_multiple_quantities: group.allow_multiple_quantities === 1,
        available: group.is_active === 1,
        addons: groupAddons.map((addon) => ({
          id: addon.id,
          name: addon.name,
          price: Number(addon.price),
          max_quantity: addon.max_quantity == null ? null : Number(addon.max_quantity),
          available: addon.is_active === 1,
        })),
        updated_at: isoTime(latestUpdatedAt(group.updated_at, groupAddons)),
      };
    }),
    next_cursor,
    ...money(),
  };
}

export function listStock(query: PageQuery) {
  const { rows, next_cursor } = page('products', ['deleted_at IS NULL'], [], query, {
    table: 'product_variants',
    foreignKey: 'product_id',
  });
  const variants = getDatabase().prepare(
    'SELECT * FROM product_variants WHERE product_id = ? AND archived_at IS NULL ORDER BY sort_order, rowid',
  );
  return {
    data: rows.map((row) => ({
      product_id: row.id,
      ...stockModel(row),
      variants: (variants.all(row.id) as Row[]).map((variant) => ({
        variant_id: variant.id,
        ...stockModel(variant),
      })),
    })),
    next_cursor,
  };
}

export const tableModel = (table: Row) => ({
  id: table.id,
  number: table.number,
  capacity: table.capacity,
  floor: table.floor,
  section: table.section,
  status: table.status,
  available: table.is_active === 1,
  updated_at: isoTime(table.updated_at),
});

export function listTables(query: PageQuery) {
  const { rows, next_cursor } = page('tables', [], [], query);
  return {
    data: rows.map(tableModel),
    next_cursor,
  };
}

function customerModel(row: Row) {
  return {
    id: row.id,
    name: row.name,
    phone: row.phone,
    email: row.email,
    address: row.address,
  };
}

export function getCustomer(id: string) {
  const row = getDatabase()
    .prepare('SELECT * FROM customers WHERE id = ? AND anonymized_at IS NULL')
    .get(id) as Row | undefined;
  if (!row) throw new IntegrationError(404, 'customer_not_found', 'Customer not found');
  return customerModel(row);
}

function paymentStatus(orderId: number): 'unpaid' | 'partial' | 'paid' | 'refunded' {
  const bills = getDatabase()
    .prepare('SELECT payment_status FROM bills WHERE order_id = ?')
    .all(orderId) as { payment_status: string }[];
  if (bills.length === 0) return 'unpaid';
  const statuses = bills.map((bill) => bill.payment_status);
  if (statuses.every((status) => status === 'paid')) return 'paid';
  if (statuses.every((status) => status === 'refunded')) return 'refunded';
  return statuses.some((status) => status !== 'unpaid') ? 'partial' : 'unpaid';
}

export function orderModel(order: Row, scopes: Scopes) {
  const db = getDatabase();
  const personal = scopes.has('customers:read');
  const items = db
    .prepare('SELECT * FROM order_items WHERE order_id = ? ORDER BY id')
    .all(order.id) as Row[];
  const addons = db.prepare('SELECT * FROM order_item_addons WHERE order_item_id = ? ORDER BY id');
  const customer =
    personal && order.customer_id
      ? (db.prepare('SELECT * FROM customers WHERE id = ?').get(order.customer_id) as
          | Row
          | undefined)
      : undefined;
  return {
    id: order.id,
    order_number: order.order_number,
    external_order_id: order.external_order_id,
    platform: order.online_platform,
    type: order.type,
    ...(personal && order.type === 'drive_through'
      ? { drive_through: getOrderDriveThrough(db, order.id) }
      : {}),
    status: order.status,
    release_status: order.release_status,
    payment_status: paymentStatus(order.id),
    table_id: order.table_id,
    guest_count: order.guest_count,
    subtotal: Number(order.subtotal),
    discount_amount: Number(order.discount_amount ?? 0),
    tax_amount: Number(order.tax_amount),
    delivery_charge: Number(order.delivery_charge ?? 0),
    packaging_charge: Number(order.packaging_charge ?? 0),
    service_charge: Number(order.service_charge ?? 0),
    round_off: Number(order.round_off ?? 0),
    total: Number(order.total),
    items: items.map((item) => ({
      id: item.id,
      product_id: item.product_id,
      variant_id: item.variant_id,
      name: item.product_name,
      quantity: item.quantity,
      unit_price: Number(item.unit_price),
      subtotal: Number(item.subtotal),
      tax_amount: Number(item.tax_amount),
      total: Number(item.total),
      status: item.status,
      addons: (addons.all(item.id) as Row[]).map((addon) => ({
        addon_id: addon.addon_id,
        name: addon.addon_name,
        price: Number(addon.price),
        quantity: addon.quantity,
      })),
      ...(personal ? { special_instructions: item.special_instructions } : {}),
    })),
    ...(personal
      ? {
          customer: customer ? customerModel(customer) : null,
          delivery_address: order.delivery_address,
          delivery_note: order.delivery_note,
          special_instructions: order.special_instructions,
          order_label: order.order_label,
        }
      : {}),
    scheduled_for: isoTime(order.scheduled_for),
    created_at: isoTime(order.created_at),
    updated_at: isoTime(order.updated_at),
    completed_at: isoTime(order.completed_at),
    cancelled_at: isoTime(order.cancelled_at),
  };
}

export function orderRow(id: string): Row {
  const row = /^\d{1,15}$/.test(id)
    ? (getDatabase().prepare('SELECT * FROM orders WHERE id = ?').get(Number(id)) as
        | Row
        | undefined)
    : undefined;
  if (!row) throw new IntegrationError(404, 'order_not_found', 'Order not found');
  return row;
}

export function listOrders(
  query: PageQuery,
  filters: { status?: unknown; external_order_id?: unknown },
  scopes: Scopes,
) {
  const where: string[] = [];
  const params: unknown[] = [];
  for (const column of ['status', 'external_order_id'] as const) {
    const value = filters[column];
    if (value === undefined) continue;
    if (typeof value !== 'string' || value.length === 0 || value.length > 100) {
      throw new IntegrationError(400, 'invalid_filter', `${column} is not valid`);
    }
    where.push(`${column} = ?`);
    params.push(value);
  }
  const { rows, next_cursor } = page('orders', where, params, query);
  return { data: rows.map((row) => orderModel(row, scopes)), next_cursor, ...money() };
}

/** Strips scope-gated fields from a cached or returned write reply. */
export function filterReplyForScopes(body: unknown, scopes: Scopes): unknown {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return body;
  const record = body as Record<string, unknown>;
  let next: Record<string, unknown> | null = null;
  const ensureCopy = () => (next ??= { ...record });

  if (!scopes.has('customers:read') && Array.isArray(record.codes)) {
    ensureCopy().codes = record.codes.map(
      ({ phone: _phone, customer_name: _name, ...code }) => code,
    );
  }

  if (
    !scopes.has('customers:read') &&
    record.order &&
    typeof record.order === 'object' &&
    !Array.isArray(record.order)
  ) {
    const order = { ...(record.order as Record<string, unknown>) };
    delete order.customer;
    delete order.delivery_address;
    delete order.delivery_note;
    delete order.special_instructions;
    delete order.order_label;
    if (Array.isArray(order.items)) {
      order.items = order.items.map((item) => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
        const copy = { ...(item as Record<string, unknown>) };
        delete copy.special_instructions;
        return copy;
      });
    }
    ensureCopy().order = order;
  }

  if (
    !scopes.has('customers:read') &&
    record.channel_order &&
    typeof record.channel_order === 'object' &&
    !Array.isArray(record.channel_order)
  ) {
    const channelOrder = { ...(record.channel_order as Record<string, unknown>) };
    delete channelOrder.customer_name;
    delete channelOrder.customer_phone;
    delete channelOrder.note;
    if (Array.isArray(channelOrder.items)) {
      channelOrder.items = channelOrder.items.map((item) => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
        const copy = { ...(item as Record<string, unknown>) };
        delete copy.special_instructions;
        return copy;
      });
    }
    ensureCopy().channel_order = channelOrder;
  }

  if (
    !scopes.has('inventory:read') &&
    record.product &&
    typeof record.product === 'object' &&
    !Array.isArray(record.product)
  ) {
    const product = { ...(record.product as Record<string, unknown>) };
    delete product.stock;
    if (Array.isArray(product.variants)) {
      product.variants = product.variants.map((variant) => {
        if (!variant || typeof variant !== 'object' || Array.isArray(variant)) return variant;
        const copy = { ...(variant as Record<string, unknown>) };
        delete copy.stock;
        return copy;
      });
    }
    ensureCopy().product = product;
  }

  return next ?? body;
}
