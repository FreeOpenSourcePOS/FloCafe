import type Database from 'better-sqlite3';
import {
  auditActionDefinition,
  auditActionParts,
  type AuditActionId,
  type AuditOutcome,
  type AuditSeverity,
  type AuditSource,
} from '../../shared/audit';
import type { ActorType, DomainEventType } from '../../shared/domain-events';
import { getDatabase, now } from '../db';
import { diffForAudit, redactForAudit } from '../lib/audit-redaction';
import { getChangeContext, getContextIntegration, getContextUserId } from './change-context';
import { emitDomainEvent } from './domain-events';
import './order-events';

export type AuditActor = {
  type: ActorType;
  id: string | null;
  name?: string | null;
  role?: string | null;
};

export type AuditRecord = {
  action: AuditActionId;
  entityId?: string | number | null;
  /** Never pass a customer's name: it is dropped for customer records. */
  entityName?: string | null;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
  details?: Record<string, unknown> | null;
  amount?: number | null;
  outcome?: AuditOutcome;
  severity?: AuditSeverity;
  actor?: AuditActor;
  source?: AuditSource;
  /** Extra events, or `null` to suppress the registry's event for this record. */
  events?: DomainEventType[] | null;
  eventData?: Record<string, unknown>;
  db?: Database.Database;
  /** Ties rows written outside one request together; the request's own id otherwise. */
  correlationId?: string;
};

const PERSONAL_ENTITIES = new Set(['customer']);

function snapshotActor(db: Database.Database, explicit: AuditActor | undefined) {
  const integration = explicit ? null : getContextIntegration();
  const contextUserId = explicit || integration ? null : getContextUserId();
  const actor: AuditActor =
    explicit ??
    (integration
      ? { type: integration.type ?? 'api_key', id: integration.keyId, name: integration.label }
      : contextUserId
        ? { type: 'staff', id: contextUserId }
        : { type: 'system', id: null });
  if (actor.type !== 'staff' || !actor.id || (actor.name !== undefined && actor.name !== null)) {
    return {
      type: actor.type,
      id: actor.id,
      name: actor.name ?? null,
      role: actor.role ?? null,
    };
  }
  const row = db.prepare('SELECT name, role FROM users WHERE id = ?').get(actor.id) as
    | { name: string | null; role: string | null }
    | undefined;
  return {
    type: actor.type,
    id: actor.id,
    name: row?.name ?? null,
    role: actor.role ?? row?.role ?? null,
  };
}

function jsonOrNull(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'object' && Object.keys(value as object).length === 0) return null;
  return JSON.stringify(value);
}

function insertAuditRow(db: Database.Database, record: AuditRecord): number {
  const definition = auditActionDefinition(record.action);
  const { entity } = auditActionParts(record.action);
  const personal = PERSONAL_ENTITIES.has(entity);
  const context = getChangeContext();
  const actor = snapshotActor(db, record.actor);
  const entityId = record.entityId === undefined ? null : record.entityId;
  const entityName = personal ? null : (record.entityName ?? null);
  const changes = diffForAudit(record.before, record.after, personal);
  const details = record.details
    ? (redactForAudit(record.details, personal) as Record<string, unknown>)
    : null;
  const orderRef = entity === 'order' ? entityId : (record.details?.order_id ?? null);
  const searchText = [
    record.action,
    entityName,
    entityId,
    actor.name,
    actor.role,
    changes ? Object.keys(changes).join(' ') : null,
    details ? JSON.stringify(details) : null,
  ]
    .filter((part) => part !== null && part !== undefined && part !== '')
    .join(' ')
    .toLowerCase()
    .slice(0, 2_000);

  const result = db
    .prepare(
      `INSERT INTO audit_log (
         occurred_at, actor_type, actor_id, actor_name, actor_role, category, action,
         entity_type, entity_id, entity_name, severity, outcome, source, terminal,
         amount, order_ref, correlation_id, changes_json, details_json, search_text
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      now(),
      actor.type,
      actor.id,
      actor.name,
      actor.role,
      definition.category,
      record.action,
      entity,
      entityId === null ? null : String(entityId),
      entityName,
      record.severity ?? definition.severity,
      record.outcome ?? 'success',
      record.source ?? context?.source ?? 'system',
      context?.ip ?? null,
      record.amount ?? null,
      orderRef === null ? null : String(orderRef),
      record.correlationId ?? context?.correlationId ?? null,
      jsonOrNull(changes),
      jsonOrNull(details),
      searchText,
    );

  // A refused or failed action changed nothing, so it only raises an event when
  // the caller names one explicitly.
  const outcome = record.outcome ?? 'success';
  if (record.events !== null && (outcome === 'success' || record.events?.length)) {
    const types = new Set<DomainEventType>(record.events ?? []);
    if (definition.event) types.add(definition.event);
    for (const type of types) {
      emitDomainEvent(
        type,
        {
          entity_type: entity,
          entity_id: entityId === null ? null : String(entityId),
          ...(entityName ? { name: entityName } : {}),
          ...(changes ? { changed_fields: Object.keys(changes) } : {}),
          ...(record.eventData ?? {}),
        },
        {
          db,
          actor: { type: actor.type, id: actor.id, role: actor.role },
        },
      );
    }
  }
  return Number(result.lastInsertRowid);
}

/**
 * Reads the actor's name and role now, for operations that replace the database
 * before their audit row can be written.
 */
export function captureAuditActor(userId: string | null | undefined): AuditActor {
  if (!userId) return { type: 'system', id: null };
  try {
    return snapshotActor(getDatabase(), { type: 'staff', id: String(userId) });
  } catch {
    return { type: 'staff', id: String(userId) };
  }
}

/**
 * Writes the audit row and its domain event inside the caller's business
 * transaction, so a change cannot succeed unaudited and the two cannot drift.
 */
export function recordAudit(record: AuditRecord): number {
  const db = record.db ?? getDatabase();
  if (db.inTransaction) return insertAuditRow(db, record);
  if (process.env.NODE_ENV === 'test') {
    throw new Error(`recordAudit(${record.action}) must run inside the business transaction`);
  }
  console.error(`[Audit] ${record.action} recorded outside a transaction`);
  return db.transaction(() => insertAuditRow(db, record))();
}

/**
 * For events that have no business write to share a transaction with: refused
 * sign-ins, denied approvals, completed file operations. Never throws, so an
 * audit failure cannot change the response of the action it describes.
 */
export function recordStandaloneAudit(record: AuditRecord): void {
  try {
    const db = record.db ?? getDatabase();
    db.transaction(() => insertAuditRow(db, record))();
  } catch (error) {
    console.error(`[Audit] Could not record ${record.action}:`, error);
  }
}
