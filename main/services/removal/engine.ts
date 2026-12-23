/**
 * One path for every delete, archive, restore and anonymize: assess inside the
 * transaction, apply the chosen resolutions, re-assess, act and audit.
 */
import type Database from 'better-sqlite3';
import {
  removalConfirmation,
  type ArchivedRecord,
  type BulkRemovalAction,
  type BulkRemovalResult,
  type RemovalAction,
  type RemovalBlocker,
  type RemovalDependency,
  type RemovalDependencyKey,
  type RemovalEntity,
  type RemovalImpact,
  type RemovalRequest,
  type RemovalResolution,
} from '../../../shared/removal';
import type { AuditActionId } from '../../../shared/audit';
import { getDatabase } from '../../db';
import { recordAudit } from '../audit-log';

export type Assessment = {
  name: string;
  state: RemovalImpact['state'];
  history: RemovalDependency[];
  linked: RemovalDependency[];
  blockers: RemovalBlocker[];
  actions: RemovalAction[];
  targets?: { id: string; name: string }[];
  balance?: number;
};

export type RemovalContext = {
  db: Database.Database;
  actorId: string;
  targetId?: string;
};

export type Applied = {
  /** Non-personal facts that keep the audit entry meaningful once the record is gone. */
  snapshot?: Record<string, unknown>;
  afterCommit?: () => void;
};

export type RemovalAdapter = {
  assess(context: RemovalContext, id: string): Assessment | null;
  /** Throws `RemovalError` when this actor may not act on this record. */
  authorize?(context: RemovalContext, id: string): void;
  resolve?: Partial<
    Record<RemovalResolution, (context: RemovalContext, id: string, action: RemovalAction) => void>
  >;
  apply(context: RemovalContext, id: string, action: RemovalAction): Applied;
  listArchived?(db: Database.Database): ArchivedRecord[];
};

export class RemovalError extends Error {
  constructor(
    readonly code:
      | 'removal_not_found'
      | 'removal_forbidden'
      | 'removal_action_unavailable'
      | 'removal_blocked'
      | 'removal_confirmation_required'
      | 'invalid_removal_request',
    message: string,
    readonly statusCode: number,
    readonly impact?: RemovalImpact,
  ) {
    super(message);
  }
}

const adapters = new Map<RemovalEntity, RemovalAdapter>();

export function registerRemovalAdapter(entity: RemovalEntity, adapter: RemovalAdapter): void {
  adapters.set(entity, adapter);
}

function adapterFor(entity: RemovalEntity): RemovalAdapter {
  const adapter = adapters.get(entity);
  if (!adapter) throw new RemovalError('invalid_removal_request', 'Unknown record type', 400);
  return adapter;
}

export function countRows(db: Database.Database, sql: string, ...params: unknown[]): number {
  return Number((db.prepare(sql).get(...params) as { n: number }).n);
}

export function dependencies(
  counts: Partial<Record<RemovalDependencyKey, number>>,
): RemovalDependency[] {
  return Object.entries(counts)
    .filter(([, count]) => Number(count) > 0)
    .map(([key, count]) => ({ key: key as RemovalDependencyKey, count: Number(count) }));
}

function toImpact(entity: RemovalEntity, id: string, assessment: Assessment): RemovalImpact {
  return {
    entity,
    id,
    name: assessment.name,
    state: assessment.state,
    history: assessment.history,
    linked: assessment.linked,
    blockers: assessment.blockers.filter(
      (blocker) =>
        blocker.count > 0 && blocker.actions.some((action) => assessment.actions.includes(action)),
    ),
    actions: assessment.actions.map((action) => ({
      action,
      confirmation: removalConfirmation(entity, action),
    })),
    ...(assessment.targets ? { targets: assessment.targets } : {}),
    ...(assessment.balance !== undefined ? { balance: assessment.balance } : {}),
  };
}

function blockersFor(assessment: Assessment, action: RemovalAction): RemovalBlocker[] {
  return assessment.blockers.filter(
    (blocker) => blocker.count > 0 && blocker.actions.includes(action),
  );
}

function required<T>(assessment: T | null): T {
  if (!assessment) throw new RemovalError('removal_not_found', 'Record not found', 404);
  return assessment;
}

export function assessRemoval(
  entity: RemovalEntity,
  id: string,
  actorId: string,
  db: Database.Database = getDatabase(),
): RemovalImpact {
  const adapter = adapterFor(entity);
  const context = { db, actorId };
  const assessment = required(adapter.assess(context, id));
  adapter.authorize?.(context, id);
  return toImpact(entity, id, assessment);
}

const VERBS: Record<RemovalAction, string> = {
  delete: 'deleted',
  archive: 'archived',
  restore: 'restored',
  anonymize: 'anonymized',
};

