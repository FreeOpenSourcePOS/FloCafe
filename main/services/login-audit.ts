import { recordStandaloneAudit } from './audit-log';
import { getDatabase } from '../db';

/**
 * Password sign-ins on every surface. PIN sign-ins already write
 * `auth_audit_log`. The submitted email is never stored.
 */
export function recordPasswordLogin(
  outcome: 'success' | 'failure' | 'denied' | 'rate_limited',
  userId: string | null,
  details: Record<string, unknown> = {},
): void {
  const user = userId
    ? (getDatabase().prepare('SELECT name FROM users WHERE id = ?').get(userId) as
        | { name: string }
        | undefined)
    : undefined;
  recordStandaloneAudit({
    action: 'auth.login',
    entityId: userId,
    entityName: user?.name,
    outcome,
    severity: outcome === 'success' ? 'info' : 'critical',
    actor: userId ? { type: 'staff', id: userId } : { type: 'system', id: null },
    details,
  });
}
