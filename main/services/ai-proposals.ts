import { randomUUID } from 'node:crypto';
import type { PermissionId } from '../../shared/permissions';
import {
  AI_PROPOSAL_MAX_CHANGES,
  AI_PROPOSAL_MAX_RECORDS,
  isAiToolId,
  type AiProposalChange,
  type AiToolId,
} from '../../shared/ai';
import { getDatabase, now } from '../db';
import { hasPermission } from './authorization';
import { AiError } from './ai-error';
import {
  proposalAdapterFor,
  type ChangeSnapshot,
  type ProposalAdapter,
  type WriteContext,
} from './ai/proposals';

const TOOL_PERMISSIONS: Readonly<Record<AiToolId, PermissionId>> = {
  'catalog.describe': 'catalog.manage',
  'catalog.propose': 'catalog.manage',
  'menu.import.propose': 'catalog.import-export',
  'images.propose': 'catalog.manage',
  'inventory.propose': 'inventory.manage',
  'setup.propose': 'settings.manage',
  'marketing.draft': 'ai.use',
  'reports.read': 'reports.view',
  'audit.filter': 'audit.view',
  'settings.text.propose': 'settings.manage',
  'catalog.product.create': 'catalog.manage',
  'catalog.product.update': 'catalog.manage',
  'catalog.category.create': 'catalog.manage',
  'catalog.category.update': 'catalog.manage',
  'customers.create': 'customers.create',
  'customers.update': 'customers.edit',
};

type ProposalRow = {
  id: string;
  user_id: string;
  run_id: string;
  model_id: string;
  status: string;
  changes_json: string;
  created_at: string;
  applied_at: string | null;
};

type BatchRow = {
  id: string;
  proposal_id: string;
  user_id: string;
  model_id: string;
  inverse_json: string;
  applied_json: string;
  created_at: string;
  undone_at: string | null;
};

type InverseProposalChange = AiProposalChange & {
  priorAiGenerated?: number;
  /** Row version before this batch; undoing restores it for the batches applied earlier. */
  priorUpdatedAt?: string | null;
};

export function aiToolRegistry(): readonly {
  id: AiToolId;
  permission: PermissionId;
  mode: 'propose' | 'read' | 'draft';
}[] {
  return (Object.keys(TOOL_PERMISSIONS) as AiToolId[]).map((id) => ({
    id,
    permission: TOOL_PERMISSIONS[id],
    mode:
      id.endsWith('.read') || id === 'audit.filter'
        ? 'read'
        : id.endsWith('.draft')
          ? 'draft'
          : 'propose',
  }));
}

export function assertAiToolAllowed(userId: string, tool: unknown): asserts tool is AiToolId {
  if (!isAiToolId(tool)) throw new AiError(403, 'Unknown or prohibited AI tool');
  if (!hasPermission(userId, 'ai.use') || !hasPermission(userId, TOOL_PERMISSIONS[tool])) {
    throw new AiError(403, 'The requesting user does not have permission for this tool');
  }
}

function adapterOf(change: AiProposalChange): ProposalAdapter {
  const adapter = proposalAdapterFor(change.entityType);
  if (!adapter) throw new AiError(400, 'Invalid proposal change');
  return adapter;
}

function holdsAll(userId: string, permissions: readonly PermissionId[]): boolean {
  return permissions.every((permission) => hasPermission(userId, permission));
}

function assertChangeAllowed(userId: string, change: AiProposalChange): void {
  assertAiToolAllowed(userId, change.tool);
  const adapter = adapterOf(change);
  const field = change.operation ? 'record' : change.field;
  if (!adapter.allowsTarget(change.tool, field)) {
    throw new AiError(
      403,
      `Prohibited AI tool target: ${change.tool} cannot modify ${change.entityType}.${change.field}`,
    );
  }
  if (!holdsAll(userId, adapter.requiredPermissions(change))) {
    throw new AiError(403, 'The requesting user does not have permission for this target');
  }
}

