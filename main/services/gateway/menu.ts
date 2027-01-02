/** What a customer may see of the menu, and the changes between two views of it. */
import { createHash } from 'node:crypto';
import {
  GATEWAY_LIMITS,
  MENU_COLLECTIONS,
  type MenuCollection,
  type ImageReply,
  type ImageRequest,
  type MenuDelta,
  type PublicMenu,
} from '../../../shared/gateway-protocol';
import { getDatabase, getSettingValue } from '../../db';
import { money } from '../integrations/read';
import { ForwardError } from './api-forward';
import { publicCodeHashes, readOrderingSite } from '../table-qr';
import { publicManualMethods } from '../online-payments/manual';
import { readOnlinePaymentSettings } from '../online-payments/settings';
import { compareNatural } from '../../../shared/natural-sort';

type Row = Record<string, any>;

const list = (value: unknown): string[] => {
  try {
    const parsed = JSON.parse(String(value ?? '[]'));
    return Array.isArray(parsed) ? parsed.filter((entry) => typeof entry === 'string') : [];
  } catch {
    return [];
  }
};

/** Nothing is left to sell when stock is tracked and has run out. */
const inStock = (row: Row) => row.track_inventory !== 1 || Number(row.stock_quantity) > 0;

export function buildPublicMenu(): PublicMenu {
  const db = getDatabase();
  const categories = db
    .prepare(
      `SELECT * FROM categories WHERE deleted_at IS NULL AND is_active = 1
       ORDER BY sort_order, name`,
    )
    .all() as Row[];
  const categoryIds = new Set(categories.map((row) => row.id));

  const groupLinks = db.prepare(
    `SELECT addon_group_id AS id FROM addon_group_product WHERE product_id = ?
     UNION SELECT addon_group_id FROM category_addon_groups WHERE category_id = ?`,
  );
  const variants = db.prepare(
    `SELECT * FROM product_variants WHERE product_id = ? AND archived_at IS NULL
     ORDER BY sort_order, rowid`,
  );
  const products = (
    db
      .prepare(
        `SELECT id, category_id, name, description, price, tags, dietary_tags, track_inventory,
                stock_quantity, sort_order,
                CASE WHEN image_url IS NULL OR image_url = '' THEN NULL
                     ELSE length(image_url) || ':' || substr(image_url, length(image_url) / 2, 24) || substr(image_url, -24)
                END AS image_marker
         FROM products WHERE deleted_at IS NULL AND is_active = 1
         ORDER BY sort_order, name`,
      )
      .all() as Row[]
  )
    .filter((row) => !row.category_id || categoryIds.has(row.category_id))
    .map((row) => ({
      id: row.id,
      category_id: row.category_id ?? null,
      name: row.name,
      description: row.description || null,
      price: Number(row.price),
      tags: list(row.tags),
      dietary_tags: list(row.dietary_tags),
      available: inStock(row),
      has_image: row.image_marker !== null,
      image_version: row.image_marker
        ? createHash('sha1').update(String(row.image_marker)).digest('hex').slice(0, 16)
        : null,
      variants: (variants.all(row.id) as Row[])
        .filter((variant) => variant.is_active === 1)
        .map((variant) => ({
          id: variant.id,
          name: variant.name,
          price: Number(variant.price),
          available: inStock(variant),
        })),
      addon_group_ids: (groupLinks.all(row.id, row.category_id) as { id: string }[]).map(
        (group) => group.id,
      ),
      sort_order: Number(row.sort_order ?? 0),
    }));

  const addons = db.prepare(
    'SELECT * FROM addons WHERE addon_group_id = ? AND is_active = 1 ORDER BY sort_order, rowid',
  );
  const addonGroups = (
    db
      .prepare('SELECT * FROM addon_groups WHERE is_active = 1 ORDER BY sort_order, name')
      .all() as Row[]
  ).map((group) => ({
    id: group.id,
    name: group.name,
    required: group.is_required === 1,
    min_selection: Number(group.min_selection ?? 0),
    // Ordering pages and partners read null as no limit, and 0 as none allowed.
    max_selection: Number(group.max_selection) || null,
    allow_multiple_quantities: group.allow_multiple_quantities === 1,
    addons: (addons.all(group.id) as Row[]).map((addon) => ({
      id: addon.id,
      name: addon.name,
      price: Number(addon.price),
      available: inStock(addon),
      max_quantity: addon.max_quantity === null ? null : Number(addon.max_quantity),
    })),
  }));

  const codes = publicCodeHashes();
  const site = readOrderingSite();
  const tables = (
    db.prepare('SELECT id, number FROM tables WHERE is_active = 1 ORDER BY number').all() as Row[]
  )
    .sort((a, b) => compareNatural(a.number, b.number))
    .map((table) => ({
      id: table.id,
      label: String(table.number),
      token_hash: codes.tables.get(table.id) ?? null,
    }));

  const { currency, fraction_digits } = money();
  const payments = readOnlinePaymentSettings();
  return {
    store: {
      name: getSettingValue('business_name') ?? '',
      currency,
      fraction_digits,
      timezone: getSettingValue('timezone') ?? '',
      language: getSettingValue('language') || 'en',
      ordering: {
        mode: site.mode,
        pay_note: site.pay_note,
        call_waiter: site.call_waiter,
        request_bill: site.request_bill,
        ask_name: site.ask_name,
        ask_phone: site.ask_phone,
        counter: site.counter_ordering && codes.counter !== null,
      },
      payments: {
        pay_now: payments.allowPayNow,
        provider_id: payments.allowPayNow ? payments.providerId : null,
        manual_methods: publicManualMethods(),
      },
      counter_token_hash: site.counter_ordering ? codes.counter : null,
    },
    categories: categories.map((row) => ({
      id: row.id,
      name: row.name,
      description: row.description || null,
      parent_id: row.parent_id ?? null,
      sort_order: Number(row.sort_order ?? 0),
    })),
    products,
    addon_groups: addonGroups,
    tables,
  };
}

