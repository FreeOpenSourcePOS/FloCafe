/** Optional Dropbox App Folder integration for off-device database backups. */

import { app, safeStorage, shell } from 'electron';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as path from 'node:path';
import {
  createBackup,
  clearDropboxRestoreBinding,
  decodeBackupCursor,
  encodeBackupCursor,
  getBackupMetadata,
  getCurrentSchemaVersion,
  getDatabase,
  isDatabaseOpen,
  now,
  restoreBackup,
  upsertSettings,
  withDatabaseMaintenanceLock,
  type BackupPaginationOptions,
} from '../db';
import { clearInMemoryRevokedTokens, clearUserAuthCache } from '../middleware/security';
import { clearJWTSecretCache } from '../security/jwt-secret';
import { isDemoMode } from '../demo/runtime';
import { getOfflineModeAbortSignal, isOfflineMode } from './offline-mode';
import { recordStandaloneAudit, type AuditActor } from './audit-log';
import { createPkcePair, googleDrive, registerDatabaseRestoreParticipant } from './google-drive';

export const DROPBOX_RESTORE_CONFIRMATION = 'RESTORE DROPBOX BACKUP';
export const DROPBOX_WARNING_SETTING = 'dropbox_warning_acknowledged';
export const DROPBOX_SCOPES = [
  'account_info.read',
  'files.content.read',
  'files.content.write',
  'files.metadata.read',
] as const;

const BACKUP_FOLDER = '/FloCafe Backups';
const DEFAULT_RETENTION = 7;
const MAX_RETENTION = 100;
const UPLOAD_SESSION_CHUNK_BYTES = 8 * 1024 * 1024;
const REQUEST_TIMEOUT_MS = 30_000;
const CONTENT_TIMEOUT_MS = 10 * 60_000;
// Dropbox only accepts a redirect URI registered exactly in its App Console, so the port is fixed.
export const DROPBOX_REDIRECT_PORT = 53134;
export const DROPBOX_REDIRECT_URI = `http://localhost:${DROPBOX_REDIRECT_PORT}/oauth2callback`;
const ACTIVE_JOB_STATES: DropboxJobState[] = [
  'queued',
  'snapshot_created',
  'uploading',
  'restoring',
];
const OAUTH_TIMEOUT_MS = 5 * 60_000;
const SCHEDULE_INTERVAL_MS = 60 * 1000;

export type DropboxBackupKind = 'automatic' | 'manual';
export type DropboxJobState =
  | 'queued'
  | 'snapshot_created'
  | 'uploading'
  | 'restoring'
  | 'succeeded'
  | 'failed'
  | 'cancelled';
export type DropboxErrorCode =
  | 'configuration_unavailable'
  | 'secure_storage_unavailable'
  | 'not_connected'
  | 'reauth_required'
  | 'warning_acknowledgement_required'
  | 'permission_denied'
  | 'offline'
  | 'rate_limited'
  | 'quota_exceeded'
  | 'local_snapshot_failed'
  | 'upload_failed'
  | 'restore_validation_failed'
  | 'restore_failed'
  | 'preferences_invalid'
  | 'conflict'
  | 'cancelled'
  | 'unknown';

export type DropboxJob = {
  id: string;
  operation: 'backup' | 'restore';
  kind?: DropboxBackupKind;
  state: DropboxJobState;
  bytes_sent?: number;
  total_bytes?: number;
  remote_id?: string;
  error_code?: DropboxErrorCode;
  updated_at: string;
};

export type DropboxStatus = {
  configured: boolean;
  secure_storage_available: boolean;
  connected: boolean;
  enabled: boolean;
  auth_state:
    | 'configuration_unavailable'
    | 'storage_unavailable'
    | 'disconnected'
    | 'connected'
    | 'reauth_required';
  account_email: string | null;
  account_name: string | null;
  retention_count: number;
  used_bytes: number | null;
  allocated_bytes: number | null;
  last_backup_at: string | null;
  last_backup_status: 'success' | 'error' | null;
  last_error: DropboxErrorCode | null;
  consecutive_failures: number;
  warning_acknowledged: boolean;
  warning_required: boolean;
  job: DropboxJob | null;
};

export type DropboxRemoteBackup = {
  id: string;
  name: string;
  kind: DropboxBackupKind;
  created_at: string;
  bytes: number;
  sha256: string;
  schema_version: number;
  app_version: string;
  compatible: boolean;
};

type DropboxError = Error & { code: DropboxErrorCode; retryable?: boolean };
type StoredTokens = {
  access_token: string;
  refresh_token: string;
  expires_at: number;
  account_id: string;
};
type BackupManifest = {
  version: 1;
  kind: DropboxBackupKind;
  database_path: string;
  created_at: string;
  bytes: number;
  sha256: string;
  schema_version: number;
  app_version: string;
};
type DropboxEntry = {
  '.tag': 'file' | 'folder' | 'deleted';
  name: string;
  path_lower?: string;
  path_display?: string;
  id?: string;
  size?: number;
  server_modified?: string;
};

export interface DropboxClient {
  getCurrentAccount(
    signal?: AbortSignal,
  ): Promise<{ account_id: string; email: string; name: string }>;
  getSpaceUsage(signal?: AbortSignal): Promise<{ used: number; allocated: number | null }>;
  listFolder(path: string, signal?: AbortSignal): Promise<DropboxEntry[]>;
  upload(path: string, data: Buffer, signal?: AbortSignal): Promise<DropboxEntry>;
  uploadSession(
    path: string,
    filePath: string,
    size: number,
    signal: AbortSignal,
    onProgress: (sent: number) => void,
  ): Promise<DropboxEntry>;
  download(path: string, signal?: AbortSignal): Promise<Buffer>;
  delete(path: string, signal?: AbortSignal): Promise<void>;
  revoke(signal?: AbortSignal): Promise<void>;
}

let dropboxClientFactory: (accessToken: string) => DropboxClient = (accessToken) =>
  new HttpDropboxClient(accessToken);

/** Test seam for a deterministic Dropbox client; production always uses Node fetch. */
export function setDropboxClientFactoryForTests(
  factory: ((accessToken: string) => DropboxClient) | null,
): void {
  dropboxClientFactory = factory || ((accessToken) => new HttpDropboxClient(accessToken));
}

function dropboxError(code: DropboxErrorCode, retryable = false): DropboxError {
  const error = new Error(code) as DropboxError;
  error.code = code;
  error.retryable = retryable;
  return error;
}

export function getDropboxErrorCode(error: unknown): DropboxErrorCode {
  const candidate = error as {
    code?: unknown;
    name?: unknown;
    status?: unknown;
    message?: unknown;
    cause?: { code?: unknown };
  };
  if (
    typeof candidate?.code === 'string' &&
    DROPBOX_ERROR_CODES.has(candidate.code as DropboxErrorCode)
  )
    return candidate.code as DropboxErrorCode;
  if (candidate?.name === 'AbortError') return 'cancelled';
  if (candidate?.name === 'TimeoutError') return 'offline';
  if (candidate?.status === 401) return 'reauth_required';
  if (candidate?.status === 403) return 'permission_denied';
  if (candidate?.status === 429) return 'rate_limited';
  if (candidate?.status === 507) return 'quota_exceeded';
  const message = String(candidate?.message || '').toLowerCase();
  if (
    message === 'fetch failed' ||
    [
      'ECONNRESET',
      'ECONNREFUSED',
      'ETIMEDOUT',
      'EAI_AGAIN',
      'ENETUNREACH',
      'ENOTFOUND',
      'UND_ERR_CONNECT_TIMEOUT',
      'UND_ERR_SOCKET',
      'UND_ERR_HEADERS_TIMEOUT',
    ].includes(String(candidate?.code ?? candidate?.cause?.code))
  )
    return 'offline';
  if (message.includes('insufficient_space') || message.includes('quota')) return 'quota_exceeded';
  if (message.includes('expired_access_token') || message.includes('invalid_access_token'))
    return 'reauth_required';
  if (message.includes('too_many_requests') || message.includes('too_many_write_operations'))
    return 'rate_limited';
  return 'unknown';
}

