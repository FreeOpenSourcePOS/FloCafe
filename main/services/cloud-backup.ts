/** Unified orchestration for local, Google Drive, and Dropbox backups. */

import { getSettingValue, isDatabaseOpen, upsertSettings } from '../db';
import { subscribeDomainEvents } from './domain-events';
import { googleDrive } from './google-drive';
import { dropbox } from './dropbox';
import { getLastLocalBackupAt, getLocalBackupDir, isLocalBackupEnabled } from './local-backup';
import { isDemoMode } from '../demo/runtime';
import { isOfflineMode } from './offline-mode';

export type CloudBackupSchedule = {
  enabled: boolean;
  type: 'hours' | 'daily' | 'weekly';
  interval_hours: number;
  daily_time: string;
  weekday: number;
  automatic_on_change: boolean;
  automatic_after_day_close: boolean;
  automatic_on_quit: boolean;
  change_debounce_minutes: number;
  minimum_interval_minutes: number;
};

let unsubscribeEvents: (() => void) | null = null;
let changeTimer: ReturnType<typeof setTimeout> | null = null;

function boolSetting(key: string, fallback: boolean): boolean {
  const value = getSettingValue(key);
  return value === null || value === undefined || value === '' ? fallback : value === 'true';
}

function intSetting(key: string, fallback: number, min: number, max: number): number {
  const value = Number(getSettingValue(key));
  return Number.isInteger(value) && value >= min && value <= max ? value : fallback;
}

export function getCloudBackupSchedule(): CloudBackupSchedule {
  const type = getSettingValue('cloud_backup_schedule_type');
  const dailyTime = getSettingValue('cloud_backup_daily_time') || '02:00';
  return {
    enabled: boolSetting('cloud_backup_schedule_enabled', false),
    type: type === 'hours' || type === 'weekly' ? type : 'daily',
    interval_hours: intSetting('cloud_backup_interval_hours', 24, 1, 168),
    daily_time: /^([01]\d|2[0-3]):[0-5]\d$/.test(dailyTime) ? dailyTime : '02:00',
    weekday: intSetting('cloud_backup_weekday', 0, 0, 6),
    automatic_on_change: boolSetting('cloud_backup_automatic_on_change', false),
    automatic_after_day_close: boolSetting('cloud_backup_automatic_after_day_close', true),
    automatic_on_quit: boolSetting('cloud_backup_automatic_on_quit', false),
    change_debounce_minutes: intSetting('cloud_backup_change_debounce_minutes', 15, 1, 1_440),
    minimum_interval_minutes: intSetting('cloud_backup_minimum_interval_minutes', 60, 1, 10_080),
  };
}

export function updateCloudBackupSchedule(
  input: Partial<CloudBackupSchedule>,
): CloudBackupSchedule {
  const updates: Record<string, string> = {};
  if (input.enabled !== undefined) {
    if (typeof input.enabled !== 'boolean') throw new Error('preferences_invalid');
    updates.cloud_backup_schedule_enabled = String(input.enabled);
  }
  if (input.type !== undefined) {
    if (!['hours', 'daily', 'weekly'].includes(input.type)) throw new Error('preferences_invalid');
    updates.cloud_backup_schedule_type = input.type;
  }
  const integers: Array<[keyof CloudBackupSchedule, string, number, number]> = [
    ['interval_hours', 'cloud_backup_interval_hours', 1, 168],
    ['weekday', 'cloud_backup_weekday', 0, 6],
    ['change_debounce_minutes', 'cloud_backup_change_debounce_minutes', 1, 1_440],
    ['minimum_interval_minutes', 'cloud_backup_minimum_interval_minutes', 1, 10_080],
  ];
  for (const [field, key, min, max] of integers) {
    if (input[field] === undefined) continue;
    const value = input[field];
    if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max)
      throw new Error('preferences_invalid');
    updates[key] = String(value);
  }
  if (input.daily_time !== undefined) {
    if (typeof input.daily_time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(input.daily_time))
      throw new Error('preferences_invalid');
    updates.cloud_backup_daily_time = input.daily_time;
  }
  for (const [field, key] of [
    ['automatic_on_change', 'cloud_backup_automatic_on_change'],
    ['automatic_after_day_close', 'cloud_backup_automatic_after_day_close'],
    ['automatic_on_quit', 'cloud_backup_automatic_on_quit'],
  ] as const) {
    if (input[field] === undefined) continue;
    if (typeof input[field] !== 'boolean') throw new Error('preferences_invalid');
    updates[key] = String(input[field]);
  }
  if (Object.keys(updates).length > 0) upsertSettings(updates);
  return getCloudBackupSchedule();
}

function safeDriveStatus() {
  try {
    return googleDrive.getStatus();
  } catch {
    return null;
  }
}

