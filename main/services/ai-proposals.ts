import { randomUUID } from 'node:crypto';
import type { PermissionId } from '../../shared/permissions';
import type { DomainEventType } from '../../shared/domain-events';
import {
  AI_PROPOSAL_MAX_CHANGES,
  containsUnsupportedClaim,
  isAiToolId,
  type AiProposalChange,
  type AiToolId,
} from '../../shared/ai';
import { TABLE_QR_LIMITS, normalizeTableQrDesign } from '../../shared/table-qr';
import { getDatabase, now } from '../db';
import { hasPermission } from './authorization';
import { recordAudit } from './audit-log';
import { validateImageUrl } from '../routes/products';
import { readTableQrDesign } from './table-qr';
import { AiError } from './ai-error';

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
};

const WRITE_TOOL_TARGETS: Readonly<
  Partial<Record<AiToolId, Readonly<Partial<Record<'product' | 'setting', ReadonlySet<string>>>>>>
> = {
  'catalog.describe': { product: new Set(['description']) },
  'catalog.propose': { product: new Set(['name', 'description', 'is_available']) },
  'images.propose': { product: new Set(['image_url']) },
  'settings.text.propose': { setting: new Set(['receipt_footer', 'qr_card_text']) },
};

const ENTITY_REQUIRED_PERMISSION: Readonly<Record<'product' | 'setting', PermissionId>> = {
  product: 'catalog.manage',
  setting: 'settings.manage',
};

const PRODUCT_FIELDS = new Set(['name', 'description', 'is_available', 'image_url']);
const SETTING_FIELDS = new Set(['receipt_footer', 'qr_card_text']);
const TABLE_QR_DESIGN_KEY = 'table_qr_design';
const RECEIPT_FOOTER_KEY = 'bill_footer_message';

