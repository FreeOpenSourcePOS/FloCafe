import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { app, safeStorage } from 'electron';
import { isDemoMode } from '../../demo/runtime';
import { partnerById } from '../../../shared/partners';

export class PartnerError extends Error {
  constructor(
    public statusCode: number,
    message: string,
    public code = 'partner_error',
  ) {
    super(message);
  }
}

type Store = Record<string, Record<string, string>>;

const FILE = 'partner-credentials.enc';
const MAX_VALUE = 500;

function target(): string {
  return path.join(app.getPath('userData'), FILE);
}

export function partnerStorageAvailable(): boolean {
  try {
    return !!safeStorage?.isEncryptionAvailable?.();
  } catch {
    return false;
  }
}

function readStore(): Store {
  try {
    if (!partnerStorageAvailable() || !fs.existsSync(target())) return {};
    return JSON.parse(safeStorage.decryptString(fs.readFileSync(target()))) as Store;
  } catch {
    return {};
  }
}

function writeStore(store: Store): void {
  const file = target();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temp, safeStorage.encryptString(JSON.stringify(store)), {
      mode: 0o600,
    });
    fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

/** Saves only the fields the registry declares; the values live in an encrypted file, never the database. */
export function savePartnerCredentials(provider: string, values: Record<string, unknown>): void {
  const definition = partnerById(provider);
  if (!definition) throw new PartnerError(404, 'Unknown partner', 'unknown_partner');
  if (isDemoMode()) throw new PartnerError(400, 'Partners cannot be connected in Demo mode');
  if (definition.credentialFields.length > 0 && !partnerStorageAvailable()) {
    throw new PartnerError(400, 'Secure credential storage is unavailable', 'storage_unavailable');
  }
  const clean: Record<string, string> = {};
  for (const field of definition.credentialFields) {
    const value =
      typeof values?.[field.key] === 'string' ? (values[field.key] as string).trim() : '';
    if (!value || value.length > MAX_VALUE) {
      throw new PartnerError(400, `${field.label} is required`, 'credential_invalid');
    }
    clean[field.key] = value;
  }
  if (definition.credentialFields.length === 0) return;
  writeStore({ ...readStore(), [provider]: clean });
}

export function readPartnerCredentials(provider: string): Record<string, string> | null {
  if (isDemoMode()) return null;
  return readStore()[provider] ?? null;
}

export function clearPartnerCredentials(provider: string): void {
  const store = readStore();
  if (!(provider in store)) return;
  delete store[provider];
  writeStore(store);
}

/** Field values with secrets masked, for the connect form. */
export function maskedPartnerCredentials(provider: string): Record<string, string> {
  const stored = readPartnerCredentials(provider) ?? {};
  const out: Record<string, string> = {};
  for (const field of partnerById(provider)?.credentialFields ?? []) {
    const value = stored[field.key];
    if (value) out[field.key] = field.secret ? `••••${value.slice(-4)}` : value;
  }
  return out;
}
