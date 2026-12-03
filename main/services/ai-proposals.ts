import { randomUUID } from 'node:crypto';
import type { PermissionId } from '../../shared/permissions';
import {
  AI_PROPOSAL_MAX_CHANGES,
  containsUnsupportedClaim,
  isAiToolId,
  type AiProposalChange,
  type AiToolId,
} from '../../shared/ai';
import { getDatabase, now } from '../db';
import { hasPermission } from './authorization';
import { recordAudit } from './audit-log';
import { validateImageUrl } from '../routes/products';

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

const PRODUCT_FIELDS = new Set(['name', 'description', 'is_available', 'image_url']);
const SETTING_FIELDS = new Map([
  ['receipt_footer', 'bill_footer_message'],
  ['qr_card_text', 'table_qr_card_text'],
]);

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
  if (!isAiToolId(tool)) throw new Error('Unknown or prohibited AI tool');
  if (!hasPermission(userId, 'ai.use') || !hasPermission(userId, TOOL_PERMISSIONS[tool]))
    throw new Error('The requesting user does not have permission for this tool');
}

function normalizeChange(raw: any): AiProposalChange {
  if (!raw || !isAiToolId(raw.tool) || !['product', 'setting'].includes(raw.entityType))
    throw new Error('Invalid proposal change');
  const field = String(raw.field || '');
  if (raw.entityType === 'product' && !PRODUCT_FIELDS.has(field))
    throw new Error('Unsupported product field');
  if (raw.entityType === 'setting' && !SETTING_FIELDS.has(field))
    throw new Error('Unsupported setting field');
  return {
    id: String(raw.id || randomUUID()),
    tool: raw.tool,
    entityType: raw.entityType,
    entityId: String(raw.entityId || ''),
    field: field as AiProposalChange['field'],
    before: raw.before ?? null,
    after: raw.after ?? null,
    expectedUpdatedAt: typeof raw.expectedUpdatedAt === 'string' ? raw.expectedUpdatedAt : null,
  };
}

export function createProposal(
  userId: string,
  input: { runId?: string; modelId?: string; changes?: unknown[] },
): string {
  if (
    !Array.isArray(input.changes) ||
    input.changes.length === 0 ||
    input.changes.length > AI_PROPOSAL_MAX_CHANGES
  )
    throw new Error(`A proposal must contain 1-${AI_PROPOSAL_MAX_CHANGES} changes`);
  const changes = input.changes.map(normalizeChange);
  for (const change of changes) {
    assertAiToolAllowed(userId, change.tool);
    if (
      (change.field === 'name' || change.field === 'description') &&
      containsUnsupportedClaim(String(change.after || ''), [String(change.before || '')])
    )
      throw new Error(
        'Generated text contains an unverified dietary, allergen, nutrition, origin, or health claim',
      );
    if (change.field === 'image_url') {
      const result = validateImageUrl(change.after);
      if (!result.valid) throw new Error(result.error);
    }
  }
  const id = randomUUID();
  getDatabase()
    .prepare(
      'INSERT INTO ai_proposals (id,user_id,run_id,model_id,status,changes_json,created_at) VALUES (?,?,?,?,?,?,?)',
    )
    .run(
      id,
      userId,
      String(input.runId || randomUUID()),
      String(input.modelId || 'unknown').slice(0, 120),
      'pending',
      JSON.stringify(changes),
      now(),
    );
  return id;
}

function current(change: AiProposalChange): { value: any; updatedAt: string | null } {
  const db = getDatabase();
  if (change.entityType === 'product') {
    const row = db
      .prepare(`SELECT ${change.field} AS value, updated_at FROM products WHERE id = ?`)
      .get(change.entityId) as any;
    if (!row) throw new Error(`Product ${change.entityId} no longer exists`);
    return { value: row.value, updatedAt: row.updated_at ?? null };
  }
  const key = SETTING_FIELDS.get(change.field)!;
  const row = db.prepare('SELECT value, updated_at FROM settings WHERE key = ?').get(key) as any;
  return { value: row?.value ?? null, updatedAt: row?.updated_at ?? null };
}

