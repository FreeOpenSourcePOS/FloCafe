/** Which menu categories a staff member may sell. Orders themselves stay visible to everyone. */
import { AsyncLocalStorage } from 'async_hooks';
import { createHash } from 'crypto';
import type { Request } from 'express';
import { getDatabase, now, withTxn } from '../db';
import { isMenuAccessRole, MENU_ACCESS_ROLES } from '../../shared/menu-access';
import type { MenuAccessMode, MenuAccessSetting } from '../../shared/menu-access';
import { recordAudit } from './audit-log';
import { getContextIntegration } from './change-context';

export type SaleProductRow = {
  id: string;
  name?: string | null;
  deleted_at?: string | null;
  is_active?: number | boolean | null;
};

type Target = { table: 'role_menu_access' | 'user_menu_access'; key: 'role' | 'user_id' };
const ROLE: Target = { table: 'role_menu_access', key: 'role' };
const USER: Target = { table: 'user_menu_access', key: 'user_id' };

export class MenuAccessError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
    readonly current?: MenuAccessSetting,
  ) {
    super(message);
  }
}

const fullMenu = new AsyncLocalStorage<true>();

/** Customer orders accepted by staff are the customer's choice, so staff limits do not apply. */
export function withFullMenu<T>(work: () => T): T {
  return fullMenu.run(true, work);
}

export function staffId(req: Request): string {
  return String((req as Request & { user?: { userId?: unknown } }).user?.userId ?? '');
}

function parseIds(value: string): string[] {
  try {
    const ids: unknown = JSON.parse(value);
    return Array.isArray(ids) ? ids.map(String) : [];
  } catch {
    return [];
  }
}

function read(target: Target, id: string): MenuAccessSetting {
  const row = getDatabase()
    .prepare(`SELECT mode, category_ids FROM ${target.table} WHERE ${target.key} = ?`)
    .get(id) as { mode: 'all' | 'selected'; category_ids: string } | undefined;
  const mode: MenuAccessMode = row?.mode ?? (target === USER ? 'inherit' : 'all');
  const category_ids = row?.mode === 'selected' ? parseIds(row.category_ids) : [];
  const revision = createHash('sha256')
    .update(JSON.stringify([target.table, id, mode, category_ids]))
    .digest('hex');
  return { mode, category_ids, revision };
}

function withSubcategories(ids: string[]): Set<string> {
  const rows = getDatabase()
    .prepare(
      `WITH RECURSIVE allowed(id) AS (
         SELECT id FROM categories
         WHERE deleted_at IS NULL AND id IN (SELECT value FROM json_each(?))
         UNION
         SELECT c.id FROM categories c JOIN allowed a ON c.parent_id = a.id
         WHERE c.deleted_at IS NULL
       ) SELECT id FROM allowed`,
    )
    .all(JSON.stringify(ids)) as { id: string }[];
  return new Set(rows.map((row) => String(row.id)));
}

/** The categories this person may sell, subcategories included, or null for the whole menu. */
export function allowedMenuCategories(userId: string): Set<string> | null {
  const user = getDatabase().prepare('SELECT role FROM users WHERE id = ?').get(userId) as
    | { role: string }
    | undefined;
  if (!user || !isMenuAccessRole(user.role)) return null;
  const own = read(USER, userId);
  const setting = own.mode === 'inherit' ? read(ROLE, user.role) : own;
  return setting.mode === 'selected' ? withSubcategories(setting.category_ids) : null;
}

/** Refuses a product outside the actor's allowed categories. API keys and customers are exempt. */
export function assertMayAddToOrder(
  userId: string,
  product: { id: string; name?: string | null },
): void {
  if (fullMenu.getStore() || getContextIntegration()) return;
  const allowed = allowedMenuCategories(userId);
  if (!allowed) return;
  const row = getDatabase()
    .prepare('SELECT category_id FROM products WHERE id = ?')
    .get(product.id) as { category_id: string | null } | undefined;
  if (row?.category_id && allowed.has(String(row.category_id))) return;
  throw Object.assign(
    new Error(`"${product.name || product.id}" is not in the menu categories you can sell.`),
    { statusCode: 403, code: 'PRODUCT_NOT_ALLOWED', diagnosticCode: 'PRODUCT_NOT_ALLOWED' },
  );
}

