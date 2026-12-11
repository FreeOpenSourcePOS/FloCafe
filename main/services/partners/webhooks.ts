import { getDatabase } from '../../db';
import { PARTNER_WEBHOOK_PREFIX } from '../../../shared/partners';
import { adapterFor } from './adapters';
import { getConnection } from './connections';
import { PartnerError, readPartnerCredentials } from './credentials';
import { applyJobUpdate } from './dispatch';
import { ingestPartnerOrder } from './inbound';

type Row = Record<string, any>;

/**
 * A partner event relayed by the gateway (`partner-<id>`). The adapter verifies the signature
 * with the stored credentials; replays are harmless because orders and job events are idempotent.
 */
export async function processPartnerWebhook(input: {
  providerId: string;
  rawBody: Buffer;
  headers: Record<string, string | string[]>;
}) {
  if (!input.providerId.startsWith(PARTNER_WEBHOOK_PREFIX)) {
    throw new PartnerError(404, 'Unknown partner webhook', 'unknown_partner');
  }
  const provider = input.providerId.slice(PARTNER_WEBHOOK_PREFIX.length);
  const db = getDatabase();
  const adapter = adapterFor(provider);
  const connection = getConnection(db, provider);
  if (!adapter?.parseWebhook || !connection?.enabled) {
    throw new PartnerError(404, 'This partner is not accepting webhooks', 'not_enabled');
  }
  const credentials = readPartnerCredentials(provider) ?? {};
  const parsed = adapter.parseWebhook(input.rawBody, input.headers, credentials);
  let orders = 0;
  let updates = 0;
  for (const order of parsed.orders) {
    await ingestPartnerOrder(provider, order, db);
    orders++;
  }
  for (const { external_id, update } of parsed.jobUpdates) {
    const job = db
      .prepare('SELECT id FROM delivery_jobs WHERE provider = ? AND external_id = ?')
      .get(provider, external_id) as Row | undefined;
    if (job && applyJobUpdate(db, provider, String(job.id), update).applied) updates++;
  }
  return { accepted: true, orders, updates };
}
