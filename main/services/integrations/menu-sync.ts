/** Website changes are limited to enabled field groups and must respect newer POS edits. */
import { createHash } from 'node:crypto';
import {
  MAPPING_ENTITY_TYPES,
  type MappingEntityType,
  type MenuFieldGroup,
} from '../../../shared/integrations';
import type { DomainEvent } from '../../../shared/domain-events';
import { getDatabase, now, withTxn } from '../../db';
import { productRoutes, updateSingleProductVariant } from '../../routes/products';
import { recordAudit } from '../audit-log';
import { subscribeDomainEvents } from '../domain-events';
import { IntegrationError } from './errors';
import { objectInput, optionalText, textInput, type Input } from './input';
import { expectSuccess, invokeRouteSync, routeHandler } from './invoke';
import type { WriteContext } from './orders';
import { isoTime, productModel, productRow, storedTime } from './read';
import { menuWriteGroups } from './settings';

type Row = Record<string, any>;
const MAX_CLOCK_SKEW_MS = 5 * 60_000;

const PRODUCT_FIELDS: Readonly<Record<string, MenuFieldGroup>> = {
  price: 'price',
  available: 'availability',
  name: 'description',
  description: 'description',
  tags: 'description',
  dietary_tags: 'description',
  image: 'images',
};
const VARIANT_FIELDS: Readonly<Record<string, MenuFieldGroup>> = {
  price: 'price',
  available: 'availability',
};
/** API field names that differ from the POS route's. */
const ROUTE_NAMES: Readonly<Record<string, string>> = {
  available: 'is_active',
  image: 'image_url',
};

const ENTITY_TABLES: Readonly<Record<MappingEntityType, string>> = {
  product: 'products WHERE deleted_at IS NULL AND',
  product_variant: 'product_variants WHERE archived_at IS NULL AND',
  category: 'categories WHERE deleted_at IS NULL AND',
  addon_group: 'addon_groups WHERE is_active = 1 AND',
  addon:
    'addons WHERE is_active = 1 AND EXISTS (SELECT 1 FROM addon_groups g WHERE g.id = addons.addon_group_id AND g.is_active = 1) AND',
};

export function requireGroups(groups: Iterable<MenuFieldGroup>): void {
  const enabled = new Set(menuWriteGroups());
  for (const group of groups) {
    if (!enabled.has(group)) {
      throw new IntegrationError(
        403,
        'field_group_disabled',
        'The owner has not allowed websites to change these fields',
        { field_group: group },
      );
    }
  }
}

export function changeTime(value: unknown): string {
  const stored = storedTime(value, 'updated_at');
  if (Date.parse(`${stored.replace(' ', 'T')}Z`) > Date.now() + MAX_CLOCK_SKEW_MS) {
    throw new IntegrationError(400, 'invalid_timestamp', 'updated_at is in the future');
  }
  return stored;
}

/** The newer change wins. A tie goes to the website, which is the later arrival. */
export function refuseStale(
  entity: 'product' | 'product_variant',
  row: Row,
  groups: Iterable<MenuFieldGroup>,
  updatedAt: string,
): void {
  const read = getDatabase().prepare(
    `SELECT changed_at FROM menu_field_changes
     WHERE entity_type = ? AND entity_id = ? AND field_group = ?`,
  );
  for (const group of groups) {
    const change = read.get(entity, row.id, group) as { changed_at: string } | undefined;
    const posChangedAt = change?.changed_at ?? String(row.created_at);
    if (updatedAt < posChangedAt) {
      throw new IntegrationError(409, 'stale_write', 'The POS holds a newer change', {
        field_group: group,
        pos_updated_at: isoTime(posChangedAt),
      });
    }
  }
}

/** Orders later website writes by when the website made them, not when they arrived. */
export function stampChanges(
  entity: 'product' | 'product_variant',
  id: string,
  groups: Iterable<MenuFieldGroup>,
  updatedAt: string,
): void {
  const write = getDatabase().prepare(
    `INSERT INTO menu_field_changes (entity_type, entity_id, field_group, changed_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT (entity_type, entity_id, field_group)
     DO UPDATE SET changed_at = excluded.changed_at`,
  );
  const at = updatedAt < now() ? updatedAt : now();
  for (const group of groups) write.run(entity, id, group, at);
}

