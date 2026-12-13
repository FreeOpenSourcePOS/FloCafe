import { getDatabase, now, generateShortId } from '../db';
import { cloudSync } from './cloud-sync';
import { serializeOperationFailure } from '../lib/operation-failure';
import { recordAudit } from './audit-log';

export function hasOwn(body: Record<string, unknown>, field: string): boolean {
  return Object.prototype.hasOwnProperty.call(body, field);
}

export function normalizeOptionalString(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') return String(value);
  const trimmed = value.trim();
  return trimmed || null;
}

export function normalizeCategoryName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed || null;
}

export function validateCategoryAddonGroupIds(
  db: ReturnType<typeof getDatabase>,
  rawIds: unknown,
  categoryId?: string,
): { ids?: string[]; error?: string } {
  if (rawIds === undefined) return {};
  if (!Array.isArray(rawIds)) return { error: 'addon_group_ids must be an array' };
  const ids: string[] = [];
  for (const id of rawIds) {
    if (typeof id !== 'string' || !id.trim()) {
      return { error: 'addon_group_ids must contain non-empty string IDs' };
    }
    ids.push(id.trim());
  }

  const uniqueIds = [...new Set(ids)];
  if (uniqueIds.length !== ids.length)
    return { error: 'addon_group_ids must not contain duplicates' };
  if (uniqueIds.length === 0) return { ids: [] };

  const placeholders = uniqueIds.map(() => '?').join(',');
  const activeIds = new Set(
    (
      db
        .prepare(`SELECT id FROM addon_groups WHERE is_active = 1 AND id IN (${placeholders})`)
        .all(...uniqueIds) as { id: string }[]
    ).map((row) => row.id),
  );
  const retainedIds = categoryId
    ? new Set(
        (
          db
            .prepare(
              `SELECT addon_group_id FROM category_addon_groups
       WHERE category_id = ? AND addon_group_id IN (${placeholders})`,
            )
            .all(categoryId, ...uniqueIds) as { addon_group_id: string }[]
        ).map((row) => row.addon_group_id),
      )
    : new Set<string>();
  const missingIds = uniqueIds.filter((id) => !activeIds.has(id) && !retainedIds.has(id));
  if (missingIds.length > 0) {
    return { error: `Unknown or inactive addon_group_ids: ${missingIds.join(', ')}` };
  }

  return { ids: uniqueIds };
}

export function loadAddonGroupIdsByCategory(
  db: ReturnType<typeof getDatabase>,
  categories: { id: string }[],
): Map<string, string[]> {
  const categoryIds = [...new Set(categories.map((category) => category.id).filter(Boolean))];
  if (categoryIds.length === 0) return new Map();

  const placeholders = categoryIds.map(() => '?').join(',');
  const rows = db
    .prepare(
      `SELECT category_id, addon_group_id FROM category_addon_groups
     WHERE category_id IN (${placeholders}) ORDER BY category_id, addon_group_id`,
    )
    .all(...categoryIds) as { category_id: string; addon_group_id: string }[];
  const result = new Map<string, string[]>();
  for (const row of rows) {
    const ids = result.get(row.category_id) || [];
    ids.push(row.addon_group_id);
    result.set(row.category_id, ids);
  }
  return result;
}

export function slugForName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');
}

