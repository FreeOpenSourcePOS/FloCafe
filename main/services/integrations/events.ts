/**
 * What an outside system sees of a domain event. Events carry identifiers: free
 * text and people's names are removed, and readers fetch details with a scope.
 */
import type { DomainEvent } from '../../../shared/domain-events';
import { eventScope, type IntegrationScope } from '../../../shared/integrations';
import { getDatabase } from '../../db';
import { toDomainEvent } from '../domain-events';
import { IntegrationError } from './errors';

/** Entities whose name is catalogue or floor data rather than a person's. */
const NAMED_ENTITIES = new Set(['product', 'category', 'addon_group', 'addon', 'table']);
const PRIVATE_KEY = /name|phone|email|address|note|reason|instruction|label|text|message/i;

export type PublicEvent = {
  seq: number;
  id: string;
  type: string;
  version: number;
  occurred_at: string;
  actor: { type: string; id: string | null };
  data: Record<string, unknown>;
};

export function publicEvent(event: DomainEvent): PublicEvent {
  const named = NAMED_ENTITIES.has(String(event.data.entity_type));
  const data = Object.fromEntries(
    Object.entries(event.data).filter(
      ([key]) => key === 'order_number' || (key === 'name' && named) || !PRIVATE_KEY.test(key),
    ),
  );
  return {
    seq: event.seq,
    id: event.id,
    type: event.type,
    version: event.version,
    occurred_at: `${event.occurred_at.replace(' ', 'T')}Z`,
    actor: { type: event.actor.type, id: event.actor.id },
    data,
  };
}

export function readEvents(
  query: { after?: unknown; limit?: unknown },
  scopes: ReadonlySet<IntegrationScope>,
) {
  const after = query.after === undefined ? 0 : Number(query.after);
  const limit = query.limit === undefined ? 100 : Number(query.limit);
  if (!Number.isSafeInteger(after) || after < 0) {
    throw new IntegrationError(400, 'invalid_after', 'after must be an event sequence number');
  }
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) {
    throw new IntegrationError(400, 'invalid_limit', 'limit must be 1 to 200');
  }
  const db = getDatabase();
  const rows = db
    .prepare('SELECT * FROM integration_events WHERE seq > ? ORDER BY seq LIMIT ?')
    .all(after, limit + 1) as Parameters<typeof toDomainEvent>[0][];
  const scanned = rows.slice(0, limit);
  const oldest = db.prepare('SELECT MIN(seq) AS seq FROM integration_events').get() as {
    seq: number | null;
  };
  return {
    data: scanned
      .filter((row) => {
        const needed = eventScope(row.type);
        return needed === null || scopes.has(needed);
      })
      .map((row) => publicEvent(toDomainEvent(row))),
    // Pass this as `after` next time, even when every event was filtered out.
    next_after: scanned.length > 0 ? scanned[scanned.length - 1].seq : after,
    has_more: rows.length > limit,
    // Older events were pruned: a reader behind this point must resynchronise.
    oldest_available_seq: oldest.seq,
  };
}
