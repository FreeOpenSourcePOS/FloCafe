import { getDatabase } from '../../db';
import { adapterFor } from './adapters';
import { readPartnerCredentials } from './credentials';
import { getConnection } from './connections';

type Db = ReturnType<typeof getDatabase>;

/** Tells every partner with availability sync that a product is (not) in stock; one failure never blocks the rest. */
export async function pushProductAvailability(db: Db, productId: string, inStock: boolean) {
  const rows = db
    .prepare(
      "SELECT provider, external_id FROM partner_menu_mappings WHERE kind = 'item' AND product_id = ?",
    )
    .all(productId) as { provider: string; external_id: string }[];
  const results: { provider: string; ok: boolean }[] = [];
  const byProvider = new Map<string, string[]>();
  for (const row of rows)
    byProvider.set(row.provider, [...(byProvider.get(row.provider) ?? []), row.external_id]);
  for (const [provider, ids] of byProvider) {
    const adapter = adapterFor(provider);
    const connection = getConnection(db, provider);
    if (
      !connection?.enabled ||
      !connection.capabilities.availabilitySync ||
      !adapter?.pushAvailability
    )
      continue;
    try {
      await adapter.pushAvailability(
        readPartnerCredentials(provider) ?? {},
        ids.map((external_id) => ({ external_id, in_stock: inStock })),
      );
      results.push({ provider, ok: true });
    } catch (error) {
      db.prepare('UPDATE partner_connections SET last_error = ? WHERE provider = ?').run(
        (error instanceof Error ? error.message : 'Availability push failed').slice(0, 300),
        provider,
      );
      results.push({ provider, ok: false });
    }
  }
  return results;
}
