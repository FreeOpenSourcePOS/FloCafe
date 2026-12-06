import fs from 'node:fs';
import path from 'node:path';
import { app, safeStorage } from 'electron';
import { secureStorageAvailable } from '../gateway/credential';

type Credentials = { providerId: string; secretKey: string; webhookSecret: string };
const filePath = () => path.join(app.getPath('userData'), 'online-payment-credentials.bin');

export function readPaymentCredentials(): Credentials | null {
  try {
    if (!secureStorageAvailable() || !fs.existsSync(filePath())) return null;
    const value = JSON.parse(safeStorage.decryptString(fs.readFileSync(filePath()))) as Credentials;
    return value.providerId && value.secretKey && value.webhookSecret ? value : null;
  } catch {
    return null;
  }
}

export function savePaymentCredentials(value: Credentials): void {
  if (!secureStorageAvailable()) throw new Error('secure_storage_unavailable');
  const target = filePath();
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const temp = `${target}.${process.pid}.tmp`;
  fs.writeFileSync(temp, safeStorage.encryptString(JSON.stringify(value)), { mode: 0o600 });
  fs.renameSync(temp, target);
}

export function deletePaymentCredentials(): void {
  try {
    fs.rmSync(filePath(), { force: true });
  } catch {
    /* best effort */
  }
}
export const credentialLastFour = (value: string) => value.slice(-4);
