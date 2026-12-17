import { randomUUID } from 'node:crypto';
import { getDatabase, now } from '../db';
import type { MenuCategoryChange } from '../../shared/menu-import';
import { CsvImportError } from './csv';

const normalize = (name: string) => name.trim().toLowerCase();

export const menuCategoryKey = (name: string, parent: string) =>
  JSON.stringify([normalize(parent), normalize(name)]);

export function parseMenuCategoryChanges(value: unknown): Map<string, MenuCategoryChange> {
  if (value === undefined) return new Map();
  if (!Array.isArray(value) || value.length > 10_000) {
    throw new CsvImportError('Invalid menu category changes');
  }
  const changes = new Map<string, MenuCategoryChange>();
  for (const change of value) {
    if (
      !change ||
      typeof change.key !== 'string' ||
      typeof change.name !== 'string' ||
      typeof change.parent !== 'string' ||
      typeof change.categoryId !== 'string' ||
      !change.name.trim() ||
      change.name.length > 10_000 ||
      change.parent.length > 10_000 ||
      changes.has(change.key)
    ) {
      throw new CsvImportError('Invalid menu category change');
    }
    changes.set(change.key, {
      key: change.key,
      name: change.name.trim(),
      parent: change.parent.trim(),
      categoryId: change.categoryId,
    });
  }
  return changes;
}

type Category = {
  id: string;
  name: string;
  parent_id: string | null;
  raw_parent_id: string | null;
  is_active: boolean;
};

type Resolution = { error: string } | { target: Category | null; pending: Category[] };

export function loadMenuImportCategories(db: ReturnType<typeof getDatabase>) {
  const entries = db
    .prepare(
      'SELECT id, name, parent_id, is_active FROM categories WHERE deleted_at IS NULL ORDER BY id',
    )
    .all() as Array<{ id: string; name: string; parent_id: string | null; is_active: number }>;
  const existingIds = new Set(entries.map(({ id }) => id));
  const byId = new Map<string, Category>();
  const byName = new Map<string, Category[]>();
  const createdIds = new Set<string>();

  function add(category: Category) {
    byId.set(category.id, category);
    const key = normalize(category.name);
    const matches = byName.get(key);
    if (matches) matches.push(category);
    else byName.set(key, [category]);
  }

  for (const entry of entries) {
    const parent = entry.parent_id?.trim() || null;
    add({
      id: entry.id,
      name: entry.name,
      parent_id: parent && existingIds.has(parent) ? parent : null,
      raw_parent_id: parent,
      is_active: Boolean(entry.is_active),
    });
  }

  function isActive(category: Category): boolean {
    const seen = new Set([category.id]);
    let next: Category | undefined = category;
    while (next) {
      if (!next.is_active) return false;
      const parent = next.raw_parent_id;
      if (!parent || seen.has(parent)) return true;
      seen.add(parent);
      next = byId.get(parent);
    }
    return false;
  }

  function resolve({
    name,
    parent,
    hasParentColumn,
    createMissing,
    retainedCategoryId,
    mappedId,
  }: {
    name: string;
    parent: string;
    hasParentColumn: boolean;
    createMissing: boolean;
    retainedCategoryId?: string;
    mappedId?: string;
  }): Resolution {
    const pending: Category[] = [];
    const plan = (name: string, parentId: string | null) => {
      const category = {
        id: randomUUID(),
        name,
        parent_id: parentId,
        raw_parent_id: parentId,
        is_active: true,
      };
      pending.push(category);
      return category;
    };
    const match = (target: Category | null): Resolution => {
      if (target && target.id !== retainedCategoryId) {
        const existingParent = byId.get(target.parent_id ?? '');
        if (
          (pending.includes(target) && existingParent && !isActive(existingParent)) ||
          (!pending.includes(target) && !isActive(target))
        ) {
          return {
            error: `category "${mappedId ? target.name : name}" is inactive or has an inactive parent`,
          };
        }
      }
      return { target, pending };
    };

    if (mappedId) {
      const target = byId.get(mappedId);
      return target ? match(target) : { error: 'the selected category no longer exists' };
    }
    if (!name) {
      return parent
        ? { error: 'category is required when category_parent is provided' }
        : match(null);
    }

    const matches = byName.get(normalize(name)) ?? [];
    if (!parent) {
      const existing = matches.filter(({ id }) => existingIds.has(id));
      const roots = hasParentColumn ? existing.filter((category) => !category.parent_id) : [];
      if (roots.length === 1) return match(roots[0]);
      if (roots.length > 1) return { error: `category "${name}" is ambiguous` };
      if (existing.length === 1) return match(existing[0]);
      if (existing.length > 1) {
        return { error: `category "${name}" is ambiguous — specify category_parent` };
      }
      const newRoot = matches.find((category) => !category.parent_id);
      if (newRoot) return match(newRoot);
      if (createMissing) return match(plan(name, null));
      return { error: `category "${name}" not found — import categories first` };
    }

    const parents = byName.get(normalize(parent)) ?? [];
    const roots = parents.filter((category) => !category.parent_id);
    if (roots.length > 1) return { error: `category_parent "${parent}" is ambiguous` };

    const root = roots[0];
    const children = root
      ? matches.filter((category) => category.parent_id === root.id)
      : matches.filter((category) =>
          parents.some((candidate) => candidate.id === category.parent_id),
        );
    if (children.length === 1) return match(children[0]);
    if (children.length > 1) {
      return { error: `category "${name}" under parent "${parent}" is ambiguous` };
    }
    if (!root && parents.some(({ id }) => existingIds.has(id))) {
      return { error: `category_parent "${parent}" is not a root category` };
    }
    if (!createMissing) {
      return {
        error: root
          ? `category "${name}" under parent "${parent}" not found — import categories first`
          : `category_parent "${parent}" not found — import categories first`,
      };
    }
    if (normalize(name) === normalize(parent)) {
      return { error: `category "${name}" cannot be its own parent` };
    }

    return match(plan(name, (root ?? plan(parent, null)).id));
  }

  function save(pending: Category[]) {
    if (!pending.length) return;
    const insert = db.prepare(
      `INSERT INTO categories (id, name, slug, parent_id, sort_order, is_active, created_at, updated_at)
       VALUES (?, ?, ?, ?, 0, 1, ?, ?)`,
    );
    for (const category of pending) {
      const slug = normalize(category.name)
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/(^-|-$)/g, '');
      const timestamp = now();
      insert.run(category.id, category.name, slug, category.parent_id, timestamp, timestamp);
      add(category);
      createdIds.add(category.id);
    }
  }

  return {
    resolve,
    save,
    byId,
    createdIds,
    entries,
    choices: () =>
      entries.flatMap(({ id }) => {
        const category = byId.get(id)!;
        if (!isActive(category)) return [];
        const parent = byId.get(category.parent_id ?? '');
        return [{ id, label: parent ? `${parent.name} → ${category.name}` : category.name }];
      }),
    newCategories: () =>
      [...createdIds].map((id) => {
        const category = byId.get(id)!;
        return { name: category.name, parent: byId.get(category.parent_id ?? '')?.name ?? '' };
      }),
  };
}
