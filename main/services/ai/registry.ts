import { randomUUID } from 'node:crypto';
import { app } from 'electron';
import {
  AI_REGISTRY_PROVIDER_KINDS,
  type AiCapability,
  type AiProviderStatus,
  type AiProviderSummary,
  type AiRegistryProviderKind,
} from '../../../shared/ai';
import { getDatabase, getSettingValue, now, upsertSettings, withTxn } from '../../db';
import { isDemoMode } from '../../demo/runtime';
import {
  AI_CREDENTIAL_ID_SETTING_KEY,
  normalizeAiBaseUrl,
  OPENROUTER_BASE_URL,
  readAiCredential,
  removeAiCredentialOrThrow,
  validateAiApiKey,
} from '../ai-credentials';
import { AiError } from '../ai-error';
import { validateLocalEndpointUrl, validateRemoteProviderUrl } from '../ai-provider';
import {
  creditsAvailable,
  creditsBaseUrl,
  creditsConsentAddressCurrent,
  CREDITS_CONSENT_ADDRESS_KEY,
  FLO_CREDITS_PROVIDER_ID,
  FLO_CREDITS_PROVIDER_NAME,
} from './credits/availability';
import { cloudflareAccountId, cloudflareBaseUrl } from './cloudflare';
import { getStoredAiModel } from './models';
import { aiSecretSummary, removeAiSecret, saveAiSecret } from './vault';

import { AI_PROVIDERS_ADOPTED_SETTING_KEY } from './chat-provider-policy';
export { AI_PROVIDERS_ADOPTED_SETTING_KEY };

const DEFAULT_BASE_URLS: Partial<Record<AiRegistryProviderKind, string>> = {
  openai: 'https://api.openai.com/v1',
  gemini: 'https://generativelanguage.googleapis.com/v1beta',
};

export type AiProviderInput = {
  name?: unknown;
  kind?: unknown;
  baseUrl?: unknown;
  /** Cloudflare only: the address is built from it. */
  accountId?: unknown;
  organizationId?: unknown;
  projectId?: unknown;
  customModelId?: unknown;
  isDefault?: unknown;
  consent?: unknown;
  apiKey?: unknown;
  headers?: unknown;
};

type Row = {
  id: string;
  name: string;
  kind: AiRegistryProviderKind;
  base_url: string;
  organization_id: string | null;
  project_id: string | null;
  custom_model_id: string | null;
  status: AiProviderStatus;
  is_default: number;
  consent_at: string | null;
  last_test_at: string | null;
  last_test_result: string | null;
};

function text(value: unknown, label: string, max: number): string {
  if (typeof value !== 'string' || value.trim().length > max) {
    throw new AiError(400, `Enter a valid ${label}`);
  }
  return value.trim();
}

function resolveBaseUrl(kind: AiRegistryProviderKind, value: unknown, accountId: unknown): string {
  if (kind === 'mock' || kind === 'flo-credits') return '';
  if (kind === 'openrouter') return OPENROUTER_BASE_URL;
  if (kind === 'cloudflare') {
    return cloudflareBaseUrl(accountId ?? cloudflareAccountId(String(value ?? '')));
  }
  const raw = text(value ?? '', 'web address', 500) || DEFAULT_BASE_URLS[kind] || '';
  if (!raw) throw new AiError(400, 'Enter the provider web address');
  if (kind === 'local') validateLocalEndpointUrl(raw);
  else validateRemoteProviderUrl(raw, !app.isPackaged);
  return normalizeAiBaseUrl(kind, raw);
}

function summary(row: Row): AiProviderSummary {
  return {
    id: row.id,
    name: row.name,
    kind: row.kind,
    baseUrl: row.base_url,
    organizationId: row.organization_id,
    projectId: row.project_id,
    customModelId: row.custom_model_id,
    status: row.status,
    isDefault: row.is_default === 1,
    consented: row.consent_at !== null,
    lastTestAt: row.last_test_at,
    lastTestResult: row.last_test_result,
    ...(row.kind === 'flo-credits'
      ? { hasKey: false, keyLastFour: null, headerNames: [], system: true }
      : aiSecretSummary(row.id, { kind: row.kind, baseUrl: row.base_url })),
  };
}

