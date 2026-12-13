import type { AiProposalRecord, AiToolId } from '../../../../shared/ai';
import { containsUnsupportedClaim } from '../../../../shared/ai';
import { getDatabase } from '../../../db';
import { AiError } from '../../ai-error';
import { recordAudit } from '../../audit-log';
import {
  CategoryInputError,
  createCategoryRecord,
  findDuplicateSiblingCategory,
  updateCategoryRecord,
} from '../../category-writes';
import {
  auditSource,
  isPrimitiveOrNull,
  matchesCreatedRecord,
  normalizeAvailability,
  readRecordObject,
  readText,
} from './shared';
import type { ProposalAdapter, ProposalValue } from './types';

type CategoryRow = {
  id: string;
  name: string;
  description: string | null;
  parent_id: string | null;
  is_active: number;
  updated_at: string | null;
};

const EDIT_FIELDS = new Set(['name', 'description', 'is_available']);
const CREATE_KEYS = new Set(['name', 'description', 'parent_id']);
const CLAIM_MESSAGE =
  'Generated text contains an unverified dietary, allergen, nutrition, origin, or health claim';

function loadActiveCategory(categoryId: string): CategoryRow {
  const row = getDatabase()
    .prepare(
      'SELECT id, name, description, parent_id, is_active, updated_at FROM categories WHERE id = ? AND deleted_at IS NULL',
    )
    .get(categoryId) as CategoryRow | undefined;
  if (!row) throw new AiError(409, `Category ${categoryId} no longer exists`);
  return row;
}

function fromInput<T>(run: () => T): T {
  try {
    return run();
  } catch (error) {
    if (error instanceof CategoryInputError) throw new AiError(error.status, error.message);
    throw error;
  }
}

function normalizeRecord(tool: AiToolId, raw: unknown) {
  if (tool !== 'catalog.category.create') {
    throw new AiError(403, `Prohibited AI tool target: ${tool} cannot create category records`);
  }
  const item = readRecordObject(raw, CREATE_KEYS, 'Category');
  const name = readText(item.name, 'Category name', 200, { required: true })!;
  const description = readText(item.description, 'Category description', 2000);
  if (description && containsUnsupportedClaim(description, [name])) {
    throw new AiError(400, CLAIM_MESSAGE);
  }
  const parentId = readText(item.parent_id, 'parent_id', 128);
  if (parentId) {
    const parent = getDatabase()
      .prepare('SELECT id FROM categories WHERE id = ? AND deleted_at IS NULL AND is_active = 1')
      .get(parentId);
    if (!parent) throw new AiError(400, 'Parent category not found or inactive');
  }
  if (findDuplicateSiblingCategory(getDatabase(), name, parentId)) {
    throw new AiError(400, 'A category with this name already exists there');
  }
  return { name, description, parent_id: parentId } satisfies AiProposalRecord;
}

function normalizeAfter(field: string, raw: unknown): ProposalValue {
  if (raw !== undefined && raw !== null && !isPrimitiveOrNull(raw)) {
    throw new AiError(400, `Invalid after value for ${field}`);
  }
  if (field === 'name') return readText(raw, 'Category name', 200, { required: true });
  if (field === 'description') return readText(raw, 'Category description', 2000);
  return normalizeAvailability(raw, 'is_available');
}

