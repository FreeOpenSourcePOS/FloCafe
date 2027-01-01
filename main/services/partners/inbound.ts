import { CHANNEL_LIMITS } from '../../../shared/channel-orders';
import { partnerById } from '../../../shared/partners';
import { partnerOrderMetaFor } from './meta';
import { randomUUID } from 'node:crypto';
import { getDatabase, now, withTxn } from '../../db';
import { parseOrderItems, receiveChannelOrder } from '../channel-orders';
import { recordAudit } from '../audit-log';
import { PartnerError } from './credentials';
import { requireCapability } from './connections';
import type { PartnerInboundItem, PartnerInboundOrder } from './types';

type Db = ReturnType<typeof getDatabase>;
type Row = Record<string, any>;

export type IngestResult =
  | { state: 'received'; channel_order_id: string; duplicate: boolean }
  | { state: 'needs_mapping'; pending_id: string; unmapped: UnmappedRef[] }
  | { state: 'discarded'; pending_id: string };

export interface UnmappedRef {
  kind: 'item' | 'modifier';
  external_id: string;
  name: string;
  /** For a modifier: the partner items carrying it, with the product each is matched to. */
  items?: { external_id: string; product_id: string | null }[];
}

/** Partners FloCafe knows by name; any other provider is a connector with its own key. */
export const isBuiltIn = (provider: string) => partnerById(provider) !== undefined;

/** A link menu sync made under this name; only an unambiguous, sellable one counts. */
function syncedItem(db: Db, system: string, externalId: string): Row | undefined {
  const found = db
    .prepare(
      `SELECT p.id AS product_id, v.id AS variant_id FROM integration_mappings m
         JOIN product_variants v ON v.id = m.entity_id AND v.is_active = 1
         JOIN products p ON p.id = v.product_id AND p.deleted_at IS NULL
        WHERE m.external_system = ? AND m.external_id = ? AND m.entity_type = 'product_variant'
       UNION ALL
       SELECT p.id, NULL FROM integration_mappings m
         JOIN products p ON p.id = m.entity_id AND p.deleted_at IS NULL
        WHERE m.external_system = ? AND m.external_id = ? AND m.entity_type = 'product'
          AND NOT EXISTS (SELECT 1 FROM product_variants v WHERE v.product_id = p.id AND v.is_active = 1)`,
    )
    .all(system, externalId, system, externalId) as Row[];
  return found.length === 1 ? found[0] : undefined;
}

function syncedAddon(db: Db, system: string, externalId: string): Row | undefined {
  return db
    .prepare(
      `SELECT entity_id AS addon_id FROM integration_mappings
        WHERE external_system = ? AND external_id = ? AND entity_type = 'addon'`,
    )
    .get(system, externalId) as Row | undefined;
}

/** A link naming a product with sizes but no size: no order made from it can be accepted. */
export function lacksSize(db: Db, productId: unknown, variantId: unknown): boolean {
  if (!productId || variantId) return false;
  return Boolean(
    db
      .prepare('SELECT 1 FROM product_variants WHERE product_id = ? AND is_active = 1')
      .get(productId),
  );
}

/** A link to a deleted product or a switched-off size: no order made from it can be accepted. */
function linkGone(db: Db, productId: unknown, variantId: unknown): boolean {
  if (!productId) return false;
  return !db
    .prepare(
      `SELECT 1 FROM products p WHERE p.id = ? AND p.deleted_at IS NULL AND (? IS NULL OR EXISTS
         (SELECT 1 FROM product_variants v WHERE v.id = ? AND v.product_id = p.id AND v.is_active = 1))`,
    )
    .get(productId, variantId || null, variantId || null);
}

function lookup(db: Db, provider: string, kind: 'item' | 'modifier', externalId: string) {
  const stored = db
    .prepare(
      'SELECT * FROM partner_menu_mappings WHERE provider = ? AND kind = ? AND external_id = ?',
    )
    .get(provider, kind, externalId) as Row | undefined;
  // Treated as missing, so the order is held and staff are asked again.
  const unusable =
    stored &&
    (lacksSize(db, stored.product_id, stored.variant_id) ||
      linkGone(db, stored.product_id, stored.variant_id));
  const own = unusable ? undefined : stored;
  if (own || isBuiltIn(provider)) return own;
  return kind === 'item'
    ? syncedItem(db, provider, externalId)
    : syncedAddon(db, provider, externalId);
}