function boundedId(raw: unknown, message: string): string {
  if (typeof raw === 'string' && raw.trim() && raw.length <= 128) return raw.trim();
  throw new AiError(400, message);
}

/** Validates one raw change from a tool, the renderer or storage, never trusting its shape. */
function normalizeChange(raw: unknown): AiProposalChange {
  if (!raw || typeof raw !== 'object') throw new AiError(400, 'Invalid proposal change');
  const item = raw as Record<string, unknown>;
  if (!isAiToolId(item.tool)) throw new AiError(403, 'Unknown or prohibited AI tool');
  const adapter = proposalAdapterFor(item.entityType);
  if (!adapter) throw new AiError(400, 'Invalid proposal change');
  const entityType = adapter.entityType;
  const field = typeof item.field === 'string' ? item.field : '';
  const operation = item.operation;
  if (operation !== undefined && operation !== 'create') {
    throw new AiError(400, 'Invalid proposal operation');
  }
  if (
    operation === 'create' ? field !== 'record' : !adapter.isKnownField(field) || field === 'record'
  ) {
    throw new AiError(400, `Unsupported ${entityType} field`);
  }
  if (!adapter.allowsTarget(item.tool, operation === 'create' ? 'record' : field)) {
    throw new AiError(
      403,
      `Prohibited AI tool target: ${item.tool} cannot modify ${entityType}.${field}`,
    );
  }
  const id = item.id === undefined ? randomUUID() : boundedId(item.id, 'Invalid change id');
  if (
    item.expectedUpdatedAt !== undefined &&
    item.expectedUpdatedAt !== null &&
    typeof item.expectedUpdatedAt !== 'string'
  ) {
    throw new AiError(400, 'Invalid expectedUpdatedAt');
  }
  const typedField = field as AiProposalChange['field'];
  if (operation === 'create') {
    if (!adapter.normalizeRecord) throw new AiError(400, 'Invalid proposal change');
    const record = adapter.normalizeRecord(item.tool, item.record);
    return {
      id,
      tool: item.tool,
      entityType,
      entityId: '',
      entityName: String(record.name ?? ''),
      operation,
      field: 'record',
      before: null,
      after: null,
      record,
      expectedUpdatedAt: null,
    };
  }
  const edit = adapter.normalizeEdit(item, field);
  return {
    id,
    tool: item.tool,
    entityType,
    entityId: edit.entityId,
    field: typedField,
    before: edit.before,
    after: edit.after,
    expectedUpdatedAt: typeof item.expectedUpdatedAt === 'string' ? item.expectedUpdatedAt : null,
  };
}

function assertUniqueChanges(changes: readonly AiProposalChange[]): void {
  const seenIds = new Set<string>();
  const seenTargets = new Set<string>();
  for (const change of changes) {
    if (seenIds.has(change.id)) {
      throw new AiError(400, `Duplicate change id: ${change.id}`);
    }
    seenIds.add(change.id);
    if (change.operation === 'create' && change.entityType === 'charge') {
      // Charge ids are derived from the name, so two new charges with one name would collide on apply.
      const createKey = `${change.entityType}:${String(change.record?.id ?? '')}`;
      if (seenTargets.has(createKey)) {
        throw new AiError(
          400,
          `Two new charges are both named "${change.entityName}"; give each a different name`,
        );
      }
      seenTargets.add(createKey);
    }
    if (change.operation) continue;
    const targetKey = `${change.entityType}:${change.entityId}:${change.field}`;
    if (seenTargets.has(targetKey)) {
      throw new AiError(400, `Duplicate target in proposal: ${targetKey}`);
    }
    seenTargets.add(targetKey);
  }
}

/** Distinct records a set of changes touches: each create is one, each edited row is one. */
export function countProposalRecords(changes: readonly AiProposalChange[]): number {
  return new Set(
    changes.map((change) =>
      change.operation === 'create' ? `create:${change.id}` : adapterOf(change).versionKey(change),
    ),
  ).size;
}

