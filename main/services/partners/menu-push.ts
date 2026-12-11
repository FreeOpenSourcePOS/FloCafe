import { randomUUID } from 'node:crypto';
import { getDatabase, now } from '../../db';
import { adapterFor } from './adapters';
import { readPartnerCredentials, PartnerError } from './credentials';
import { requireCapability } from './connections';
import { buildPartnerMenuSnapshot } from './menu-snapshot';

type Db = ReturnType<typeof getDatabase>;

/** Pushes the whole menu and stores the partner's ids; throws on failure so callers can queue a retry. */
export async function pushMenuNow(db: Db, provider: string) {
  requireCapability(db, provider, 'menuSync');
  const adapter = adapterFor(provider);
  if (!adapter?.pushMenu)
    throw new PartnerError(409, 'This partner has no menu sync', 'unsupported');
  const snapshot = buildPartnerMenuSnapshot();
  const result = await adapter.pushMenu(readPartnerCredentials(provider) ?? {}, snapshot);

  const known = new Set(snapshot.items.map((i) => `${i.product_id}:${i.variant_id ?? ''}`));
  const addons = new Set(
    snapshot.modifier_groups.flatMap((g) => g.modifiers.map((m) => m.addon_id)),
  );
  const items = result.items.filter((i) => known.has(`${i.product_id}:${i.variant_id ?? ''}`));
  const modifiers = result.modifiers.filter((m) => addons.has(m.addon_id));
  const upsert = db.prepare(
    `INSERT INTO partner_menu_mappings (id, provider, kind, external_id, product_id, variant_id, addon_id, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(provider, kind, external_id) DO UPDATE SET product_id = excluded.product_id,
       variant_id = excluded.variant_id, addon_id = excluded.addon_id`,
  );
  db.transaction(() => {
    const ts = now();
    for (const i of items)
      upsert.run(
        randomUUID(),
        provider,
        'item',
        i.external_id,
        i.product_id,
        i.variant_id,
        null,
        ts,
      );
    for (const m of modifiers)
      upsert.run(randomUUID(), provider, 'modifier', m.external_id, null, null, m.addon_id, ts);
    db.prepare('UPDATE partner_connections SET last_sync_at = ? WHERE provider = ?').run(
      ts,
      provider,
    );
  })();
  return { items: items.length, modifiers: modifiers.length };
}

/** Opens or closes the partner storefront; throws on failure. */
export async function pushStoreOpenNow(db: Db, provider: string, open: boolean) {
  requireCapability(db, provider, 'availabilitySync');
  const adapter = adapterFor(provider);
  if (!adapter?.pushStoreOpen)
    throw new PartnerError(409, 'This partner cannot be paused', 'unsupported');
  await adapter.pushStoreOpen(readPartnerCredentials(provider) ?? {}, open);
}