export const categoryAdapter: ProposalAdapter = {
  entityType: 'category',
  allowsTarget: (tool, field) =>
    (tool === 'catalog.category.update' && EDIT_FIELDS.has(field)) ||
    (tool === 'catalog.category.create' && field === 'record'),
  isKnownField: (field) => EDIT_FIELDS.has(field) || field === 'record',
  requiredPermissions: () => ['catalog.manage'],
  normalizeRecord,
  normalizeEdit(item, field) {
    const entityId =
      typeof item.entityId === 'string' && item.entityId.trim() && item.entityId.length <= 128
        ? item.entityId.trim()
        : null;
    if (!entityId) throw new AiError(400, 'Category entityId is required');
    let before: ProposalValue = null;
    if (item.before !== undefined && item.before !== null) {
      if (!isPrimitiveOrNull(item.before) || typeof item.before === 'boolean') {
        throw new AiError(400, `Invalid before value for ${field}`);
      }
      before =
        field === 'is_available' ? normalizeAvailability(item.before, 'before') : item.before;
    }
    return { entityId, before, after: normalizeAfter(field, item.after) };
  },
  assertSafeClaims(change) {
    if (change.field !== 'description') return;
    const category = loadActiveCategory(change.entityId);
    if (
      containsUnsupportedClaim(String(change.after ?? ''), [
        category.name,
        category.description ?? '',
      ])
    ) {
      throw new AiError(400, CLAIM_MESSAGE);
    }
  },
  current(change) {
    const row = loadActiveCategory(change.entityId);
    const value =
      change.field === 'name'
        ? row.name
        : change.field === 'description'
          ? row.description
          : row.is_active;
    return { value: value ?? null, updatedAt: row.updated_at ?? null, entityName: row.name };
  },
  versionKey: (change) => `category:${change.entityId}`,
  entityName: (entityId) =>
    (
      getDatabase().prepare('SELECT name FROM categories WHERE id = ?').get(entityId) as
        | { name?: string }
        | undefined
    )?.name,
  write(change, value, ctx) {
    const db = getDatabase();
    loadActiveCategory(change.entityId);
    const body =
      change.field === 'is_available'
        ? { is_active: Number(value) === 1 }
        : { [change.field]: value };
    fromInput(() => updateCategoryRecord(db, change.entityId, body, auditSource(ctx)));
    // Every edit of one batch shares a version stamp, so the batch can be undone as a whole.
    db.prepare('UPDATE categories SET updated_at = ? WHERE id = ?').run(
      ctx.timestamp,
      change.entityId,
    );
    return { updatedAt: ctx.timestamp };
  },
  create(change, ctx) {
    const record = change.record ?? {};
    const db = getDatabase();
    const id = fromInput(() =>
      createCategoryRecord(
        db,
        {
          name: record.name,
          description: record.description ?? undefined,
          parent_id: record.parent_id ?? undefined,
        },
        auditSource(ctx),
      ),
    );
    const row = db.prepare('SELECT name, updated_at FROM categories WHERE id = ?').get(id) as {
      name: string;
      updated_at: string;
    };
    return { entityId: id, updatedAt: row.updated_at, entityName: row.name };
  },
  assertArchivable(change) {
    const db = getDatabase();
    const row = db
      .prepare(
        'SELECT name, description, parent_id, is_active, updated_at FROM categories WHERE id = ? AND deleted_at IS NULL',
      )
      .get(change.entityId) as Record<string, unknown> | undefined;
    if (
      !row ||
      row.updated_at !== change.expectedUpdatedAt ||
      Number(row.is_active) !== 1 ||
      !matchesCreatedRecord(row, change.record, {
        name: 'name',
        description: 'description',
        parent_id: 'parent_id',
      })
    ) {
      throw new AiError(409, `Cannot undo: category ${change.entityId} changed afterwards`);
    }
    const used = db
      .prepare(
        `SELECT 1 FROM products WHERE category_id = ? AND deleted_at IS NULL
         UNION ALL SELECT 1 FROM categories WHERE parent_id = ? AND deleted_at IS NULL
         LIMIT 1`,
      )
      .get(change.entityId, change.entityId);
    if (used) {
      throw new AiError(409, 'Cannot undo: this category now has products or subcategories');
    }
  },
  archive(change, ctx) {
    const db = getDatabase();
    const category = loadActiveCategory(change.entityId);
    db.prepare('UPDATE categories SET deleted_at = ?, updated_at = ? WHERE id = ?').run(
      ctx.timestamp,
      ctx.timestamp,
      category.id,
    );
    recordAudit({
      db,
      action: 'category.archived',
      entityId: category.id,
      entityName: category.name,
      details: { resolution: 'empty', product_count: 0, ...auditSource(ctx).auditDetails },
      actor: { type: 'staff', id: ctx.userId },
      source: 'ai',
    });
  },
};
