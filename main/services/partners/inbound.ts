import { randomUUID } from 'node:crypto';
import { getDatabase, now, withTxn } from '../../db';
import { receiveChannelOrder } from '../channel-orders';
import { recordAudit } from '../audit-log';
import { PartnerError } from './credentials';
import { requireCapability } from './connections';
import type { PartnerInboundItem, PartnerInboundOrder } from './types';

type Db = ReturnType<typeof getDatabase>;
type Row = Record<string, any>;

export type IngestResult =
  | { state: 'received'; channel_order_id: string; duplicate: boolean }
  | { state: 'needs_mapping'; pending_id: string; unmapped: UnmappedRef[] };

export interface UnmappedRef {
  kind: 'item' | 'modifier';
  external_id: string;
  name: string;
}

function lookup(db: Db, provider: string, kind: 'item' | 'modifier', externalId: string) {
  return db
    .prepare(
      'SELECT * FROM partner_menu_mappings WHERE provider = ? AND kind = ? AND external_id = ?',
    )
    .get(provider, kind, externalId) as Row | undefined;
}

/** Resolves every line to POS ids; anything without a mapping is reported, never guessed. */
function resolve(db: Db, provider: string, items: PartnerInboundItem[]) {
  const unmapped: UnmappedRef[] = [];
  const lines = items.map((item) => {
    const mapping = lookup(db, provider, 'item', item.external_id);
    if (!mapping?.product_id) {
      unmapped.push({
        kind: 'item',
        external_id: item.external_id,
        name: item.name,
      });
    }
    const addons = (item.modifiers ?? []).flatMap((modifier) => {
      const m = lookup(db, provider, 'modifier', modifier.external_id);
      if (!m?.addon_id) {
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
  const seen = new Set<string>();
  return {
    lines,
    unmapped: unmapped.filter(
      (u) => !seen.has(`${u.kind}:${u.external_id}`) && seen.add(`${u.kind}:${u.external_id}`),
    ),
  };
}

function handoffNote(order: PartnerInboundOrder): string {
  const parts = [
    order.note?.trim(),
    order.payment === 'cod' ? 'Cash on delivery' : 'Prepaid on the platform',
    order.pickup_code ? `Pickup code ${order.pickup_code}` : '',
  ].filter(Boolean);
  return parts.join(' · ').slice(0, 500);
}

/** Takes a partner order into the channel-order inbox, or holds it until its items are mapped. */
export async function ingestPartnerOrder(
  provider: string,
  order: PartnerInboundOrder,
  db: Db = getDatabase(),
): Promise<IngestResult> {
  requireCapability(db, provider, 'inboundOrders');
  const { lines, unmapped } = resolve(db, provider, order.items);
  if (unmapped.length > 0) {
    const existing = db
      .prepare('SELECT id FROM partner_pending_orders WHERE provider = ? AND external_order_id = ?')
      .get(provider, order.external_order_id) as { id: string } | undefined;
    const id = existing?.id ?? randomUUID();
    if (!existing) {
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
  const { order: channel, duplicate } = await receiveChannelOrder({
    gateway_order_id: order.external_order_id,
    source: `partner:${provider}`,
    order_type: order.order_type,
    customer: order.customer ?? null,
    note: handoffNote(order),
    items: lines,
  });
  db.prepare(
    `INSERT OR IGNORE INTO partner_order_meta
       (channel_order_id, provider, external_order_id, fulfilled_by, pickup_code, payment, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    channel.id,
    provider,
    order.external_order_id,
    order.fulfilled_by,
    order.pickup_code ?? null,
    order.payment,
    now(),
  );
  return { state: 'received', channel_order_id: channel.id, duplicate };
}

/** What the partner told us about a POS order: who delivers it, the handoff code and how it was paid. */
export function partnerOrderMetaFor(db: Db, orderId: number) {
  return (
    (db
      .prepare(
        `SELECT m.provider, m.external_order_id, m.fulfilled_by, m.pickup_code, m.payment
         FROM partner_order_meta m JOIN channel_orders c ON c.id = m.channel_order_id
         WHERE c.order_id = ?`,
      )
      .get(orderId) as Row | undefined) ?? null
  );
}

export function listPendingMappings(db: Db, provider?: string) {
  const rows = db
    .prepare(
      `SELECT * FROM partner_pending_orders WHERE status = 'needs_mapping' ${provider ? 'AND provider = ?' : ''} ORDER BY created_at`,
    )
    .all(...(provider ? [provider] : [])) as Row[];
  return rows.map((row) => ({
    id: row.id,
    provider: row.provider,
    external_order_id: row.external_order_id,
    unmapped: JSON.parse(row.unmapped_json) as UnmappedRef[],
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
          ? db
              .prepare('SELECT id FROM products WHERE id = ? AND deleted_at IS NULL')
              .get(m.product_id)
          : null;
        if (!product) throw new PartnerError(400, 'Choose an existing product', 'invalid_mapping');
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
  });
  const result = await ingestPartnerOrder(pending.provider, JSON.parse(pending.payload_json), db);
  if (result.state === 'received') {
    db.prepare(
      "UPDATE partner_pending_orders SET status = 'released', released_at = ? WHERE id = ?",
    ).run(now(), pendingId);
  }
  return result;
}