function assertRecordCap(changes: readonly AiProposalChange[]): void {
  if (countProposalRecords(changes) > AI_PROPOSAL_MAX_RECORDS) {
    throw new AiError(
      400,
      `A proposal can change at most ${AI_PROPOSAL_MAX_RECORDS} records. Split the work into smaller proposals.`,
    );
  }
}

export type PreparedAiProposal = {
  id: string;
  userId: string;
  runId: string;
  modelId: string;
  changes: AiProposalChange[];
};

export function prepareProposal(
  userId: string,
  input: { runId?: unknown; modelId?: unknown; changes?: unknown },
): PreparedAiProposal {
  if (
    !Array.isArray(input.changes) ||
    input.changes.length === 0 ||
    input.changes.length > AI_PROPOSAL_MAX_CHANGES
  ) {
    throw new AiError(400, `A proposal must contain 1-${AI_PROPOSAL_MAX_CHANGES} changes`);
  }
  const changes = input.changes.map(normalizeChange);
  assertUniqueChanges(changes);
  assertRecordCap(changes);
  for (const change of changes) {
    assertChangeAllowed(userId, change);
    adapterOf(change).assertSafeClaims?.(change);
  }
  const runId =
    typeof input.runId === 'string' && input.runId.trim()
      ? input.runId.trim().slice(0, 128)
      : randomUUID();
  const modelId =
    typeof input.modelId === 'string' && input.modelId.trim()
      ? input.modelId.trim().slice(0, 120)
      : 'unknown';
  return {
    id: randomUUID(),
    userId,
    runId,
    modelId,
    changes,
  };
}

export function insertPreparedProposal(
  db: ReturnType<typeof getDatabase>,
  prepared: PreparedAiProposal,
  timestamp = now(),
): void {
  db.prepare(
    'INSERT INTO ai_proposals (id,user_id,run_id,model_id,status,changes_json,created_at) VALUES (?,?,?,?,?,?,?)',
  ).run(
    prepared.id,
    prepared.userId,
    prepared.runId,
    prepared.modelId,
    'pending',
    JSON.stringify(prepared.changes),
    timestamp,
  );
}

export function createProposal(
  userId: string,
  input: { runId?: unknown; modelId?: unknown; changes?: unknown },
): string {
  const prepared = prepareProposal(userId, input);
  insertPreparedProposal(getDatabase(), prepared, now());
  return prepared.id;
}

