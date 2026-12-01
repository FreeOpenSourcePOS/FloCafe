/**
 * Two-way menu sync. The POS is authoritative: a website may change only the
 * field groups the owner enabled, and never over a newer change made in the POS.
 * A write that changes nothing is dropped, so synced changes do not echo back.
 */
import { createHash } from 'node:crypto';
import {
  MAPPING_ENTITY_TYPES,
  type MappingEntityType,
  type MenuFieldGroup,
} from '../../../shared/integrations';
import type { DomainEvent } from '../../../shared/domain-events';
import { getDatabase, now, withTxn } from '../../db';
import { productRoutes } from '../../routes/products';
import { recordAudit } from '../audit-log';
import { subscribeDomainEvents } from '../domain-events';
import { IntegrationError } from './errors';
import { objectInput, optionalText, textInput, type Input } from './input';
import { expectSuccess, invokeRoute, routeHandler } from './invoke';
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
  product_variant: 'product_variants WHERE',
  category: 'categories WHERE deleted_at IS NULL AND',
  addon_group: 'addon_groups WHERE',
  addon: 'addons WHERE',
};

function requireGroups(groups: Iterable<MenuFieldGroup>): void {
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

function changeTime(value: unknown): string {
  const stored = storedTime(value, 'updated_at');
  if (Date.parse(`${stored.replace(' ', 'T')}Z`) > Date.now() + MAX_CLOCK_SKEW_MS) {
    throw new IntegrationError(400, 'invalid_timestamp', 'updated_at is in the future');
  }
  return stored;
}

/** The newer change wins. A tie goes to the website, which is the later arrival. */
function refuseStale(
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
function stampChanges(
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

function saveMapping(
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

function refreshMapping(system: string, type: MappingEntityType, entityId: string): void {
  getDatabase()
    .prepare(
      `UPDATE integration_mappings SET last_synced_hash = ?, updated_at = ?
       WHERE external_system = ? AND entity_type = ? AND entity_id = ?`,
    )
    .run(entityHash(type, entityId), now(), system, type, entityId);
}

export function listMappings(system: string) {
  const rows = getDatabase()
    .prepare(
      `SELECT * FROM integration_mappings WHERE external_system = ?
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
    if (changes > 0) {
      recordAudit({
        action: 'integration_mapping.deleted',
        details: { entity_type: type, external_id: externalId },
      });
    }
    return changes > 0;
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
  const type = REMOVAL_EVENTS[event.type];
  const id = event.data.entity_id;
  if (!type || id === null || id === undefined) return;
  getDatabase()
    .prepare('DELETE FROM integration_mappings WHERE entity_type = ? AND entity_id = ?')
    .run(type, String(id));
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

async function writeProduct(
  context: WriteContext,
  productId: string,
  body: Input,
  path: '/:id' | '/:id/stock',
) {
  const method = path === '/:id' ? 'put' : 'post';
  const result = await invokeRoute(routeHandler(productRoutes, method, path), context.req, {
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
  const row = productRow(productId);
  const changed = changedFields(row, input, PRODUCT_FIELDS);
  const system = context.key.externalSystem;
  if (changed.length === 0) {
    refreshMapping(system, 'product', productId);
    return productReply(context, productId, []);
  }
  const groups = new Set(changed.map((field) => PRODUCT_FIELDS[field]));
  requireGroups(groups);
  const updatedAt = changeTime(input.updated_at);
  refuseStale('product', row, groups, updatedAt);
  await writeProduct(context, productId, routeBody(input, changed), '/:id');
  stampChanges('product', productId, groups, updatedAt);
  refreshMapping(system, 'product', productId);
  return productReply(context, productId, changed);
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
    const { external_id: _externalId, category_id: _category, sku: _sku, ...update } = input;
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
  const result = await invokeRoute(routeHandler(productRoutes, 'post', '/'), context.req, {
    method: 'post',
    path: '/',
    body: {
      ...routeBody(input, provided),
      name: textInput(input.name, 'name', 200),
      price: input.price,
      category_id: optionalText(input.category_id, 'category_id', 100),
      sku: optionalText(input.sku, 'sku', 100),
      // Staff decide when a new product goes on sale unless availability is synced.
      is_active: input.available === true,
    },
    userId: context.userId,
  });
  const id = String(expectSuccess(result, 'product_refused').product.id);
  saveMapping(system, 'product', id, externalId);
  return { ...productReply(context, id, provided), created: true };
}

function variantRows(productId: string, includeId: string): Row[] {
  return getDatabase()
    .prepare(
      `SELECT * FROM product_variants WHERE product_id = ? AND (is_active = 1 OR id = ?)
       ORDER BY sort_order, rowid`,
    )
    .all(productId, includeId) as Row[];
}

function variantRow(productId: string, variantId: string): Row {
  productRow(productId);
  const row = getDatabase()
    .prepare('SELECT * FROM product_variants WHERE id = ? AND product_id = ?')
    .get(variantId, productId) as Row | undefined;
  if (!row) throw new IntegrationError(404, 'variant_not_found', 'Variant not found');
  return row;
}

/**
 * The POS route replaces the whole variant list, so every sellable variant is
 * sent back unchanged apart from the one being written. Stock is left out unless
 * it is the value being set.
 */
function variantPayload(productId: string, variantId: string, change: Input): Input[] {
  return variantRows(productId, variantId).map((row) => ({
    id: row.id,
    name: row.name,
    sku: row.sku,
    barcode: row.barcode,
    price: Number(row.price),
    online_price: row.online_price,
    cost_price: row.cost_price,
    track_inventory: row.track_inventory === 1,
    low_stock_threshold: row.low_stock_threshold,
    inventory_product_id: row.inventory_product_id,
    inventory_deduction_quantity: row.inventory_deduction_quantity,
    recipe_multiplier: row.recipe_multiplier,
    is_active: row.is_active === 1,
    sort_order: row.sort_order,
    ...(row.id === variantId ? change : {}),
  }));
}

export async function updateVariant(
  context: WriteContext,
  productId: string,
  variantId: string,
  body: unknown,
) {
  const input = objectInput(body, ['updated_at', ...Object.keys(VARIANT_FIELDS)]);
  checkTypes(input);
  const row = variantRow(productId, variantId);
  const changed = changedFields(row, input, VARIANT_FIELDS);
  if (changed.length === 0) return productReply(context, productId, []);
  const groups = new Set(changed.map((field) => VARIANT_FIELDS[field]));
  requireGroups(groups);
  const updatedAt = changeTime(input.updated_at);
  refuseStale('product_variant', row, groups, updatedAt);
  const variants = variantPayload(productId, variantId, routeBody(input, changed));
  await writeProduct(context, productId, { variants }, '/:id');
  stampChanges('product_variant', variantId, groups, updatedAt);
  refreshMapping(context.key.externalSystem, 'product_variant', variantId);
  return productReply(context, productId, changed);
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
  if (!variantId) {
    productRow(productId);
    await writeProduct(context, productId, { action, quantity, reason }, '/:id/stock');
  } else {
    const current = Number(variantRow(productId, variantId).stock_quantity ?? 0);
    const target =
      action === 'set' ? quantity : current + (action === 'increase' ? quantity : -quantity);
    if (target < 0) {
      throw new IntegrationError(409, 'insufficient_stock', 'Stock cannot go below zero');
    }
    const variants = variantPayload(productId, variantId, { stock_quantity: target });
    await writeProduct(context, productId, { variants, reason }, '/:id');
  }
  return productReply(context, productId, ['stock']);
}
