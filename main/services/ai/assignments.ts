import {
  AI_CAPABILITIES,
  type AiAssignment,
  type AiCapability,
  type AiModelRef,
  type AiProviderSummary,
  type AiUnavailableReason,
} from '../../../shared/ai';
import { getDatabase, now, withTxn } from '../../db';
import { AiError } from '../ai-error';
import { AI_REGISTRY_NEEDS_KEY } from './chat-provider-policy';
import { getStoredAiModel } from './models';
import { getAiProviderConfig } from './registry';

const MAX_FALLBACKS = 3;

const UNAVAILABLE_TEXT: Record<AiUnavailableReason, string> = {
  unassigned: 'No model is assigned to it in the AI assistant settings.',
  disabled: 'Its assignment is turned off in the AI assistant settings.',
  provider_missing: 'The provider assigned to it was removed.',
  no_key: 'The provider assigned to it has no API key.',
  incompatible: 'The assigned model does not support it.',
  unsupported_model: 'The assigned model cannot do it.',
  unsupported_provider: 'The assigned provider cannot do it.',
};

export class CapabilityUnavailableError extends AiError {
  readonly code = 'capability_unavailable';
  constructor(
    public readonly capability: AiCapability,
    public readonly reason: AiUnavailableReason,
  ) {
    super(
      409,
      `No usable model for ${capability.replace('_', ' ')} (${reason}). ${UNAVAILABLE_TEXT[reason]}`,
    );
    this.retryable = false;
    this.details = { capability, reason };
  }
}

type Row = {
  capability: AiCapability;
  provider_id: string;
  model: string;
  fallbacks_json: string;
  enabled: number;
};

/** A damaged fallback list means no fallbacks; it never stops the assistant from explaining itself. */
function parseFallbacks(raw: string): AiModelRef[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((item) =>
      typeof item?.providerId === 'string' && typeof item?.model === 'string'
        ? [{ providerId: item.providerId, model: item.model }]
        : [],
    );
  } catch {
    return [];
  }
}

function toAssignment(row: Row): AiAssignment {
  return {
    capability: row.capability,
    providerId: row.provider_id,
    model: row.model,
    fallbacks: parseFallbacks(row.fallbacks_json),
    enabled: row.enabled === 1,
  };
}

function assertCapability(value: unknown): AiCapability {
  if (!AI_CAPABILITIES.includes(value as AiCapability)) {
    throw new AiError(400, 'Unknown capability');
  }
  return value as AiCapability;
}

function modelRef(providerId: unknown, model: unknown): AiModelRef {
  if (typeof providerId !== 'string' || !getAiProviderConfig(providerId)) {
    throw new AiError(400, 'Choose a saved provider');
  }
  if (typeof model !== 'string' || !model.trim() || model.trim().length > 200) {
    throw new AiError(400, 'Choose a model');
  }
  return { providerId, model: model.trim() };
}

export function listAiAssignments(): AiAssignment[] {
  const rows = getDatabase().prepare('SELECT * FROM ai_capability_assignments').all() as Row[];
  return rows.map(toAssignment);
}

export function setAiAssignment(
  capability: unknown,
  input: {
    providerId?: unknown;
    model?: unknown;
    fallbacks?: unknown;
    enabled?: unknown;
    acknowledged?: unknown;
  },
): AiAssignment {
  const name = assertCapability(capability);
  const primary = modelRef(input.providerId, input.model);
  const list = input.fallbacks ?? [];
  if (!Array.isArray(list) || list.length > MAX_FALLBACKS) {
    throw new AiError(400, 'Too many fallback models');
  }
  const fallbacks = list.map((item) => modelRef(item?.providerId, item?.model));
  const enabled = input.enabled !== false;
  for (const ref of [primary, ...fallbacks]) {
    const support = getStoredAiModel(ref.providerId, ref.model)?.capabilities[name] ?? 'unverified';
    if (support !== 'supported' && input.acknowledged !== true) {
      throw new AiError(409, `${ref.model} is ${support} for ${name}. Confirm to use it anyway.`);
    }
  }
  withTxn(() => {
    getDatabase()
      .prepare(
        `INSERT INTO ai_capability_assignments
           (capability, provider_id, model, fallbacks_json, enabled, updated_at)
         VALUES (?, ?, ?, ?, ?, ?)
         ON CONFLICT(capability) DO UPDATE SET provider_id = excluded.provider_id,
           model = excluded.model, fallbacks_json = excluded.fallbacks_json,
           enabled = excluded.enabled, updated_at = excluded.updated_at`,
      )
      .run(
        name,
        primary.providerId,
        primary.model,
        JSON.stringify(fallbacks),
        enabled ? 1 : 0,
        now(),
      );
  });
  return { capability: name, ...primary, fallbacks, enabled };
}

export function clearAiAssignment(capability: unknown): void {
  getDatabase()
    .prepare('DELETE FROM ai_capability_assignments WHERE capability = ?')
    .run(assertCapability(capability));
}

function usable(provider: AiProviderSummary | null): AiUnavailableReason | null {
  if (!provider) return 'provider_missing';
  return AI_REGISTRY_NEEDS_KEY.has(provider.kind) && !provider.hasKey ? 'no_key' : null;
}

export type ResolvedAiModel = { provider: AiProviderSummary; model: string };

/** Never substitutes another capability's model: an unusable assignment is a typed failure. */
export function resolveAiCapability(
  capability: AiCapability,
): ResolvedAiModel & { fallbacks: ResolvedAiModel[] } {
  const row = getDatabase()
    .prepare('SELECT * FROM ai_capability_assignments WHERE capability = ?')
    .get(capability) as Row | undefined;
  if (!row) throw new CapabilityUnavailableError(capability, 'unassigned');
  if (!row.enabled) throw new CapabilityUnavailableError(capability, 'disabled');
  const provider = getAiProviderConfig(row.provider_id, { includeHidden: true });
  const problem = usable(provider);
  if (problem) throw new CapabilityUnavailableError(capability, problem);
  const fallbacks = toAssignment(row).fallbacks.flatMap((ref) => {
    const config = getAiProviderConfig(ref.providerId, { includeHidden: true });
    return usable(config) ? [] : [{ provider: config!, model: ref.model }];
  });
  return { provider: provider!, model: row.model, fallbacks };
}
