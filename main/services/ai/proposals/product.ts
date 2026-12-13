import { randomUUID } from 'node:crypto';
import type { AiProposalRecord, AiToolId } from '../../../../shared/ai';
import { containsUnsupportedClaim } from '../../../../shared/ai';
import type { DomainEventType } from '../../../../shared/domain-events';
import { getDatabase } from '../../../db';
import {
  createProductRecord,
  ProductInputError,
  validateCategoryId,
  validateImageUrl,
} from '../../../routes/products';
import { AiError } from '../../ai-error';
import { recordAudit } from '../../audit-log';
import {
  auditSource,
  isPrimitiveOrNull,
  matchesCreatedRecord,
  normalizeAvailability,
  readRecordObject,
  readText,
} from './shared';
import type { NormalizedEdit, ProposalAdapter, ProposalValue } from './types';

type ProductRow = {
  id: string;
  name: string;
  description: string | null;
  price: number;
  is_active: number;
  category_id: string | null;
  image_url: string | null;
  ai_generated_image: number;
  dietary_tags: string | null;
  tags: string | null;
  updated_at: string | null;
};

const EDIT_FIELDS = new Set(['name', 'description', 'is_available', 'image_url', 'category_id']);

/** Edits each tool may propose. Money, tax, cost, stock and discounts are never listed. */
const TOOL_FIELDS: Partial<Record<AiToolId, ReadonlySet<string>>> = {
  'catalog.describe': new Set(['description']),
  'catalog.propose': new Set(['name', 'description', 'is_available']),
  'images.propose': new Set(['image_url']),
  'catalog.product.update': new Set(['name', 'description', 'is_available', 'category_id']),
  'catalog.product.create': new Set(['record']),
};

const CREATE_KEYS = new Set(['name', 'price', 'description', 'category_id', 'is_available']);
const CLAIM_MESSAGE =
  'Generated text contains an unverified dietary, allergen, nutrition, origin, or health claim';

function loadActiveProduct(productId: string): ProductRow {
  const row = getDatabase()
    .prepare(
      'SELECT id, name, description, price, is_active, category_id, image_url, ai_generated_image, dietary_tags, tags, updated_at FROM products WHERE id = ? AND deleted_at IS NULL',
    )
    .get(productId) as ProductRow | undefined;
  if (!row) throw new AiError(409, `Product ${productId} no longer exists`);
  return row;
}

export function productFacts(
  product: Pick<ProductRow, 'name' | 'description' | 'dietary_tags' | 'tags'>,
): string[] {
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

function assertCategoryUsable(categoryId: string | null): void {
  const problem = validateCategoryId(getDatabase(), categoryId);
  if (problem) throw new AiError(400, problem);
}

function normalizeRecord(tool: AiToolId, raw: unknown): AiProposalRecord {
  if (tool !== 'catalog.product.create') {
    throw new AiError(403, `Prohibited AI tool target: ${tool} cannot create product records`);
  }
  const item = readRecordObject(raw, CREATE_KEYS, 'Product');
  const name = readText(item.name, 'Product name', 200, { required: true })!;
  // A price is always a figure the user stated: never absent, negative or non-finite.
  if (typeof item.price !== 'number' || !Number.isFinite(item.price) || item.price < 0) {
    throw new AiError(400, 'A product price is required and must be a finite number, not below 0');
  }
  const description = readText(item.description, 'Product description', 2000);
  if (description && containsUnsupportedClaim(description, [name])) {
    throw new AiError(400, CLAIM_MESSAGE);
  }
  const categoryId = readText(item.category_id, 'category_id', 128);
  assertCategoryUsable(categoryId);
  const available =
    item.is_available === undefined ? 1 : normalizeAvailability(item.is_available, 'is_available');
  return {
    name,
    price: item.price,
    description,
    category_id: categoryId,
    is_available: available,
  };
}

function normalizeAfter(field: string, raw: unknown): ProposalValue {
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
    case 'category_id': {
      const categoryId = readText(raw, 'category_id', 128);
      assertCategoryUsable(categoryId);
      return categoryId;
    }
    default: {
      if (raw === undefined || raw === null) return null;
      if (typeof raw !== 'string') throw new AiError(400, 'Product image must be a string or null');
      const result = validateImageUrl(raw);
      if (!result.valid) throw new AiError(400, result.error || 'Invalid product image');
      return raw;
    }
  }
}

function normalizeBefore(field: string, raw: unknown): ProposalValue {
  if (raw === undefined || raw === null) return null;
  if (!isPrimitiveOrNull(raw)) throw new AiError(400, `Invalid before value for ${field}`);
  if (field === 'is_available') return normalizeAvailability(raw, 'before');
  if (typeof raw !== 'string') throw new AiError(400, `Invalid before value for ${field}`);
  return raw;
}

function columnFor(
  field: string,
): 'name' | 'description' | 'is_active' | 'category_id' | 'image_url' {
  switch (field) {
    case 'name':
    case 'description':
    case 'category_id':
    case 'image_url':
      return field;
    default:
      return 'is_active';
  }
}

