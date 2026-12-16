import type { AiProviderKind, AiProviderSummary, AiRegistryProviderKind } from '../../../shared/ai';
import { getDatabase, getSettingValue } from '../../db';
import { AiError } from '../ai-error';
import { createAiProvider, type AiProvider } from '../ai-provider';
import type { AiCapability } from '../../../shared/ai';
import {
  CapabilityUnavailableError,
  resolveAiCapability,
  type ResolvedAiModel,
} from './assignments';
import { AI_PROVIDERS_ADOPTED_SETTING_KEY } from './registry';
import { getStoredAiModel } from './models';
import { readAiSecret } from './vault';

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

export type AiChatTarget = {
  config: AiProviderSummary;
  /** How to talk to it; OpenAI and Gemini are reached through the OpenAI-compatible protocol. */
  transport: AiProviderKind;
  model: string;
  /** Other models for the same capability, tried after a provider failure; consent already checked. */
  fallbacks?: AiChatTarget[];
};

export function transportFor(kind: AiRegistryProviderKind): AiProviderKind {
  return kind === 'openai' || kind === 'gemini' ? 'openai-compatible' : kind;
}

/** Fallbacks only run for a consented provider and a model not known to fail the capability. */
function fallbackTargets(capability: AiCapability, list: ResolvedAiModel[]): AiChatTarget[] {
  return list.flatMap(({ provider, model }) => {
    const stored = getStoredAiModel(provider.id, model);
    const fails =
      stored?.capabilities[capability] === 'unsupported' ||
      (capability === 'chat' && stored?.tools === 'unsupported');
    return provider.consented && !fails
      ? [{ config: provider, transport: transportFor(provider.kind), model }]
      : [];
  });
}

/** Image turns need the `vision` assignment; a model known not to see is never used for them. */
export function resolveAiVisionTarget(): AiChatTarget {
  const { provider, model, fallbacks } = resolveAiCapability('vision');
  if (getStoredAiModel(provider.id, model)?.capabilities.vision === 'unsupported') {
    throw new CapabilityUnavailableError('vision', 'incompatible');
  }
  return {
    config: provider,
    transport: transportFor(provider.kind),
    model,
    fallbacks: fallbackTargets('vision', fallbacks),
  };
}

/** The target for a turn: vision when images are attached, otherwise chat. */
export function resolveAiTurnTarget(hasImages: boolean): AiChatTarget {
  return hasImages ? resolveAiVisionTarget() : resolveAiChatTarget();
}

export function resolveAiChatTarget(): AiChatTarget {
  try {
    const { provider, model, fallbacks } = resolveAiCapability('chat');
    return {
      config: provider,
      transport: transportFor(provider.kind),
      model,
      fallbacks: fallbackTargets('chat', fallbacks),
    };
  } catch (error) {
    throw error;
  }
}

export function assertAiProviderConsent(config: AiProviderSummary): void {
  if (!config.consented) {
    throw new AiError(400, `Owner consent is required before sending data to ${config.name}`);
  }
}

export function createAiChatProvider({ config, transport }: AiChatTarget): AiProvider {
  // The gateway holds the keys; there is no secret to read for Flo Credits.
  if (transport === 'flo-credits') return createAiProvider({ provider: 'flo-credits' });
  const secret = readAiSecret(config.id, config);
  return createAiProvider({
    provider: transport,
    // Gemini serves the OpenAI protocol under its own sub-path.
    baseUrl: config.kind === 'gemini' ? `${config.baseUrl}/openai` : config.baseUrl,
    apiKey: secret?.apiKey,
    headers: {
      ...(config.organizationId ? { 'OpenAI-Organization': config.organizationId } : {}),
      ...(config.projectId ? { 'OpenAI-Project': config.projectId } : {}),
      ...secret?.headers,
    },
  });
}
