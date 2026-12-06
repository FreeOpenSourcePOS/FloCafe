import fs from 'node:fs';
import path from 'node:path';
import { app, safeStorage } from 'electron';
import { secureStorageAvailable } from '../gateway/credential';

export type PaymentCredentials = {
  providerId: string;
  secretKey: string;
  webhookSecret: string;
  credentialId?: string;
};

let deleteCleanupPending = false;

const filePath = () => path.join(app.getPath('userData'), 'online-payment-credentials.bin');

function safeFilePath(): string | null {
  try {
    if (typeof app?.getPath !== 'function') return null;
    return filePath();
  } catch {
    return null;
  }
}

export function readPaymentCredentials(): PaymentCredentials | null {
  if (deleteCleanupPending) return null;
  try {
    const target = safeFilePath();
    if (!target || !secureStorageAvailable() || !fs.existsSync(target)) return null;
    const value = JSON.parse(
      safeStorage.decryptString(fs.readFileSync(target)),
    ) as PaymentCredentials;
    if (!value.providerId || !value.secretKey || !value.webhookSecret) return null;
    if (
      value.credentialId !== undefined &&
      (typeof value.credentialId !== 'string' || value.credentialId === '')
    ) {
      return null;
    }
    return value;
  } catch {
    return null;
  }
}

export function savePaymentCredentials(value: PaymentCredentials): void {
  if (!secureStorageAvailable()) throw new Error('secure_storage_unavailable');
  const target = filePath();
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const temp = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(temp, safeStorage.encryptString(JSON.stringify(value)), { mode: 0o600 });
  fs.renameSync(temp, target);
  deleteCleanupPending = false;
}

/** Deletes stored credentials; throws if removal fails and blocks reuse until cleanup succeeds. */
export function deletePaymentCredentials(): void {
  const target = safeFilePath();
  if (!target) {
    deleteCleanupPending = false;
    return;
  }
  try {
    fs.rmSync(target, { force: true });
    deleteCleanupPending = false;
  } catch (error) {
    deleteCleanupPending = true;
    throw error;
  }
}

/** Post-commit database replacement cleanup; logs failures and returns false so callers report cleanupPending. */
export function tryDeletePaymentCredentials(): boolean {
  try {
    deletePaymentCredentials();
    return true;
  } catch (error) {
    console.error('[OnlinePayments] Failed to delete payment credentials:', error);
    return false;
  }
}

export const credentialLastFour = (value: string) => value.slice(-4);
