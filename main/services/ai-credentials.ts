import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { app, safeStorage } from 'electron';
import { AiError } from './ai-error';

export const OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1';

export type StoredAiCredential = { provider: string; baseUrl: string; apiKey: string };

function credentialPath(): string {
  return path.join(app.getPath('userData'), 'ai-provider-key.enc');
}

export function stripTrailingSlashes(value: string): string {
  let end = value.length;
  while (end > 0 && value[end - 1] === '/') {
    end -= 1;
  }
  return end === value.length ? value : value.slice(0, end);
}

export function normalizeAiBaseUrl(provider: string, baseUrl?: string): string {
  if (provider === 'openrouter') return OPENROUTER_BASE_URL;
  const trimmed = (baseUrl || '').trim();
  if (!trimmed) return '';
  try {
    const parsed = new URL(trimmed);
    const cleanPath = stripTrailingSlashes(parsed.pathname);
    return `${parsed.origin}${cleanPath}`;
  } catch {
    return stripTrailingSlashes(trimmed);
  }
}

export function aiSecureStorageAvailable(): boolean {
  try {
    if (!safeStorage?.isEncryptionAvailable?.()) return false;
    const backend =
      typeof safeStorage.getSelectedStorageBackend === 'function'
        ? safeStorage.getSelectedStorageBackend()
        : null;
    return !backend || !['basic_text', ''].includes(backend);
  } catch {
    return false;
  }
}

export function validateAiApiKey(apiKey: string): string {
  if (!aiSecureStorageAvailable())
    throw new AiError(400, 'Secure credential storage is unavailable');
  const value = apiKey.trim();
  if (!value || value.length > 500) throw new AiError(400, 'Enter a valid API key');
  return value;
}

export function saveAiCredential(provider: string, apiKey: string, baseUrl = ''): string {
  const value = validateAiApiKey(apiKey);
  const canonicalBaseUrl = normalizeAiBaseUrl(provider, baseUrl);
  const target = credentialPath();
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const temp = `${target}.${process.pid}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(
      temp,
      safeStorage.encryptString(
        JSON.stringify({ provider, baseUrl: canonicalBaseUrl, apiKey: value }),
      ),
      { mode: 0o600 },
    );
    fs.renameSync(temp, target);
  } finally {
    try {
      fs.rmSync(temp, { force: true });
    } catch {
      /* best effort */
    }
  }
  return value.slice(-4);
}

export function readAiCredential(expected?: {
  provider: string;
  baseUrl?: string;
}): StoredAiCredential | null {
  try {
    const target = credentialPath();
    if (!aiSecureStorageAvailable() || !fs.existsSync(target)) return null;
    const parsed = JSON.parse(
      safeStorage.decryptString(fs.readFileSync(target)),
    ) as Partial<StoredAiCredential>;
    if (typeof parsed.provider !== 'string' || typeof parsed.apiKey !== 'string') return null;
    const storedBaseUrl =
      typeof parsed.baseUrl === 'string'
        ? normalizeAiBaseUrl(parsed.provider, parsed.baseUrl)
        : parsed.provider === 'openrouter'
          ? OPENROUTER_BASE_URL
          : '';
    if (expected) {
      if (parsed.provider !== expected.provider) return null;
      const expectedBaseUrl = normalizeAiBaseUrl(expected.provider, expected.baseUrl);
      if (storedBaseUrl !== expectedBaseUrl) return null;
    }
    return { provider: parsed.provider, baseUrl: storedBaseUrl, apiKey: parsed.apiKey };
  } catch {
    return null;
  }
}

export function snapshotAiCredentialBytes(): Buffer | null {
  try {
    const target = credentialPath();
    if (!fs.existsSync(target)) return null;
    return fs.readFileSync(target);
  } catch {
    return null;
  }
}

export function restoreAiCredentialBytes(snapshot: Buffer | null): void {
  const target = credentialPath();
  if (snapshot === null) {
    clearAiCredential();
    return;
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const temp = `${target}.${process.pid}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temp, snapshot, { mode: 0o600 });
    fs.renameSync(temp, target);
  } finally {
    try {
      fs.rmSync(temp, { force: true });
    } catch {
      /* best effort */
    }
  }
}

export function removeAiCredentialOrThrow(): void {
  const target = credentialPath();
  if (fs.existsSync(target)) {
    fs.unlinkSync(target);
  }
}

export function clearAiCredential(): void {
  try {
    fs.rmSync(credentialPath(), { force: true });
  } catch {
    /* best effort */
  }
}
