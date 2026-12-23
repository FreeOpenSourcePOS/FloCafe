import { AsyncLocalStorage } from 'node:async_hooks';
import type { PermissionId } from '../../shared/permissions';

type Ceiling = { userId: string; permissions: ReadonlySet<PermissionId> };

const storage = new AsyncLocalStorage<Ceiling>();

/** While `fn` runs, `userId` holds at most `permissions`, however a handler asks. */
export function withPermissionCeiling<T>(
  userId: string,
  permissions: ReadonlySet<PermissionId>,
  fn: () => T,
): T {
  return storage.run({ userId, permissions }, fn);
}

export function permissionCeilingFor(userId: string): ReadonlySet<PermissionId> | null {
  const ceiling = storage.getStore();
  return ceiling && ceiling.userId === userId ? ceiling.permissions : null;
}
