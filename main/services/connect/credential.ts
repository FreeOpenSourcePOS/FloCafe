/**
 * The FloConnect credential and the per-device report keys (K_dev) live in the operating system's
 * secure storage, in files of their own. They are never in the database, so a backup or export
 * cannot carry them. Both are ignored once the settings that name their store are gone.
 */
import fs from 'node:fs';
import path from 'node:path';
import { app, safeStorage } from 'electron';
import { secureStorageAvailable } from '../gateway/credential';

export { secureStorageAvailable };

const CREDENTIAL_FILE = 'connect-credential.bin';
const KEYS_FILE = 'connect-keys.bin';

export type StoredCredential = { storeId: string; credential: string; origin: string };

export type DeviceKey = {
  /** K_dev, base64url. */
  k: string;
  keyId: string;
  /** When the key was stored, in ms. */
  at: number;
  /** Set while a manual approval is waiting for server confirmation or reconnect reconciliation. */
  unconfirmed?: boolean;
};

export type PendingKey = DeviceKey & { expiresAt: number };

export type StoredKeys = {
  storeId: string;
  /** Keys of paired devices by device_id. */
  devices: Record<string, DeviceKey>;
  /** QR keys waiting for the `paired` event, by key_id. */
  pending: Record<string, PendingKey>;
};

const filePath = (name: string) => path.join(app.getPath('userData'), name);

function writeSecure(name: string, value: unknown): void {
  if (!secureStorageAvailable()) throw new Error('secure_storage_unavailable');
  const target = filePath(name);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const temp = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(temp, safeStorage.encryptString(JSON.stringify(value)), { mode: 0o600 });
  fs.renameSync(temp, target);
}

function readSecure(name: string): unknown {
  try {
    if (!secureStorageAvailable() || !fs.existsSync(filePath(name))) return null;
    return JSON.parse(safeStorage.decryptString(fs.readFileSync(filePath(name))));
  } catch {
    return null;
  }
}

export function saveCredential(value: StoredCredential): void {
  writeSecure(CREDENTIAL_FILE, value);
}

export function readCredential(): StoredCredential | null {
  const parsed = readSecure(CREDENTIAL_FILE) as Partial<StoredCredential> | null;
  return typeof parsed?.storeId === 'string' &&
    typeof parsed?.credential === 'string' &&
    typeof parsed?.origin === 'string'
    ? (parsed as StoredCredential)
    : null;
}

export function deleteCredential(): void {
  fs.rmSync(filePath(CREDENTIAL_FILE), { force: true });
}

export function readKeys(storeId: string): StoredKeys {
  const parsed = readSecure(KEYS_FILE) as Partial<StoredKeys> | null;
  if (parsed?.storeId !== storeId) return { storeId, devices: {}, pending: {} };
  return {
    storeId,
    devices: typeof parsed.devices === 'object' && parsed.devices ? parsed.devices : {},
    pending: typeof parsed.pending === 'object' && parsed.pending ? parsed.pending : {},
  };
}

export function writeKeys(keys: StoredKeys): void {
  writeSecure(KEYS_FILE, keys);
}

export function deleteKeys(): void {
  fs.rmSync(filePath(KEYS_FILE), { force: true });
}