function findRow(id: string): Row | undefined {
  const row = getDatabase().prepare('SELECT * FROM ai_providers WHERE id = ?').get(id) as
    | Row
    | undefined;
  // Flo Credits consent covers the gateway address it was given for; a moved address drops it.
  if (row?.kind === 'flo-credits' && row.consent_at && !creditsConsentAddressCurrent()) {
    getDatabase()
      .prepare('UPDATE ai_providers SET consent_at = NULL, updated_at = ? WHERE id = ?')
      .run(now(), row.id);
    upsertSettings({ [CREDITS_CONSENT_ADDRESS_KEY]: '' });
    return { ...row, consent_at: null };
  }
  return row;
}

/** Flo Credits has one built-in row, created when it first becomes usable and hidden when it is not. */
function ensureCreditsRow(): void {
  if (findRow(FLO_CREDITS_PROVIDER_ID)) return;
  const stamp = now();
  getDatabase()
    .prepare(
      `INSERT OR IGNORE INTO ai_providers (id, name, kind, base_url, status, is_default, created_at, updated_at)
       VALUES (?, ?, 'flo-credits', '', 'connected', 0, ?, ?)`,
    )
    .run(FLO_CREDITS_PROVIDER_ID, FLO_CREDITS_PROVIDER_NAME, stamp, stamp);
}

/**
 * `includeHidden` is for resolving an assignment that already exists: a hidden Flo Credits then
 * fails at call time with its own reason (offline, turned off, update required) instead of
 * looking like a removed provider.
 */
export function getAiProviderConfig(
  id: string,
  options: { includeHidden?: boolean } = {},
): AiProviderSummary | null {
  if (id === FLO_CREDITS_PROVIDER_ID) {
    if (creditsAvailable()) ensureCreditsRow();
    else if (!options.includeHidden) return null;
  }
  const row = findRow(id);
  return row ? summary(row) : null;
}

export function listAiProviderConfigs(): AiProviderSummary[] {
  if (creditsAvailable()) ensureCreditsRow();
  const rows = getDatabase()
    .prepare('SELECT * FROM ai_providers ORDER BY created_at, name')
    .all() as Row[];
  return rows.filter((row) => row.kind !== 'flo-credits' || creditsAvailable()).map(summary);
}

function write(row: Row, secret: AiProviderInput): void {
  if (secret.apiKey !== undefined && typeof secret.apiKey !== 'string') {
    throw new AiError(400, 'Enter a valid API key');
  }
  const binding = { kind: row.kind, baseUrl: row.base_url };
  const touchesSecret = Boolean(secret.apiKey) || secret.headers !== undefined;
  const stamp = now();
  withTxn(() => {
    const db = getDatabase();
    if (row.is_default) db.prepare('UPDATE ai_providers SET is_default = 0').run();
    db.prepare(
      `INSERT INTO ai_providers (id, name, kind, base_url, organization_id, project_id,
         custom_model_id, status, is_default, consent_at, created_at, updated_at)
       VALUES (@id, @name, @kind, @base_url, @organization_id, @project_id,
         @custom_model_id, @status, @is_default, @consent_at, @stamp, @stamp)
       ON CONFLICT(id) DO UPDATE SET name = @name, kind = @kind, base_url = @base_url,
         organization_id = @organization_id, project_id = @project_id,
         custom_model_id = @custom_model_id, status = @status, is_default = @is_default,
         consent_at = @consent_at, updated_at = @stamp`,
    ).run({ ...row, stamp });
    // Inside the transaction so a refused key leaves no half-saved provider.
    if (touchesSecret || secret.apiKey === '') {
      saveAiSecret(row.id, binding, {
        ...(secret.apiKey !== undefined ? { apiKey: secret.apiKey as string } : {}),
        ...(secret.headers !== undefined
          ? { headers: secret.headers as Record<string, string> }
          : {}),
      });
    }
  });
}

