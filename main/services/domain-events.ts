import { randomUUID } from 'crypto';
import type Database from 'better-sqlite3';
import {
  DOMAIN_EVENT_VERSION,
  type DomainEvent,
  type DomainEventActor,
  type DomainEventType,
} from '../../shared/domain-events';
import { getDatabase, now } from '../db';
import { getChangeContext, getContextIntegration, getContextUserId } from './change-context';

export const EVENT_RETENTION_MAX_ROWS = 20_000;
export const EVENT_RETENTION_DAYS = 14;
const PRUNE_EVERY_EVENTS = 200;
const PRUNE_BATCH = 1_000;
const DISPATCH_BATCH = 200;

type Subscriber = (event: DomainEvent) => void | Promise<void>;

const subscribers = new Set<Subscriber>();
const cursors = new WeakMap<Database.Database, number>();
let scheduled: Database.Database | null = null;
let sincePrune = 0;

/** Registers a consumer. Consumers run after commit and cannot affect the write. */
export function subscribeDomainEvents(subscriber: Subscriber): () => void {
  subscribers.add(subscriber);
  return () => {
    subscribers.delete(subscriber);
  };
}

export function resolveEventActor(db: Database.Database): DomainEventActor {
  const integration = getContextIntegration();
  if (integration)
    return { type: integration.type ?? 'api_key', id: integration.keyId, role: null };
  const userId = getContextUserId();
  if (!userId) return { type: 'system', id: null, role: null };
  const row = db.prepare('SELECT role FROM users WHERE id = ?').get(userId) as
    | { role: string }
    | undefined;
  return { type: 'staff', id: userId, role: row?.role ?? null };
}

function maxSeq(db: Database.Database): number {
  return (
    db.prepare('SELECT COALESCE(MAX(seq), 0) AS seq FROM integration_events').get() as {
      seq: number;
    }
  ).seq;
}

/**
 * Writes an event in the caller's transaction. A rolled-back transaction takes
 * the event with it; dispatch happens on a later tick and reads committed rows.
 */
export function emitDomainEvent(
  type: DomainEventType,
  data: Record<string, unknown>,
  options: { db?: Database.Database; actor?: DomainEventActor; correlationId?: string } = {},
): void {
  const db = options.db ?? getDatabase();
  if (!cursors.has(db)) cursors.set(db, maxSeq(db));
  const actor = options.actor ?? resolveEventActor(db);
  db.prepare(
    `INSERT INTO integration_events
       (id, type, version, occurred_at, actor_type, actor_id, actor_role, correlation_id, data_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    randomUUID(),
    type,
    DOMAIN_EVENT_VERSION,
    now(),
    actor.type,
    actor.id,
    actor.role,
    options.correlationId ?? getChangeContext()?.correlationId ?? null,
    JSON.stringify(data),
  );
  schedule(db);
}

function schedule(db: Database.Database): void {
  if (scheduled === db) return;
  scheduled = db;
  setImmediate(() => {
    if (scheduled === db) scheduled = null;
    try {
      dispatchPendingEvents(db);
    } catch (error) {
      console.warn('[Events] Dispatch failed:', error);
    }
  });
}

type EventRow = {
  seq: number;
  id: string;
  type: DomainEventType;
  version: number;
  occurred_at: string;
  actor_type: DomainEventActor['type'];
  actor_id: string | null;
  actor_role: string | null;
  correlation_id: string | null;
  data_json: string;
};

export function toDomainEvent(row: EventRow): DomainEvent {
  return {
    seq: row.seq,
    id: row.id,
    type: row.type,
    version: row.version,
    occurred_at: row.occurred_at,
    actor: { type: row.actor_type, id: row.actor_id, role: row.actor_role },
    correlation_id: row.correlation_id,
    data: JSON.parse(row.data_json) as Record<string, unknown>,
  };
}

export function dispatchPendingEvents(db: Database.Database = getDatabase()): void {
  if (!db.open) return;
  if (db.inTransaction) {
    schedule(db);
    return;
  }
  const cursor = cursors.get(db) ?? maxSeq(db);
  const rows = db
    .prepare('SELECT * FROM integration_events WHERE seq > ? ORDER BY seq LIMIT ?')
    .all(cursor, DISPATCH_BATCH) as EventRow[];
  for (const row of rows) {
    cursors.set(db, row.seq);
    for (const subscriber of subscribers) {
      try {
        void Promise.resolve(subscriber(toDomainEvent(row))).catch((error) => {
          console.warn('[Events] Subscriber failed:', error);
        });
      } catch (error) {
        console.warn('[Events] Subscriber failed:', error);
      }
    }
  }
  sincePrune += rows.length;
  if (sincePrune >= PRUNE_EVERY_EVENTS) {
    sincePrune = 0;
    pruneDomainEvents(db);
  }
  if (rows.length === DISPATCH_BATCH) schedule(db);
}

/** Bounded delete of events beyond the row cap or the age limit. */
export function pruneDomainEvents(
  db: Database.Database = getDatabase(),
  limits: { maxRows?: number; maxAgeDays?: number } = {},
): number {
  const maxRows = limits.maxRows ?? EVENT_RETENTION_MAX_ROWS;
  const maxAgeDays = limits.maxAgeDays ?? EVENT_RETENTION_DAYS;
  return db
    .prepare(
      `DELETE FROM integration_events WHERE seq IN (
         SELECT seq FROM integration_events
         WHERE seq <= (SELECT COALESCE(MAX(seq), 0) FROM integration_events) - ?
            OR occurred_at < datetime('now', ?)
         ORDER BY seq LIMIT ?
       )`,
    )
    .run(maxRows, `-${maxAgeDays} days`, PRUNE_BATCH).changes;
}
