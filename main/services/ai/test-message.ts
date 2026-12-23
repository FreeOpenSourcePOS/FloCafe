import { isDemoMode } from '../../demo/runtime';
import { AiError } from '../ai-error';
import { tagAiProvider } from './errors';
import { isOfflineMode } from '../offline-mode';
import { recordAiUsage } from '../ai-chat-loop';
import { assertAiProviderConsent, createAiChatProvider, transportFor } from './chat-target';
import { aiDeadlines } from './deadline';
import { getAiProviderConfig } from './registry';

/** Fixed text so a test never carries store data. */
const TEST_PROMPT = 'Reply with the single word OK.';

export type AiTestResult = { ok: true; reply: string; model: string; elapsedMs: number };

/** Sends one short fixed message to a saved provider and model, only on an owner action. */
export async function sendAiTestMessage(
  actorId: string,
  providerId: string,
  model: unknown,
): Promise<AiTestResult> {
  const config = getAiProviderConfig(providerId);
  if (!config) throw new AiError(404, 'Provider not found');
  if (typeof model !== 'string' || !model.trim() || model.trim().length > 200) {
    throw new AiError(400, 'Choose a model');
  }
  const demo = isDemoMode() || config.kind === 'mock';
  if (!demo) {
    assertAiProviderConsent(config);
    if (isOfflineMode() || process.env.FLO_E2E_SKIP_OPTIONAL_NETWORK === '1') {
      throw new AiError(400, 'AI network calls are unavailable offline');
    }
  }
  const transport = transportFor(config.kind);
  const provider = createAiChatProvider({ config, transport, model: model.trim() });
  const started = Date.now();
  const result = await provider
    .chat({
      messages: [{ role: 'user', content: TEST_PROMPT }],
      model: model.trim(),
      toolChoice: 'none',
      timeoutMs: aiDeadlines.testMs,
    })
    .catch((error: unknown) => {
      tagAiProvider(error, config.name);
      throw error;
    });
  // A test is billed like any other request, so it shows in usage and counts toward the budget.
  recordAiUsage(actorId, config.kind, result.model, result.usage);
  return {
    ok: true,
    reply: result.text.trim().slice(0, 200),
    model: model.trim(),
    elapsedMs: Date.now() - started,
  };
}