function entityHash(type: MappingEntityType, id: string): string | null {
  const row = getDatabase().prepare(`SELECT * FROM ${ENTITY_TABLES[type]} id = ?`).get(id) as
    | Row
    | undefined;
  if (!row) return null;
  const synced = [
    row.name,
    row.description,
    row.price,
    row.is_active,
    row.tags,
    row.dietary_tags,
    row.image_url,
  ];
  return createHash('sha256').update(JSON.stringify(synced)).digest('hex');
}

export function saveMapping(
  system: string,
  type: MappingEntityType,
  entityId: string,
  externalId: string,
): void {
  const db = getDatabase();
  // One external id per entity and one entity per external id, per system.
  db.prepare(
    `DELETE FROM integration_mappings
     WHERE external_system = ? AND entity_type = ? AND (entity_id = ? OR external_id = ?)`,
  ).run(system, type, entityId, externalId);
  db.prepare(
    `INSERT INTO integration_mappings
       (entity_type, entity_id, external_system, external_id, last_synced_hash, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  ).run(type, entityId, system, externalId, entityHash(type, entityId), now());
}

export function refreshMapping(system: string, type: MappingEntityType, entityId: string): void {
  getDatabase()
    .prepare(
      `UPDATE integration_mappings SET last_synced_hash = ?, updated_at = ?
       WHERE external_system = ? AND entity_type = ? AND entity_id = ?`,
    )
    .run(entityHash(type, entityId), now(), system, type, entityId);
}

/**
 * Add-on mappings are dropped when the record is retired. This second entry
 * survives, so a later upsert finds the retired record instead of duplicating it.
 */
export function saveDurableReference(
  system: string,
  type: MappingEntityType,
  entityId: string,
  externalId: string,
): void {
  if (type !== 'addon' && type !== 'addon_group') return;
  const db = getDatabase();
  const durable = `menu_${type}`;
  db.prepare(
    `DELETE FROM integration_mappings
     WHERE external_system = ? AND entity_type = ? AND (entity_id = ? OR external_id = ?)`,
  ).run(system, durable, entityId, externalId);
  db.prepare(
    `INSERT INTO integration_mappings
       (entity_type, entity_id, external_system, external_id, last_synced_hash, updated_at)
     VALUES (?, ?, ?, ?, NULL, ?)`,
  ).run(durable, entityId, system, externalId, now());
}

export function listMappings(system: string) {
  const rows = getDatabase()
    .prepare(
      `SELECT * FROM integration_mappings WHERE external_system = ? AND entity_type NOT LIKE 'menu\\_%' ESCAPE '\\'
       ORDER BY entity_type, external_id`,
    )
    .all(system) as Row[];
  return {
    data: rows.map((row) => ({
      entity_type: row.entity_type,
      entity_id: row.entity_id,
      external_id: row.external_id,
      // False when the POS has changed the record since the last sync.
      in_sync: entityHash(row.entity_type, row.entity_id) === row.last_synced_hash,
      updated_at: isoTime(row.updated_at),
    })),
  };
}

function mappingType(value: unknown): MappingEntityType {
  if (!(MAPPING_ENTITY_TYPES as readonly unknown[]).includes(value)) {
    throw new IntegrationError(400, 'invalid_request', 'entity_type is not valid');
  }
  return value as MappingEntityType;
}

export function putMapping(context: WriteContext, body: unknown) {
  const input = objectInput(body, ['entity_type', 'entity_id', 'external_id']);
  const type = mappingType(input.entity_type);
  const entityId = textInput(input.entity_id, 'entity_id', 100);
  const externalId = textInput(input.external_id, 'external_id', 100);
  if (!entityHash(type, entityId)) {
    throw new IntegrationError(404, 'entity_not_found', 'The POS record does not exist');
  }
  withTxn(() => {
    saveMapping(context.key.externalSystem, type, entityId, externalId);
    saveDurableReference(context.key.externalSystem, type, entityId, externalId);
    recordAudit({
      action: 'integration_mapping.updated',
      entityId,
      details: { entity_type: type, external_id: externalId },
    });
  });
  return { entity_type: type, entity_id: entityId, external_id: externalId };
}

export function deleteMapping(context: WriteContext, body: unknown) {
  const input = objectInput(body, ['entity_type', 'external_id']);
  const type = mappingType(input.entity_type);
  const externalId = textInput(input.external_id, 'external_id', 100);
  const deleted = withTxn(() => {
    const changes = getDatabase()
      .prepare(
        `DELETE FROM integration_mappings
         WHERE external_system = ? AND entity_type = ? AND external_id = ?`,
      )
      .run(context.key.externalSystem, type, externalId).changes;
    const durable = getDatabase()
      .prepare(
        `DELETE FROM integration_mappings
         WHERE external_system = ? AND entity_type = ? AND external_id = ?`,
      )
      .run(context.key.externalSystem, `menu_${type}`, externalId).changes;
    const removed = changes + durable > 0;
    if (removed) {
      recordAudit({
        action: 'integration_mapping.deleted',
        details: { entity_type: type, external_id: externalId },
      });
    }
    return removed;
  });
  return { deleted };
}

const REMOVAL_EVENTS: Readonly<Record<string, MappingEntityType>> = {
  'menu.product.deleted': 'product',
  'menu.product.archived': 'product',
  'menu.category.deleted': 'category',
  'menu.category.archived': 'category',
  'menu.addon_group.deleted': 'addon_group',
  'menu.addon_group.archived': 'addon_group',
};

export function clearMappingsForRemoval(event: DomainEvent): void {
  const db = getDatabase();
  if (event.type === 'menu.product.updated') {
    db.prepare(
      `DELETE FROM integration_mappings
       WHERE entity_type = 'product_variant'
         AND entity_id NOT IN (SELECT id FROM product_variants WHERE archived_at IS NULL)`,
    ).run();
    return;
  }
  if (event.type === 'menu.addon_group.updated') {
    db.prepare(
      `DELETE FROM integration_mappings
       WHERE entity_type = 'addon_group'
         AND entity_id NOT IN (SELECT id FROM addon_groups WHERE is_active = 1)`,
    ).run();
    db.prepare(
      `DELETE FROM integration_mappings
       WHERE entity_type = 'addon'
         AND entity_id NOT IN (
           SELECT a.id FROM addons a
           JOIN addon_groups g ON g.id = a.addon_group_id
           WHERE a.is_active = 1 AND g.is_active = 1
         )`,
    ).run();
    return;
  }
  const type = REMOVAL_EVENTS[event.type];
  const id = event.data.entity_id;
  if (!type || id === null || id === undefined) return;
  db.prepare('DELETE FROM integration_mappings WHERE entity_type = ? AND entity_id = ?').run(
    type,
    String(id),
  );
  if (type === 'product') {
    db.prepare(
      `DELETE FROM integration_mappings
       WHERE entity_type = 'product_variant'
         AND (
           entity_id IN (SELECT id FROM product_variants WHERE product_id = ?)
           OR entity_id NOT IN (SELECT id FROM product_variants WHERE archived_at IS NULL)
         )`,
    ).run(String(id));
  } else if (type === 'addon_group') {
    db.prepare(
      `DELETE FROM integration_mappings
       WHERE entity_type = 'addon'
         AND (
           entity_id IN (SELECT id FROM addons WHERE addon_group_id = ?)
           OR entity_id NOT IN (
             SELECT a.id FROM addons a
             JOIN addon_groups g ON g.id = a.addon_group_id
             WHERE a.is_active = 1 AND g.is_active = 1
           )
         )`,
    ).run(String(id));
  }
}

subscribeDomainEvents(clearMappingsForRemoval);

function currentValue(row: Row, field: string): unknown {
  if (field === 'price') return Number(row.price);
  if (field === 'available') return row.is_active === 1;
  if (field === 'image') return row.image_url || null;
  if (field === 'tags' || field === 'dietary_tags') {
    try {
      return JSON.parse(row[field] ?? '[]') ?? [];
    } catch {
      return [];
    }
  }
  return row[field] ?? null;
}

function offeredValue(value: unknown): unknown {
  return typeof value === 'string' ? value.trim() || null : value;
}

function changedFields(row: Row, input: Input, fields: Readonly<Record<string, unknown>>) {
  return Object.keys(fields).filter(
    (field) =>
      input[field] !== undefined &&
      JSON.stringify(offeredValue(input[field])) !== JSON.stringify(currentValue(row, field)),
  );
}

function checkTypes(input: Input): void {
  if (input.available !== undefined && typeof input.available !== 'boolean') {
    throw new IntegrationError(400, 'invalid_request', 'available must be a boolean');
  }
  if (
    input.price !== undefined &&
    (typeof input.price !== 'number' || !Number.isFinite(input.price) || input.price < 0)
  ) {
    throw new IntegrationError(400, 'invalid_request', 'price must be a non-negative number');
  }
  for (const field of ['tags', 'dietary_tags']) {
    const value = input[field];
    if (
      value !== undefined &&
      (!Array.isArray(value) || !value.every((entry) => typeof entry === 'string'))
    ) {
      throw new IntegrationError(400, 'invalid_request', `${field} must be a list of strings`);
    }
  }
}

function routeBody(input: Input, fields: string[]): Input {
  return Object.fromEntries(
    fields.map((field) => [ROUTE_NAMES[field] ?? field, offeredValue(input[field])]),
  );
}

function writeProductSync(
  context: WriteContext,
  productId: string,
  body: Input,
  path: '/:id' | '/:id/stock',
) {
  const method = path === '/:id' ? 'put' : 'post';
  const result = invokeRouteSync(routeHandler(productRoutes, method, path), context.req, {
    method,
    path: path.replace(':id', productId),
    params: { id: productId },
    body,
    userId: context.userId,
  });
  expectSuccess(result, 'product_refused');
}

function productReply(context: WriteContext, id: string, changed: string[]) {
  return { product: productModel(productRow(id), context.key.scopes), changed };
}

export async function updateProduct(context: WriteContext, productId: string, body: unknown) {
  const input = objectInput(body, ['updated_at', ...Object.keys(PRODUCT_FIELDS)]);
  checkTypes(input);
  const system = context.key.externalSystem;
  return withTxn(() => {
    const row = productRow(productId);
    const changed = changedFields(row, input, PRODUCT_FIELDS);
    if (changed.length === 0) {
      refreshMapping(system, 'product', productId);
      return productReply(context, productId, []);
    }
    const groups = new Set(changed.map((field) => PRODUCT_FIELDS[field]));
    requireGroups(groups);
    const updatedAt = changeTime(input.updated_at);
    refuseStale('product', row, groups, updatedAt);
    writeProductSync(context, productId, routeBody(input, changed), '/:id');
    stampChanges('product', productId, groups, updatedAt);
    refreshMapping(system, 'product', productId);
    return productReply(context, productId, changed);
  });
}

/** Creates the product, or updates the one this system already mapped to the id. */
export async function upsertProduct(context: WriteContext, body: unknown) {
  const input = objectInput(body, [
    'external_id',
    'updated_at',
    'category_id',
    'sku',
    ...Object.keys(PRODUCT_FIELDS),
  ]);
  checkTypes(input);
  const externalId = textInput(input.external_id, 'external_id', 100);
  const system = context.key.externalSystem;
  const mapped = getDatabase()
    .prepare(
      `SELECT p.id FROM integration_mappings m
       JOIN products p ON p.id = m.entity_id AND p.deleted_at IS NULL
       WHERE m.external_system = ? AND m.entity_type = 'product' AND m.external_id = ?`,
    )
    .get(system, externalId) as { id: string } | undefined;
  if (mapped) {
    const update: Input = { ...input };
    delete update.external_id;
    delete update.category_id;
    delete update.sku;
    return { ...(await updateProduct(context, mapped.id, update)), created: false };
  }

  const provided = Object.keys(PRODUCT_FIELDS).filter((field) => input[field] !== undefined);
  requireGroups(
    new Set<MenuFieldGroup>([
      'price',
      'description',
      ...provided.map((field) => PRODUCT_FIELDS[field]),
    ]),
  );
  const createBody = {
    ...routeBody(input, provided),
    name: textInput(input.name, 'name', 200),
    price: input.price,
    category_id: optionalText(input.category_id, 'category_id', 100),
    sku: optionalText(input.sku, 'sku', 100),
    // Staff decide when a new product goes on sale unless availability is synced.
    is_active: input.available === true,
  };
  return withTxn(() => {
    const result = invokeRouteSync(routeHandler(productRoutes, 'post', '/'), context.req, {
      method: 'post',
      path: '/',
      body: createBody,
      userId: context.userId,
    });
    const id = String(expectSuccess(result, 'product_refused').product.id);
    saveMapping(system, 'product', id, externalId);
    return { ...productReply(context, id, provided), created: true };
  });
}

function variantRow(productId: string, variantId: string): Row {
  productRow(productId);
  const row = getDatabase()
    .prepare(
      'SELECT * FROM product_variants WHERE id = ? AND product_id = ? AND archived_at IS NULL',
    )
    .get(variantId, productId) as Row | undefined;
  if (!row) throw new IntegrationError(404, 'variant_not_found', 'Variant not found');
  return row;
}

export async function updateVariant(
  context: WriteContext,
  productId: string,
  variantId: string,
  body: unknown,
) {
  const input = objectInput(body, ['updated_at', ...Object.keys(VARIANT_FIELDS)]);
  checkTypes(input);
  return withTxn(() => {
    const row = variantRow(productId, variantId);
    const changed = changedFields(row, input, VARIANT_FIELDS);
    if (changed.length === 0) {
      refreshMapping(context.key.externalSystem, 'product_variant', variantId);
      return productReply(context, productId, []);
    }
    const groups = new Set(changed.map((field) => VARIANT_FIELDS[field]));
    requireGroups(groups);
    const updatedAt = changeTime(input.updated_at);
    refuseStale('product_variant', row, groups, updatedAt);
    try {
      updateSingleProductVariant(getDatabase(), {
        productId,
        variantId,
        price: changed.includes('price') ? (input.price as number) : undefined,
        isActive: changed.includes('available') ? (input.available as boolean) : undefined,
      });
    } catch (error: unknown) {
      const refusal = error as { statusCode?: unknown; code?: unknown; message?: unknown } | null;
      if (
        typeof refusal?.statusCode === 'number' &&
        Number.isInteger(refusal.statusCode) &&
        refusal.statusCode < 500
      ) {
        throw new IntegrationError(
          refusal.statusCode,
          typeof refusal.code === 'string' ? refusal.code.toLowerCase() : 'product_refused',
          String(refusal.message ?? 'The POS refused the request'),
        );
      }
      throw error;
    }
    stampChanges('product_variant', variantId, groups, updatedAt);
    refreshMapping(context.key.externalSystem, 'product_variant', variantId);
    return productReply(context, productId, changed);
  });
}

export async function setStock(context: WriteContext, productId: string, body: unknown) {
  const input = objectInput(body, ['variant_id', 'action', 'quantity', 'reason']);
  const action = textInput(input.action, 'action', 10);
  const quantity = input.quantity;
  if (!['set', 'increase', 'decrease'].includes(action)) {
    throw new IntegrationError(400, 'invalid_request', 'action must be set, increase or decrease');
  }
  if (typeof quantity !== 'number' || !Number.isFinite(quantity) || quantity < 0) {
    throw new IntegrationError(400, 'invalid_request', 'quantity must be a non-negative number');
  }
  const note = optionalText(input.reason, 'reason', 200);
  const reason = `Integration ${context.key.label}${note ? `: ${note}` : ''}`.slice(0, 200);
  const variantId = optionalText(input.variant_id, 'variant_id', 100);
  productRow(productId);
  writeProductSync(
    context,
    productId,
    { ...(variantId ? { variant_id: variantId } : {}), action, quantity, reason },
    '/:id/stock',
  );
  return productReply(context, productId, ['stock']);
}
