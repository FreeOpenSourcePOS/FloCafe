import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { app, safeStorage } from 'electron';
import { isDemoMode } from '../demo/runtime';
import { sanitizeLogTail } from '../lib/log-sanitizer';
import { AiError } from './ai-error';

export const OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1';
export const AI_CREDENTIAL_ID_SETTING_KEY = 'ai_credential_id';
export const AI_KEY_MASK_MIN_LENGTH = 8;
export const AI_API_KEY_MAX_LENGTH = 500;
const INVALID_AI_API_KEY_CHAR_RE = /[^\x21-\x7e]/;

export function isValidAiApiKeyFormat(value: string): boolean {
  return (
    value.length > 0 &&
    value.length <= AI_API_KEY_MAX_LENGTH &&
    !INVALID_AI_API_KEY_CHAR_RE.test(value)
  );
}

export type StoredAiCredential = {
  provider: string;
  baseUrl: string;
  apiKey: string;
  credentialId?: string;
};

let deleteCleanupPending = false;

function credentialPath(): string {
  return path.join(app.getPath('userData'), 'ai-provider-key.enc');
}

function safeCredentialPath(): string | null {
  try {
    if (typeof app?.getPath !== 'function') return null;
    return credentialPath();
  } catch {
    return null;
  }
}

/**
 * Returns the last 4 characters only when the key is long enough (>= 8 chars)
 * that a 4-character suffix cannot expose half or more of the secret.
 */
export function maskAiKeyLastFour(apiKey: string | null | undefined): string | null {
  if (typeof apiKey !== 'string') return null;
  const trimmed = apiKey.trim();
  return trimmed.length >= AI_KEY_MASK_MIN_LENGTH ? trimmed.slice(-4) : null;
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
  if (isDemoMode()) throw new AiError(400, 'AI API keys cannot be modified in Demo mode');
  if (!aiSecureStorageAvailable())
    throw new AiError(400, 'Secure credential storage is unavailable');
  const value = apiKey.trim();
  if (!isValidAiApiKeyFormat(value)) {
    throw new AiError(400, 'Enter a valid API key');
  }
  return value;
}

export function saveAiCredential(
  provider: string,
  apiKey: string,
  baseUrl = '',
  credentialId?: string,
): string | null {
  const value = validateAiApiKey(apiKey);
  const canonicalBaseUrl = normalizeAiBaseUrl(provider, baseUrl);
  const target = credentialPath();
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const temp = `${target}.${process.pid}.${randomUUID()}.tmp`;
  try {
    const payload = {
      provider,
      baseUrl: canonicalBaseUrl,
      apiKey: value,
      ...(credentialId ? { credentialId } : {}),
    };
    fs.writeFileSync(temp, safeStorage.encryptString(JSON.stringify(payload)), { mode: 0o600 });
    fs.renameSync(temp, target);
    deleteCleanupPending = false;
  } finally {
    try {
      fs.rmSync(temp, { force: true });
    } catch {
      /* best effort */
    }
  }
  return maskAiKeyLastFour(value);
}

export function readAiCredential(expected?: {
  provider: string;
  baseUrl?: string;
  credentialId?: string | null;
}): StoredAiCredential | null {
  if (deleteCleanupPending || isDemoMode()) return null;
  try {
    const target = safeCredentialPath();
    if (!target || !aiSecureStorageAvailable() || !fs.existsSync(target)) return null;
    const parsed = JSON.parse(
      safeStorage.decryptString(fs.readFileSync(target)),
    ) as Partial<StoredAiCredential>;
    if (typeof parsed.provider !== 'string' || typeof parsed.apiKey !== 'string') return null;
    if (
      parsed.credentialId !== undefined &&
      (typeof parsed.credentialId !== 'string' || parsed.credentialId.trim() === '')
    ) {
      return null;
    }
    const apiKey = parsed.apiKey.trim();
    if (!isValidAiApiKeyFormat(apiKey)) return null;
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
      if (expected.credentialId !== undefined) {
        if (expected.credentialId === '') return null;
        if (
          (expected.credentialId !== null || parsed.credentialId !== undefined) &&
          parsed.credentialId !== expected.credentialId
        ) {
          return null;
        }
      }
    }
    return {
      provider: parsed.provider,
      baseUrl: storedBaseUrl,
      apiKey,
      ...(parsed.credentialId ? { credentialId: parsed.credentialId } : {}),
    };
  } catch {
    return null;
  }
}

export function snapshotAiCredentialBytes(): Buffer | null {
  if (deleteCleanupPending || isDemoMode()) return null;
  try {
    const target = safeCredentialPath();
    if (!target || !fs.existsSync(target)) return null;
    return fs.readFileSync(target);
  } catch {
    return null;
  }
}

export function restoreAiCredentialBytes(snapshot: Buffer | null): void {
  if (isDemoMode()) return;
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
    deleteCleanupPending = false;
  } finally {
    try {
      fs.rmSync(temp, { force: true });
    } catch {
      /* best effort */
    }
  }
}

export function removeAiCredentialOrThrow(): void {
  if (isDemoMode()) throw new AiError(400, 'AI API keys cannot be modified in Demo mode');
  const target = credentialPath();
  try {
    if (fs.existsSync(target)) {
      fs.unlinkSync(target);
    }
    deleteCleanupPending = false;
  } catch (error) {
    deleteCleanupPending = true;
    throw error;
  }
}

/** Post-commit database replacement cleanup; also drops the per-provider vault. */
export function tryClearAiCredential(): boolean {
  if (isDemoMode()) return true;
  let vaultCleared = true;
  try {
    const target = safeCredentialPath();
    if (target)
      fs.rmSync(path.join(path.dirname(target), 'ai-provider-vault.enc'), { force: true });
  } catch {
    vaultCleared = false;
  }
  return tryClearLegacyAiCredential() && vaultCleared;
}

/** Fails closed on error so stale keys are never reused. */
function tryClearLegacyAiCredential(): boolean {
  if (isDemoMode()) return true;
  const target = safeCredentialPath();
  if (!target) {
    deleteCleanupPending = false;
    return true;
  }
  try {
    fs.rmSync(target, { force: true });
    deleteCleanupPending = false;
    return true;
  } catch (error) {
    deleteCleanupPending = true;
    console.error(
      '[AI] Failed to delete stored AI credential:',
      sanitizeLogTail(error instanceof Error ? error.message : String(error)),
    );
    return false;
  }
}

/** Startup/recovery cleanup retry for surviving AI credential files invalidated by DB state. */
export function reconcileAiCredentialWithDatabase(activeCredentialId: string | null): boolean {
  if (isDemoMode()) return true;
  const target = safeCredentialPath();
  if (!target || !fs.existsSync(target)) return true;
  if (activeCredentialId === '') {
    return tryClearLegacyAiCredential();
  }
  const stored = readAiCredential();
  if (stored?.credentialId && stored.credentialId !== activeCredentialId) {
    return tryClearLegacyAiCredential();
  }
  return true;
}

export function clearAiCredential(): void {
  tryClearLegacyAiCredential();
}
