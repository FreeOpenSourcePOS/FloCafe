import { getDatabase, getSettingValue } from '../../db';
import { isDemoMode } from '../../demo/runtime';
import { businessDateForInstant, dayBoundsInTimezone } from '../../../shared/business-date';
import {
  AI_CONFIGURABLE_PROVIDERS,
  type AiConfigurableProviderKind,
  type AiProviderKind,
} from '../../../shared/ai';
import { AI_CREDENTIAL_ID_SETTING_KEY, readAiCredential } from '../ai-credentials';
import { AiError } from '../ai-error';
import { createAiProvider } from '../ai-provider';
import { isOfflineMode } from '../offline-mode';
import { resolveStoreTimezone } from '../scheduled-orders';
import { aiRegistryActive } from './chat-target';

export const DEFAULT_AI_SETTINGS = {
  ai_provider: 'openrouter',
  ai_base_url: '',
  ai_chat_model: 'openai/gpt-4.1-mini',
  ai_vision_model: '',
  ai_image_model: '',
  ai_transcription_model: '',
  ai_monthly_budget_micros: '0',
  ai_request_budget_micros: '0',
  ai_monthly_credits_budget_micro: '0',
  ai_history_limit: '30',
  ai_consent: 'false',
  ai_features: '',
} as const;

const budgetQueues = new Map<string, Promise<void>>();
/** Micros reserved by turns that are still in flight. */
export const budgetState = { inFlightReservedMicros: 0 };

export async function withBudgetLock<T>(key: string, fn: () => T | Promise<T>): Promise<T> {
  const previous = budgetQueues.get(key) ?? Promise.resolve();
  let release!: () => void;
  const current = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = previous.then(() => current);
  budgetQueues.set(key, chained);
  await previous;
  try {
    return await fn();
  } finally {
    release();
    if (budgetQueues.get(key) === chained) {
      budgetQueues.delete(key);
    }
  }
}

export function setting(key: keyof typeof DEFAULT_AI_SETTINGS, fallback?: string): string {
  const value = getSettingValue(key);
  if (value !== null && value.trim() !== '') return value;
  return fallback !== undefined ? fallback : DEFAULT_AI_SETTINGS[key];
}

export function isConfigurableProvider(value: unknown): value is AiConfigurableProviderKind {
  return (
    typeof value === 'string' && (AI_CONFIGURABLE_PROVIDERS as readonly string[]).includes(value)
  );
}

export function resolveConfiguredProvider(): AiConfigurableProviderKind {
  const raw = setting('ai_provider', 'openrouter');
  return isConfigurableProvider(raw) ? raw : 'openrouter';
}

export function resolveEffectiveProviderKind(): AiProviderKind {
  return isDemoMode() ? 'mock' : resolveConfiguredProvider();
}

export function currentMonthStartUtcSql(): string {
  const timezone = resolveStoreTimezone(getDatabase());
  const localDate = businessDateForInstant({ instant: new Date(), timezone, startTime: '00:00' });
  const firstOfMonth = `${localDate.slice(0, 7)}-01`;
  const [monthStartUtc] = dayBoundsInTimezone(firstOfMonth, timezone, '00:00');
  return monthStartUtc;
}

export function currentMonthSpendMicros(): number {
  const row = getDatabase()
    .prepare('SELECT COALESCE(SUM(cost_micros), 0) AS total FROM ai_usage WHERE created_at >= ?')
    .get(currentMonthStartUtcSql()) as { total: number } | undefined;
  return Number(row?.total || 0);
}

export function assertNetworkAllowed(providerKind: AiProviderKind): void {
  if (providerKind === 'mock') return;
  if (process.env.FLO_E2E_SKIP_OPTIONAL_NETWORK === '1' || process.env.FLO_MATRIX_OFFLINE === '1') {
    throw new AiError(400, 'Optional network calls are disabled');
  }
  if (isOfflineMode()) {
    throw new AiError(400, 'AI network calls are unavailable in Offline mode');
  }
}

export function assertConsentGranted(): void {
  if (!isDemoMode() && setting('ai_consent', 'false') !== 'true') {
    throw new AiError(400, 'Owner consent is required before sending data to the AI provider');
  }
}

export function reserveMonthlyBudget(
  monthlyCap: number,
  requestCap: number,
  knownCostMicros: number | null = null,
): number {
  if (monthlyCap <= 0) return 0;
  const spent = currentMonthSpendMicros();
  if (spent + budgetState.inFlightReservedMicros >= monthlyCap) {
    throw new AiError(400, 'The monthly AI budget has been reached');
  }
  const remaining = Math.max(1, monthlyCap - spent - budgetState.inFlightReservedMicros);
  if (knownCostMicros !== null && knownCostMicros > remaining) {
    throw new AiError(400, 'The estimated cost is above what remains of the monthly AI budget');
  }
  const reserved = requestCap > 0 ? Math.min(requestCap, remaining) : remaining;
  budgetState.inFlightReservedMicros += reserved;
  return reserved;
}

export function readBoundAiCredential(provider: string, baseUrl: string) {
  if (isDemoMode()) return null;
  return readAiCredential({
    provider,
    baseUrl,
    credentialId: getSettingValue(AI_CREDENTIAL_ID_SETTING_KEY),
  });
}

export function resolveProviderForRequest(providerKind: AiProviderKind) {
  const baseUrl = setting('ai_base_url', '');
  const credential = readBoundAiCredential(providerKind, baseUrl);
  if (providerKind === 'openrouter' && !credential?.apiKey.trim()) {
    throw new AiError(400, 'An API key is required for OpenRouter');
  }
  return createAiProvider({
    provider: providerKind,
    baseUrl,
    apiKey: credential?.apiKey,
  });
}

export function usesSavedProviders(): boolean {
  return !isDemoMode() && aiRegistryActive();
}

/** Give back a finished request's reservation; call under withBudgetLock. */
export function releaseBudgetReservation(micros: number): void {
  budgetState.inFlightReservedMicros = Math.max(0, budgetState.inFlightReservedMicros - micros);
}