/** The changes from one view to the next, or null when nothing differs. */
export function diffMenu(
  previous: PublicMenu,
  next: PublicMenu,
  baseVersion: number,
  version: number,
): MenuDelta | null {
  const changes: MenuDelta['changes'] = {};
  for (const name of MENU_COLLECTIONS) {
    const change = diffCollection(
      previous[name] as { id: string }[],
      next[name] as { id: string }[],
    );
    if (change) changes[name as MenuCollection] = change;
  }
  const storeChanged = JSON.stringify(previous.store) !== JSON.stringify(next.store);
  if (Object.keys(changes).length === 0 && !storeChanged) return null;
  return {
    base_version: baseVersion,
    version,
    ...(storeChanged ? { store: next.store } : {}),
    changes,
  };
}

function diffCollection(before: { id: string }[], after: { id: string }[]) {
  const known = new Map(before.map((entry) => [entry.id, JSON.stringify(entry)]));
  const upsert = after.filter((entry) => known.get(entry.id) !== JSON.stringify(entry));
  const present = new Set(after.map((entry) => entry.id));
  const remove = before.filter((entry) => !present.has(entry.id)).map((entry) => entry.id);
  const order = after.map((entry) => entry.id);
  const reordered = before.map((entry) => entry.id).join() !== order.join();
  return upsert.length > 0 || remove.length > 0 || reordered ? { upsert, remove, order } : null;
}

const IMAGE_URI = /^data:(image\/(?:webp|png|jpeg|jpg));base64,([A-Za-z0-9+/=]+)$/;

function imageVersion(marker: string): string {
  return createHash('sha1').update(marker).digest('hex').slice(0, 16);
}

/** A product's photo for the gateway. Only an active product's own image leaves. */
export function readProductImage(request: ImageRequest): ImageReply {
  const productId = typeof request?.product_id === 'string' ? request.product_id : '';
  const row = getDatabase()
    .prepare(
      `SELECT image_url, length(image_url) || ':' || substr(image_url, length(image_url) / 2, 24)
              || substr(image_url, -24) AS marker
       FROM products WHERE id = ? AND deleted_at IS NULL AND is_active = 1`,
    )
    .get(productId) as { image_url: string | null; marker: string | null } | undefined;
  const match = row?.image_url ? IMAGE_URI.exec(row.image_url) : null;
  if (!row || !match || !row.marker) {
    throw new ForwardError('not_found', 'There is no image', 404);
  }
  const data = Buffer.from(match[2], 'base64');
  if (data.length > GATEWAY_LIMITS.imageBytes) {
    throw new ForwardError('image_too_large', 'The image is too large', 413);
  }
  return {
    version: imageVersion(row.marker),
    content_type: match[1] === 'image/jpg' ? 'image/jpeg' : match[1],
    data_base64: match[2],
  };
}