function merged(current: Row, input: AiProviderInput): Row {
  const optional = (value: unknown, fallback: string | null, label: string) =>
    value === undefined ? fallback : text(value ?? '', label, 200) || null;
  const kind = (input.kind ?? current.kind) as AiRegistryProviderKind;
  if (!AI_REGISTRY_PROVIDER_KINDS.includes(kind)) throw new AiError(400, 'Unknown provider type');
  if ((kind === 'flo-credits') !== (current.kind === 'flo-credits')) {
    throw new AiError(400, 'Flo Credits is built in and cannot be added or changed this way');
  }
  const name = input.name === undefined ? current.name : text(input.name, 'name', 80);
  if (!name) throw new AiError(400, 'Enter a name for this provider');
  const baseUrl = resolveBaseUrl(
    kind,
    input.baseUrl ?? (kind === current.kind ? current.base_url : ''),
    input.accountId,
  );
  const moved = kind !== current.kind || baseUrl !== current.base_url;
  if (input.consent !== undefined && typeof input.consent !== 'boolean') {
    throw new AiError(400, 'Consent must be true or false');
  }
  // Consent was given for one address; a moved provider has to be agreed to again.
  const kept = moved ? null : current.consent_at;
  const consentAt = input.consent === undefined ? kept : input.consent ? (kept ?? now()) : null;
  return {
    ...current,
    consent_at: consentAt,
    name,
    kind,
    base_url: baseUrl,
    organization_id: optional(input.organizationId, current.organization_id, 'organisation id'),
    project_id: optional(input.projectId, current.project_id, 'project id'),
    custom_model_id: optional(input.customModelId, current.custom_model_id, 'model id'),
    status: moved || input.apiKey !== undefined ? 'unconfigured' : current.status,
    is_default:
      input.isDefault === undefined ? current.is_default : input.isDefault === true ? 1 : 0,
  };
}

export function createAiProviderConfig(input: AiProviderInput): AiProviderSummary {
  if (input.kind === 'flo-credits') {
    throw new AiError(400, 'Flo Credits is built in and cannot be added or changed this way');
  }
  if (input.kind === 'cloudflare' && !(typeof input.apiKey === 'string' && input.apiKey.trim())) {
    throw new AiError(400, 'Enter the Cloudflare API token');
  }
  const id = randomUUID();
  const blank: Row = {
    id,
    name: '',
    kind: input.kind as AiRegistryProviderKind,
    base_url: '',
    organization_id: null,
    project_id: null,
    custom_model_id: null,
    status: 'unconfigured',
    is_default: 0,
    consent_at: null,
    last_test_at: null,
    last_test_result: null,
  };
  write(merged(blank, input), input);
  return getAiProviderConfig(id)!;
}

export function updateAiProviderConfig(id: string, input: AiProviderInput): AiProviderSummary {
  const current = findRow(id);
  if (!current) throw new AiError(404, 'Provider not found');
  if (current.kind === 'flo-credits') {
    const extra = Object.keys(input).filter(
      (key) => key !== 'consent' && input[key as keyof AiProviderInput] !== undefined,
    );
    if (extra.length > 0) throw new AiError(400, 'Only consent can be changed for Flo Credits');
  }
  const next = merged(current, input);
  // A key entered for one address is never carried to another.
  if (next.kind !== current.kind || next.base_url !== current.base_url) {
    // Refuse a bad replacement before the stored key is dropped.
    if (input.apiKey) validateAiApiKey(String(input.apiKey));
    removeAiSecret(id);
  }
  write(next, input);
  if (next.kind === 'flo-credits') {
    upsertSettings({ [CREDITS_CONSENT_ADDRESS_KEY]: next.consent_at ? creditsBaseUrl() : '' });
  }
  return getAiProviderConfig(id)!;
}

