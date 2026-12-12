import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { app, safeStorage } from 'electron';
import { isDemoMode } from '../../demo/runtime';
import {
  aiSecureStorageAvailable,
  maskAiKeyLastFour,
  normalizeAiBaseUrl,
  validateAiApiKey,
} from '../ai-credentials';
import { AiError } from '../ai-error';

export type AiVaultSecret = { apiKey: string; headers: Record<string, string> };
type Entry = AiVaultSecret & { kind: string; baseUrl: string };

const BLOCKED_HEADERS = new Set(['authorization', 'host', 'content-length']);
const HEADER_NAME_RE = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,64}$/;
const HEADER_VALUE_RE = /^[\t\x20-\x7e]{1,500}$/;
const MAX_HEADERS = 10;

function vaultPath(): string {
  return path.join(app.getPath('userData'), 'ai-provider-vault.enc');
}

export function validateAiHeaders(input: unknown): Record<string, string> {
  if (input === undefined || input === null) return {};
  if (typeof input !== 'object' || Array.isArray(input)) {
    throw new AiError(400, 'Custom headers must be a list of names and values');
  }
  const entries = Object.entries(input as Record<string, unknown>);
  if (entries.length > MAX_HEADERS) throw new AiError(400, 'Too many custom headers');
  const headers: Record<string, string> = {};
  for (const [name, value] of entries) {
    if (!HEADER_NAME_RE.test(name) || typeof value !== 'string' || !HEADER_VALUE_RE.test(value)) {
      throw new AiError(400, 'Enter a valid header name and value');
    }
    if (BLOCKED_HEADERS.has(name.toLowerCase())) {
      throw new AiError(400, `The ${name} header cannot be overridden`);
    }
    headers[name] = value;
  }
  return headers;
}

function readAll(): Record<string, Entry> {
  if (isDemoMode() || !aiSecureStorageAvailable()) return {};
  try {
    if (!fs.existsSync(vaultPath())) return {};
    const parsed = JSON.parse(safeStorage.decryptString(fs.readFileSync(vaultPath())));
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, Entry>) : {};
  } catch {
    return {};
  }
}

function writeAll(entries: Record<string, Entry>): void {
  if (isDemoMode()) throw new AiError(400, 'AI API keys cannot be modified in Demo mode');
  if (!aiSecureStorageAvailable()) {
    throw new AiError(400, 'Secure credential storage is unavailable');
  }
  const target = vaultPath();
  if (Object.keys(entries).length === 0) {
    fs.rmSync(target, { force: true });
    return;
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const temp = `${target}.${process.pid}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temp, safeStorage.encryptString(JSON.stringify(entries)), { mode: 0o600 });
    fs.renameSync(temp, target);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

/** Secrets are bound to the provider kind and address they were entered for. */
export function saveAiSecret(
  providerId: string,
  binding: { kind: string; baseUrl: string },
  secret: { apiKey?: string; headers?: Record<string, string> },
): void {
  const entries = readAll();
  const baseUrl = normalizeAiBaseUrl(binding.kind, binding.baseUrl);
  const current = entries[providerId];
  const kept = current && current.kind === binding.kind && current.baseUrl === baseUrl;
  const apiKey =
    secret.apiKey === undefined
      ? kept
        ? current.apiKey
        : ''
      : secret.apiKey.trim()
        ? validateAiApiKey(secret.apiKey)
        : '';
  const headers =
    secret.headers === undefined
      ? kept
        ? current.headers
        : {}
      : validateAiHeaders(secret.headers);
  if (!apiKey && Object.keys(headers).length === 0) delete entries[providerId];
  else entries[providerId] = { kind: binding.kind, baseUrl, apiKey, headers };
  writeAll(entries);
}

export function readAiSecret(
  providerId: string,
  binding: { kind: string; baseUrl: string },
): AiVaultSecret | null {
  const entry = readAll()[providerId];
  if (!entry || entry.kind !== binding.kind) return null;
  if (entry.baseUrl !== normalizeAiBaseUrl(binding.kind, binding.baseUrl)) return null;
  return { apiKey: entry.apiKey, headers: entry.headers };
}

export function aiSecretSummary(providerId: string, binding: { kind: string; baseUrl: string }) {
  const secret = readAiSecret(providerId, binding);
  return {
    hasKey: Boolean(secret?.apiKey),
    keyLastFour: maskAiKeyLastFour(secret?.apiKey),
    headerNames: Object.keys(secret?.headers ?? {}),
  };
}

export function removeAiSecret(providerId: string): void {
  const entries = readAll();
  if (!entries[providerId]) return;
  delete entries[providerId];
  writeAll(entries);
}
