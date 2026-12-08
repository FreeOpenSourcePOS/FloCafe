/** Daily automatic database backups kept outside the app's data folder. */

import { app } from 'electron';
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createBackup, getDatabase, getSettingValue, upsertSettings } from '../db';
import { recordStandaloneAudit } from './audit-log';
import { isDemoMode } from '../demo/runtime';

export const LOCAL_BACKUP_SETTING_KEY = 'local_backup_enabled';
export const LOCAL_BACKUP_RETENTION = 5;
/** Startup and shutdown backups are skipped when the newest backup is younger than this. */
export const SESSION_BACKUP_MIN_AGE_MS = 60 * 60_000;
/** Manual Store Doctor backups refuse rapid repeats within this window to preserve older restore points. */
export const MANUAL_BACKUP_MIN_AGE_MS = 5 * 60_000;

const DAY_MS = 24 * 60 * 60_000;
const CHECK_INTERVAL_MS = 60 * 60_000;
const STARTUP_DELAY_MS = 2 * 60_000;
const BACKUP_FILE_PATTERN =
  /^flo-backup-(\d{4})-(\d{2})-(\d{2})T(\d{2})-(\d{2})-(\d{2})(?:-(\d{3}))?Z\.db$/;

export function getLocalBackupDir(): string {
  // Demo backups must never land beside, or prune, the live ones.
  if (isDemoMode()) return path.join(app.getPath('userData'), 'FloCafe', 'Backups');
  try {
    return path.join(app.getPath('documents'), 'FloCafe', 'Backups');
  } catch {
    return path.join(app.getPath('userData'), 'FloCafe', 'Backups');
  }
}

export function isLocalBackupEnabled(): boolean {
  return getSettingValue(LOCAL_BACKUP_SETTING_KEY) !== 'false';
}

export function setLocalBackupEnabled(enabled: boolean): void {
  upsertSettings({ [LOCAL_BACKUP_SETTING_KEY]: enabled ? 'true' : 'false' });
  if (!enabled) {
    localBackup.cancel();
  }
}

export function localBackupFileName(at: Date): string {
  return `flo-backup-${at.toISOString().replace(/[:.]/g, '-')}.db`;
}

export function parseLocalBackupTime(fileName: string): number | null {
  const match = BACKUP_FILE_PATTERN.exec(fileName);
  if (!match) return null;
  const [, y, mo, d, h, mi, s, ms = '0'] = match;
  const time = Date.UTC(
    Number(y),
    Number(mo) - 1,
    Number(d),
    Number(h),
    Number(mi),
    Number(s),
    Number(ms),
  );
  return Number.isNaN(time) ? null : time;
}

let lastPublish = { wallMs: 0, stampMs: 0 };

function currentNowMs(): number {
  const now = Date.now();
  return now >= lastPublish.wallMs ? Math.max(now, lastPublish.stampMs) : now;
}

/**
 * Newest first. Files dated ahead of the clock sort last: their time cannot be trusted.
 * Only files this service wrote are ever listed.
 */
export function listLocalBackups(
  dir: string = getLocalBackupDir(),
  nowMs = currentNowMs(),
): string[] {
  try {
    return fs
      .readdirSync(dir)
      .map((name) => ({ name, time: parseLocalBackupTime(name) }))
      .filter((entry): entry is { name: string; time: number } => entry.time !== null)
      .sort(
        (a, b) =>
          Number(a.time > nowMs) - Number(b.time > nowMs) ||
          b.time - a.time ||
          b.name.localeCompare(a.name),
      )
      .map((entry) => entry.name);
  } catch {
    return [];
  }
}

export function getLastLocalBackupAt(dir?: string): string | null {
  const newest = listLocalBackups(dir)[0];
  return newest ? new Date(parseLocalBackupTime(newest) as number).toISOString() : null;
}

export function isLocalBackupDue(
  newestFileName: string | undefined,
  nowMs = currentNowMs(),
): boolean {
  if (!newestFileName) return true;
  const last = parseLocalBackupTime(newestFileName);
  return last === null || last > nowMs || nowMs - last >= DAY_MS;
}

/** Keeps the newest backups by listing order; `justWritten` is always kept. */
export function pruneLocalBackups(
  dir: string,
  keep: number = LOCAL_BACKUP_RETENTION,
  justWritten?: string,
): string[] {
  const listed = listLocalBackups(dir);
  const ranked =
    justWritten && listed.includes(justWritten)
      ? [justWritten, ...listed.filter((name) => name !== justWritten)]
      : listed;
  const removed: string[] = [];
  for (const name of ranked.slice(keep)) {
    try {
      fs.unlinkSync(path.join(dir, name));
      removed.push(name);
    } catch (error) {
      console.warn(`[LocalBackup] Could not remove old backup ${name}:`, error);
    }
  }
  return removed;
}