export function listMenuAccess() {
  const db = getDatabase();
  const users = db.prepare('SELECT id, role FROM users').all() as { id: string; role: string }[];
  return {
    roles: MENU_ACCESS_ROLES.map((role) => ({ role, ...read(ROLE, role) })),
    users: users
      .filter((user) => isMenuAccessRole(user.role))
      .map((user) => ({ user_id: user.id, ...read(USER, user.id) })),
    categories: db
      .prepare(
        `SELECT id, name, parent_id FROM categories WHERE deleted_at IS NULL
         ORDER BY sort_order, name`,
      )
      .all(),
  };
}

function parseSetting(body: Record<string, unknown>, target: Target) {
  const { mode, category_ids: ids } = body;
  if (mode !== 'all' && mode !== 'selected' && !(mode === 'inherit' && target === USER)) {
    throw new MenuAccessError(400, 'invalid_mode', 'Choose all or selected categories');
  }
  if (mode !== 'selected') return { mode, categoryIds: [] as string[], names: [] as string[] };
  if (!Array.isArray(ids) || ids.length === 0 || ids.some((id) => typeof id !== 'string')) {
    throw new MenuAccessError(400, 'no_categories', 'Select at least one category');
  }
  const wanted = [...new Set(ids as string[])].sort();
  const known = getDatabase()
    .prepare(
      `SELECT id, name FROM categories
       WHERE deleted_at IS NULL AND id IN (SELECT value FROM json_each(?)) ORDER BY name`,
    )
    .all(JSON.stringify(wanted)) as { id: string; name: string }[];
  if (known.length !== wanted.length) {
    throw new MenuAccessError(400, 'unknown_category', 'A selected category no longer exists');
  }
  return { mode, categoryIds: wanted, names: known.map((category) => category.name) };
}

function save(target: Target, id: string, name: string, body: Record<string, unknown>) {
  const { mode, categoryIds, names } = parseSetting(body, target);
  return withTxn(() => {
    const current = read(target, id);
    if (body.revision !== current.revision) {
      throw new MenuAccessError(
        409,
        'revision_conflict',
        'Allowed menu categories changed in another session',
        current,
      );
    }
    const db = getDatabase();
    db.prepare(`DELETE FROM ${target.table} WHERE ${target.key} = ?`).run(id);
    if (mode === 'selected' || (mode === 'all' && target === USER)) {
      db.prepare(
        `INSERT INTO ${target.table} (${target.key}, mode, category_ids, updated_at)
         VALUES (?, ?, ?, ?)`,
      ).run(id, mode, JSON.stringify(categoryIds), now());
    }
    const saved = read(target, id);
    if (saved.revision !== current.revision) {
      recordAudit({
        action: 'menu_access.updated',
        entityId: id,
        entityName: name,
        details: {
          target: target === USER ? 'staff' : 'role',
          previous_mode: current.mode,
          mode,
          categories: names,
        },
      });
    }
    return saved;
  });
}

export function saveRoleMenuAccess(role: string, body: Record<string, unknown>) {
  if (!isMenuAccessRole(role)) {
    throw new MenuAccessError(400, 'role_unrestricted', 'This role always sells the whole menu');
  }
  return { role, ...save(ROLE, role, role, body) };
}

export function saveUserMenuAccess(userId: string, body: Record<string, unknown>) {
  const user = getDatabase().prepare('SELECT name, role FROM users WHERE id = ?').get(userId) as
    | { name: string; role: string }
    | undefined;
  if (!user) throw new MenuAccessError(404, 'staff_not_found', 'Staff member not found');
  if (!isMenuAccessRole(user.role)) {
    throw new MenuAccessError(400, 'role_unrestricted', 'This role always sells the whole menu');
  }
  return { user_id: userId, ...save(USER, userId, user.name, body) };
}