export function applyProposal(userId: string, proposalId: string, selectedIds?: string[]): string {
  const db = getDatabase();
  return db.transaction(() => {
    const row = db
      .prepare('SELECT * FROM ai_proposals WHERE id = ? AND user_id = ?')
      .get(proposalId, userId) as ProposalRow | undefined;
    if (!row || row.status !== 'pending') {
      throw new AiError(400, 'Proposal is not available');
    }
    const all = (JSON.parse(row.changes_json) as unknown[]).map(normalizeChange);
    assertUniqueChanges(all);

    let changes: AiProposalChange[];
    let remaining: AiProposalChange[];
    if (selectedIds !== undefined) {
      const knownIds = new Set(all.map((change) => change.id));
      const selectedSet = new Set<string>();
      for (const id of selectedIds) {
        if (!knownIds.has(id)) {
          throw new AiError(400, `Unknown change id: ${id}`);
        }
        selectedSet.add(id);
      }
      changes = all.filter((change) => selectedSet.has(change.id));
      remaining = all.filter((change) => !selectedSet.has(change.id));
    } else {
      changes = all;
      remaining = [];
    }
    if (!changes.length) throw new AiError(400, 'Select at least one change');

    const snapshots = new Map<string, ChangeSnapshot>();
    const preApplyUpdatedAt = new Map<string, string | null>();
    for (const change of changes) {
      assertChangeAllowed(userId, change);
      if (change.operation === 'create') continue;
      const adapter = adapterOf(change);
      adapter.assertSafeClaims?.(change);
      const actual = adapter.current(change);
      if (
        actual.updatedAt !== change.expectedUpdatedAt ||
        JSON.stringify(actual.value) !== JSON.stringify(change.before)
      ) {
        throw new AiError(
          409,
          `Conflict: ${change.entityType} ${change.entityId} changed after this proposal`,
        );
      }
      snapshots.set(change.id, actual);
      preApplyUpdatedAt.set(adapter.versionKey(change), actual.updatedAt);
    }

    const batchId = randomUUID();
    const batchTs = now();
    const inverse: InverseProposalChange[] = [];
    const applied: AiProposalChange[] = [];
    for (const change of changes) {
      const adapter = adapterOf(change);
      const ctx: WriteContext = {
        userId,
        modelId: row.model_id,
        batchId,
        timestamp: batchTs,
        operation: 'apply',
        aiGenerated: change.after ? 1 : 0,
        recordVersion: true,
      };
      if (change.operation === 'create') {
        if (!adapter.create) throw new AiError(400, 'Invalid proposal change');
        const created = adapter.create(change, ctx);
        applied.push({ ...change, entityId: created.entityId, entityName: created.entityName });
        inverse.push({
          ...change,
          operation: 'archive',
          entityId: created.entityId,
          entityName: created.entityName,
          expectedUpdatedAt: created.updatedAt,
        });
        continue;
      }
      const prior = snapshots.get(change.id);
      const written = adapter.write(change, change.after, ctx);
      applied.push(change);
      inverse.push({
        ...change,
        before: change.after,
        after: change.before,
        expectedUpdatedAt: written.updatedAt,
        priorUpdatedAt: prior?.updatedAt ?? null,
        ...(change.field === 'image_url' ? { priorAiGenerated: prior?.priorAiGenerated ?? 0 } : {}),
      });
    }

    db.prepare(
      'INSERT INTO ai_batches (id,proposal_id,user_id,model_id,inverse_json,applied_json,created_at) VALUES (?,?,?,?,?,?,?)',
    ).run(
      batchId,
      proposalId,
      userId,
      row.model_id,
      JSON.stringify(inverse),
      JSON.stringify(applied),
      batchTs,
    );
    if (remaining.length > 0) {
      const { updated: refreshedRemaining } = refreshChangeTimestamps(
        remaining,
        preApplyUpdatedAt,
        batchTs,
      );
      db.prepare('UPDATE ai_proposals SET changes_json = ? WHERE id = ? AND user_id = ?').run(
        JSON.stringify(refreshedRemaining),
        proposalId,
        userId,
      );
    } else {
      db.prepare(
        "UPDATE ai_proposals SET status='applied', applied_at=? WHERE id=? AND user_id=?",
      ).run(batchTs, proposalId, userId);
    }
    return batchId;
  })();
}

function refreshChangeTimestamps(
  changes: readonly AiProposalChange[],
  priorUpdatedAtByEntity: ReadonlyMap<string, string | null>,
  nextUpdatedAt: string,
): { updated: AiProposalChange[]; changed: boolean } {
  let changed = false;
  const updated = changes.map((change) => {
    if (change.operation) return change;
    const key = adapterOf(change).versionKey(change);
    if (
      priorUpdatedAtByEntity.has(key) &&
      change.expectedUpdatedAt === priorUpdatedAtByEntity.get(key)
    ) {
      changed = true;
      return { ...change, expectedUpdatedAt: nextUpdatedAt };
    }
    return change;
  });
  return { updated, changed };
}