export const productAdapter: ProposalAdapter = {
  entityType: 'product',
  allowsTarget: (tool, field) => TOOL_FIELDS[tool]?.has(field) === true,
  isKnownField: (field) => EDIT_FIELDS.has(field) || field === 'record',
  requiredPermissions: () => ['catalog.manage'],
  normalizeRecord,
  normalizeEdit(item, field): NormalizedEdit {
    const entityId =
      typeof item.entityId === 'string' && item.entityId.trim() && item.entityId.length <= 128
        ? item.entityId.trim()
        : null;
    if (!entityId) throw new AiError(400, 'Product entityId is required');
    return {
      entityId,
      before: normalizeBefore(field, item.before),
      after: normalizeAfter(field, item.after),
    };
  },
  assertSafeClaims(change) {
    if (change.field !== 'name' && change.field !== 'description') return;
    const facts = productFacts(loadActiveProduct(change.entityId));
    if (containsUnsupportedClaim(String(change.after ?? ''), facts)) {
      throw new AiError(400, CLAIM_MESSAGE);
    }
  },
  current(change) {
    const row = loadActiveProduct(change.entityId);
    return {
      value: row[columnFor(change.field)] ?? null,
      updatedAt: row.updated_at ?? null,
      entityName: row.name,
      priorAiGenerated: row.ai_generated_image ? 1 : 0,
    };
  },
  versionKey: (change) => `product:${change.entityId}`,
  entityName: (entityId) =>
    (
      getDatabase().prepare('SELECT name FROM products WHERE id = ?').get(entityId) as
        | { name?: string }
        | undefined
    )?.name,
  write(change, value, ctx) {
    const db = getDatabase();
    const product = loadActiveProduct(change.entityId);
    const ts = ctx.timestamp;
    let result: { changes: number };
    if (change.field === 'image_url') {
      if (ctx.recordVersion && product.image_url) {
        db.prepare(
          'INSERT INTO product_image_versions (id,product_id,image_url,created_at) VALUES (?,?,?,?)',
        ).run(randomUUID(), change.entityId, product.image_url, ts);
        db.prepare(
          'DELETE FROM product_image_versions WHERE product_id = ? AND id NOT IN (SELECT id FROM product_image_versions WHERE product_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 3)',
        ).run(change.entityId, change.entityId);
      }
      const nextAiFlag = value || ctx.operation === 'undo' ? (ctx.aiGenerated ? 1 : 0) : 0;
      result = db
        .prepare(
          'UPDATE products SET image_url = ?, ai_generated_image = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL',
        )
        .run(value, nextAiFlag, ts, change.entityId);
    } else {
      result = db
        .prepare(
          `UPDATE products SET ${columnFor(change.field)} = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL`,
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
      details: auditSource(ctx).auditDetails,
      actor: { type: 'staff', id: ctx.userId },
      source: 'ai',
      events,
      eventData: { price: product.price, is_active: nextIsActive },
    });
    return { updatedAt: ts };
  },
  create(change, ctx) {
    const record = change.record ?? {};
    const db = getDatabase();
    let id: string;
    try {
      // The products route's own function: validation and the default tax setup stay identical.
      id = createProductRecord(
        db,
        {
          name: record.name,
          price: record.price,
          description: record.description ?? undefined,
          category_id: record.category_id ?? undefined,
          is_active: Number(record.is_available) !== 0,
        },
        { actorUserId: ctx.userId, ...auditSource(ctx) },
      );
    } catch (error) {
      if (error instanceof ProductInputError) throw new AiError(400, error.message);
      throw error;
    }
    const row = db.prepare('SELECT name, updated_at FROM products WHERE id = ?').get(id) as {
      name: string;
      updated_at: string;
    };
    return { entityId: id, updatedAt: row.updated_at, entityName: row.name };
  },
  assertArchivable(change) {
    const db = getDatabase();
    const row = db
      .prepare(
        'SELECT name, price, description, category_id, is_active, updated_at FROM products WHERE id = ? AND deleted_at IS NULL',
      )
      .get(change.entityId) as Record<string, unknown> | undefined;
    if (
      !row ||
      row.updated_at !== change.expectedUpdatedAt ||
      !matchesCreatedRecord(row, change.record, {
        name: 'name',
        price: 'price',
        description: 'description',
        category_id: 'category_id',
        is_available: 'is_active',
      })
    ) {
      throw new AiError(409, `Cannot undo: product ${change.entityId} changed afterwards`);
    }
    const used = db
      .prepare(
        `SELECT 1 FROM order_items WHERE product_id = ?
         UNION ALL SELECT 1 FROM products WHERE inventory_product_id = ? AND deleted_at IS NULL
         LIMIT 1`,
      )
      .get(change.entityId, change.entityId);
    if (used) {
      throw new AiError(409, 'Cannot undo: this product has been ordered or is linked to others');
    }
  },
  archive(change, ctx) {
    const db = getDatabase();
    const product = loadActiveProduct(change.entityId);
    db.prepare('UPDATE products SET deleted_at = ? WHERE id = ?').run(ctx.timestamp, product.id);
    recordAudit({
      db,
      action: 'product.archived',
      entityId: product.id,
      entityName: product.name,
      details: { price: product.price, ...auditSource(ctx).auditDetails },
      actor: { type: 'staff', id: ctx.userId },
      source: 'ai',
    });
  },
};