function write(
  change: AiProposalChange,
  value: any,
  userId: string,
  modelId: string,
  batchId: string,
): void {
  const db = getDatabase();
  if (change.entityType === 'product') {
    if (change.field === 'image_url') {
      const old = db
        .prepare('SELECT image_url FROM products WHERE id = ?')
        .get(change.entityId) as { image_url: string | null };
      if (old?.image_url) {
        db.prepare(
          'INSERT INTO product_image_versions (id,product_id,image_url,created_at) VALUES (?,?,?,?)',
        ).run(randomUUID(), change.entityId, old.image_url, now());
        db.prepare(
          'DELETE FROM product_image_versions WHERE product_id = ? AND id NOT IN (SELECT id FROM product_image_versions WHERE product_id = ? ORDER BY created_at DESC LIMIT 3)',
        ).run(change.entityId, change.entityId);
      }
      db.prepare(
        'UPDATE products SET image_url = ?, ai_generated_image = 1, updated_at = ? WHERE id = ?',
      ).run(value, now(), change.entityId);
    } else
      db.prepare(`UPDATE products SET ${change.field} = ?, updated_at = ? WHERE id = ?`).run(
        value,
        now(),
        change.entityId,
      );
    recordAudit({
      db,
      action: 'product.updated',
      entityId: change.entityId,
      before: { [change.field]: change.before },
      after: { [change.field]: value },
      details: { source: 'ai', batch_id: batchId, model_id: modelId },
      actor: { type: 'staff', id: userId },
      source: 'ai',
    });
  } else {
    const key = SETTING_FIELDS.get(change.field)!;
    db.prepare(
      'INSERT INTO settings (key,value,updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value,updated_at=excluded.updated_at',
    ).run(key, String(value ?? ''), now());
    recordAudit({
      db,
      action: 'settings.updated',
      entityId: key,
      before: { value: change.before },
      after: { value },
      details: { source: 'ai', batch_id: batchId, model_id: modelId },
      actor: { type: 'staff', id: userId },
      source: 'ai',
      events: null,
    });
  }
}

export function applyProposal(userId: string, proposalId: string, selectedIds?: string[]): string {
  const db = getDatabase();
  return db.transaction(() => {
    const row = db
      .prepare('SELECT * FROM ai_proposals WHERE id = ? AND user_id = ?')
      .get(proposalId, userId) as any;
    if (!row || row.status !== 'pending') throw new Error('Proposal is not available');
    const all = JSON.parse(row.changes_json) as AiProposalChange[];
    const changes = selectedIds?.length
      ? all.filter((change) => selectedIds.includes(change.id))
      : all;
    if (!changes.length) throw new Error('Select at least one change');
    for (const change of changes) {
      assertAiToolAllowed(userId, change.tool);
      const actual = current(change);
      if (
        actual.updatedAt !== change.expectedUpdatedAt ||
        JSON.stringify(actual.value) !== JSON.stringify(change.before)
      )
        throw new Error(
          `Conflict: ${change.entityType} ${change.entityId} changed after this proposal`,
        );
    }
    const batchId = randomUUID();
    for (const change of changes) write(change, change.after, userId, row.model_id, batchId);
    const inverse = changes.map((change) => ({
      ...change,
      before: change.after,
      after: change.before,
      expectedUpdatedAt: null,
    }));
    db.prepare(
      'INSERT INTO ai_batches (id,proposal_id,user_id,model_id,inverse_json,applied_json,created_at) VALUES (?,?,?,?,?,?,?)',
    ).run(
      batchId,
      proposalId,
      userId,
      row.model_id,
      JSON.stringify(inverse),
      JSON.stringify(changes),
      now(),
    );
    db.prepare("UPDATE ai_proposals SET status='applied', applied_at=? WHERE id=?").run(
      now(),
      proposalId,
    );
    return batchId;
  })();
}

export function undoBatch(userId: string, batchId: string): void {
  const db = getDatabase();
  db.transaction(() => {
    const row = db
      .prepare('SELECT * FROM ai_batches WHERE id=? AND user_id=?')
      .get(batchId, userId) as any;
    if (!row || row.undone_at) throw new Error('AI batch is not available to undo');
    const inverse = JSON.parse(row.inverse_json) as AiProposalChange[];
    for (const change of inverse) {
      assertAiToolAllowed(userId, change.tool);
      if (JSON.stringify(current(change).value) !== JSON.stringify(change.before))
        throw new Error(`Cannot undo: ${change.entityType} ${change.entityId} changed afterwards`);
    }
    for (const change of inverse) write(change, change.after, userId, row.model_id, batchId);
    db.prepare('UPDATE ai_batches SET undone_at=? WHERE id=?').run(now(), batchId);
  })();
}
