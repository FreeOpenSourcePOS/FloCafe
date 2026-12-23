import { ROLE_KEYS, type Role } from './role-permissions';

/** Owners and managers always sell the whole menu, so they have no setting. */
export const MENU_ACCESS_ROLES: readonly Role[] = ROLE_KEYS.filter(
  (role) => role !== 'owner' && role !== 'manager',
);

export function isMenuAccessRole(role: string): boolean {
  return (MENU_ACCESS_ROLES as readonly string[]).includes(role);
}

/** `inherit` applies to a staff member only and means "use the role's setting". */
export type MenuAccessMode = 'inherit' | 'all' | 'selected';

export type MenuAccessSetting = {
  mode: MenuAccessMode;
  category_ids: string[];
  revision: string;
};
