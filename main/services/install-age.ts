/** When this install started, read in one place: the owner row, which setup writes first. */

import { getDatabase } from '../db';

export function installStartedAt(): string | null {
  const row = getDatabase()
    .prepare('SELECT created_at AS at FROM users ORDER BY rowid ASC LIMIT 1')
    .get() as { at?: string | null } | undefined;
  return row?.at ?? null;
}