/** Whether the order routes would accept this add-on on this product. */
function addonOffered(db: Db, productId: string, addonId: string): boolean {
  return Boolean(
    db
      .prepare(
        `SELECT 1 FROM addons a
           JOIN addon_groups g ON g.id = a.addon_group_id
           JOIN products p ON p.id = ?
         WHERE a.id = ? AND a.is_active = 1 AND g.is_active = 1 AND (
           EXISTS (SELECT 1 FROM addon_group_product l WHERE l.product_id = p.id AND l.addon_group_id = g.id)
           OR EXISTS (SELECT 1 FROM category_addon_groups c WHERE c.category_id = p.category_id AND c.addon_group_id = g.id))`,
      )
      .get(productId, addonId),
  );
}

/** Each question already asked and its answer. Share one only between reads with no write between. */
type Answers = Map<string, unknown>;

function once<T>(answers: Answers, question: unknown[], ask: () => T): T {
  const key = JSON.stringify(question);
  if (!answers.has(key)) answers.set(key, ask());
  return answers.get(key) as T;
}

/** Resolves every line to POS ids; anything without a mapping is reported, never guessed. */
function resolve(
  db: Db,
  provider: string,
  items: PartnerInboundItem[],
  answers: Answers = new Map(),
) {
  const linked = (kind: 'item' | 'modifier', externalId: string) =>
    once(answers, [provider, kind, externalId], () => lookup(db, provider, kind, externalId));
  const offered = (productId: string, addonId: string) =>
    once(answers, [productId, addonId], () => addonOffered(db, productId, addonId));
  const unmapped: UnmappedRef[] = [];
  const lines = items.map((item) => {
    const mapping = linked('item', item.external_id);
    if (!mapping?.product_id) {
      unmapped.push({
        kind: 'item',
        external_id: item.external_id,
        name: item.name,
      });
    }
    const addons = (item.modifiers ?? []).flatMap((modifier) => {
      const m = linked('modifier', modifier.external_id);
      const productId = mapping?.product_id ? String(mapping.product_id) : null;
      // A remembered add-on that this product does not offer holds the order instead of failing it.
      if (!m?.addon_id || (productId && !offered(productId, String(m.addon_id)))) {
        unmapped.push({
          kind: 'modifier',
          external_id: modifier.external_id,
          name: modifier.name,
        });
        return [];
      }
      return [{ id: String(m.addon_id), quantity: modifier.quantity ?? 1 }];
    });
    return {
      product_id: mapping?.product_id ? String(mapping.product_id) : '',
      variant_id: mapping?.variant_id ? String(mapping.variant_id) : null,
      quantity: item.quantity,
      special_instructions: item.special_instructions ?? null,
      ...(addons.length ? { addons } : {}),
    };
  });
  const unique = new Map<string, UnmappedRef>();
  for (const ref of unmapped) {
    const key = `${ref.kind}:${ref.external_id}`;
    if (!unique.has(key)) unique.set(key, ref);
  }
  // The match applies to every item carrying the add-on, including ones that already accept it.
  for (const ref of unique.values()) {
    if (ref.kind !== 'modifier') continue;
    ref.items = items
      .filter((item) => item.modifiers?.some((m) => m.external_id === ref.external_id))
      .map((item) => {
        const productId = linked('item', item.external_id)?.product_id;
        return { external_id: item.external_id, product_id: productId ? String(productId) : null };
      });
  }
  return { lines, unmapped: [...unique.values()] };
}

function handoffNote(provider: string, order: PartnerInboundOrder): string {
  const note = order.note?.trim();
  const terms = [
    order.payment === 'cod' ? 'Cash on delivery' : 'Prepaid on the platform',
    order.pickup_code ? `Pickup code ${order.pickup_code}` : '',
  ];
  // The POS cuts a long note, so a connector's order puts the payment first.
  const parts = isBuiltIn(provider) ? [note, ...terms] : [...terms, note];
  return parts.filter(Boolean).join(' · ').slice(0, 500);
}

function releaseHeld(db: Db, provider: string, externalOrderId: string): void {
  db.prepare(
    `UPDATE partner_pending_orders SET status = 'released', released_at = ?
      WHERE provider = ? AND external_order_id = ? AND status = 'needs_mapping'`,
  ).run(now(), provider, externalOrderId);
}

export function channelOrderId(db: Db, source: string, gatewayOrderId: string) {
  const row = db
    .prepare('SELECT id FROM channel_orders WHERE source = ? AND gateway_order_id = ?')
    .get(source, gatewayOrderId) as { id: string } | undefined;
  return row?.id;
}