export function validateParentCategory(
  db: ReturnType<typeof getDatabase>,
  parentId: unknown,
  categoryId?: string,
  retainedParentId?: string | null,
): { kind: 'reference_invalid' | 'cycle'; message: string } | null {
  if (parentId === null || parentId === undefined || parentId === '') return null;
  if (typeof parentId !== 'string')
    return { kind: 'reference_invalid', message: 'parent_id must be a string or null' };
  const normalizedParentId = parentId.trim();
  if (!normalizedParentId) return null;
  if (categoryId && normalizedParentId === categoryId)
    return { kind: 'cycle', message: 'Category cannot be its own parent' };

  const parent = db
    .prepare('SELECT id, parent_id, is_active FROM categories WHERE id = ? AND deleted_at IS NULL')
    .get(normalizedParentId) as
    | { id: string; parent_id: string | null; is_active: number }
    | undefined;
  if (!parent || (!parent.is_active && normalizedParentId !== retainedParentId))
    return { kind: 'reference_invalid', message: 'Parent category not found or inactive' };

  let current: { id: string; parent_id: string | null } | undefined = parent;
  const seen = new Set<string>();
  while (current?.parent_id) {
    if (categoryId && current.parent_id === categoryId)
      return { kind: 'cycle', message: 'Category parent cannot create a cycle' };
    if (seen.has(current.parent_id))
      return { kind: 'cycle', message: 'Category tree already contains a cycle' };
    seen.add(current.parent_id);
    current = db
      .prepare('SELECT id, parent_id FROM categories WHERE id = ? AND deleted_at IS NULL')
      .get(current.parent_id) as { id: string; parent_id: string | null } | undefined;
  }

  if (normalizedParentId !== retainedParentId) {
    if (parent.parent_id !== null) {
      return {
        kind: 'reference_invalid',
        message: 'Parent category must be a root category (maximum 2 levels supported)',
      };
    }

    if (categoryId) {
      const { count: childCount } = db
        .prepare(
          'SELECT COUNT(*) as count FROM categories WHERE parent_id = ? AND deleted_at IS NULL',
        )
        .get(categoryId) as { count: number };
      if (childCount > 0) {
        return {
          kind: 'reference_invalid',
          message: 'Cannot assign a parent to a category that has subcategories',
        };
      }
    }
  }
  return null;
}

export function normalizeCategoryIdentityName(name: string): string {
  return name.trim().toLowerCase();
}

export function findDuplicateSiblingCategory(
  db: ReturnType<typeof getDatabase>,
  name: string,
  parentId: string | null,
  excludeCategoryId?: string,
): { id: string; name: string } | undefined {
  const normalized = normalizeCategoryIdentityName(name);
  const siblings = db
    .prepare(
      `SELECT id, name FROM categories
       WHERE deleted_at IS NULL
         AND COALESCE(NULLIF(TRIM(parent_id), ''), '') = COALESCE(?, '')
         AND (? IS NULL OR id != ?)`,
    )
    .all(parentId, excludeCategoryId ?? null, excludeCategoryId ?? null) as {
    id: string;
    name: string;
  }[];
  return siblings.find(
    (sibling) => normalizeCategoryIdentityName(String(sibling.name ?? '')) === normalized,
  );
}

export function captureParentCategoryRejection(kind: 'reference_invalid' | 'cycle'): void {
  const failure = serializeOperationFailure({
    capture_point:
      kind === 'cycle'
        ? 'fc.backend.category.parent_cycle'
        : 'fc.backend.category.parent_reference_invalid',
    outcome: 'not_applied',
  });
  try {
    if (failure) cloudSync.captureOperationFailure(failure);
  } catch {
    // Diagnostics cannot change the category validation response.
  }
}

export function captureCategoryValidation(
  validationCode: 'name_required' | 'addon_group_ids_invalid',
): void {
  const failure = serializeOperationFailure({
    capture_point: 'fc.backend.category.save.validation',
    outcome: 'not_applied',
    facts: { validation_code: validationCode },
  });
  try {
    if (failure) cloudSync.captureOperationFailure(failure);
  } catch {
    // Diagnostics cannot change category validation responses.
  }
}

export class CategoryInputError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

type CategoryWriteOptions = {
  audit?: Pick<Parameters<typeof recordAudit>[0], 'actor' | 'source'>;
  auditDetails?: Record<string, unknown>;
};

