/** Menu read-back and upserts addressed by the caller's own external references. */
import { randomUUID } from 'node:crypto';
import type { MenuFieldGroup } from '../../../shared/integrations';
import { getDatabase, now } from '../../db';
import { auditAddonSnapshot } from '../../routes/addon-groups';
import { effectiveMinSelection, exceedsMaxSelection } from '../../../shared/addon-selection';
import { productRoutes, validateTaxCategoryId } from '../../routes/products';
import { recordAudit } from '../audit-log';
import { CategoryInputError, createCategoryRecord, updateCategoryRecord } from '../category-writes';
import { IntegrationError } from './errors';
import type { Input } from './input';
import { expectSuccess, invokeRouteSync, routeHandler } from './invoke';
import {
  changedAt,
  Checks,
  commitOrPreview,
  groupsOf,
  invalid,
  isAmount,
  isCount,
  isNullableText,
  isText,
  isTextList,
  referenceInput,
  referencedRow,
  referencesById,
  refuseOlder,
  requireUpdatedAt,
  requiredReference,
  saveReference,
  stampRecord,
  strictInput,
  type Row,
} from './menu-common';
import { changeTime, refreshMapping, refuseStale, requireGroups, stampChanges } from './menu-sync';
import type { WriteContext } from './orders';
import { isoTime, money } from './read';

const TAX_BEHAVIORS = ['country_default', 'inclusive', 'exclusive', 'exempt'];

const FIELD_GROUPS: Readonly<Record<string, MenuFieldGroup>> = {
  name: 'description',
  description: 'description',
  tags: 'description',
  dietary_tags: 'description',
  price: 'price',
  available: 'availability',
  image: 'images',
};

// ── Read ────────────────────────────────────────────────────────────────────

export function readMenu(system: string) {
  const db = getDatabase();
  const refs = {
    category: referencesById(system, 'category'),
    product: referencesById(system, 'product'),
    variant: referencesById(system, 'product_variant'),
    group: referencesById(system, 'addon_group'),
    addon: referencesById(system, 'addon'),
  };
  const reference = (map: Map<string, string>, id: unknown) => map.get(String(id)) ?? null;
  const linkList = (ids: string[]) =>
    ids.map((id) => ({ id, external_reference: reference(refs.group, id) }));
  const directLinks = db.prepare(
    'SELECT addon_group_id AS id FROM addon_group_product WHERE product_id = ? ORDER BY addon_group_id',
  );
  const categoryLinks = db.prepare(
    'SELECT addon_group_id AS id FROM category_addon_groups WHERE category_id = ? ORDER BY addon_group_id',
  );
  const ids = (rows: unknown[]) => (rows as { id: string }[]).map((row) => row.id);
  const variants = db.prepare(
    'SELECT * FROM product_variants WHERE product_id = ? AND archived_at IS NULL ORDER BY sort_order, rowid',
  );
  const addons = db.prepare(
    'SELECT * FROM addons WHERE addon_group_id = ? ORDER BY sort_order, rowid',
  );
  const all = (sql: string) => db.prepare(sql).all() as Row[];

  return {
    ...money(),
    categories: all('SELECT * FROM categories WHERE deleted_at IS NULL ORDER BY rowid').map(
      (row) => ({
        id: row.id,
        external_reference: reference(refs.category, row.id),
        name: row.name,
        description: row.description,
        parent_id: row.parent_id,
        parent_external_reference: row.parent_id ? reference(refs.category, row.parent_id) : null,
        sort_order: row.sort_order,
        available: row.is_active === 1,
        addon_groups: linkList(ids(categoryLinks.all(row.id))),
        updated_at: isoTime(row.updated_at),
      }),
    ),
    products: all('SELECT * FROM products WHERE deleted_at IS NULL ORDER BY rowid').map((row) => ({
      id: row.id,
      external_reference: reference(refs.product, row.id),
      category_id: row.category_id,
      category_external_reference: row.category_id
        ? reference(refs.category, row.category_id)
        : null,
      name: row.name,
      description: row.description,
      sku: row.sku,
      price: Number(row.price),
      available: row.is_active === 1,
      tax_category_id: row.tax_category_id,
      tax_behavior: row.tax_behavior,
      tags: parseList(row.tags),
      dietary_tags: parseList(row.dietary_tags),
      has_image: Boolean(row.image_url),
      sort_order: row.sort_order,
      variants: (variants.all(row.id) as Row[]).map((variant) => ({
        id: variant.id,
        external_reference: reference(refs.variant, variant.id),
        name: variant.name,
        sku: variant.sku,
        price: Number(variant.price),
        available: variant.is_active === 1,
      })),
      addon_groups: linkList(ids(directLinks.all(row.id))),
      category_addon_groups: linkList(ids(categoryLinks.all(row.category_id))),
      updated_at: isoTime(row.updated_at),
    })),
    addon_groups: all('SELECT * FROM addon_groups ORDER BY rowid').map((group) => ({
      id: group.id,
      external_reference: reference(refs.group, group.id),
      name: group.name,
      description: group.description,
      required: group.is_required === 1,
      min_selection: group.min_selection,
      max_selection: group.max_selection,
      allow_multiple_quantities: group.allow_multiple_quantities === 1,
      sort_order: group.sort_order,
      available: group.is_active === 1,
      options: (addons.all(group.id) as Row[]).map((addon) => ({
        id: addon.id,
        external_reference: reference(refs.addon, addon.id),
        name: addon.name,
        price: Number(addon.price),
        max_quantity: addon.max_quantity,
        tax_category_id: addon.tax_category_id,
        tax_behavior: addon.tax_behavior,
        inherit_parent_tax_category: addon.inherit_parent_tax_category !== 0,
        sort_order: addon.sort_order,
        available: addon.is_active === 1,
        updated_at: isoTime(addon.updated_at),
      })),
      updated_at: isoTime(group.updated_at),
    })),
  };
}