function removeQuietly(filePath: string): void {
  try {
    fs.unlinkSync(filePath);
  } catch {
    // Ignore cleanup failure
  }
}

function stagingPath(dir: string): string {
  return path.join(dir, `.flo-backup-${randomUUID()}.tmp`);
}

/** Links a staged file in under the first free backup name; never replaces an existing file. */
function publishBackup(stagedPath: string, dir: string): string {
  const wallMs = Date.now();
  const startStamp = wallMs >= lastPublish.wallMs ? Math.max(wallMs, lastPublish.stampMs) : wallMs;
  for (let stamp = startStamp; ; stamp++) {
    const name = localBackupFileName(new Date(stamp));
    try {
      fs.linkSync(stagedPath, path.join(dir, name));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue;
      throw error;
    }
    lastPublish = { wallMs, stampMs: stamp };
    removeQuietly(stagedPath);
    return name;
  }
}

/** Copies a finished backup into the local backup folder and applies retention. Best effort. */
export function retainBackupLocally(sourcePath: string): string | null {
  if (!isLocalBackupEnabled()) return null;
  let tempTarget: string | null = null;
  try {
    const dir = getLocalBackupDir();
    fs.mkdirSync(dir, { recursive: true });
    tempTarget = stagingPath(dir);
    fs.copyFileSync(sourcePath, tempTarget);
    const name = publishBackup(tempTarget, dir);
    tempTarget = null;
    pruneLocalBackups(dir, LOCAL_BACKUP_RETENTION, name);
    return path.join(dir, name);
  } catch (error) {
    if (tempTarget) removeQuietly(tempTarget);
    console.warn('[LocalBackup] Could not keep a copy of the backup:', error);
    return null;
  }
}

/** A never-used database is not worth a slot: it would push real backups out of retention. */
function hasBusinessData(): boolean {
  const db = getDatabase();
  return ['orders', 'products', 'customers'].some(
    (table) => db.prepare(`SELECT 1 FROM ${table} LIMIT 1`).get() !== undefined,
  );
}

function recordLocalBackup(
  action: 'backup.created' | 'backup.failed',
  name?: string,
  kind: 'automatic' | 'manual' = 'automatic',
): void {
  recordStandaloneAudit({
    action,
    entityName: name,
    outcome: action === 'backup.failed' ? 'failure' : 'success',
    source: kind === 'manual' ? 'api' : 'system',
    actor: kind === 'manual' ? undefined : { type: 'system', id: null },
    details: { destination: 'local', kind },
    eventData: { destination: 'local' },
    events: action === 'backup.failed' ? ['backup.failed'] : undefined,
  });
}

class LocalBackupService {
  private timer: ReturnType<typeof setInterval> | null = null;
  private startupTimer: ReturnType<typeof setTimeout> | null = null;
  private running: Promise<void> | null = null;
  private runningKind: 'auto' | 'manual' | null = null;
  private sessionRun: Promise<boolean> | null = null;
  private sessionController: AbortController | null = null;
  private abortController: AbortController | null = null;
  private stopping = false;

  start(): void {
    this.stopping = false;
    if (this.timer) return;
    this.timer = setInterval(() => void this.runIfDue(), CHECK_INTERVAL_MS);
    this.timer.unref?.();
    this.startupTimer = setTimeout(() => void this.runIfDue(), STARTUP_DELAY_MS);
    this.startupTimer.unref?.();
  }

  async stop(): Promise<void> {
    this.stopping = true;
    if (this.timer) clearInterval(this.timer);
    if (this.startupTimer) clearTimeout(this.startupTimer);
    this.timer = null;
    this.startupTimer = null;
    this.abortController?.abort();
    this.sessionController?.abort();
    await this.running?.catch(() => {});
    await this.sessionRun?.catch(() => {});
  }

  cancel(): void {
    this.abortController?.abort();
  }

  runIfDue(): Promise<void> {
    if (this.stopping) return Promise.resolve();
    if (this.running) {
      if (this.runningKind === 'auto') return this.running;
      const inFlight = this.running;
      return inFlight
        .catch(() => {})
        .then(() => {
          if (this.stopping) return undefined;
          if (this.running) return this.running;
          return this.startAutoBackupIfDue();
        });
    }
    return this.startAutoBackupIfDue();
  }

  private startAutoBackupIfDue(): Promise<void> {
    this.runningKind = 'auto';
    const run = this.backupIfDue()
      .catch((error) => console.warn('[LocalBackup] Backup skipped:', error))
      .finally(() => {
        if (this.running === run) {
          this.running = null;
          this.runningKind = null;
        }
        this.abortController = null;
      });
    this.running = run;
    return run;
  }