function refreshPendingProposalTimestamps(
  db: ReturnType<typeof getDatabase>,
  proposalId: string,
  userId: string,
  priorUpdatedAtByEntity: ReadonlyMap<string, string | null>,
  nextUpdatedAt: string,
): void {
  if (priorUpdatedAtByEntity.size === 0) return;
  const pending = db
    .prepare(
      "SELECT id, changes_json FROM ai_proposals WHERE id = ? AND user_id = ? AND status = 'pending'",
    )
    .get(proposalId, userId) as Pick<ProposalRow, 'id' | 'changes_json'> | undefined;
  if (!pending) return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(pending.changes_json);
  } catch {
    return;
  }
  if (!Array.isArray(parsed)) return;
  const { updated, changed } = refreshChangeTimestamps(
    parsed as AiProposalChange[],
    priorUpdatedAtByEntity,
    nextUpdatedAt,
  );
  if (changed) {
    db.prepare('UPDATE ai_proposals SET changes_json = ? WHERE id = ? AND user_id = ?').run(
      JSON.stringify(updated),
      pending.id,
      userId,
    );
  }
}

/** Undoing a batch puts rows back to what earlier batches left, so those batches follow the new version. */
function refreshEarlierBatches(
  db: ReturnType<typeof getDatabase>,
  batchId: string,
  undone: readonly InverseProposalChange[],
  nextUpdatedAt: string,
): void {
  const restored = new Map<string, string>();
  for (const change of undone) {
    if (change.priorUpdatedAt) {
      restored.set(adapterOf(change).versionKey(change), change.priorUpdatedAt);
    }
  }
  if (restored.size === 0) return;
  const earlier = db
    .prepare(
      `SELECT id, inverse_json FROM ai_batches
       WHERE undone_at IS NULL AND rowid < (SELECT rowid FROM ai_batches WHERE id = ?)`,
    )
    .all(batchId) as Pick<BatchRow, 'id' | 'inverse_json'>[];
  const update = db.prepare('UPDATE ai_batches SET inverse_json = ? WHERE id = ?');
  for (const batch of earlier) {
    let changed = false;
    const inverse = (JSON.parse(batch.inverse_json) as InverseProposalChange[]).map((change) => {
      const key = proposalAdapterFor(change.entityType)?.versionKey(change);
      const version = key === undefined ? undefined : restored.get(key);
      if (version === undefined || change.expectedUpdatedAt !== version) return change;
      changed = true;
      return { ...change, expectedUpdatedAt: nextUpdatedAt };
    });
    if (changed) update.run(JSON.stringify(inverse), batch.id);
  }
}

export function undoBatch(userId: string, batchId: string): void {
  const db = getDatabase();
  db.transaction(() => {
    const row = db
      .prepare('SELECT * FROM ai_batches WHERE id=? AND user_id=?')
      .get(batchId, userId) as BatchRow | undefined;
    if (!row || row.undone_at) throw new AiError(400, 'AI batch is not available to undo');
    const inverse = JSON.parse(row.inverse_json) as InverseProposalChange[];
    const preUndoUpdatedAt = new Map<string, string | null>();
    for (const change of inverse) {
      assertChangeAllowed(userId, change);
      const adapter = adapterOf(change);
      if (change.operation === 'archive') {
        adapter.assertArchivable?.(change);
        continue;
      }
      const actual = adapter.current(change);
      if (
        JSON.stringify(actual.value) !== JSON.stringify(change.before) ||
        (change.expectedUpdatedAt !== null && actual.updatedAt !== change.expectedUpdatedAt)
      ) {
        throw new AiError(
          409,
          `Cannot undo: ${change.entityType} ${change.entityId} changed afterwards`,
        );
      }
      preUndoUpdatedAt.set(adapter.versionKey(change), actual.updatedAt);
    }
    const batchTs = now();
    for (const change of inverse) {
      const adapter = adapterOf(change);
      const ctx: WriteContext = {
        userId,
        modelId: row.model_id,
        batchId,
        timestamp: batchTs,
        operation: 'undo',
        aiGenerated: change.priorAiGenerated ?? 0,
        recordVersion: false,
      };
      if (change.operation === 'archive') {
        if (!adapter.archive) throw new AiError(400, 'Invalid proposal change');
        adapter.archive(change, ctx);
      } else {
        adapter.write(change, change.after, ctx);
      }
    }
    refreshPendingProposalTimestamps(db, row.proposal_id, userId, preUndoUpdatedAt, batchTs);
    refreshEarlierBatches(db, batchId, inverse, batchTs);
    db.prepare('UPDATE ai_batches SET undone_at=? WHERE id=? AND user_id=?').run(
      batchTs,
      batchId,
      userId,
    );
  })();
}