function parseList(value: unknown): string[] {
  try {
    const parsed = JSON.parse(String(value ?? '[]'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

// ── Shared write helpers ────────────────────────────────────────────────────

/** Column and stored form behind each API field, to tell a change from a resubmission. */
function changedColumns(row: Row, columns: Record<string, unknown>): string[] {
  return Object.keys(columns).filter((column) => (row[column] ?? null) !== columns[column]);
}

const nullable = (value: unknown): string | null =>
  typeof value === 'string' ? value.trim() || null : null;

function checkCommon(checks: Checks, input: Input, prefix = '', reference?: string): void {
  const at = (field: string) => `${prefix}${field}`;
  const has = (field: string) => input[field] !== undefined;
  if (has('name'))
    checks.add(isText(input.name, 200), at('name'), 'a name of 1 to 200 characters', reference);
  if (has('description')) {
    checks.add(
      isNullableText(input.description, 2000),
      at('description'),
      'a string or null',
      reference,
    );
  }
  if (has('price'))
    checks.add(isAmount(input.price), at('price'), 'a non-negative number', reference);
  if (has('available')) {
    checks.add(typeof input.available === 'boolean', at('available'), 'a boolean', reference);
  }
  if (has('sort_order'))
    checks.add(isCount(input.sort_order), at('sort_order'), 'a non-negative integer', reference);
  if (has('tax_category_id')) {
    const error = validateTaxCategoryId(input.tax_category_id);
    checks.add(
      !error,
      at('tax_category_id'),
      'a tax category of the active tax pack, or null',
      reference,
    );
  }
  if (has('tax_behavior')) {
    checks.add(
      TAX_BEHAVIORS.includes(String(input.tax_behavior)),
      at('tax_behavior'),
      `one of ${TAX_BEHAVIORS.join(', ')}`,
      reference,
    );
  }
}

// ── Categories ──────────────────────────────────────────────────────────────

const CATEGORY_FIELDS = [
  'name',
  'description',
  'parent_external_reference',
  'sort_order',
  'available',
  'updated_at',
];

export function upsertCategory(
  context: WriteContext,
  rawReference: string,
  body: unknown,
  validateOnly: boolean,
) {
  const externalReference = referenceInput(rawReference, 'external_reference');
  const system = context.key.externalSystem;
  return commitOrPreview(validateOnly, externalReference, () => {
    const db = getDatabase();
    const input = strictInput(body, CATEGORY_FIELDS);
    const row = referencedRow(system, 'category', externalReference);
    const checks = new Checks();
    checkCommon(checks, input);
    if (!row) checks.add(input.name !== undefined, 'name', 'present when creating');
    checks.throwIfAny();

    const columns: Record<string, unknown> = {};
    if (input.name !== undefined) columns.name = String(input.name).trim();
    if (input.description !== undefined) columns.description = nullable(input.description);
    if (input.sort_order !== undefined) columns.sort_order = input.sort_order;
    if (input.available !== undefined) columns.is_active = input.available ? 1 : 0;
    if (input.parent_external_reference !== undefined) {
      columns.parent_id =
        input.parent_external_reference === null
          ? null
          : requiredReference(
              system,
              'category',
              referenceInput(input.parent_external_reference, 'parent_external_reference'),
              'parent_external_reference',
            ).id;
    }

    const changed = row ? changedColumns(row, columns) : Object.keys(columns);
    const fieldOf = (column: string) => (column === 'is_active' ? 'available' : column);
    requireGroups(groupsOf(changed.map(fieldOf), FIELD_GROUPS));
    const values: Record<string, unknown> = Object.fromEntries(
      changed.map((column) => [column, columns[column]]),
    );
    // The category writers read is_active as a boolean.
    if ('is_active' in values) values.is_active = values.is_active === 1;
    let id = row?.id as string | undefined;
    // A write that names no time leaves the record's change time where it was.
    const sentAt =
      input.updated_at ?? (row ? changedAt('category', row.id, row.updated_at) : undefined);
    try {
      if (!row) {
        id = createCategoryRecord(db, values);
      } else if (changed.length > 0) {
        requireUpdatedAt(input.updated_at, externalReference);
        refuseOlder(
          input.updated_at,
          changedAt('category', row.id, row.updated_at),
          externalReference,
        );
        updateCategoryRecord(db, row.id, values);
      }
    } catch (error) {
      if (error instanceof CategoryInputError) throw categoryRefusal(error);
      throw error;
    }
    saveReference(system, 'category', id!, externalReference);
    if (!row || changed.length > 0) {
      const saved = db.prepare('SELECT updated_at FROM categories WHERE id = ?').get(id) as Row;
      stampRecord('category', id!, sentAt, saved.updated_at);
    }
    return {
      id,
      external_reference: externalReference,
      created: !row,
      changed: changed.map(fieldOf),
    };
  });
}

function categoryRefusal(error: CategoryInputError): IntegrationError {
  const message = error.message;
  if (/already exists/.test(message)) return invalid('name', message, {}, 'duplicate_name', 409);
  if (/deactivate/.test(message)) return invalid('available', message, {}, 'category_in_use', 409);
  if (/parent/i.test(message)) return invalid('parent_external_reference', message);
  return invalid('body', message);
}

// ── Add-on groups ───────────────────────────────────────────────────────────

const GROUP_FIELDS = [
  'name',
  'description',
  'required',
  'min_selection',
  'max_selection',
  'allow_multiple_quantities',
  'sort_order',
  'available',
  'options',
  'updated_at',
];
const OPTION_FIELDS = [
  'external_reference',
  'name',
  'price',
  'max_quantity',
  'tax_category_id',
  'tax_behavior',
  'inherit_parent_tax_category',
  'sort_order',
  'available',
];

function groupColumns(input: Input): Record<string, unknown> {
  const columns: Record<string, unknown> = {};
  if (input.name !== undefined) columns.name = String(input.name).trim();
  if (input.description !== undefined) columns.description = nullable(input.description);
  if (input.required !== undefined) columns.is_required = input.required ? 1 : 0;
  for (const field of ['min_selection', 'max_selection', 'sort_order']) {
    if (input[field] !== undefined) columns[field] = input[field];
  }
  if (input.allow_multiple_quantities !== undefined) {
    columns.allow_multiple_quantities = input.allow_multiple_quantities ? 1 : 0;
  }
  if (input.available !== undefined) columns.is_active = input.available ? 1 : 0;
  return columns;
}

function optionColumns(input: Input): Record<string, unknown> {
  const columns: Record<string, unknown> = {};
  if (input.name !== undefined) columns.name = String(input.name).trim();
  if (input.price !== undefined) columns.price = input.price;
  if (input.max_quantity !== undefined) columns.max_quantity = input.max_quantity;
  if (input.tax_category_id !== undefined)
    columns.tax_category_id = nullable(input.tax_category_id);
  if (input.tax_behavior !== undefined) columns.tax_behavior = input.tax_behavior;
  if (input.inherit_parent_tax_category !== undefined) {
    columns.inherit_parent_tax_category = input.inherit_parent_tax_category ? 1 : 0;
  }
  if (input.sort_order !== undefined) columns.sort_order = input.sort_order;
  if (input.available !== undefined) columns.is_active = input.available ? 1 : 0;
  return columns;
}

function writeRow(table: 'addon_groups' | 'addons', id: string, columns: Record<string, unknown>) {
  const names = Object.keys(columns);
  if (names.length === 0) return;
  getDatabase()
    .prepare(
      `UPDATE ${table} SET ${names.map((name) => `${name} = ?`).join(', ')}, updated_at = ? WHERE id = ?`,
    )
    .run(...names.map((name) => columns[name]), now(), id);
}

function insertRow(table: 'addon_groups' | 'addons', columns: Record<string, unknown>) {
  const all = { ...columns, created_at: now(), updated_at: now() } as Record<string, unknown>;
  const names = Object.keys(all);
  getDatabase()
    .prepare(
      `INSERT INTO ${table} (${names.join(', ')}) VALUES (${names.map(() => '?').join(', ')})`,
    )
    .run(...names.map((name) => all[name]));
}

function parseOptions(checks: Checks, value: unknown): (Input & { external_reference: string })[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 200) {
    checks.add(false, 'options', 'a list of at most 200 options');
    return [];
  }
  const seen = new Set<string>();
  return value.map((entry, index) => {
    const option = strictInput(entry, OPTION_FIELDS, `options.${index}`);
    const reference = referenceInput(
      option.external_reference,
      `options.${index}.external_reference`,
    );
    checks.add(
      !seen.has(reference),
      `options.${index}.external_reference`,
      'unique in the request',
      reference,
    );
    seen.add(reference);
    checkCommon(checks, option, `options.${index}.`, reference);
    if (option.max_quantity !== undefined) {
      checks.add(
        option.max_quantity === null ||
          (Number.isSafeInteger(option.max_quantity) && (option.max_quantity as number) > 0),
        `options.${index}.max_quantity`,
        'a positive integer or null',
        reference,
      );
    }
    if (option.inherit_parent_tax_category !== undefined) {
      checks.add(
        typeof option.inherit_parent_tax_category === 'boolean',
        `options.${index}.inherit_parent_tax_category`,
        'a boolean',
        reference,
      );
    }
    return { ...option, external_reference: reference };
  });
}

export function upsertAddonGroup(
  context: WriteContext,
  rawReference: string,
  body: unknown,
  validateOnly: boolean,
) {
  const externalReference = referenceInput(rawReference, 'external_reference');
  const system = context.key.externalSystem;
  return commitOrPreview(validateOnly, externalReference, () => {
    const db = getDatabase();
    const input = strictInput(body, GROUP_FIELDS);
    const row = referencedRow(system, 'addon_group', externalReference);
    const checks = new Checks();
    checkCommon(checks, input);
    for (const field of ['required', 'allow_multiple_quantities']) {
      if (input[field] !== undefined)
        checks.add(typeof input[field] === 'boolean', field, 'a boolean');
    }
    for (const field of ['min_selection', 'max_selection']) {
      if (input[field] !== undefined)
        checks.add(isCount(input[field]), field, 'a non-negative integer');
    }
    if (!row) checks.add(input.name !== undefined, 'name', 'present when creating');
    const options = parseOptions(checks, input.options).map((option, index) => {
      const existing = referencedRow(system, 'addon', option.external_reference);
      if (existing && existing.addon_group_id !== row?.id) {
        throw invalid(
          `options.${index}.external_reference`,
          'This option reference belongs to another group',
          { external_reference: option.external_reference },
          'reference_conflict',
          409,
        );
      }
      if (!existing) {
        checks.add(
          option.name !== undefined,
          `options.${index}.name`,
          'present when creating',
          option.external_reference,
        );
        checks.add(
          option.price !== undefined,
          `options.${index}.price`,
          'present when creating',
          option.external_reference,
        );
      }
      return { option, existing };
    });
    checks.throwIfAny();

    const columns = groupColumns(input);
    const changed = row ? changedColumns(row, columns) : Object.keys(columns);
    const fieldOf = (column: string) => (column === 'is_active' ? 'available' : column);
    const gated = groupsOf(changed.map(fieldOf), FIELD_GROUPS);
    const plans = options.map(({ option, existing }) => {
      const wanted = optionColumns(option);
      const fields = existing ? changedColumns(existing, wanted) : Object.keys(wanted);
      for (const group of groupsOf(fields.map(fieldOf), FIELD_GROUPS)) gated.add(group);
      return {
        reference: option.external_reference,
        existing,
        fields,
        values: Object.fromEntries(fields.map((field) => [field, wanted[field]])),
      };
    });
    requireGroups(gated);

    const modifiesExisting =
      row && (changed.length > 0 || plans.some((plan) => !plan.existing || plan.fields.length > 0));
    const groupTime = row ? changedAt('addon_group', row.id, row.updated_at) : undefined;
    const optionTimes = plans.map((plan) =>
      plan.existing ? changedAt('addon', plan.existing.id, plan.existing.updated_at) : undefined,
    );
    if (modifiesExisting) {
      requireUpdatedAt(input.updated_at, externalReference);
      for (const time of [groupTime!, ...optionTimes]) {
        if (time !== undefined) refuseOlder(input.updated_at, time, externalReference);
      }
    }
    const optionsBefore = row ? auditAddonSnapshot(db, row.id) : [];

    const id = (row?.id as string | undefined) ?? randomUUID();
    if (!row) insertRow('addon_groups', { id, ...columns });
    else writeRow('addon_groups', id, Object.fromEntries(changed.map((c) => [c, columns[c]])));
    saveReference(system, 'addon_group', id, externalReference);

    const written = plans.map((plan, index) => {
      const addonId = (plan.existing?.id as string | undefined) ?? randomUUID();
      if (!plan.existing) insertRow('addons', { id: addonId, addon_group_id: id, ...plan.values });
      else writeRow('addons', addonId, plan.values);
      saveReference(system, 'addon', addonId, plan.reference);
      if (!plan.existing || plan.fields.length > 0) {
        const option = db.prepare('SELECT updated_at FROM addons WHERE id = ?').get(addonId) as Row;
        const sentAt = input.updated_at ?? optionTimes[index];
        stampRecord('addon', addonId, sentAt, option.updated_at);
      }
      return { id: addonId, external_reference: plan.reference, created: !plan.existing };
    });

    const saved = db.prepare('SELECT * FROM addon_groups WHERE id = ?').get(id) as Row;
    checkSelectionBounds(saved);
    if (!row || changed.length > 0) {
      stampRecord('addon_group', id, input.updated_at ?? groupTime, saved.updated_at);
    }

    if (!row || modifiesExisting) {
      const repriced = plans.some((plan) => plan.existing && plan.fields.includes('price'));
      recordAudit({
        action: !row
          ? 'addon_group.created'
          : repriced
            ? 'addon.price_changed'
            : 'addon_group.updated',
        ...(repriced ? { events: ['menu.addon_group.updated' as const] } : {}),
        entityId: id,
        entityName: saved.name,
        ...(row
          ? {
              before: { ...row, addons: optionsBefore },
              after: { ...saved, addons: auditAddonSnapshot(db, id) },
            }
          : {}),
        details: { options: written.map((option) => option.id) },
      });
    }
    return {
      id,
      external_reference: externalReference,
      created: !row,
      changed: changed.map(fieldOf),
      options: written,
    };
  });
}

/** Bounds must be satisfiable by the options that are active after the write. */
function checkSelectionBounds(group: Row): void {
  const { count } = getDatabase()
    .prepare('SELECT COUNT(*) AS count FROM addons WHERE addon_group_id = ? AND is_active = 1')
    .get(group.id) as { count: number };
  const minimum = effectiveMinSelection(group.is_required, group.min_selection);
  if (exceedsMaxSelection(minimum, group.max_selection)) {
    throw invalid(
      'min_selection',
      'Minimum selection cannot exceed maximum selection',
      {
        expected: `at most ${group.max_selection}`,
        received: minimum,
      },
      'invalid_selection_bounds',
    );
  }
  if (group.is_active === 1 && minimum > count) {
    throw invalid(
      'min_selection',
      'Minimum selection cannot exceed the number of active options',
      {
        expected: `at most ${count}`,
        received: minimum,
      },
      'invalid_selection_bounds',
    );
  }
}

// ── Products ────────────────────────────────────────────────────────────────

const PRODUCT_FIELDS = [
  'name',
  'description',
  'category_external_reference',
  'price',
  'available',
  'sku',
  'tax_category_id',
  'tax_behavior',
  'tags',
  'dietary_tags',
  'image',
  'sort_order',
  'updated_at',
];
/** API field, the products route's name for it, and the column it lands in. */
const PRODUCT_COLUMNS: ReadonlyArray<[string, string, string]> = [
  ['name', 'name', 'name'],
  ['description', 'description', 'description'],
  ['price', 'price', 'price'],
  ['available', 'is_active', 'is_active'],
  ['sku', 'sku', 'sku'],
  ['tax_category_id', 'tax_category_id', 'tax_category_id'],
  ['tax_behavior', 'tax_behavior', 'tax_behavior'],
  ['tags', 'tags', 'tags'],
  ['dietary_tags', 'dietary_tags', 'dietary_tags'],
  ['image', 'image_url', 'image_url'],
  ['sort_order', 'sort_order', 'sort_order'],
];

const ROUTE_FIELD_HINTS: ReadonlyArray<[RegExp, string]> = [
  [/categor/i, 'category_external_reference'],
  [/image/i, 'image'],
  [/dietary/i, 'dietary_tags'],
  [/barcode/i, 'barcode'],
  [/price/i, 'price'],
  [/name/i, 'name'],
];

export function invokeProductWrite(context: WriteContext, id: string | null, body: Input): Row {
  const method = id ? 'put' : 'post';
  const path = id ? '/:id' : '/';
  const result = invokeRouteSync(routeHandler(productRoutes, method, path), context.req, {
    method,
    path: id ? `/${id}` : '/',
    ...(id ? { params: { id } } : {}),
    body,
    userId: context.userId,
  });
  try {
    return expectSuccess(result, 'product_refused');
  } catch (error) {
    if (!(error instanceof IntegrationError) || error.statusCode >= 500) throw error;
    const hint = ROUTE_FIELD_HINTS.find(([pattern]) => pattern.test(error.message));
    throw new IntegrationError(error.statusCode, error.code, error.message, {
      field: hint?.[1] ?? 'body',
    });
  }
}

export function upsertMenuProduct(
  context: WriteContext,
  rawReference: string,
  body: unknown,
  validateOnly: boolean,
) {
  const externalReference = referenceInput(rawReference, 'external_reference');
  const system = context.key.externalSystem;
  return commitOrPreview(validateOnly, externalReference, () => {
    const input = strictInput(body, PRODUCT_FIELDS);
    const row = referencedRow(system, 'product', externalReference);
    const checks = new Checks();
    checkCommon(checks, input);
    if (input.sku !== undefined)
      checks.add(isNullableText(input.sku, 100), 'sku', 'a string or null');
    for (const field of ['tags', 'dietary_tags']) {
      if (input[field] !== undefined)
        checks.add(isTextList(input[field]), field, 'a list of strings');
    }
    if (input.image !== undefined)
      checks.add(isNullableText(input.image, 60_000), 'image', 'a data URI or null');
    if (!row) {
      checks.add(input.name !== undefined, 'name', 'present when creating');
      checks.add(input.price !== undefined, 'price', 'present when creating');
    }
    checks.throwIfAny();

    const routeBody: Input = {};
    const changed: string[] = [];
    for (const [field, routeName, column] of PRODUCT_COLUMNS) {
      let value = input[field];
      if (value === undefined) continue;
      // Compared the way the products route stores them, so a retry is not a change.
      if (field === 'dietary_tags') {
        value = [...new Set((value as string[]).map((entry) => entry.trim()))];
      }
      const list = field === 'tags' || field === 'dietary_tags';
      const offered = typeof value === 'string' ? value.trim() || null : value;
      const stored = list
        ? JSON.stringify(value)
        : typeof offered === 'boolean'
          ? Number(offered)
          : offered;
      const current = row ? (row[column] ?? (list ? '[]' : null)) : undefined;
      if (row && current === stored) continue;
      routeBody[routeName] = offered;
      changed.push(field);
    }
    if (input.category_external_reference !== undefined) {
      const categoryId =
        input.category_external_reference === null
          ? null
          : requiredReference(
              system,
              'category',
              referenceInput(input.category_external_reference, 'category_external_reference'),
              'category_external_reference',
            ).id;
      if (!row || (row.category_id ?? null) !== categoryId) {
        routeBody.category_id = categoryId;
        changed.push('category_external_reference');
      }
    }

    const gated = groupsOf(changed, FIELD_GROUPS);
    if (!row) {
      gated.add('price');
      gated.add('description');
      // Staff decide when a new product goes on sale unless availability is sent.
      routeBody.is_active = input.available === true;
    }
    requireGroups(gated);

    let id = row?.id as string | undefined;
    const readTime = () =>
      (getDatabase().prepare('SELECT updated_at FROM products WHERE id = ?').get(id) as Row)
        .updated_at;
    if (!row) {
      id = String(invokeProductWrite(context, null, routeBody).product.id);
      saveReference(system, 'product', id, externalReference);
      stampRecord('product', id, input.updated_at, readTime());
    } else {
      if (changed.length > 0) {
        requireUpdatedAt(input.updated_at, externalReference);
        const updatedAt = changeTime(input.updated_at);
        refuseStale('product', row, gated, updatedAt);
        if (changed.some((field) => !FIELD_GROUPS[field])) {
          refuseOlder(
            input.updated_at,
            changedAt('product', row.id, row.updated_at),
            externalReference,
          );
        }
        invokeProductWrite(context, id!, routeBody);
        stampChanges('product', id!, gated, updatedAt);
        stampRecord('product', id!, updatedAt, readTime());
      }
      saveReference(system, 'product', id!, externalReference);
      refreshMapping(system, 'product', id!);
    }
    return { id, external_reference: externalReference, created: !row, changed };
  });
}

// ── Product and add-on group links ──────────────────────────────────────────

function referenceList(value: unknown, field: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 200) {
    throw invalid(field, `${field} must be a list of at most 200 strings`);
  }
  return value.map((entry, index) => referenceInput(entry, `${field}.${index}`));
}

export function changeProductAddonGroups(
  context: WriteContext,
  rawReference: string,
  body: unknown,
  validateOnly: boolean,
) {
  const externalReference = referenceInput(rawReference, 'external_reference');
  const system = context.key.externalSystem;
  return commitOrPreview(validateOnly, externalReference, () => {
    const db = getDatabase();
    const input = strictInput(body, [
      'add_external_references',
      'remove_external_references',
      'remove_ids',
    ]);
    const product = requiredReference(
      system,
      'product',
      externalReference,
      'external_reference',
      404,
    );
    const add = referenceList(input.add_external_references, 'add_external_references').map(
      (reference, index) => {
        const field = `add_external_references.${index}`;
        const group = requiredReference(system, 'addon_group', reference, field);
        if (group.is_active !== 1) {
          throw invalid(
            field,
            'This add-on group is retired',
            { external_reference: reference },
            'reference_inactive',
          );
        }
        return group.id as string;
      },
    );
    const remove = referenceList(
      input.remove_external_references,
      'remove_external_references',
    ).map(
      (reference, index) =>
        requiredReference(system, 'addon_group', reference, `remove_external_references.${index}`)
          .id as string,
    );
    remove.push(...referenceList(input.remove_ids, 'remove_ids'));
    if (add.some((id) => remove.includes(id))) {
      throw invalid('add_external_references', 'A group cannot be both added and removed');
    }

    const insert = db.prepare(
      'INSERT OR IGNORE INTO addon_group_product (product_id, addon_group_id) VALUES (?, ?)',
    );
    const drop = db.prepare(
      'DELETE FROM addon_group_product WHERE product_id = ? AND addon_group_id = ?',
    );
    const added = add.filter((id) => insert.run(product.id, id).changes > 0);
    const removed = remove.filter((id) => drop.run(product.id, id).changes > 0);
    if (added.length > 0 || removed.length > 0) {
      const sentAt = changedAt('product', product.id, product.updated_at);
      const at = now();
      db.prepare('UPDATE products SET updated_at = ? WHERE id = ?').run(at, product.id);
      stampRecord('product', product.id, sentAt, at);
      recordAudit({
        action: 'product.updated',
        entityId: product.id,
        entityName: product.name,
        details: { added_addon_group_ids: added, removed_addon_group_ids: removed },
      });
    }
    const references = referencesById(system, 'addon_group');
    const links = db
      .prepare(
        'SELECT addon_group_id AS id FROM addon_group_product WHERE product_id = ? ORDER BY addon_group_id',
      )
      .all(product.id) as { id: string }[];
    return {
      id: product.id,
      external_reference: externalReference,
      added_ids: added,
      removed_ids: removed,
      addon_groups: links.map((link) => ({
        id: link.id,
        external_reference: references.get(link.id) ?? null,
      })),
    };
  });
}

// ── Deletes ─────────────────────────────────────────────────────────────────

export type MenuRecordType = 'category' | 'product' | 'addon_group';

/**
 * Archives a record this system mapped, like the staff delete routes, and drops
 * the mapping so the reference can be created afresh. A reference this system
 * never mapped deletes nothing: other systems' and staff records are untouched.
 */
export function deleteMenuRecord(
  context: WriteContext,
  type: MenuRecordType,
  rawReference: string,
  validateOnly: boolean,
) {
  const externalReference = referenceInput(rawReference, 'external_reference');
  const system = context.key.externalSystem;
  return commitOrPreview(validateOnly, externalReference, () => {
    const db = getDatabase();
    const row = referencedRow(system, type, externalReference);
    if (!row) return { id: null, external_reference: externalReference, deleted: false };
    // Deleting takes the record off sale, so the owner availability gate applies.
    requireGroups(['availability']);
    const id = String(row.id);
    if (type === 'product') {
      const linked =
        db
          .prepare(
            'SELECT id FROM products WHERE inventory_product_id = ? AND deleted_at IS NULL LIMIT 1',
          )
          .get(id) ??
        db
          .prepare(
            `SELECT v.id FROM product_variants v
             JOIN products p ON p.id = v.product_id
             WHERE v.inventory_product_id = ? AND v.is_active = 1 AND p.deleted_at IS NULL LIMIT 1`,
          )
          .get(id);
      if (linked) {
        throw invalid(
          'external_reference',
          'Another product or variant takes its stock from this product; remove the inventory link first',
          { external_reference: externalReference },
          'product_in_use',
          409,
        );
      }
      db.prepare('UPDATE products SET deleted_at = ?, updated_at = ? WHERE id = ?').run(
        now(),
        now(),
        id,
      );
      recordAudit({
        action: 'product.archived',
        entityId: id,
        entityName: row.name,
        details: { price: row.price, sku: row.sku },
      });
    } else if (type === 'category') {
      const { count: children } = db
        .prepare(
          'SELECT COUNT(*) AS count FROM categories WHERE parent_id = ? AND deleted_at IS NULL',
        )
        .get(id) as { count: number };
      const { count: products } = db
        .prepare(
          'SELECT COUNT(*) AS count FROM products WHERE category_id = ? AND deleted_at IS NULL',
        )
        .get(id) as { count: number };
      if (children > 0 || products > 0) {
        throw invalid(
          'external_reference',
          'Category still has subcategories or products; move or delete them first',
          { external_reference: externalReference, subcategories: children, products },
          'category_in_use',
          409,
        );
      }
      db.prepare('UPDATE categories SET deleted_at = ?, updated_at = ? WHERE id = ?').run(
        now(),
        now(),
        id,
      );
      recordAudit({ action: 'category.archived', entityId: id, entityName: row.name });
    } else {
      // Add-on groups archive by deactivation, as on the staff route.
      db.prepare('UPDATE addon_groups SET is_active = 0, updated_at = ? WHERE id = ?').run(
        now(),
        id,
      );
      recordAudit({ action: 'addon_group.archived', entityId: id, entityName: row.name });
    }
    db.prepare(
      `DELETE FROM integration_mappings
       WHERE external_system = ? AND entity_type IN (?, ?) AND external_id = ?`,
    ).run(system, type, `menu_${type}`, externalReference);
    if (type === 'product') {
      db.prepare(
        `DELETE FROM integration_mappings
         WHERE external_system = ? AND entity_type = 'product_variant'
           AND entity_id IN (SELECT id FROM product_variants WHERE product_id = ?)`,
      ).run(system, id);
    }
    if (type === 'addon_group') {
      db.prepare(
        `DELETE FROM integration_mappings
         WHERE external_system = ? AND entity_type IN ('addon', 'menu_addon')
           AND entity_id IN (SELECT id FROM addons WHERE addon_group_id = ?)`,
      ).run(system, id);
    }
    return { id, external_reference: externalReference, deleted: true };
  });
}
