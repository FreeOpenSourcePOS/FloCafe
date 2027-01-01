/** Whether a phone was ever paired. The flag outlives revoking phones and pruning the audit log. */
import { getDatabase, getSettingValue, upsertSettings } from '../../db';

export const REVFLO_ACTIVATED_SETTING = 'revflo_activated';

export function markRevfloActivated(): void {
  upsertSettings({ [REVFLO_ACTIVATED_SETTING]: '1' });
}

/** Stores paired before the flag existed are recognised from the audit log, then remembered. */
export function isRevfloActivated(): boolean {
  if (getSettingValue(REVFLO_ACTIVATED_SETTING) === '1') return true;
  const paired = getDatabase()
    .prepare(`SELECT 1 FROM audit_log WHERE action = 'connect.device_paired' LIMIT 1`)
    .get();
  if (!paired) return false;
  markRevfloActivated();
  return true;
}