/** Takes a partner order into the channel-order inbox, or holds it until its items are mapped. */
export async function ingestPartnerOrder(
  provider: string,
  order: PartnerInboundOrder,
  db: Db = getDatabase(),
): Promise<IngestResult> {
  // Built-in adapters need their connection; a connector name is permitted by its API key.
  if (isBuiltIn(provider)) requireCapability(db, provider, 'inboundOrders');
  const pending = db
    .prepare(
      'SELECT id, status FROM partner_pending_orders WHERE provider = ? AND external_order_id = ?',
    )
    .get(provider, order.external_order_id) as { id: string; status: string } | undefined;
  // A discarded id stays decided, however often it is sent again.
  if (pending?.status === 'discarded') return { state: 'discarded', pending_id: pending.id };
  const { lines, unmapped } = resolve(db, provider, order.items);
  if (unmapped.length > 0) {
    // A resend of an order already received stays received, though its links broke since.
    const arrived = channelOrderId(db, `partner:${provider}`, order.external_order_id);
    if (arrived) {
      releaseHeld(db, provider, order.external_order_id);
      return { state: 'received', channel_order_id: arrived, duplicate: true };
    }
    const id = pending?.id ?? randomUUID();
    if (!pending) {
      const held = db
        .prepare(
          "SELECT COUNT(*) AS n FROM partner_pending_orders WHERE provider = ? AND status = 'needs_mapping'",
        )
        .get(provider) as { n: number };
      if (!isBuiltIn(provider) && held.n >= CHANNEL_LIMITS.pendingTotal) {
        throw new PartnerError(429, 'There are too many orders waiting', 'inbox_full');
      }
      db.prepare(
        `INSERT INTO partner_pending_orders (id, provider, external_order_id, payload_json, unmapped_json, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      ).run(
        id,
        provider,
        order.external_order_id,
        JSON.stringify(order),
        JSON.stringify(unmapped),
        now(),
      );
      withTxn(() =>
        recordAudit({
          action: 'channel_order.received',
          entityId: id,
          entityName: `${provider}:${order.external_order_id}`,
          details: {
            source: `partner:${provider}`,
            held: 'needs_mapping',
            unmapped: unmapped.length,
          },
        }),
      );
    }
    return { state: 'needs_mapping', pending_id: id, unmapped };
  }
  const keepFacts = (inboxId: string) => {
    db.prepare(
      `INSERT OR IGNORE INTO partner_order_meta
         (channel_order_id, provider, external_order_id, fulfilled_by, pickup_code, payment, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      inboxId,
      provider,
      order.external_order_id,
      order.fulfilled_by,
      order.pickup_code ?? null,
      order.payment,
      now(),
    );
    // An order held earlier is no longer held, however it got in.
    releaseHeld(db, provider, order.external_order_id);
  };
  // Automatic acceptance prints and notifies inside this call, so the facts are kept before it.
  const { order: channel, duplicate } = await receiveChannelOrder(
    {
      gateway_order_id: order.external_order_id,
      source: `partner:${provider}`,
      order_type: order.order_type,
      customer: order.customer ?? null,
      note: handoffNote(provider, order),
      items: lines,
    },
    { onStored: keepFacts },
  );
  keepFacts(channel.id);
  return { state: 'received', channel_order_id: channel.id, duplicate };
}

/** Each order is matched again here, so a caller that wants one passes its id. */
export function listPendingMappings(db: Db, provider?: string, externalOrderId?: string) {
  const filters = [
    ['provider', provider],
    ['external_order_id', externalOrderId],
  ].filter(([, value]) => value);
  const where = filters.map(([column]) => ` AND ${column} = ?`).join('');
  const rows = db
    .prepare(
      `SELECT * FROM partner_pending_orders WHERE status = 'needs_mapping'${where} ORDER BY created_at`,
    )
    .all(...filters.map(([, value]) => value)) as Row[];
  // Held orders repeat the same items, so the database is asked about each one once.
  const answers: Answers = new Map();
  return rows.map((row) => ({
    id: row.id,
    provider: row.provider,
    external_order_id: row.external_order_id,
    // Recomputed, so a match remembered from another order is not asked for again.
    unmapped: resolve(
      db,
      row.provider,
      (JSON.parse(row.payload_json) as PartnerInboundOrder).items,
      answers,
    ).unmapped,
    created_at: row.created_at,
  }));
}

export interface MappingInput {
  kind: 'item' | 'modifier';
  external_id: string;
  product_id?: string;
  variant_id?: string | null;
  addon_id?: string;
}

/** Held orders being released now, so a discard cannot cross one. */
const releasing = new Set<string>();

/** Turns a held order down, as rejecting does for one in the inbox. */
export function discardPendingOrder(pendingId: string): void {
  if (releasing.has(pendingId)) {
    throw new PartnerError(409, 'This order is being released', 'in_progress');
  }
  const arrived = withTxn(() => {
    const db = getDatabase();
    const pending = db
      .prepare("SELECT * FROM partner_pending_orders WHERE id = ? AND status = 'needs_mapping'")
      .get(pendingId) as Row | undefined;
    if (!pending) throw new PartnerError(404, 'No held order to discard', 'not_found');
    if (channelOrderId(db, `partner:${pending.provider}`, pending.external_order_id)) {
      releaseHeld(db, pending.provider, pending.external_order_id);
      return true;
    }
    db.prepare("UPDATE partner_pending_orders SET status = 'discarded' WHERE id = ?").run(
      pendingId,
    );
    recordAudit({
      action: 'channel_order.rejected',
      entityId: pendingId,
      entityName: `${pending.provider}:${pending.external_order_id}`,
      details: { source: `partner:${pending.provider}`, held: 'discarded' },
    });
    return false;
  });
  if (arrived) {
    throw new PartnerError(409, 'This order is already in the inbox', 'already_received');
  }
}

/** Remembers the owner's choices, then releases the held order into the inbox. */
export async function resolvePendingOrder(
  pendingId: string,
  mappings: MappingInput[],
  db: Db = getDatabase(),
): Promise<IngestResult> {
  const pending = db
    .prepare("SELECT * FROM partner_pending_orders WHERE id = ? AND status = 'needs_mapping'")
    .get(pendingId) as Row | undefined;
  if (!pending) throw new PartnerError(404, 'No held order to fix', 'not_found');
  withTxn(() => {
    for (const m of mappings) {
      if (m.kind === 'item') {
        const product = m.product_id
          ? (db
              .prepare('SELECT is_active FROM products WHERE id = ? AND deleted_at IS NULL')
              .get(m.product_id) as { is_active: number } | undefined)
          : undefined;
        if (!product) throw new PartnerError(400, 'Choose an existing product', 'invalid_mapping');
        if (lacksSize(db, m.product_id, m.variant_id)) {
          throw new PartnerError(
            400,
            'This product has sizes, and a link without a size cannot be accepted',
            'invalid_mapping',
          );
        }
        if (
          m.variant_id &&
          !db
            .prepare('SELECT 1 FROM product_variants WHERE id = ? AND product_id = ?')
            .get(m.variant_id, m.product_id)
        ) {
          throw new PartnerError(
            400,
            'The variant does not belong to that product',
            'invalid_mapping',
          );
        }
        // Not kept: no order made from a switched-off product or size can be accepted.
        if (!product.is_active || linkGone(db, m.product_id, m.variant_id)) {
          throw new PartnerError(409, 'A product is not available', 'product_unavailable');
        }
      } else if (!m.addon_id || !db.prepare('SELECT 1 FROM addons WHERE id = ?').get(m.addon_id)) {
        throw new PartnerError(400, 'Choose an existing add-on', 'invalid_mapping');
      }
      db.prepare(
        `INSERT INTO partner_menu_mappings (id, provider, kind, external_id, product_id, variant_id, addon_id, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(provider, kind, external_id) DO UPDATE SET product_id = excluded.product_id,
           variant_id = excluded.variant_id, addon_id = excluded.addon_id`,
      ).run(
        randomUUID(),
        pending.provider,
        m.kind,
        String(m.external_id),
        m.kind === 'item' ? m.product_id : null,
        m.kind === 'item' ? (m.variant_id ?? null) : null,
        m.kind === 'modifier' ? m.addon_id : null,
        now(),
      );
    }
    // Checked with the order rules before the matches are kept, so a refused one is not remembered.
    const held = resolve(db, pending.provider, JSON.parse(pending.payload_json).items);
    if (
      held.unmapped.some(
        (ref) =>
          ref.kind === 'modifier' &&
          mappings.some((m) => m.kind === 'modifier' && m.external_id === ref.external_id),
      )
    ) {
      throw new PartnerError(
        409,
        'An add-on is not available for this product',
        'addon_unavailable',
      );
    }
    if (held.unmapped.length === 0) parseOrderItems(held.lines);
  });
  releasing.add(pendingId);
  try {
    return await ingestPartnerOrder(pending.provider, JSON.parse(pending.payload_json), db);
  } finally {
    releasing.delete(pendingId);
  }
}

export { partnerOrderMetaFor };
