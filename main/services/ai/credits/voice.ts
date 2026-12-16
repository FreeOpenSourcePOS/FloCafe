import { AiError } from '../../ai-error';
import { hasPermission } from '../../authorization';
import {
  assertNetworkAllowed,
  currentMonthStartUtcSql,
  setting,
  withBudgetLock,
} from '../chat-support';
import { assertAiProviderConsent, resolveAiChatTarget, type AiChatTarget } from '../chat-target';
import { recordUsage, releaseCredits, reserveCreditsBudget } from '../usage';
import { FLO_CREDITS_PROVIDER_ID } from './availability';
import { creditsTranscribe, loadCreditsCatalog } from './service';

/**
 * Voice has no assignment of its own, so it follows the saved chat provider: when that is Flo
 * Credits, recordings go to the gateway under its consent, model and credits accounting.
 */
export function savedCreditsVoiceTarget(): AiChatTarget | null {
  try {
    const target = resolveAiChatTarget();
    return target.config.id === FLO_CREDITS_PROVIDER_ID ? target : null;
  } catch {
    return null;
  }
}

async function transcriptionModel() {
  const chosen = setting('ai_transcription_model', '').trim();
  const catalog = await loadCreditsCatalog();
  if (chosen)
    return catalog.models.find((model) => model.id === chosen) ?? { id: chosen, price: null };
  const found = catalog.models.find((model) => model.capabilities.includes('transcribe'));
  if (!found) throw new AiError(409, 'Flo Credits offers no transcription model right now');
  return found;
}

export async function transcribeWithCredits(input: {
  actorId: string;
  target: AiChatTarget;
  audio: Buffer;
  durationSeconds: number;
  language?: string;
}): Promise<string> {
  assertNetworkAllowed('flo-credits');
  assertAiProviderConsent(input.target.config);
  const model = await transcriptionModel();
  const perSecond = model.price?.per_audio_second_micros;
  const estimate = typeof perSecond === 'number' ? Math.ceil(perSecond * input.durationSeconds) : 0;
  const held = await withBudgetLock('__store_budget__', () =>
    reserveCreditsBudget(currentMonthStartUtcSql(), estimate),
  );
  const startedAt = Date.now();
  try {
    // The wait on the catalog and budget lock may outlast a role change; audio leaves only now.
    if (!hasPermission(input.actorId, 'ai.use')) throw new AiError(403, 'Insufficient permissions');
    const reply = await creditsTranscribe({
      audio: input.audio,
      model: model.id,
      durationSeconds: input.durationSeconds,
      ...(input.language ? { language: input.language } : {}),
    });
    await withBudgetLock('__store_budget__', () => {
      recordUsage({
        userId: input.actorId,
        provider: 'flo-credits',
        model: model.id,
        capability: 'transcription',
        inputTokens: null,
        outputTokens: null,
        reportedCostMicros: null,
        durationMs: Date.now() - startedAt,
        source: 'credits',
        creditsChargedMicro: reply.creditsChargedMicro,
      });
    });
    return reply.text;
  } finally {
    releaseCredits(held);
  }
}