function safeDropboxStatus() {
  try {
    return dropbox.getStatus();
  } catch {
    return null;
  }
}

export function getCloudBackupStatus() {
  const drive = safeDriveStatus();
  const dropboxStatus = safeDropboxStatus();
  const failures = Math.max(
    drive?.last_backup_status === 'error' ? 1 : 0,
    dropboxStatus?.consecutive_failures || 0,
  );
  return {
    local: {
      enabled: isLocalBackupEnabled(),
      folder: getLocalBackupDir(),
      last_backup_at: getLastLocalBackupAt(),
    },
    providers: { google_drive: drive, dropbox: dropboxStatus },
    schedule: getCloudBackupSchedule(),
    failure_banner: failures >= 3,
    consecutive_failures: failures,
    safety_copies_stay_local: true,
  };
}

/** Drive keeps its own schedule, so it joins a trigger only when the owner has stored that choice. */
export function shouldRunDriveAutomatically(
  reason: 'change' | 'day_close' | 'quit',
  now = Date.now(),
): boolean {
  const triggerSettingKey =
    reason === 'day_close'
      ? 'cloud_backup_automatic_after_day_close'
      : reason === 'change'
        ? 'cloud_backup_automatic_on_change'
        : 'cloud_backup_automatic_on_quit';
  if (getSettingValue(triggerSettingKey) !== 'true') return false;
  const drive = safeDriveStatus();
  if (!drive?.connected) return false;
  const last = Date.parse(drive.last_attempt_at || drive.last_backup_at || '');
  const minimumMs = getCloudBackupSchedule().minimum_interval_minutes * 60_000;
  return !Number.isFinite(last) || now - last >= minimumMs;
}

async function runAutomatic(reason: 'change' | 'day_close' | 'quit'): Promise<void> {
  if (isDemoMode() || isOfflineMode()) return;
  const tasks: Promise<unknown>[] = [];
  if (shouldRunDriveAutomatically(reason))
    tasks.push(googleDrive.backupNow(undefined, 'automatic'));
  tasks.push(dropbox.runAutomaticBackup(reason));
  await Promise.allSettled(tasks);
}

export function startCloudBackup(): void {
  if (isDemoMode()) return;
  googleDrive.start();
  dropbox.start();
  if (unsubscribeEvents) return;
  unsubscribeEvents = subscribeDomainEvents((event) => {
    if (event.type === 'backup.completed' || event.type === 'backup.failed') return;
    const schedule = getCloudBackupSchedule();
    if (event.type === 'cash.day_closed' && schedule.automatic_after_day_close) {
      void runAutomatic('day_close');
      return;
    }
    if (!schedule.automatic_on_change) return;
    // Not restarted by later events, or a busy store would never reach the backup.
    if (changeTimer) return;
    changeTimer = setTimeout(() => {
      changeTimer = null;
      void runAutomatic('change');
    }, schedule.change_debounce_minutes * 60_000);
    changeTimer.unref?.();
  });
}

export async function backupCloudOnGracefulQuit(timeoutMs = 7_000): Promise<void> {
  if (!isDatabaseOpen()) return;
  if (!getCloudBackupSchedule().automatic_on_quit || isDemoMode() || isOfflineMode()) return;
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    await Promise.race([
      runAutomatic('quit'),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs);
        timer.unref?.();
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export async function stopCloudBackup(): Promise<void> {
  if (changeTimer) clearTimeout(changeTimer);
  changeTimer = null;
  unsubscribeEvents?.();
  unsubscribeEvents = null;
  await Promise.allSettled([googleDrive.stop(), dropbox.stop()]);
}

export function suspendCloudBackupForOfflineMode(): void {
  googleDrive.suspendForOfflineMode();
  dropbox.suspendForOfflineMode();
}

export async function prepareCloudBackupForDatabaseRestore(
  options: { discardUnresolvedBoundary?: boolean } = {},
): Promise<void> {
  let dropboxPrepared = false;
  try {
    await dropbox.prepareForDatabaseRestore();
    dropboxPrepared = true;
    await googleDrive.prepareForDatabaseRestore(options);
  } catch (error) {
    if (dropboxPrepared) dropbox.releaseDatabaseRestore();
    throw error;
  }
}

export function completeCloudBackupDatabaseRestore(): {
  committed: true;
  cleanupPending: boolean;
} {
  const dropboxResult = dropbox.completeDatabaseRestore();
  const driveResult = googleDrive.completeDatabaseRestore();
  return {
    committed: true,
    cleanupPending: dropboxResult.cleanupPending || driveResult.cleanupPending,
  };
}

export function releaseCloudBackupDatabaseRestore(): void {
  dropbox.releaseDatabaseRestore();
  googleDrive.releaseDatabaseRestore();
}