  /** True when a startup/shutdown backup would actually be written. */
  isSessionBackupWanted(minAgeMs: number = SESSION_BACKUP_MIN_AGE_MS): boolean {
    try {
      if (!isLocalBackupEnabled()) return false;
      const newest = listLocalBackups(getLocalBackupDir())[0];
      const last = newest ? parseLocalBackupTime(newest) : null;
      const age = last === null ? Infinity : currentNowMs() - last;
      return (age < 0 || age >= minAgeMs) && hasBusinessData();
    } catch {
      return false;
    }
  }

  /**
   * Backs up now unless the newest backup is younger than `minAgeMs`. Never throws, and gives up
   * after `timeoutMs` so a slow disk cannot hold startup or shutdown open.
   */
  async backupForSession(
    minAgeMs: number = SESSION_BACKUP_MIN_AGE_MS,
    timeoutMs = 15_000,
  ): Promise<boolean> {
    // Wait out any backup already in flight (including a startup one) before deciding.
    await this.sessionRun?.catch(() => {});
    await this.running?.catch(() => {});
    if (!this.isSessionBackupWanted(minAgeMs)) return false;
    const controller = new AbortController();
    this.sessionController = controller;
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const run = this.writeBackup(controller.signal, () => controller.signal.aborted)
      .catch((error) => {
        console.warn('[LocalBackup] Session backup skipped:', error);
        return false;
      })
      .finally(() => {
        clearTimeout(timer);
        if (this.sessionController === controller) this.sessionController = null;
        if (this.sessionRun === run) this.sessionRun = null;
      });
    this.sessionRun = run;
    return run;
  }

  private async backupIfDue(): Promise<void> {
    await this.sessionRun?.catch(() => {});
    if (this.stopping) return;
    if (!isLocalBackupEnabled()) return;
    if (!isLocalBackupDue(listLocalBackups(getLocalBackupDir())[0])) return;
    if (!hasBusinessData()) return;
    this.abortController = new AbortController();
    const controller = this.abortController;
    await this.writeBackup(controller.signal, () => this.stopping || controller.signal.aborted);
  }

  /**
   * Writes a manual local backup immediately, even if automatic local backups are disabled.
   * Serializes with any in-flight automatic/session/manual backup and refuses empty databases
   * or rapid repeat clicks so real recovery points cannot be evicted.
   */
  async createManualBackup(signal?: AbortSignal): Promise<{ fileName: string }> {
    while (this.running || this.sessionRun) {
      await Promise.allSettled([this.running, this.sessionRun].filter(Boolean));
      if (signal?.aborted) {
        throw new Error('Backup cancelled');
      }
    }
    if (!hasBusinessData()) {
      throw Object.assign(new Error('Cannot create a local backup from an empty database.'), {
        code: 'backup_empty_database',
      });
    }
    const dir = getLocalBackupDir();
    const newest = listLocalBackups(dir)[0];
    const newestMs = newest ? parseLocalBackupTime(newest) : null;
    if (
      newestMs !== null &&
      currentNowMs() - newestMs >= 0 &&
      currentNowMs() - newestMs < MANUAL_BACKUP_MIN_AGE_MS
    ) {
      throw Object.assign(new Error('A fresh local backup was already created recently.'), {
        code: 'backup_too_recent',
      });
    }

    const manualRun = (async (): Promise<{ fileName: string }> => {
      fs.mkdirSync(dir, { recursive: true });
      const staged = stagingPath(dir);
      let name: string;
      try {
        await createBackup(staged, signal);
        if (signal?.aborted) {
          removeQuietly(staged);
          throw new Error('Backup cancelled');
        }
        name = publishBackup(staged, dir);
      } catch (error) {
        removeQuietly(staged);
        if (!signal?.aborted) recordLocalBackup('backup.failed', undefined, 'manual');
        throw error;
      }
      recordLocalBackup('backup.created', name, 'manual');
      pruneLocalBackups(dir, LOCAL_BACKUP_RETENTION, name);
      return { fileName: name };
    })();

    this.runningKind = 'manual';
    const tracked: Promise<void> = manualRun
      .then(
        () => undefined,
        () => undefined,
      )
      .finally(() => {
        if (this.running === tracked) {
          this.running = null;
          this.runningKind = null;
        }
      });
    this.running = tracked;
    return manualRun;
  }

  private async writeBackup(signal: AbortSignal, isCancelled: () => boolean): Promise<boolean> {
    const dir = getLocalBackupDir();
    fs.mkdirSync(dir, { recursive: true });
    const staged = stagingPath(dir);
    let name: string;
    try {
      await createBackup(staged, signal);
      if (isCancelled() || !isLocalBackupEnabled()) {
        removeQuietly(staged);
        return false;
      }
      name = publishBackup(staged, dir);
    } catch (error) {
      removeQuietly(staged);
      if (!isCancelled()) recordLocalBackup('backup.failed');
      throw error;
    }
    recordLocalBackup('backup.created', name);
    pruneLocalBackups(dir, LOCAL_BACKUP_RETENTION, name);
    return true;
  }
}

export const localBackup = new LocalBackupService();