export function assignedCapabilities(providerId: string): AiCapability[] {
  const rows = getDatabase()
    .prepare('SELECT capability FROM ai_capability_assignments WHERE provider_id = ?')
    .all(providerId) as { capability: AiCapability }[];
  return rows.map((row) => row.capability);
}

export function removeAiProviderConfig(id: string, options: { confirmed?: boolean } = {}): void {
  if (!findRow(id)) throw new AiError(404, 'Provider not found');
  if (id === FLO_CREDITS_PROVIDER_ID)
    throw new AiError(400, 'Flo Credits is built in and cannot be removed');
  const used = assignedCapabilities(id);
  if (used.length > 0 && !options.confirmed) {
    throw new AiError(409, `This provider is used for ${used.join(', ')}. Confirm to remove it.`);
  }
  removeAiSecret(id);
  withTxn(() => {
    const db = getDatabase();
    db.prepare('DELETE FROM ai_capability_assignments WHERE provider_id = ?').run(id);
    db.prepare('DELETE FROM ai_provider_models WHERE provider_id = ?').run(id);
    db.prepare('DELETE FROM ai_providers WHERE id = ?').run(id);
  });
}

/** Turns the single-provider settings into configuration number one, once. */
export function adoptLegacyAiProvider(): AiProviderSummary | null {
  if (isDemoMode() || getSettingValue(AI_PROVIDERS_ADOPTED_SETTING_KEY) === '1') return null;
  // The built-in Flo Credits row alone never counts as a migrated registry.
  if (
    getDatabase().prepare("SELECT 1 FROM ai_providers WHERE kind != 'flo-credits' LIMIT 1").get()
  ) {
    return null;
  }
  const kind = getSettingValue('ai_provider') as AiRegistryProviderKind | null;
  if (!kind || !['openrouter', 'openai-compatible', 'local'].includes(kind)) return null;
  const baseUrl = getSettingValue('ai_base_url') || '';
  const credential = readAiCredential({
    provider: kind,
    baseUrl,
    credentialId: getSettingValue(AI_CREDENTIAL_ID_SETTING_KEY),
  });
  if (kind === 'openrouter' && !credential) return null;
  const model =
    getSettingValue('ai_chat_model') || (kind === 'openrouter' ? 'openai/gpt-4.1-mini' : 'default');
  let created: AiProviderSummary;
  try {
    // One transaction: a crash midway must not leave a provider with nothing assigned to it.
    created = withTxn(() => {
      const provider = createAiProviderConfig({
        name: { openrouter: 'OpenRouter', local: 'Local' }[kind as string] ?? 'OpenAI-compatible',
        kind,
        baseUrl,
        isDefault: true,
        consent: getSettingValue('ai_consent') === 'true',
        ...(credential ? { apiKey: credential.apiKey } : {}),
      });
      const stamp = now();
      const db = getDatabase();
      const assign = db.prepare(
        `INSERT OR IGNORE INTO ai_capability_assignments (capability, provider_id, model, updated_at)
         VALUES (?, ?, ?, ?)`,
      );
      for (const capability of ['chat', 'reasoning'])
        assign.run(capability, provider.id, model, stamp);
      // Image turns keep working: the chosen vision model, else the chat model unless it cannot see.
      const vision = getSettingValue('ai_vision_model');
      if (vision) assign.run('vision', provider.id, vision, stamp);
      else if (getStoredAiModel(provider.id, model)?.capabilities.vision !== 'unsupported') {
        assign.run('vision', provider.id, model, stamp);
      }
      const save = db.prepare(
        `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
      );
      save.run(AI_PROVIDERS_ADOPTED_SETTING_KEY, '1', stamp);
      if (credential) save.run(AI_CREDENTIAL_ID_SETTING_KEY, '', stamp);
      return provider;
    });
  } catch (error) {
    // Settings the registry will not accept stay as they are; the owner adds a provider by hand.
    if (error instanceof AiError) return null;
    throw error;
  }
  // The vault now holds the only copy, so removing the provider removes the key.
  if (credential) removeAiCredentialOrThrow();
  return created;
}