export function discardProposal(userId: string, proposalId: string): void {
  const result = getDatabase()
    .prepare(
      "UPDATE ai_proposals SET status = 'discarded' WHERE id = ? AND user_id = ? AND status = 'pending'",
    )
    .run(proposalId, userId);
  if (result.changes !== 1) {
    throw new AiError(400, 'Proposal is not available');
  }
}

export function listProposalsAndBatches(userId: string): {
  proposals: {
    id: string;
    modelId: string;
    status: string;
    createdAt: string;
    changes: AiProposalChange[];
  }[];
  batches: {
    id: string;
    proposalId: string;
    modelId: string;
    createdAt: string;
    changes: AiProposalChange[];
  }[];
} {
  const db = getDatabase();
  const proposalRows = db
    .prepare(
      "SELECT id, model_id, status, changes_json, created_at FROM ai_proposals WHERE user_id = ? AND status = 'pending' ORDER BY created_at DESC, rowid DESC LIMIT 20",
    )
    .all(userId) as Pick<
    ProposalRow,
    'id' | 'model_id' | 'status' | 'changes_json' | 'created_at'
  >[];
  const batchRows = db
    .prepare(
      'SELECT id, proposal_id, model_id, applied_json, created_at FROM ai_batches WHERE user_id = ? AND undone_at IS NULL ORDER BY created_at DESC, rowid DESC LIMIT 10',
    )
    .all(userId) as Pick<
    BatchRow,
    'id' | 'proposal_id' | 'model_id' | 'applied_json' | 'created_at'
  >[];
  const enrichChanges = (rawJson: string): AiProposalChange[] => {
    const parsed = JSON.parse(rawJson) as AiProposalChange[];
    return parsed.map((change) => {
      const adapter = proposalAdapterFor(change.entityType);
      if (!adapter || change.operation || adapter.entityType === 'setting') return change;
      const name = adapter.entityName?.(change.entityId);
      return name ? { ...change, entityName: name } : change;
    });
  };
  const categoryName = db.prepare('SELECT name FROM categories WHERE id = ?');
  const withLabels = (changes: AiProposalChange[]): AiProposalChange[] =>
    changes.map((change) => {
      const ids = [change.record?.category_id, change.record?.parent_id];
      if (change.field === 'category_id') ids.push(change.before, change.after);
      const labels: Record<string, string> = {};
      for (const id of ids) {
        if (typeof id !== 'string' || labels[id]) continue;
        const row = categoryName.get(id) as { name?: string } | undefined;
        if (row?.name) labels[id] = row.name;
      }
      return Object.keys(labels).length > 0 ? { ...change, labels } : change;
    });
  // Customer data is only listed to someone who can still act on it.
  const visible = <T extends { changes: AiProposalChange[] }>(entry: T): boolean =>
    entry.changes.every((change) => {
      const adapter = proposalAdapterFor(change.entityType);
      return !adapter?.private || holdsAll(userId, adapter.requiredPermissions(change));
    });
  return {
    proposals: proposalRows
      .map((row) => ({
        id: row.id,
        modelId: row.model_id,
        status: row.status,
        createdAt: row.created_at,
        changes: withLabels(enrichChanges(row.changes_json)),
      }))
      .filter(visible),
    batches: batchRows
      .map((row) => ({
        id: row.id,
        proposalId: row.proposal_id,
        modelId: row.model_id,
        createdAt: row.created_at,
        changes: withLabels(enrichChanges(row.applied_json)),
      }))
      .filter(visible),
  };
}