type InverseProposalChange = AiProposalChange & {
  priorAiGenerated?: number;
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

type ProductRow = {
  id: string;
  name: string;
  description: string | null;
  price: number;
  is_active: number;
  image_url: string | null;
  ai_generated_image: number;
  dietary_tags: string | null;
  tags: string | null;
  updated_at: string | null;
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

function assertChangeAllowed(userId: string, change: AiProposalChange): void {
  assertAiToolAllowed(userId, change.tool);
  const allowedFields = WRITE_TOOL_TARGETS[change.tool]?.[change.entityType];
  if (!allowedFields || !allowedFields.has(change.field)) {
    throw new AiError(
      403,
      `Prohibited AI tool target: ${change.tool} cannot modify ${change.entityType}.${change.field}`,
    );
  }
  const requiredEntityPermission = ENTITY_REQUIRED_PERMISSION[change.entityType];
  if (!hasPermission(userId, requiredEntityPermission)) {
    throw new AiError(403, 'The requesting user does not have permission for this target');
  }
}

function isPrimitiveOrNull(value: unknown): value is string | number | boolean | null {
  return (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'number' ||
    typeof value === 'boolean'
  );
}

function normalizeAvailability(value: unknown, label: string): number {
  if (value === 0 || value === false) return 0;
  if (value === 1 || value === true) return 1;
  throw new AiError(400, `${label} must be 0, 1, or a boolean`);
}

function normalizeBeforeValue(
  field: AiProposalChange['field'],
  raw: unknown,
): string | number | null {
  if (raw === undefined || raw === null) return null;
  if (!isPrimitiveOrNull(raw)) throw new AiError(400, `Invalid before value for ${field}`);
  if (field === 'is_available') return normalizeAvailability(raw, 'before');
  if (typeof raw !== 'string') throw new AiError(400, `Invalid before value for ${field}`);
  return raw;
}

function normalizeAfterValue(
  field: AiProposalChange['field'],
  raw: unknown,
): string | number | null {
  if (raw !== undefined && raw !== null && !isPrimitiveOrNull(raw)) {
    throw new AiError(400, `Invalid after value for ${field}`);
  }
  switch (field) {
    case 'name': {
      if (typeof raw !== 'string')
        throw new AiError(400, 'Product name must be a non-empty string');
      const trimmed = raw.trim();
      if (!trimmed || trimmed.length > 200) {
        throw new AiError(400, 'Product name must be 1-200 characters');
      }
      return trimmed;
    }
    case 'description': {
      if (raw === undefined || raw === null) return null;
      if (typeof raw !== 'string') throw new AiError(400, 'Product description must be a string');
      if (raw.length > 2000) {
        throw new AiError(400, 'Product description must be at most 2000 characters');
      }
      return raw;
    }
    case 'is_available':
      return normalizeAvailability(raw, 'is_available');
    case 'image_url': {
      if (raw === undefined || raw === null) return null;
      if (typeof raw !== 'string') throw new AiError(400, 'Product image must be a string or null');
      const result = validateImageUrl(raw);
      if (!result.valid) throw new AiError(400, result.error || 'Invalid product image');
      return raw;
    }
    case 'receipt_footer': {
      if (raw === undefined || raw === null) return '';
      if (typeof raw !== 'string') throw new AiError(400, 'Receipt footer must be a string');
      if (raw.length > 1000) {
        throw new AiError(400, 'Receipt footer must be at most 1000 characters');
      }
      return raw;
    }
    case 'qr_card_text': {
      if (raw === undefined || raw === null) return '';
      if (typeof raw !== 'string') throw new AiError(400, 'QR card text must be a string');
      if (raw.length > TABLE_QR_LIMITS.text) {
        throw new AiError(400, `QR card text must be at most ${TABLE_QR_LIMITS.text} characters`);
      }
      return raw;
    }
  }
}

function normalizeChange(raw: unknown): AiProposalChange {
  if (!raw || typeof raw !== 'object') throw new AiError(400, 'Invalid proposal change');
  const item = raw as Record<string, unknown>;
  if (!isAiToolId(item.tool)) throw new AiError(403, 'Unknown or prohibited AI tool');
  if (item.entityType !== 'product' && item.entityType !== 'setting') {
    throw new AiError(400, 'Invalid proposal change');
  }
  const field = typeof item.field === 'string' ? item.field : '';
  if (item.entityType === 'product' && !PRODUCT_FIELDS.has(field)) {
    throw new AiError(400, 'Unsupported product field');
  }
  if (item.entityType === 'setting' && !SETTING_FIELDS.has(field)) {
    throw new AiError(400, 'Unsupported setting field');
  }
  const allowedFields = WRITE_TOOL_TARGETS[item.tool]?.[item.entityType];
  if (!allowedFields || !allowedFields.has(field)) {
    throw new AiError(
      403,
      `Prohibited AI tool target: ${item.tool} cannot modify ${item.entityType}.${field}`,
    );
  }
  const typedField = field as AiProposalChange['field'];
  const id =
    item.id === undefined
      ? randomUUID()
      : typeof item.id === 'string' && item.id.trim() && item.id.length <= 128
        ? item.id.trim()
        : (() => {
            throw new AiError(400, 'Invalid change id');
          })();
  const entityId =
    item.entityType === 'setting'
      ? typedField
      : typeof item.entityId === 'string' && item.entityId.trim() && item.entityId.length <= 128
        ? item.entityId.trim()
        : (() => {
            throw new AiError(400, 'Product entityId is required');
          })();
  if (
    item.expectedUpdatedAt !== undefined &&
    item.expectedUpdatedAt !== null &&
    typeof item.expectedUpdatedAt !== 'string'
  ) {
    throw new AiError(400, 'Invalid expectedUpdatedAt');
  }
  return {
    id,
    tool: item.tool,
    entityType: item.entityType,
    entityId,
    field: typedField,
    before: normalizeBeforeValue(typedField, item.before),
    after: normalizeAfterValue(typedField, item.after),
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
    const targetKey = `${change.entityType}:${change.entityId}:${change.field}`;
    if (seenTargets.has(targetKey)) {
      throw new AiError(400, `Duplicate target in proposal: ${targetKey}`);
    }
    seenTargets.add(targetKey);
  }
}

function loadActiveProduct(productId: string): ProductRow {
  const row = getDatabase()
    .prepare(
      'SELECT id, name, description, price, is_active, image_url, ai_generated_image, dietary_tags, tags, updated_at FROM products WHERE id = ? AND deleted_at IS NULL',
    )
    .get(productId) as ProductRow | undefined;
  if (!row) throw new AiError(409, `Product ${productId} no longer exists`);
  return row;
}

function productFacts(product: ProductRow): string[] {
  const facts = [product.name, product.description || ''];
  for (const rawJson of [product.dietary_tags, product.tags]) {
    if (!rawJson) continue;
    try {
      const parsed = JSON.parse(rawJson);
      if (Array.isArray(parsed)) {
        for (const entry of parsed) if (typeof entry === 'string') facts.push(entry);
      } else if (typeof parsed === 'string') {
        facts.push(parsed);
      }
    } catch {
      facts.push(rawJson);
    }
  }
  return facts;
}

function assertSafeClaims(change: AiProposalChange): void {
  if (
    change.field === 'name' ||
    change.field === 'description' ||
    change.field === 'receipt_footer' ||
    change.field === 'qr_card_text'
  ) {
    const facts =
      change.entityType === 'product'
        ? productFacts(loadActiveProduct(change.entityId))
        : [String(current(change).value ?? '')];
    if (containsUnsupportedClaim(String(change.after ?? ''), facts)) {
      throw new AiError(
        400,
        'Generated text contains an unverified dietary, allergen, nutrition, origin, or health claim',
      );
    }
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
  for (const change of changes) {
    assertChangeAllowed(userId, change);
    assertSafeClaims(change);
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

function current(change: AiProposalChange): {
  value: string | number | null;
  updatedAt: string | null;
  entityName?: string;
  priorAiGenerated?: number;
} {
  const db = getDatabase();
  if (change.entityType === 'product') {
    const row = loadActiveProduct(change.entityId);
    const value =
      change.field === 'name'
        ? row.name
        : change.field === 'description'
          ? row.description
          : change.field === 'is_available'
            ? row.is_active
            : row.image_url;
    return {
      value: value ?? null,
      updatedAt: row.updated_at ?? null,
      entityName: row.name,
      priorAiGenerated: row.ai_generated_image ? 1 : 0,
    };
  }
  if (change.field === 'qr_card_text') {
    const row = db
      .prepare('SELECT updated_at FROM settings WHERE key = ?')
      .get(TABLE_QR_DESIGN_KEY) as { updated_at: string | null } | undefined;
    return {
      value: readTableQrDesign().footer,
      updatedAt: row?.updated_at ?? null,
    };
  }
  const row = db
    .prepare('SELECT value, updated_at FROM settings WHERE key = ?')
    .get(RECEIPT_FOOTER_KEY) as { value: string | null; updated_at: string | null } | undefined;
  return { value: row?.value ?? null, updatedAt: row?.updated_at ?? null };
}

function writeChange(
  change: AiProposalChange,
  value: string | number | null,
  userId: string,
  modelId: string,
  batchId: string,
  ts: string,
  options: { operation: 'apply' | 'undo'; aiGenerated: number; recordVersion: boolean },
): { updatedAt: string } {
  const db = getDatabase();
  if (change.entityType === 'product') {
    const product = loadActiveProduct(change.entityId);
    let result: { changes: number };
    if (change.field === 'image_url') {
      if (options.recordVersion && product.image_url) {
        db.prepare(
          'INSERT INTO product_image_versions (id,product_id,image_url,created_at) VALUES (?,?,?,?)',
        ).run(randomUUID(), change.entityId, product.image_url, ts);
        db.prepare(
          'DELETE FROM product_image_versions WHERE product_id = ? AND id NOT IN (SELECT id FROM product_image_versions WHERE product_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 3)',
        ).run(change.entityId, change.entityId);
      }
      const nextAiFlag = value
        ? options.aiGenerated
          ? 1
          : 0
        : options.operation === 'undo'
          ? options.aiGenerated
            ? 1
            : 0
          : 0;
      result = db
        .prepare(
          'UPDATE products SET image_url = ?, ai_generated_image = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL',
        )
        .run(value, nextAiFlag, ts, change.entityId);
    } else if (change.field === 'name') {
      result = db
        .prepare('UPDATE products SET name = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL')
        .run(value, ts, change.entityId);
    } else if (change.field === 'description') {
      result = db
        .prepare(
          'UPDATE products SET description = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL',
        )
        .run(value, ts, change.entityId);
    } else {
      result = db
        .prepare(
          'UPDATE products SET is_active = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL',
        )
        .run(value, ts, change.entityId);
    }
    if (result.changes !== 1) {
      throw new AiError(409, `Product ${change.entityId} no longer exists`);
    }
    const availabilityChanged =
      change.field === 'is_available' && Number(product.is_active) !== Number(value);
    const nextIsActive =
      change.field === 'is_available' ? Boolean(value) : Boolean(product.is_active);
    const events: DomainEventType[] = ['menu.product.updated'];
    if (availabilityChanged) events.push('menu.product.availability_changed');
    recordAudit({
      db,
      action: availabilityChanged ? 'product.availability_changed' : 'product.updated',
      entityId: change.entityId,
      entityName: change.field === 'name' && typeof value === 'string' ? value : product.name,
      before: { [change.field]: change.before },
      after: { [change.field]: value },
      details: {
        source: 'ai',
        batch_id: batchId,
        model_id: modelId,
        operation: options.operation,
      },
      actor: { type: 'staff', id: userId },
      source: 'ai',
      events,
      eventData: { price: product.price, is_active: nextIsActive },
    });
    return { updatedAt: ts };
  }

  if (change.field === 'qr_card_text') {
    const design = readTableQrDesign();
    const updatedDesign = normalizeTableQrDesign({
      ...design,
      footer: String(value ?? ''),
    });
    db.prepare(
      'INSERT INTO settings (key,value,updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at',
    ).run(TABLE_QR_DESIGN_KEY, JSON.stringify(updatedDesign), ts);
    recordAudit({
      db,
      action: 'settings.updated',
      entityId: TABLE_QR_DESIGN_KEY,
      before: { qr_card_text: change.before },
      after: { qr_card_text: updatedDesign.footer },
      details: {
        source: 'ai',
        batch_id: batchId,
        model_id: modelId,
        operation: options.operation,
      },
      actor: { type: 'staff', id: userId },
      source: 'ai',
      events: null,
    });
    return { updatedAt: ts };
  }

  db.prepare(
    'INSERT INTO settings (key,value,updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at',
  ).run(RECEIPT_FOOTER_KEY, String(value ?? ''), ts);
  recordAudit({
    db,
    action: 'settings.updated',
    entityId: RECEIPT_FOOTER_KEY,
    before: { value: change.before },
    after: { value: String(value ?? '') },
    details: {
      source: 'ai',
      batch_id: batchId,
      model_id: modelId,
      operation: options.operation,
    },
    actor: { type: 'staff', id: userId },
    source: 'ai',
    events: null,
  });
  return { updatedAt: ts };
}

function entityVersionKey(change: AiProposalChange): string {
  if (change.entityType === 'product') return `product:${change.entityId}`;
  return `setting:${change.field === 'qr_card_text' ? TABLE_QR_DESIGN_KEY : RECEIPT_FOOTER_KEY}`;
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

    const snapshots = new Map<string, ReturnType<typeof current>>();
    const preApplyUpdatedAt = new Map<string, string | null>();
    for (const change of changes) {
      assertChangeAllowed(userId, change);
      assertSafeClaims(change);
      const actual = current(change);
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
      preApplyUpdatedAt.set(entityVersionKey(change), actual.updatedAt);
    }

    const batchId = randomUUID();
    const batchTs = now();
    const inverse: InverseProposalChange[] = [];
    for (const change of changes) {
      const prior = snapshots.get(change.id);
      const written = writeChange(change, change.after, userId, row.model_id, batchId, batchTs, {
        operation: 'apply',
        aiGenerated: change.after ? 1 : 0,
        recordVersion: true,
      });
      inverse.push({
        ...change,
        before: change.after,
        after: change.before,
        expectedUpdatedAt: written.updatedAt,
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
      JSON.stringify(changes),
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
    const key = entityVersionKey(change);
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
      const actual = current(change);
      if (
        JSON.stringify(actual.value) !== JSON.stringify(change.before) ||
        (change.expectedUpdatedAt !== null && actual.updatedAt !== change.expectedUpdatedAt)
      ) {
        throw new AiError(
          409,
          `Cannot undo: ${change.entityType} ${change.entityId} changed afterwards`,
        );
      }
      preUndoUpdatedAt.set(entityVersionKey(change), actual.updatedAt);
    }
    const batchTs = now();
    for (const change of inverse) {
      writeChange(change, change.after, userId, row.model_id, batchId, batchTs, {
        operation: 'undo',
        aiGenerated: change.priorAiGenerated ?? 0,
        recordVersion: false,
      });
    }
    refreshPendingProposalTimestamps(db, row.proposal_id, userId, preUndoUpdatedAt, batchTs);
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
  const nameLookup = db.prepare('SELECT name FROM products WHERE id = ?');
  const enrichChanges = (rawJson: string): AiProposalChange[] => {
    const parsed = JSON.parse(rawJson) as AiProposalChange[];
    return parsed.map((change) => {
      if (change.entityType !== 'product') return change;
      const productRow = nameLookup.get(change.entityId) as { name?: string } | undefined;
      return productRow?.name ? { ...change, entityName: productRow.name } : change;
    });
  };
  return {
    proposals: proposalRows.map((row) => ({
      id: row.id,
      modelId: row.model_id,
      status: row.status,
      createdAt: row.created_at,
      changes: enrichChanges(row.changes_json),
    })),
    batches: batchRows.map((row) => ({
      id: row.id,
      proposalId: row.proposal_id,
      modelId: row.model_id,
      createdAt: row.created_at,
      changes: enrichChanges(row.applied_json),
    })),
  };
}
