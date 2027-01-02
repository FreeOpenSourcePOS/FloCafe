import type { AuditActionId, AuditSource } from '../../shared/audit';
import { getDatabase, GOOGLE_DRIVE_PRIVATE_SETTING_KEYS, withTxn } from '../db';
import { AUDIT_CHANGED, isSecretKey } from '../lib/audit-redaction';
import { recordAudit, type AuditActor } from './audit-log';

const SECRET_SETTING_KEYS = new Set<string>([
  'cloud_pos_hash',
  'cloud_device_secret',
  'cloud_api_key',
  'cloud_deletion_status_token',
  'jwt_secret',
  'mobile_pairing_code',
  'roadmap_staff_secret',
  ...GOOGLE_DRIVE_PRIVATE_SETTING_KEYS,
]);

// Machine bookkeeping that changes as a side effect and describes no decision.
const BOOKKEEPING_KEY_RE =
  /(_at|_change_id|_sync_pending|_last_error|_revision|_high_water_ms|_explicit)$|^(sequence_repair_|cloud_last_)/;

function snapshot(): Map<string, string | null> {
  const rows = getDatabase().prepare('SELECT key, value FROM settings').all() as {
    key: string;
    value: string | null;
  }[];
  return new Map(rows.map((row) => [row.key, row.value]));
}

/**
 * Runs a settings write and records the keys whose values actually changed, in
 * one transaction. Secret values are recorded only as changed.
 */
export function auditedSettings<T>(
  group: string,
  mutate: () => T,
  action: AuditActionId = 'settings.updated',
  attribution: { actor?: AuditActor; source?: AuditSource } = {},
): T {
  return withTxn(() => {
    const before = snapshot();
    const result = mutate();
    const after = snapshot();
    const previous: Record<string, unknown> = {};
    const next: Record<string, unknown> = {};
    for (const key of new Set([...before.keys(), ...after.keys()])) {
      if (BOOKKEEPING_KEY_RE.test(key) || before.get(key) === after.get(key)) continue;
      const secret = SECRET_SETTING_KEYS.has(key) || isSecretKey(key);
      previous[key] = secret ? AUDIT_CHANGED : (before.get(key) ?? null);
      next[key] = secret ? `${AUDIT_CHANGED} ` : (after.get(key) ?? null);
    }
    const keys = Object.keys(next);
    if (keys.length > 0) {
      recordAudit({
        ...attribution,
        action,
        entityId: group,
        entityName: group,
        before: previous,
        after: next,
        details: { keys },
      });
    }
    return result;
  });
}