function isDropboxNotFoundError(error: unknown): boolean {
  const candidate = error as { status?: unknown; message?: unknown };
  if (candidate?.status === 404) return true;
  if (candidate?.status !== 409) return false;
  const message = String(candidate?.message || '').toLowerCase();
  return message.includes('not_found');
}

function encodeDropboxApiArg(value: unknown): string {
  return JSON.stringify(value).replace(
    /[\u007f-\uffff]/g,
    (char) => `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );
}

function parseOptionalByteCount(value: string | undefined): number | null {
  if (typeof value !== 'string' || !/^\d+$/.test(value)) return null;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

const DROPBOX_ERROR_CODES = new Set<DropboxErrorCode>([
  'configuration_unavailable',
  'secure_storage_unavailable',
  'not_connected',
  'reauth_required',
  'warning_acknowledgement_required',
  'permission_denied',
  'offline',
  'rate_limited',
  'quota_exceeded',
  'local_snapshot_failed',
  'upload_failed',
  'restore_validation_failed',
  'restore_failed',
  'preferences_invalid',
  'conflict',
  'cancelled',
  'unknown',
]);

function networkDisabled(): boolean {
  return (
    isDemoMode() ||
    isOfflineMode() ||
    process.env.FLO_E2E_SKIP_OPTIONAL_NETWORK === '1' ||
    process.env.FLO_MATRIX_OFFLINE === '1'
  );
}

function assertNetworkAllowed(): void {
  if (isDemoMode()) throw dropboxError('offline');
  if (networkDisabled()) throw dropboxError('offline');
}

function combinedSignal(signal?: AbortSignal, timeoutMs = REQUEST_TIMEOUT_MS): AbortSignal {
  const signals = [AbortSignal.timeout(timeoutMs), getOfflineModeAbortSignal()];
  if (signal) signals.push(signal);
  return AbortSignal.any(signals);
}

function configuredAppKey(): string | null {
  const key = process.env.DROPBOX_APP_KEY?.trim();
  if (key) return key;
  if (process.env.ELECTRON_RUN_AS_NODE === '1') return null;
  try {
    const file = path.join(__dirname, '../../dropbox-client.json');
    const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as { appKey?: string };
    return parsed.appKey?.trim() || null;
  } catch {
    return null;
  }
}

export function isDropboxConfigured(): boolean {
  return configuredAppKey() !== null;
}

function secureStorageAvailable(): boolean {
  try {
    if (!safeStorage.isEncryptionAvailable()) return false;
    const backend = safeStorage.getSelectedStorageBackend?.();
    return !backend || !['basic_text', ''].includes(backend);
  } catch {
    return false;
  }
}

function userDataPath(...parts: string[]): string {
  return path.join(app.getPath('userData'), 'dropbox', ...parts);
}

function tokenPath(): string {
  return userDataPath('tokens.enc');
}

function restoreCleanupMarkerPath(): string {
  return userDataPath('restore-cleanup-pending');
}

function stagingDir(): string {
  return userDataPath('staging');
}

function readSettings(): Record<string, string> {
  const rows = getDatabase().prepare('SELECT key, value FROM settings').all() as Array<{
    key: string;
    value: string;
  }>;
  return Object.fromEntries(rows.map((row) => [row.key, row.value]));
}

function parseJob(value: string | undefined): DropboxJob | null {
  try {
    const job = JSON.parse(value || '') as DropboxJob;
    return job && typeof job.id === 'string' ? job : null;
  } catch {
    return null;
  }
}

function parseManifest(value: Buffer): BackupManifest | null {
  try {
    const manifest = JSON.parse(value.toString('utf8')) as BackupManifest;
    if (
      manifest?.version !== 1 ||
      !['automatic', 'manual'].includes(manifest.kind) ||
      !safeRemotePath(manifest.database_path) ||
      !manifest.database_path.endsWith('.db') ||
      typeof manifest.sha256 !== 'string' ||
      !/^[a-f0-9]{64}$/.test(manifest.sha256) ||
      !Number.isSafeInteger(manifest.bytes) ||
      manifest.bytes <= 0 ||
      !Number.isSafeInteger(manifest.schema_version) ||
      manifest.schema_version < 0 ||
      typeof manifest.app_version !== 'string' ||
      !manifest.app_version.trim() ||
      typeof manifest.created_at !== 'string' ||
      !Number.isFinite(Date.parse(manifest.created_at))
    )
      return null;
    return manifest;
  } catch {
    return null;
  }
}

function compareVersions(left: string, right: string): number | null {
  const parse = (value: string): number[] | null => {
    const match = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?/.exec(value.trim());
    return match ? [Number(match[1]), Number(match[2] || 0), Number(match[3] || 0)] : null;
  };
  const a = parse(left);
  const b = parse(right);
  if (!a || !b) return left === right ? 0 : null;
  for (let index = 0; index < 3; index += 1) {
    if (a[index] !== b[index]) return a[index] > b[index] ? 1 : -1;
  }
  return 0;
}

function hashFile(filePath: string): { sha256: string; bytes: number } {
  const stat = fs.lstatSync(filePath);
  if (!stat.isFile() || stat.isSymbolicLink()) throw dropboxError('local_snapshot_failed');
  const hash = crypto.createHash('sha256');
  const fd = fs.openSync(filePath, 'r');
  try {
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    let position = 0;
    while (position < stat.size) {
      const read = fs.readSync(
        fd,
        buffer,
        0,
        Math.min(buffer.length, stat.size - position),
        position,
      );
      if (read <= 0) break;
      hash.update(buffer.subarray(0, read));
      position += read;
    }
    if (position !== stat.size) throw dropboxError('local_snapshot_failed');
    return { sha256: hash.digest('hex'), bytes: stat.size };
  } finally {
    fs.closeSync(fd);
  }
}

function safeRemotePath(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 1024 || !value.startsWith(`${BACKUP_FOLDER}/`))
    return false;
  const name = value.slice(BACKUP_FOLDER.length + 1);
  return (
    name.length > 0 &&
    !name.includes('/') &&
    !name.includes('\\') &&
    !name.includes('..') &&
    !/[\x00-\x1f\x7f]/.test(name)
  );
}

function normalizeRemoteEntryPath(entry: DropboxEntry): string | null {
  const raw = entry.path_display || entry.path_lower;
  if (typeof raw !== 'string') return null;
  const candidate = raw.toLowerCase().startsWith(`${BACKUP_FOLDER.toLowerCase()}/`)
    ? `${BACKUP_FOLDER}/${raw.slice(BACKUP_FOLDER.length + 1)}`
    : raw;
  return safeRemotePath(candidate) ? candidate : null;
}

class HttpDropboxClient implements DropboxClient {
  constructor(private readonly accessToken: string) {}

  private async rpc<T>(endpoint: string, body: unknown, signal?: AbortSignal): Promise<T> {
    return this.requestJson<T>(`https://api.dropboxapi.com/2/${endpoint}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: combinedSignal(signal),
    });
  }

  private async requestJson<T>(url: string, init: RequestInit): Promise<T> {
    assertNetworkAllowed();
    const response = await fetch(url, {
      ...init,
      headers: { Authorization: `Bearer ${this.accessToken}`, ...(init.headers || {}) },
    });
    if (!response.ok) {
      const error = new Error((await response.text()).slice(0, 1000)) as Error & { status: number };
      error.status = response.status;
      throw error;
    }
    const text = await response.text();
    return (text.trim() ? JSON.parse(text) : undefined) as T;
  }

  async getCurrentAccount(signal?: AbortSignal) {
    const account = await this.rpc<{
      account_id: string;
      email: string;
      name?: { display_name?: string };
    }>('users/get_current_account', null, signal);
    return {
      account_id: account.account_id,
      email: account.email,
      name: account.name?.display_name || account.email,
    };
  }

  async getSpaceUsage(signal?: AbortSignal) {
    const usage = await this.rpc<{
      used: number;
      allocation?: { allocated?: number };
    }>('users/get_space_usage', null, signal);
    return { used: usage.used, allocated: usage.allocation?.allocated ?? null };
  }

  async listFolder(folderPath: string, signal?: AbortSignal): Promise<DropboxEntry[]> {
    let page = await this.rpc<{ entries: DropboxEntry[]; cursor: string; has_more: boolean }>(
      'files/list_folder',
      { path: folderPath, recursive: false, include_deleted: false },
      signal,
    );
    const entries = [...page.entries];
    while (page.has_more) {
      page = await this.rpc('files/list_folder/continue', { cursor: page.cursor }, signal);
      entries.push(...page.entries);
    }
    return entries;
  }

  async upload(remotePath: string, data: Buffer, signal?: AbortSignal): Promise<DropboxEntry> {
    assertNetworkAllowed();
    const response = await fetch('https://content.dropboxapi.com/2/files/upload', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.accessToken}`,
        'Content-Type': 'application/octet-stream',
        'Dropbox-API-Arg': encodeDropboxApiArg({
          path: remotePath,
          mode: 'overwrite',
          autorename: false,
        }),
      },
      body: data,
      signal: combinedSignal(signal, CONTENT_TIMEOUT_MS),
    });
    if (!response.ok) {
      const error = new Error((await response.text()).slice(0, 1000)) as Error & { status: number };
      error.status = response.status;
      throw error;
    }
    return (await response.json()) as DropboxEntry;
  }

  async uploadSession(
    remotePath: string,
    filePath: string,
    size: number,
    signal: AbortSignal,
    onProgress: (sent: number) => void,
  ): Promise<DropboxEntry> {
    if (size <= UPLOAD_SESSION_CHUNK_BYTES) {
      if (signal.aborted) throw dropboxError('cancelled');
      const data = fs.readFileSync(filePath);
      if (data.byteLength !== size) throw dropboxError('local_snapshot_failed');
      const uploaded = await this.upload(remotePath, data, signal);
      onProgress(size);
      return uploaded;
    }
    const fd = fs.openSync(filePath, 'r');
    let offset = 0;
    let sessionId = '';
    try {
      while (offset < size) {
        if (signal.aborted) throw dropboxError('cancelled');
        assertNetworkAllowed();
        const length = Math.min(UPLOAD_SESSION_CHUNK_BYTES, size - offset);
        const data = Buffer.allocUnsafe(length);
        const read = fs.readSync(fd, data, 0, length, offset);
        if (read !== length) throw dropboxError('local_snapshot_failed');
        const last = offset + read === size;
        const endpoint = !sessionId
          ? 'upload_session/start'
          : last
            ? 'upload_session/finish'
            : 'upload_session/append_v2';
        const arg = !sessionId
          ? { close: false }
          : last
            ? {
                cursor: { session_id: sessionId, offset },
                commit: { path: remotePath, mode: 'overwrite', autorename: false },
              }
            : { cursor: { session_id: sessionId, offset }, close: false };
        const response = await fetch(`https://content.dropboxapi.com/2/files/${endpoint}`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${this.accessToken}`,
            'Content-Type': 'application/octet-stream',
            'Dropbox-API-Arg': encodeDropboxApiArg(arg),
          },
          body: data,
          signal: combinedSignal(signal, CONTENT_TIMEOUT_MS),
        });
        if (!response.ok) {
          const error = new Error((await response.text()).slice(0, 1000)) as Error & {
            status: number;
          };
          error.status = response.status;
          throw error;
        }
        let finishedEntry: DropboxEntry | null = null;
        if (!sessionId) {
          const result = (await response.json()) as { session_id?: string } | null;
          if (!result?.session_id) throw dropboxError('upload_failed');
          sessionId = result.session_id;
        } else if (last) {
          finishedEntry = (await response.json()) as DropboxEntry | null;
          if (!finishedEntry) throw dropboxError('upload_failed');
        } else {
          await response.text();
        }
        offset += read;
        onProgress(offset);
        if (finishedEntry) return finishedEntry;
      }
      throw dropboxError('upload_failed');
    } finally {
      fs.closeSync(fd);
    }
  }

  async download(remotePath: string, signal?: AbortSignal): Promise<Buffer> {
    assertNetworkAllowed();
    const response = await fetch('https://content.dropboxapi.com/2/files/download', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${this.accessToken}`,
        'Dropbox-API-Arg': encodeDropboxApiArg({ path: remotePath }),
      },
      signal: combinedSignal(signal, CONTENT_TIMEOUT_MS),
    });
    if (!response.ok) {
      const error = new Error((await response.text()).slice(0, 1000)) as Error & { status: number };
      error.status = response.status;
      throw error;
    }
    return Buffer.from(await response.arrayBuffer());
  }

  async delete(remotePath: string, signal?: AbortSignal): Promise<void> {
    await this.rpc('files/delete_v2', { path: remotePath }, signal);
  }

  async revoke(signal?: AbortSignal): Promise<void> {
    await this.rpc('auth/token/revoke', null, signal);
  }
}

function readTokens(): StoredTokens | null {
  if (!secureStorageAvailable()) return null;
  try {
    const file = tokenPath();
    if (!fs.existsSync(file)) return null;
    const parsed = JSON.parse(safeStorage.decryptString(fs.readFileSync(file))) as StoredTokens;
    return parsed?.refresh_token && parsed?.account_id ? parsed : null;
  } catch {
    return null;
  }
}

function writeTokens(tokens: StoredTokens): void {
  if (!secureStorageAvailable()) throw dropboxError('secure_storage_unavailable');
  const file = tokenPath();
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.tmp-${crypto.randomBytes(4).toString('hex')}`;
  fs.writeFileSync(temp, safeStorage.encryptString(JSON.stringify(tokens)), {
    mode: 0o600,
    flag: 'wx',
  });
  fs.renameSync(temp, file);
}

function deleteTokens(): void {
  try {
    fs.unlinkSync(tokenPath());
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

function writeRestoreCleanupMarker(): void {
  try {
    const file = restoreCleanupMarkerPath();
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(file, 'pending\n', { mode: 0o600 });
  } catch (error) {
    console.error('[Dropbox] Failed to persist restore cleanup marker:', error);
  }
}

function deleteRestoreCleanupMarker(): void {
  try {
    fs.unlinkSync(restoreCleanupMarkerPath());
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

async function exchangeToken(body: URLSearchParams, signal?: AbortSignal): Promise<StoredTokens> {
  assertNetworkAllowed();
  const response = await fetch('https://api.dropboxapi.com/oauth2/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body,
    signal: combinedSignal(signal),
  });
  if (!response.ok) {
    const text = (await response.text()).slice(0, 1000);
    if (response.status === 400 && text.includes('invalid_grant'))
      throw dropboxError('reauth_required');
    const error = new Error(text) as Error & { status: number };
    error.status = response.status;
    throw error;
  }
  const data = (await response.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    account_id?: string;
  } | null;
  if (!data?.access_token) throw dropboxError('reauth_required');
  return {
    access_token: data.access_token,
    refresh_token: data.refresh_token || '',
    expires_at: Date.now() + Math.max(60, data.expires_in || 14_400) * 1000,
    account_id: data.account_id || '',
  };
}

class DropboxService {
  private activeController: AbortController | null = null;
  private activeJob: Promise<void> | null = null;
  private connectController: AbortController | null = null;
  private refreshPromise: Promise<StoredTokens> | null = null;
  private scheduleTimer: ReturnType<typeof setInterval> | null = null;
  private restoreInProgress = false;
  private restoreCleanupPending = false;
  private disconnecting = false;

  private hasPendingRestoreCleanup(): boolean {
    return this.restoreCleanupPending || fs.existsSync(restoreCleanupMarkerPath());
  }

  private retryPendingRestoreCleanup(): boolean {
    if (!this.hasPendingRestoreCleanup()) return true;
    try {
      deleteTokens();
      if (!isDatabaseOpen()) {
        this.restoreCleanupPending = true;
        return false;
      }
      clearDropboxRestoreBinding();
      deleteRestoreCleanupMarker();
      this.restoreCleanupPending = false;
      return true;
    } catch (error) {
      this.restoreCleanupPending = true;
      writeRestoreCleanupMarker();
      console.error('[Dropbox] Pending post-restore credential cleanup failed:', error);
      return false;
    }
  }

  private isRestoreGuardActive(): boolean {
    if (!this.restoreInProgress) this.retryPendingRestoreCleanup();
    return this.restoreInProgress || this.hasPendingRestoreCleanup();
  }

  start(): void {
    if (isDemoMode() || this.scheduleTimer) return;
    this.retryPendingRestoreCleanup();
    this.failInterruptedJob();
    const tick = () =>
      void this.runScheduledIfDue().catch((error) => {
        console.error('[Dropbox] Scheduled backup check failed:', error);
      });
    this.scheduleTimer = setInterval(tick, SCHEDULE_INTERVAL_MS);
    this.scheduleTimer.unref?.();
    tick();
  }

  /** A job left running by a crash or quit has no worker; close it so new work can start. */
  private failInterruptedJob(): void {
    if (this.activeController) return;
    const job = parseJob(readSettings().dropbox_job);
    if (!job || !ACTIVE_JOB_STATES.includes(job.state)) return;
    this.writeJob({
      ...job,
      state: 'failed',
      error_code: job.operation === 'restore' ? 'restore_failed' : 'upload_failed',
      updated_at: now(),
    });
  }

  private track(controller: AbortController, work: Promise<void>): void {
    this.activeController = controller;
    this.activeJob = work
      .catch((error) => console.error('[Dropbox] Job failed:', error))
      .finally(() => {
        if (this.activeController !== controller) return;
        this.activeController = null;
        this.activeJob = null;
      });
  }

  async stop(): Promise<void> {
    if (this.scheduleTimer) clearInterval(this.scheduleTimer);
    this.scheduleTimer = null;
    this.connectController?.abort();
    this.activeController?.abort();
    await this.activeJob;
    this.refreshPromise = null;
  }

  suspendForOfflineMode(): void {
    this.connectController?.abort();
    this.activeController?.abort();
  }

  getStatus(): DropboxStatus {
    const restoreGuarded = this.isRestoreGuardActive();
    const settings = readSettings();
    const configured = isDropboxConfigured();
    const storage = secureStorageAvailable();
    const tokens = readTokens();
    const reauth = settings.dropbox_last_error_code === 'reauth_required';
    // Every restore clears the account setting, which leaves older tokens unusable.
    const connected = Boolean(
      configured &&
      storage &&
      tokens?.refresh_token &&
      tokens.account_id &&
      tokens.account_id === settings.dropbox_account_id &&
      !reauth &&
      !restoreGuarded &&
      !this.disconnecting,
    );
    const retention = this.retention(settings);
    return {
      configured,
      secure_storage_available: storage,
      connected,
      enabled: settings.dropbox_enabled === 'true',
      auth_state: !configured
        ? 'configuration_unavailable'
        : !storage
          ? 'storage_unavailable'
          : reauth
            ? 'reauth_required'
            : connected
              ? 'connected'
              : 'disconnected',
      account_email: settings.dropbox_account_email || null,
      account_name: settings.dropbox_account_name || null,
      retention_count: retention,
      used_bytes: parseOptionalByteCount(settings.dropbox_used_bytes),
      allocated_bytes: parseOptionalByteCount(settings.dropbox_allocated_bytes),
      last_backup_at: settings.dropbox_last_backup_at || null,
      last_backup_status:
        settings.dropbox_last_backup_status === 'success' ||
        settings.dropbox_last_backup_status === 'error'
          ? settings.dropbox_last_backup_status
          : null,
      last_error: DROPBOX_ERROR_CODES.has(settings.dropbox_last_error_code as DropboxErrorCode)
        ? (settings.dropbox_last_error_code as DropboxErrorCode)
        : null,
      consecutive_failures: Math.max(0, Number(settings.dropbox_consecutive_failures) || 0),
      warning_acknowledged: settings[DROPBOX_WARNING_SETTING] === 'true',
      warning_required: settings[DROPBOX_WARNING_SETTING] !== 'true',
      job: parseJob(settings.dropbox_job),
    };
  }

  updatePreferences(input: {
    enabled?: unknown;
    retention_count?: unknown;
    warning_acknowledged?: unknown;
  }): DropboxStatus {
    const updates: Record<string, string> = {};
    if (input.enabled !== undefined) {
      if (typeof input.enabled !== 'boolean') throw dropboxError('preferences_invalid');
      updates.dropbox_enabled = input.enabled ? 'true' : 'false';
    }
    if (input.retention_count !== undefined) {
      if (
        typeof input.retention_count !== 'number' ||
        !Number.isInteger(input.retention_count) ||
        input.retention_count < 1 ||
        input.retention_count > MAX_RETENTION
      )
        throw dropboxError('preferences_invalid');
      updates.dropbox_retention_count = String(input.retention_count);
    }
    if (input.warning_acknowledged !== undefined) {
      if (typeof input.warning_acknowledged !== 'boolean')
        throw dropboxError('preferences_invalid');
      if (input.warning_acknowledged) updates[DROPBOX_WARNING_SETTING] = 'true';
    }
    upsertSettings(updates);
    return this.getStatus();
  }

  acknowledgeWarning(): DropboxStatus {
    upsertSettings({ [DROPBOX_WARNING_SETTING]: 'true' });
    return this.getStatus();
  }

  async connect(signal?: AbortSignal, warningAcknowledged = false): Promise<DropboxStatus> {
    if (!isDropboxConfigured()) throw dropboxError('configuration_unavailable');
    if (!secureStorageAvailable()) throw dropboxError('secure_storage_unavailable');
    if (
      this.connectController ||
      this.activeController ||
      this.isRestoreGuardActive() ||
      this.disconnecting
    )
      throw dropboxError('conflict');
    if (!warningAcknowledged && readSettings()[DROPBOX_WARNING_SETTING] !== 'true')
      throw dropboxError('warning_acknowledgement_required');
    assertNetworkAllowed();
    const appKey = configuredAppKey() as string;
    const controller = new AbortController();
    this.connectController = controller;
    const effectiveSignal = signal
      ? AbortSignal.any([signal, controller.signal])
      : controller.signal;
    try {
      const flow = await this.runLoopbackFlow(appKey, effectiveSignal);
      const token = await exchangeToken(
        new URLSearchParams({
          code: flow.code,
          grant_type: 'authorization_code',
          client_id: appKey,
          redirect_uri: flow.redirectUri,
          code_verifier: flow.verifier,
        }),
        effectiveSignal,
      );
      if (!token.refresh_token) throw dropboxError('reauth_required');
      const client = dropboxClientFactory(token.access_token);
      const account = await client.getCurrentAccount(effectiveSignal);
      if (!account.account_id || (token.account_id && account.account_id !== token.account_id))
        throw dropboxError('reauth_required');
      token.account_id = account.account_id;
      const usage = await client.getSpaceUsage(effectiveSignal);
      if (effectiveSignal.aborted) throw dropboxError('cancelled');
      if (this.isRestoreGuardActive() || this.disconnecting) throw dropboxError('conflict');
      this.refreshPromise = null;
      writeTokens(token);
      upsertSettings({
        [DROPBOX_WARNING_SETTING]: 'true',
        dropbox_enabled: 'true',
        dropbox_account_id: account.account_id,
        dropbox_account_email: account.email,
        dropbox_account_name: account.name,
        dropbox_used_bytes: String(usage.used),
        dropbox_allocated_bytes: usage.allocated === null ? '' : String(usage.allocated),
        dropbox_last_error_code: '',
        dropbox_consecutive_failures: '0',
      });
      return this.getStatus();
    } finally {
      if (this.connectController === controller) this.connectController = null;
    }
  }

  async disconnect(signal?: AbortSignal): Promise<DropboxStatus> {
    if (isDemoMode()) throw dropboxError('offline');
    if (this.isRestoreGuardActive() || this.disconnecting) throw dropboxError('conflict');
    this.disconnecting = true;
    try {
      this.connectController?.abort();
      this.activeController?.abort();
      await this.activeJob;
      if (readTokens() && !networkDisabled()) {
        try {
          const client = await this.authorizedClient(signal, { allowWhileDisconnecting: true });
          await client.revoke(signal);
        } catch (error) {
          const code = getDropboxErrorCode(error);
          if (!['reauth_required', 'not_connected', 'offline'].includes(code)) {
            console.warn('[Dropbox] Remote token revocation failed during disconnect:', code);
          }
        }
      }
      this.refreshPromise = null;
      deleteTokens();
      upsertSettings({
        dropbox_enabled: 'false',
        dropbox_account_id: '',
        dropbox_account_email: '',
        dropbox_account_name: '',
        dropbox_used_bytes: '',
        dropbox_allocated_bytes: '',
        dropbox_last_attempt_at: '',
        dropbox_last_backup_at: '',
        dropbox_last_backup_status: '',
        dropbox_last_error_code: '',
        dropbox_consecutive_failures: '0',
        dropbox_job: '',
        dropbox_last_automatic_reason: '',
      });
    } finally {
      this.disconnecting = false;
    }
    return this.getStatus();
  }

  startBackupJob(kind: DropboxBackupKind = 'manual', warningAcknowledged = false): DropboxStatus {
    if (
      this.isRestoreGuardActive() ||
      this.disconnecting ||
      this.connectController ||
      this.activeController
    )
      throw dropboxError('conflict');
    const status = this.getStatus();
    if (!warningAcknowledged && !status.warning_acknowledged)
      throw dropboxError('warning_acknowledgement_required');
    if (!status.connected) throw dropboxError('not_connected');
    if (warningAcknowledged && !status.warning_acknowledged) this.acknowledgeWarning();
    const job: DropboxJob = {
      id: crypto.randomUUID(),
      operation: 'backup',
      kind,
      state: 'queued',
      updated_at: now(),
    };
    upsertSettings({ dropbox_last_attempt_at: new Date().toISOString() });
    this.writeJob(job);
    const controller = new AbortController();
    this.track(controller, this.runBackup(job, controller.signal));
    return this.getStatus();
  }

  getJob(jobId: string): DropboxJob | null {
    const job = this.getStatus().job;
    return job?.id === jobId ? job : null;
  }

  cancelJob(jobId: string): DropboxStatus {
    const job = this.getJob(jobId);
    if (!job) throw dropboxError('conflict');
    if (['succeeded', 'failed', 'cancelled'].includes(job.state)) return this.getStatus();
    this.activeController?.abort();
    this.writeJob({ ...job, state: 'cancelled', error_code: 'cancelled', updated_at: now() });
    return this.getStatus();
  }

  private async listValidatedBackupPairs(
    client: DropboxClient,
    signal?: AbortSignal,
  ): Promise<Array<{ databasePath: string; manifestPath: string; manifest: BackupManifest }>> {
    let entries: DropboxEntry[];
    try {
      entries = await client.listFolder(BACKUP_FOLDER, signal);
    } catch (error) {
      if (isDropboxNotFoundError(error)) return [];
      throw error;
    }
    const dbPathByLower = new Map<string, string>();
    const manifestPaths: string[] = [];
    for (const entry of entries) {
      if (entry['.tag'] !== 'file') continue;
      const remotePath = normalizeRemoteEntryPath(entry);
      if (!remotePath) continue;
      const lowerPath = remotePath.toLowerCase();
      if (lowerPath.endsWith('.db')) dbPathByLower.set(lowerPath, remotePath);
      else if (lowerPath.endsWith('.db.manifest.json')) manifestPaths.push(remotePath);
    }
    const pairs: Array<{ databasePath: string; manifestPath: string; manifest: BackupManifest }> =
      [];
    for (const manifestPath of manifestPaths) {
      if (signal?.aborted) throw dropboxError('cancelled');
      const lowerManifestPath = manifestPath.toLowerCase();
      const databasePath = dbPathByLower.get(lowerManifestPath.slice(0, -'.manifest.json'.length));
      if (!databasePath) continue;
      let content: Buffer;
      try {
        content = await client.download(manifestPath, signal);
      } catch (error) {
        if (isDropboxNotFoundError(error)) continue;
        throw error;
      }
      const manifest = parseManifest(content);
      if (
        !manifest ||
        lowerManifestPath !== `${manifest.database_path}.manifest.json`.toLowerCase() ||
        !dbPathByLower.has(manifest.database_path.toLowerCase())
      )
        continue;
      pairs.push({ databasePath, manifestPath, manifest });
    }
    return pairs;
  }

  async listRemoteBackupsPage(
    options: BackupPaginationOptions = {},
    signal?: AbortSignal,
  ): Promise<{ backups: DropboxRemoteBackup[]; nextCursor: string | null; hasMore: boolean }> {
    const client = await this.authorizedClient(signal);
    const pairs = await this.listValidatedBackupPairs(client, signal);
    const manifests: DropboxRemoteBackup[] = pairs.map(({ manifest }) => {
      const comparison = compareVersions(manifest.app_version, app.getVersion());
      return {
        id: manifest.database_path,
        name: path.posix.basename(manifest.database_path),
        kind: manifest.kind,
        created_at: manifest.created_at,
        bytes: manifest.bytes,
        sha256: manifest.sha256,
        schema_version: manifest.schema_version,
        app_version: manifest.app_version,
        compatible:
          comparison !== null &&
          comparison <= 0 &&
          manifest.schema_version <= getCurrentSchemaVersion(),
      };
    });
    manifests.sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id));
    let filtered = manifests;
    if (options.cursor) {
      const cursor = decodeBackupCursor(options.cursor);
      filtered = manifests.filter(
        (backup) =>
          backup.created_at < cursor.createdAt ||
          (backup.created_at === cursor.createdAt && backup.id < cursor.id),
      );
    }
    const limit = options.limit;
    const page = limit ? filtered.slice(0, limit + 1) : filtered;
    const hasMore = Boolean(limit && page.length > limit);
    const backups = limit ? page.slice(0, limit) : page;
    const last = backups[backups.length - 1];
    return {
      backups,
      hasMore,
      nextCursor: hasMore && last ? encodeBackupCursor(last.created_at, last.id) : null,
    };
  }

  async deleteRemoteBackup(remotePath: string, signal?: AbortSignal): Promise<void> {
    if (!safeRemotePath(remotePath) || !remotePath.endsWith('.db'))
      throw dropboxError('restore_validation_failed');
    const client = await this.authorizedClient(signal);
    await client.delete(remotePath, signal);
    await client.delete(`${remotePath}.manifest.json`, signal).catch(() => {});
  }

  startRestoreJob(input: {
    path: string;
    expectedSha256?: string;
    confirmation: string;
    actor?: AuditActor;
  }): DropboxStatus {
    if (
      input.confirmation !== DROPBOX_RESTORE_CONFIRMATION ||
      !safeRemotePath(input.path) ||
      !input.path.endsWith('.db') ||
      (input.expectedSha256 !== undefined &&
        (typeof input.expectedSha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(input.expectedSha256)))
    )
      throw dropboxError('restore_validation_failed');
    if (
      this.isRestoreGuardActive() ||
      this.disconnecting ||
      this.connectController ||
      this.activeController
    )
      throw dropboxError('conflict');
    if (!isDropboxConfigured()) throw dropboxError('configuration_unavailable');
    if (!secureStorageAvailable()) throw dropboxError('secure_storage_unavailable');
    // Check account binding instead of rejecting stale reauth_required so a valid refresh token can still restore.
    const tokens = readTokens();
    if (
      !tokens?.refresh_token ||
      !tokens.account_id ||
      tokens.account_id !== readSettings().dropbox_account_id
    )
      throw dropboxError('not_connected');
    const job: DropboxJob = {
      id: crypto.randomUUID(),
      operation: 'restore',
      state: 'queued',
      updated_at: now(),
    };
    this.writeJob(job);
    const controller = new AbortController();
    this.track(controller, this.runRestore(job, input, controller.signal));
    return this.getStatus();
  }

  async prepareForDatabaseRestore(): Promise<void> {
    if (this.restoreInProgress) throw dropboxError('conflict');
    this.retryPendingRestoreCleanup();
    this.restoreInProgress = true;
    this.refreshPromise = null;
    this.connectController?.abort();
    this.activeController?.abort();
    await this.activeJob;
  }

  completeDatabaseRestore(): { committed: true; cleanupPending: boolean } {
    this.refreshPromise = null;
    this.restoreInProgress = false;
    let cleanupPending = false;
    try {
      deleteTokens();
      clearDropboxRestoreBinding();
      deleteRestoreCleanupMarker();
      this.restoreCleanupPending = false;
    } catch (error) {
      cleanupPending = true;
      this.restoreCleanupPending = true;
      writeRestoreCleanupMarker();
      console.error('[Dropbox] Post-restore credential cleanup failed:', error);
    }
    return { committed: true, cleanupPending };
  }

  releaseDatabaseRestore(): void {
    this.restoreInProgress = false;
  }

  async runAutomaticBackup(reason: 'schedule' | 'change' | 'day_close' | 'quit'): Promise<boolean> {
    const status = this.getStatus();
    if (
      !status.enabled ||
      !status.connected ||
      !status.warning_acknowledged ||
      networkDisabled() ||
      this.activeController ||
      this.connectController
    )
      return false;
    const settings = readSettings();
    const minimumMinutes = Math.max(
      1,
      Number(settings.cloud_backup_minimum_interval_minutes) || 60,
    );
    // Counting attempts, not just successes, stops a failing backup retrying every tick.
    const last = Date.parse(settings.dropbox_last_attempt_at || status.last_backup_at || '');
    if (Number.isFinite(last) && Date.now() - last < minimumMinutes * 60_000) return false;
    this.startBackupJob('automatic', false);
    upsertSettings({ dropbox_last_automatic_reason: reason });
    await this.activeJob;
    return true;
  }

  private async runScheduledIfDue(): Promise<void> {
    if (networkDisabled()) return;
    const settings = readSettings();
    if (settings.cloud_backup_schedule_enabled !== 'true' || !this.scheduleDue(settings)) return;
    await this.runAutomaticBackup('schedule');
  }

  private scheduleDue(settings: Record<string, string>): boolean {
    const last = Date.parse(settings.dropbox_last_backup_at || '');
    const type = settings.cloud_backup_schedule_type || 'daily';
    if (!Number.isFinite(last)) return true;
    if (type === 'hours') {
      const hours = Math.max(1, Math.min(168, Number(settings.cloud_backup_interval_hours) || 24));
      return Date.now() - last >= hours * 60 * 60_000;
    }
    const formatParts = (timeZone: string) =>
      new Intl.DateTimeFormat('en-US', {
        timeZone,
        weekday: 'short',
        hour: '2-digit',
        minute: '2-digit',
        hourCycle: 'h23',
      }).formatToParts(new Date());
    let local: Intl.DateTimeFormatPart[];
    try {
      local = formatParts(settings.timezone || 'UTC');
    } catch {
      local = formatParts('UTC');
    }
    const value = (typeName: string) => local.find((part) => part.type === typeName)?.value || '';
    const currentMinutes = Number(value('hour')) * 60 + Number(value('minute'));
    const rawDailyTime = settings.cloud_backup_daily_time || '02:00';
    const dailyTime = /^([01]\d|2[0-3]):[0-5]\d$/.test(rawDailyTime) ? rawDailyTime : '02:00';
    const [hour, minute] = dailyTime.split(':').map(Number);
    if (currentMinutes < hour * 60 + minute) return false;
    if (type === 'weekly') {
      const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
      const configuredWeekday = Number(settings.cloud_backup_weekday);
      const targetWeekday =
        Number.isInteger(configuredWeekday) && configuredWeekday >= 0 && configuredWeekday <= 6
          ? configuredWeekday
          : 0;
      if (weekdays.indexOf(value('weekday')) !== targetWeekday) return false;
      return Date.now() - last >= 6 * 24 * 60 * 60_000;
    }
    return Date.now() - last >= 20 * 60 * 60_000;
  }

  private async runBackup(job: DropboxJob, signal: AbortSignal): Promise<void> {
    let stagedPath = '';
    let client: DropboxClient | null = null;
    let incompleteUpload = '';
    try {
      client = await this.authorizedClient(signal);
      const uploader = client;
      fs.mkdirSync(stagingDir(), { recursive: true, mode: 0o700 });
      stagedPath = path.join(stagingDir(), `flo-${job.kind}-${crypto.randomUUID()}.db`);
      const result = await createBackup(stagedPath, signal, { stagingDirectory: stagingDir() });
      const metadata = getBackupMetadata(result.path);
      if (metadata.schemaVersion === null || !metadata.appVersion || !metadata.backupCreatedAt)
        throw dropboxError('local_snapshot_failed');
      const hash = hashFile(result.path);
      this.writeJob({
        ...job,
        state: 'snapshot_created',
        total_bytes: hash.bytes,
        updated_at: now(),
      });
      const fileName = `flo-${job.kind}-${metadata.backupCreatedAt.replace(/[:.]/g, '-')}-${job.id}.db`;
      const remotePath = `${BACKUP_FOLDER}/${fileName}`;
      this.writeJob({
        ...job,
        state: 'uploading',
        bytes_sent: 0,
        total_bytes: hash.bytes,
        updated_at: now(),
      });
      incompleteUpload = remotePath;
      if (hash.bytes > UPLOAD_SESSION_CHUNK_BYTES) {
        await uploader.uploadSession(remotePath, result.path, hash.bytes, signal, (sent) =>
          this.writeJob({
            ...job,
            state: 'uploading',
            bytes_sent: sent,
            total_bytes: hash.bytes,
            updated_at: now(),
          }),
        );
      } else {
        await uploader.upload(remotePath, fs.readFileSync(result.path), signal);
      }
      const manifest: BackupManifest = {
        version: 1,
        kind: job.kind || 'manual',
        database_path: remotePath,
        created_at: metadata.backupCreatedAt,
        bytes: hash.bytes,
        sha256: hash.sha256,
        schema_version: metadata.schemaVersion,
        app_version: metadata.appVersion,
      };
      await uploader.upload(
        `${remotePath}.manifest.json`,
        Buffer.from(JSON.stringify(manifest)),
        signal,
      );
      incompleteUpload = '';
      await this.applyRetention(uploader, signal).catch((error) =>
        console.error('[Dropbox] Retention cleanup failed:', error),
      );
      const usage = await uploader.getSpaceUsage(signal).catch(() => null);
      upsertSettings({
        dropbox_last_backup_at: metadata.backupCreatedAt,
        dropbox_last_backup_status: 'success',
        dropbox_last_error_code: '',
        dropbox_consecutive_failures: '0',
        dropbox_used_bytes: usage ? String(usage.used) : undefined,
        dropbox_allocated_bytes:
          usage?.allocated === null ? '' : usage ? String(usage.allocated) : undefined,
      });
      this.writeJob({
        ...job,
        state: 'succeeded',
        bytes_sent: hash.bytes,
        total_bytes: hash.bytes,
        remote_id: remotePath,
        updated_at: now(),
      });
    } catch (error) {
      const code = signal.aborted ? 'cancelled' : getDropboxErrorCode(error);
      // A database without its manifest is invisible to listing and retention.
      if (incompleteUpload)
        await client?.delete(incompleteUpload, AbortSignal.timeout(5_000)).catch(() => {});
      if (code !== 'cancelled') {
        const settings = readSettings();
        upsertSettings({
          dropbox_last_backup_status: 'error',
          dropbox_last_error_code: code,
          dropbox_consecutive_failures: String(
            (Number(settings.dropbox_consecutive_failures) || 0) + 1,
          ),
        });
      }
      this.writeJob({
        ...job,
        state: code === 'cancelled' ? 'cancelled' : 'failed',
        error_code: code,
        updated_at: now(),
      });
    } finally {
      if (stagedPath) fs.rmSync(stagedPath, { force: true });
    }
  }

  private async runRestore(
    job: DropboxJob,
    input: { path: string; expectedSha256?: string; actor?: AuditActor },
    signal: AbortSignal,
  ): Promise<void> {
    let localPath = '';
    let prepared = false;
    let drivePrepared = false;
    let restoreCommitted = false;
    try {
      const client = await this.authorizedClient(signal);
      const manifest = parseManifest(await client.download(`${input.path}.manifest.json`, signal));
      if (
        !manifest ||
        manifest.database_path !== input.path ||
        (input.expectedSha256 && input.expectedSha256.toLowerCase() !== manifest.sha256)
      )
        throw dropboxError('restore_validation_failed');
      const comparison = compareVersions(manifest.app_version, app.getVersion());
      if (
        comparison === null ||
        comparison > 0 ||
        manifest.schema_version > getCurrentSchemaVersion()
      )
        throw dropboxError('restore_validation_failed');
      const bytes = await client.download(input.path, signal);
      if (
        bytes.byteLength !== manifest.bytes ||
        crypto.createHash('sha256').update(bytes).digest('hex') !== manifest.sha256
      )
        throw dropboxError('restore_validation_failed');
      fs.mkdirSync(stagingDir(), { recursive: true, mode: 0o700 });
      localPath = path.join(stagingDir(), `restore-${job.id}.db`);
      fs.writeFileSync(localPath, bytes, { mode: 0o600, flag: 'wx' });
      const metadata = getBackupMetadata(localPath);
      if (
        metadata.schemaVersion !== manifest.schema_version ||
        metadata.appVersion !== manifest.app_version
      )
        throw dropboxError('restore_validation_failed');
      this.writeJob({
        ...job,
        state: 'restoring',
        total_bytes: manifest.bytes,
        bytes_sent: manifest.bytes,
        updated_at: now(),
      });
      if (this.isRestoreGuardActive()) throw dropboxError('conflict');
      this.restoreInProgress = true;
      this.refreshPromise = null;
      prepared = true;
      await googleDrive.prepareForDatabaseRestore();
      drivePrepared = true;
      const result = await withDatabaseMaintenanceLock((maintenanceSignal) => {
        const restoreResult = restoreBackup(
          localPath,
          manifest.schema_version === getCurrentSchemaVersion(),
          maintenanceSignal,
        );
        if (restoreResult.success) {
          restoreCommitted = true;
          googleDrive.completeDatabaseRestore();
          drivePrepared = false;
          this.completeDatabaseRestore();
          prepared = false;
        }
        return restoreResult;
      }, signal);
      if (!result.success) throw dropboxError('restore_failed');
      clearUserAuthCache();
      clearInMemoryRevokedTokens();
      clearJWTSecretCache();
      try {
        recordStandaloneAudit({
          action: 'database.restored',
          actor: input.actor,
          details: {
            source: 'dropbox',
            stage: 'completed',
            backup_schema_version: manifest.schema_version,
            mode: result.mode,
          },
        });
      } catch (auditError) {
        console.error('[Dropbox] Post-restore audit recording failed:', auditError);
      }
      this.writeJob({ ...job, state: 'succeeded', updated_at: now() });
    } catch (error) {
      if (restoreCommitted) {
        console.error('[Dropbox] Post-restore finalization error after commit:', error);
        try {
          this.writeJob({ ...job, state: 'succeeded', updated_at: now() });
        } catch {}
        return;
      }
      const code = signal.aborted ? 'cancelled' : getDropboxErrorCode(error);
      this.writeJob({
        ...job,
        state: code === 'cancelled' ? 'cancelled' : 'failed',
        error_code: code === 'unknown' ? 'restore_failed' : code,
        updated_at: now(),
      });
    } finally {
      if (drivePrepared) googleDrive.releaseDatabaseRestore();
      if (prepared) this.releaseDatabaseRestore();
      if (localPath) fs.rmSync(localPath, { force: true });
    }
  }

  private async applyRetention(client: DropboxClient, signal: AbortSignal): Promise<void> {
    const pairs = await this.listValidatedBackupPairs(client, signal);
    const expired = pairs
      .filter(
        ({ databasePath, manifest }) =>
          manifest.kind === 'automatic' &&
          path.posix.basename(databasePath).startsWith('flo-automatic-'),
      )
      .sort(
        (a, b) =>
          b.manifest.created_at.localeCompare(a.manifest.created_at) ||
          b.manifest.database_path.localeCompare(a.manifest.database_path),
      )
      .slice(this.retention(readSettings()));
    for (const pair of expired) {
      if (signal.aborted) throw dropboxError('cancelled');
      await client.delete(pair.databasePath, signal);
      await client.delete(pair.manifestPath, signal).catch(() => {});
    }
  }

  private retention(settings: Record<string, string>): number {
    const parsed = Number(settings.dropbox_retention_count);
    return Number.isInteger(parsed) && parsed >= 1 && parsed <= MAX_RETENTION
      ? parsed
      : DEFAULT_RETENTION;
  }

  private writeJob(job: DropboxJob): void {
    const previous = parseJob(readSettings().dropbox_job);
    upsertSettings({ dropbox_job: JSON.stringify(job) });
    if (job.operation !== 'backup' || !['succeeded', 'failed'].includes(job.state)) return;
    if (previous?.id === job.id && previous.state === job.state) return;
    recordStandaloneAudit({
      action: job.state === 'succeeded' ? 'backup.created' : 'backup.failed',
      entityId: job.id,
      source: 'system',
      actor: { type: 'system', id: null },
      details: { destination: 'dropbox', kind: job.kind, error_code: job.error_code },
      eventData: { destination: 'dropbox', kind: job.kind },
      events: job.state === 'failed' ? ['backup.failed'] : undefined,
    });
  }

  private isActiveAccountRefresh(accountId: string, refreshTask: Promise<StoredTokens>): boolean {
    return (
      this.refreshPromise === refreshTask &&
      !this.disconnecting &&
      !this.restoreInProgress &&
      !this.hasPendingRestoreCleanup() &&
      secureStorageAvailable() &&
      isDatabaseOpen() &&
      readTokens()?.account_id === accountId &&
      readSettings().dropbox_account_id === accountId
    );
  }

  private async authorizedClient(
    signal?: AbortSignal,
    options: { allowWhileDisconnecting?: boolean } = {},
  ): Promise<DropboxClient> {
    assertNetworkAllowed();
    if (signal?.aborted) throw dropboxError('cancelled');
    if (this.isRestoreGuardActive() || (!options.allowWhileDisconnecting && this.disconnecting))
      throw dropboxError('conflict');
    const appKey = configuredAppKey();
    if (!appKey) throw dropboxError('configuration_unavailable');
    if (!secureStorageAvailable()) throw dropboxError('secure_storage_unavailable');
    const tokens = readTokens();
    if (!tokens?.refresh_token || tokens.account_id !== readSettings().dropbox_account_id)
      throw dropboxError('not_connected');
    let current = tokens;
    if (!tokens.access_token || tokens.expires_at < Date.now() + 60_000) {
      if (!this.refreshPromise) {
        let refreshTask!: Promise<StoredTokens>;
        refreshTask = (async () => {
          const refreshed = await exchangeToken(
            new URLSearchParams({
              grant_type: 'refresh_token',
              refresh_token: tokens.refresh_token,
              client_id: appKey,
            }),
          ).catch((error) => {
            if (
              getDropboxErrorCode(error) === 'reauth_required' &&
              this.isActiveAccountRefresh(tokens.account_id, refreshTask)
            ) {
              upsertSettings({ dropbox_last_error_code: 'reauth_required' });
            }
            throw error;
          });
          const updated: StoredTokens = {
            ...refreshed,
            refresh_token: refreshed.refresh_token || tokens.refresh_token,
            account_id: tokens.account_id,
          };
          if (this.isActiveAccountRefresh(tokens.account_id, refreshTask)) {
            writeTokens(updated);
            if (readSettings().dropbox_last_error_code === 'reauth_required') {
              upsertSettings({ dropbox_last_error_code: '' });
            }
          }
          return updated;
        })();
        const clearRefresh = () => {
          if (this.refreshPromise === refreshTask) this.refreshPromise = null;
        };
        this.refreshPromise = refreshTask;
        void refreshTask.then(clearRefresh, clearRefresh);
      }
      current = await this.awaitWithSignal(this.refreshPromise, signal);
    }
    return dropboxClientFactory(current.access_token);
  }

  private awaitWithSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
    if (!signal) return promise;
    if (signal.aborted) return Promise.reject(dropboxError('cancelled'));
    return new Promise<T>((resolve, reject) => {
      const onAbort = () => reject(dropboxError('cancelled'));
      signal.addEventListener('abort', onAbort, { once: true });
      promise.then(
        (value) => {
          signal.removeEventListener('abort', onAbort);
          resolve(value);
        },
        (error) => {
          signal.removeEventListener('abort', onAbort);
          reject(error);
        },
      );
    });
  }

  private runLoopbackFlow(
    appKey: string,
    signal?: AbortSignal,
  ): Promise<{ code: string; redirectUri: string; verifier: string }> {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(dropboxError('cancelled'));
        return;
      }
      const state = crypto.randomBytes(32).toString('base64url');
      const pkce = createPkcePair();
      const redirectUri = DROPBOX_REDIRECT_URI;
      let settled = false;
      const handleRequest = (request: http.IncomingMessage, response: http.ServerResponse) => {
        if (settled) {
          response.writeHead(409, { Connection: 'close' }).end();
          return;
        }
        let requestUrl: URL;
        try {
          requestUrl = new URL(request.url || '/', 'http://127.0.0.1');
        } catch {
          response.writeHead(400, { Connection: 'close' }).end();
          return;
        }
        if (request.method !== 'GET' || requestUrl.pathname !== '/oauth2callback') {
          response.writeHead(404, { Connection: 'close' }).end();
          return;
        }
        const returnedState = Buffer.from(requestUrl.searchParams.get('state') || '');
        const expectedState = Buffer.from(state);
        const stateMatches =
          returnedState.length === expectedState.length &&
          crypto.timingSafeEqual(returnedState, expectedState);
        const code = requestUrl.searchParams.get('code');
        response.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
          Connection: 'close',
        });
        response.end(
          code && stateMatches
            ? '<html><body>Dropbox connected. Close this window and return to FloCafe.</body></html>'
            : '<html><body>Dropbox connection failed. Close this window and return to FloCafe.</body></html>',
        );
        finish(
          code && stateMatches
            ? () => resolve({ code, redirectUri, verifier: pkce.verifier })
            : () => reject(dropboxError('reauth_required')),
          false,
        );
      };
      const server = http.createServer(handleRequest);
      let ipv6Server: http.Server | null = null;
      const timer = setTimeout(
        () => finish(() => reject(dropboxError('reauth_required'))),
        OAUTH_TIMEOUT_MS,
      );
      const onAbort = () => finish(() => reject(dropboxError('cancelled')));
      const finish = (complete: () => void, forceClose = true) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        server.close();
        if (forceClose) server.closeAllConnections?.();
        else server.closeIdleConnections?.();
        if (ipv6Server) {
          ipv6Server.close();
          if (forceClose) ipv6Server.closeAllConnections?.();
          else ipv6Server.closeIdleConnections?.();
        }
        complete();
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      server.on('error', () => finish(() => reject(dropboxError('conflict'))));
      server.listen(DROPBOX_REDIRECT_PORT, '127.0.0.1', () => {
        if (settled) {
          server.close();
          return;
        }
        // Best-effort IPv6 loopback listener so http://localhost works when resolved to ::1 first.
        const optionalIpv6 = http.createServer(handleRequest);
        optionalIpv6.on('error', () => {
          optionalIpv6.close();
          if (ipv6Server === optionalIpv6) ipv6Server = null;
        });
        ipv6Server = optionalIpv6;
        optionalIpv6.listen({ host: '::1', port: DROPBOX_REDIRECT_PORT, ipv6Only: true }, () => {
          if (settled) optionalIpv6.close();
        });
        const authorization = new URL('https://www.dropbox.com/oauth2/authorize');
        authorization.search = new URLSearchParams({
          client_id: appKey,
          response_type: 'code',
          token_access_type: 'offline',
          redirect_uri: redirectUri,
          state,
          code_challenge: pkce.challenge,
          code_challenge_method: 'S256',
          scope: DROPBOX_SCOPES.join(' '),
        }).toString();
        void shell
          .openExternal(authorization.toString())
          .catch(() => finish(() => reject(dropboxError('offline'))));
      });
    });
  }
}

export const dropbox = new DropboxService();
registerDatabaseRestoreParticipant(dropbox);
