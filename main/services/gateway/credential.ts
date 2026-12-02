/**
 * The store's gateway credential lives in the operating system's secure storage,
 * in a file of its own. It is never in the database, so a backup or export
 * cannot carry it, and it is ignored once the settings that name its store are gone.
 */
import fs from 'node:fs';
import path from 'node:path';
import { app, safeStorage } from 'electron';

const FILE_NAME = 'gateway-credential.bin';

export type StoredCredential = { storeId: string; credential: string };

const filePath = () => path.join(app.getPath('userData'), FILE_NAME);

export function secureStorageAvailable(): boolean {
  try {
    if (!safeStorage.isEncryptionAvailable()) return false;
    const backend =
      typeof safeStorage.getSelectedStorageBackend === 'function'
        ? safeStorage.getSelectedStorageBackend()
        : null;
    return !backend || !['basic_text', ''].includes(backend);
  } catch {
    return false;
  }
}

export function saveCredential(value: StoredCredential): void {
  if (!secureStorageAvailable()) throw new Error('secure_storage_unavailable');
  const target = filePath();
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const temp = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(temp, safeStorage.encryptString(JSON.stringify(value)), { mode: 0o600 });
  fs.renameSync(temp, target);
}

export function readCredential(): StoredCredential | null {
  try {
    if (!secureStorageAvailable() || !fs.existsSync(filePath())) return null;
    const parsed = JSON.parse(safeStorage.decryptString(fs.readFileSync(filePath())));
    return typeof parsed?.storeId === 'string' && typeof parsed?.credential === 'string'
      ? parsed
      : null;
  } catch {
    return null;
  }
}

export function deleteCredential(): void {
  fs.rmSync(filePath(), { force: true });
}