export function performRemoval(
  entity: RemovalEntity,
  id: string,
  request: RemovalRequest,
  actorId: string,
  options: {
    skipConfirmation?: boolean;
    db?: Database.Database;
    /** Collects the follow-up instead of running it, so a batch runs each one once. */
    followUps?: Set<() => void>;
  } = {},
): { action: RemovalAction; name: string } {
  const db = options.db ?? getDatabase();
  const adapter = adapterFor(entity);
  const context: RemovalContext = { db, actorId, targetId: request.target_id };
  const action = request.action;
  let afterCommit: (() => void) | undefined;

  const result = db
    .transaction(() => {
      const before = required(adapter.assess(context, id));
      adapter.authorize?.(context, id);
      if (!before.actions.includes(action)) {
        throw new RemovalError(
          'removal_action_unavailable',
          'That action is no longer available for this record',
          409,
          toImpact(entity, id, before),
        );
      }

      const requested = request.resolve ?? [];
      const chosen: RemovalResolution[] = [];
      for (const blocker of blockersFor(before, action)) {
        const resolution = blocker.resolutions.find((option) => requested.includes(option));
        if (!resolution) {
          throw new RemovalError(
            'removal_blocked',
            'Something still depends on this record',
            409,
            toImpact(entity, id, before),
          );
        }
        if (!chosen.includes(resolution)) chosen.push(resolution);
      }
      if (
        !options.skipConfirmation &&
        removalConfirmation(entity, action) === 'typed' &&
        String(request.confirmation ?? '').trim() !== before.name.trim()
      ) {
        throw new RemovalError(
          'removal_confirmation_required',
          'Type the name exactly to confirm',
          400,
        );
      }

      for (const resolution of chosen) {
        const resolver = adapter.resolve?.[resolution];
        if (!resolver) {
          throw new RemovalError('invalid_removal_request', 'Unsupported resolution', 400);
        }
        resolver(context, id, action);
      }
      if (chosen.length > 0) {
        const after = required(adapter.assess(context, id));
        if (blockersFor(after, action).length > 0) {
          throw new RemovalError(
            'removal_blocked',
            'Something still depends on this record',
            409,
            toImpact(entity, id, after),
          );
        }
      }

      const applied = adapter.apply(context, id, action);
      afterCommit = applied.afterCommit;
      recordAudit({
        action: `${entity}.${VERBS[action]}` as AuditActionId,
        entityId: id,
        entityName: before.name,
        details: {
          reason: request.reason?.trim().slice(0, 200) || undefined,
          resolved: chosen.length ? chosen : undefined,
          history: before.history.length
            ? Object.fromEntries(before.history.map((entry) => [entry.key, entry.count]))
            : undefined,
          ...applied.snapshot,
        },
        db,
      });
      return { action, name: before.name };
    })
    .immediate();

  if (afterCommit && options.followUps) options.followUps.add(afterCommit);
  else afterCommit?.();
  return result;
}

function bulkChoice(
  assessment: Assessment,
  requested: BulkRemovalAction,
  resolve: RemovalResolution[],
): { action: RemovalAction | null; blockers: RemovalBlocker[] } {
  const preference: RemovalAction[] =
    requested === 'auto' ? ['delete', 'archive', 'anonymize'] : [requested];
  let blocked: RemovalBlocker[] = [];
  for (const action of preference) {
    if (!assessment.actions.includes(action)) continue;
    const unresolved = blockersFor(assessment, action).filter(
      (blocker) => !blocker.resolutions.some((option) => resolve.includes(option)),
    );
    if (unresolved.length === 0) return { action, blockers: [] };
    if (blocked.length === 0) blocked = unresolved;
  }
  return { action: null, blockers: blocked };
}

/** Each record is its own transaction, so one refusal never undoes the others. */
export function performBulkRemoval(
  entity: RemovalEntity,
  ids: string[],
  request: { action: BulkRemovalAction; resolve?: RemovalResolution[]; reason?: string },
  actorId: string,
  db: Database.Database = getDatabase(),
): BulkRemovalResult[] {
  const adapter = adapterFor(entity);
  const resolve = request.resolve ?? [];
  const followUps = new Set<() => void>();
  const removeOne = (id: string): BulkRemovalResult => {
    const assessment = adapter.assess({ db, actorId }, id);
    if (!assessment) return { id, name: null, outcome: 'skipped' as const, blockers: [] };
    const choice = bulkChoice(assessment, request.action, resolve);
    const skipped = (blockers: RemovalBlocker[]): BulkRemovalResult => ({
      id,
      name: assessment.name,
      outcome: 'skipped',
      blockers: blockers.map((blocker) => blocker.key),
    });
    if (!choice.action) return skipped(choice.blockers);
    try {
      performRemoval(
        entity,
        id,
        { action: choice.action, resolve, reason: request.reason },
        actorId,
        { skipConfirmation: true, db, followUps },
      );
    } catch (error) {
      if (!(error instanceof RemovalError)) throw error;
      return skipped(error.impact?.blockers ?? []);
    }
    return {
      id,
      name: assessment.name,
      outcome: VERBS[choice.action] as BulkRemovalResult['outcome'],
      blockers: [],
    };
  };
  try {
    return ids.map(removeOne);
  } finally {
    for (const followUp of followUps) followUp();
  }
}

export function listArchivedRecords(
  entity: RemovalEntity,
  db: Database.Database = getDatabase(),
): ArchivedRecord[] {
  return adapterFor(entity).listArchived?.(db) ?? [];
}