/** Validates and inserts one category; shared by the categories route and AI proposals. */
export function createCategoryRecord(
  db: ReturnType<typeof getDatabase>,
  body: Record<string, unknown>,
  options: CategoryWriteOptions = {},
): string {
  const { name, description, parent_id, sort_order, is_active, color, icon, addon_group_ids } =
    body;

  const categoryName = normalizeCategoryName(name);
  if (!categoryName) {
    captureCategoryValidation('name_required');
    throw new CategoryInputError(400, 'Name is required');
  }

  const parentError = validateParentCategory(db, parent_id);
  if (parentError) {
    captureParentCategoryRejection(parentError.kind);
    throw new CategoryInputError(400, parentError.message);
  }

  const normalizedParentId = normalizeOptionalString(parent_id);
  if (findDuplicateSiblingCategory(db, categoryName, normalizedParentId)) {
    throw new CategoryInputError(
      400,
      normalizedParentId
        ? 'A subcategory with this name already exists under the selected parent'
        : 'A root category with this name already exists',
    );
  }

  const addonGroupValidation = validateCategoryAddonGroupIds(db, addon_group_ids);
  if (addonGroupValidation.error) {
    captureCategoryValidation('addon_group_ids_invalid');
    throw new CategoryInputError(400, addonGroupValidation.error);
  }

  const slug = slugForName(categoryName);
  const id = generateShortId('categories');
  const insertCategory = db.transaction(() => {
    db.prepare(`
      INSERT INTO categories (id, name, slug, description, parent_id, sort_order, is_active, color, icon, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      id,
      categoryName,
      slug,
      normalizeOptionalString(description),
      normalizeOptionalString(parent_id),
      sort_order || 0,
      is_active !== false ? 1 : 0,
      normalizeOptionalString(color),
      normalizeOptionalString(icon),
      now(),
      now(),
    );

    if (addonGroupValidation.ids) {
      const insertAddonGroup = db.prepare(
        'INSERT INTO category_addon_groups (category_id, addon_group_id) VALUES (?, ?)',
      );
      for (const addonGroupId of addonGroupValidation.ids) insertAddonGroup.run(id, addonGroupId);
    }
    recordAudit({
      action: 'category.created',
      entityId: id,
      entityName: categoryName,
      details: options.auditDetails,
      ...options.audit,
    });
  });
  insertCategory();
  return id;
}
/** Validates and saves category edits; shared by the categories route and AI proposals. */
export function updateCategoryRecord(
  db: ReturnType<typeof getDatabase>,
  categoryId: string,
  body: Record<string, unknown>,
  options: CategoryWriteOptions = {},
): void {
  const { name, description, parent_id, sort_order, is_active, color, icon, addon_group_ids } =
    body;

  const category = db
    .prepare('SELECT * FROM categories WHERE id = ? AND deleted_at IS NULL')
    .get(categoryId) as
    | ({
        id: string;
        name?: string | null;
        slug?: string | null;
        parent_id?: string | null;
        is_active?: number | boolean | null;
      } & Record<string, unknown>)
    | undefined;
  if (!category) {
    throw new CategoryInputError(404, 'Category not found');
  }

  const hasName = hasOwn(body, 'name');
  const categoryName = hasName ? normalizeCategoryName(name) : null;
  if (hasName && !categoryName) {
    captureCategoryValidation('name_required');
    throw new CategoryInputError(400, 'Name is required');
  }
  const currentParentId = normalizeOptionalString(category.parent_id);
  if (hasOwn(body, 'parent_id')) {
    const parentError = validateParentCategory(db, parent_id, categoryId, currentParentId);
    if (parentError) {
      captureParentCategoryRejection(parentError.kind);
      throw new CategoryInputError(400, parentError.message);
    }
  }

  const currentName = String(category.name ?? '');
  const effectiveName = hasName ? categoryName! : currentName;
  const effectiveParentId = hasOwn(body, 'parent_id')
    ? normalizeOptionalString(parent_id)
    : currentParentId;
  const identityChanged =
    normalizeCategoryIdentityName(effectiveName) !== normalizeCategoryIdentityName(currentName) ||
    effectiveParentId !== currentParentId;
  if (identityChanged) {
    if (findDuplicateSiblingCategory(db, effectiveName, effectiveParentId, categoryId)) {
      throw new CategoryInputError(
        400,
        effectiveParentId
          ? 'A subcategory with this name already exists under the selected parent'
          : 'A root category with this name already exists',
      );
    }
  }

  if (hasOwn(body, 'is_active') && !is_active && Boolean(category.is_active)) {
    const { count: childCount } = db
      .prepare(
        'SELECT COUNT(*) as count FROM categories WHERE parent_id = ? AND deleted_at IS NULL',
      )
      .get(categoryId) as { count: number };
    if (childCount > 0) {
      throw new CategoryInputError(
        400,
        'Cannot deactivate a category that has subcategories. Move or delete its subcategories first.',
        { childCount },
      );
    }
  }

  const addonGroupValidation: { ids?: string[]; error?: string } = hasOwn(body, 'addon_group_ids')
    ? validateCategoryAddonGroupIds(db, addon_group_ids, categoryId)
    : {};
  if (addonGroupValidation.error) {
    captureCategoryValidation('addon_group_ids_invalid');
    throw new CategoryInputError(400, addonGroupValidation.error);
  }

  const slug = categoryName ? slugForName(categoryName) : category.slug;
  const activeInt = is_active !== undefined ? (is_active ? 1 : 0) : undefined;

  const saveCategory = db.transaction(() => {
    db.prepare(`
      UPDATE categories SET
      name = CASE WHEN @has_name = 1 THEN @name ELSE name END,
      slug = @slug,
      description = CASE WHEN @has_description = 1 THEN @description ELSE description END,
      parent_id = CASE WHEN @has_parent_id = 1 THEN @parent_id ELSE parent_id END,
      sort_order = CASE WHEN @has_sort_order = 1 THEN @sort_order ELSE sort_order END,
      is_active = CASE WHEN @has_is_active = 1 THEN @is_active ELSE is_active END,
      color = CASE WHEN @has_color = 1 THEN @color ELSE color END,
      icon = CASE WHEN @has_icon = 1 THEN @icon ELSE icon END,
      updated_at = @updated_at
      WHERE id = @id
    `).run({
      has_name: hasName ? 1 : 0,
      name: categoryName,
      slug,
      has_description: hasOwn(body, 'description') ? 1 : 0,
      description: normalizeOptionalString(description),
      has_parent_id: hasOwn(body, 'parent_id') ? 1 : 0,
      parent_id: normalizeOptionalString(parent_id),
      has_sort_order: hasOwn(body, 'sort_order') ? 1 : 0,
      sort_order: sort_order ?? null,
      has_is_active: hasOwn(body, 'is_active') ? 1 : 0,
      is_active: activeInt ?? null,
      has_color: hasOwn(body, 'color') ? 1 : 0,
      color: normalizeOptionalString(color),
      has_icon: hasOwn(body, 'icon') ? 1 : 0,
      icon: normalizeOptionalString(icon),
      updated_at: now(),
      id: categoryId,
    });

    if (addonGroupValidation.ids !== undefined) {
      db.prepare('DELETE FROM category_addon_groups WHERE category_id = ?').run(categoryId);
      const insertAddonGroup = db.prepare(
        'INSERT INTO category_addon_groups (category_id, addon_group_id) VALUES (?, ?)',
      );
      for (const addonGroupId of addonGroupValidation.ids)
        insertAddonGroup.run(categoryId, addonGroupId);
    }
    const saved = db.prepare('SELECT * FROM categories WHERE id = ?').get(categoryId) as Record<
      string,
      unknown
    >;
    recordAudit({
      action: 'category.updated',
      entityId: categoryId,
      entityName: String(saved.name ?? ''),
      before: category,
      after: saved,
      details: {
        ...(addonGroupValidation.ids !== undefined
          ? { addon_group_ids: addonGroupValidation.ids }
          : {}),
        ...options.auditDetails,
      },
      ...options.audit,
    });
  });
  saveCategory();
}
