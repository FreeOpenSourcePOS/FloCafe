import {
  AI_CONFIGURABLE_PROVIDERS,
  AI_REGISTRY_PROVIDER_KINDS,
  type AiConfigurableProviderKind,
} from '../../../shared/ai';
import { getDatabase, getSettingValue } from '../../db';
import { isDemoMode } from '../../demo/runtime';
import { AI_CREDENTIAL_ID_SETTING_KEY, readAiCredential } from '../ai-credentials';
import { readAiSecret } from './vault';

export const AI_PROVIDERS_ADOPTED_SETTING_KEY = 'ai_providers_adopted';
export const AI_REGISTRY_NEEDS_KEY = new Set(['openrouter', 'openai', 'gemini', 'cloudflare']);

export function isConfigurableProvider(value: unknown): value is AiConfigurableProviderKind {
  return (
    typeof value === 'string' && (AI_CONFIGURABLE_PROVIDERS as readonly string[]).includes(value)
  );
}

/** Once saved providers exist, the older single-provider settings no longer drive chat. */
export function aiRegistryActive(): boolean {
  if (getSettingValue(AI_PROVIDERS_ADOPTED_SETTING_KEY) === '1') return true;
  // The built-in Flo Credits row appears on its own; only a saved provider or an assignment is a choice.
  return Boolean(
    getDatabase()
      .prepare(
        `SELECT 1 FROM ai_providers WHERE kind != 'flo-credits'
         UNION ALL SELECT 1 FROM ai_capability_assignments LIMIT 1`,
      )
      .get(),
  );
}

export function resolveConfiguredProvider(): AiConfigurableProviderKind {
  const value = getSettingValue('ai_provider');
  const raw = value !== null && value.trim() !== '' ? value : 'openrouter';
  return isConfigurableProvider(raw) ? raw : 'openrouter';
}

export function readBoundAiCredential(provider: string, baseUrl: string) {
  if (isDemoMode()) return null;
  return readAiCredential({
    provider,
    baseUrl,
    credentialId: getSettingValue(AI_CREDENTIAL_ID_SETTING_KEY),
  });
}

/**
 * Resolves the provider chat would use without importing route, KDS, or usage modules into
 * lightweight callers such as the daily telemetry ping.
 */
export function resolveChatProviderSetup(): { configured: boolean; kind?: string } {
  try {
    if (isDemoMode()) return { configured: false };
    let kind: string;
    if (aiRegistryActive()) {
      const assignment = getDatabase()
        .prepare(
          "SELECT provider_id, enabled FROM ai_capability_assignments WHERE capability = 'chat'",
        )
        .get() as { provider_id: string; enabled: number } | undefined;
      if (!assignment || !assignment.enabled) return { configured: false };
      const provider = getDatabase()
        .prepare('SELECT id, kind, base_url FROM ai_providers WHERE id = ?')
        .get(assignment.provider_id) as { id: string; kind: string; base_url: string } | undefined;
      if (!provider) return { configured: false };
      if (
        AI_REGISTRY_NEEDS_KEY.has(provider.kind) &&
        !readAiSecret(provider.id, { kind: provider.kind, baseUrl: provider.base_url })?.apiKey
      ) {
        return { configured: false };
      }
      kind = provider.kind;
    } else {
      kind = resolveConfiguredProvider();
      const credential = readBoundAiCredential(kind, getSettingValue('ai_base_url') ?? '');
      if (kind === 'openrouter' && !credential?.apiKey.trim()) return { configured: false };
    }
    // Only an id this build knows travels, never a key or a URL; the demo provider is not AI.
    return kind !== 'mock' && (AI_REGISTRY_PROVIDER_KINDS as readonly string[]).includes(kind)
      ? { configured: true, kind }
      : { configured: false };
  } catch {
    return { configured: false };
  }
}
