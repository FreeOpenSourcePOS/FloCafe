import { AiError } from '../ai-error';
import { ProviderHttpError } from '../ai-provider-errors';
import type { AiChatResult, AiProvider } from '../ai-provider';
import { isDeadlineCode } from './deadline';
import { classifyAiError, tagAiProvider, type AiErrorCode } from './errors';

/** Timing of the one automatic retry; tests set the delay to zero. */
export const aiRetryPolicy = { retryDelayMs: 600, jitterMs: 250, maxRetryAfterMs: 5_000 };

/** A model the chat loop may call: the assigned one, or a fallback that passed the capability check. */
export type AiChatEndpoint = {
  label: string;
  model: string;
  /** Provider kind recorded in usage rows; absent for the legacy single-provider path. */
  kind?: string;
  provider: () => AiProvider;
};

export type AiFallbackNotice = { from: string; to: string; model: string; code: AiErrorCode };

const TRANSIENT_HTTP = new Set([408, 429, 500, 502, 503, 504, 529]);

/** Worth one more try: rate limits, 5xx, timeouts and dropped connections that billed nothing. */
export function isTransientFailure(err: unknown): boolean {
  if (!(err instanceof AiError) || err.usage) return false;
  if (err instanceof ProviderHttpError) return TRANSIENT_HTTP.has(err.upstreamStatus);
  const { code } = classifyAiError(err);
  return isDeadlineCode(code) || err.code === 'provider_unreachable';
}

/** Flo Credits refusals that a consented own-key fallback can step in for; nothing was charged. */
const CREDITS_UNAVAILABLE_CODES = new Set([
  'credits_unavailable',
  'credits_disabled',
  'credits_update_required',
]);

/**
 * Whether another model may take over: a transient failure, the model is unavailable, or Flo
 * Credits cannot be used right now.
 */
export function allowsFallback(err: unknown): boolean {
  if (isTransientFailure(err)) return true;
  if (!(err instanceof AiError) || err.usage) return false;
  return (
    classifyAiError(err).code === 'model_unavailable' ||
    (err.code !== undefined && CREDITS_UNAVAILABLE_CODES.has(err.code))
  );
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const done = () => {
      signal.removeEventListener('abort', onAbort);
      resolve();
    };
    const timer = setTimeout(done, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new AiError(499, 'The AI request was cancelled'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
}

function retryDelay(err: unknown): number | null {
  const hinted = err instanceof ProviderHttpError ? err.retryAfterMs : undefined;
  if (hinted !== undefined) {
    return hinted <= aiRetryPolicy.maxRetryAfterMs ? hinted : null;
  }
  return aiRetryPolicy.retryDelayMs + Math.random() * aiRetryPolicy.jitterMs;
}

/**
 * Calls the primary model, retries one transient failure after a short pause, then tries each
 * fallback once. A missed deadline is not retried on the same model: the wait was already long.
 * Nothing is retried or rerouted after reply text has started streaming.
 */
export async function chatWithResilience(input: {
  primary: AiChatEndpoint;
  fallbacks: AiChatEndpoint[];
  call: (endpoint: AiChatEndpoint, provider: AiProvider) => Promise<AiChatResult>;
  signal: AbortSignal;
  streamedText: () => boolean;
}): Promise<{ result: AiChatResult; served: AiChatEndpoint; fallback?: AiFallbackNotice }> {
  const { primary, fallbacks, call, signal } = input;
  const attempt = async (endpoint: AiChatEndpoint) => {
    try {
      return await call(endpoint, endpoint.provider());
    } catch (err) {
      tagAiProvider(err, endpoint.label);
      throw err;
    }
  };
  let failure: unknown;
  try {
    return { result: await attempt(primary), served: primary };
  } catch (err) {
    failure = err;
  }
  if (signal.aborted || input.streamedText()) throw failure;
  if (isTransientFailure(failure) && !isDeadlineCode(classifyAiError(failure).code)) {
    const delay = retryDelay(failure);
    if (delay !== null) {
      await pause(delay, signal);
      try {
        return { result: await attempt(primary), served: primary };
      } catch (err) {
        failure = err;
      }
      if (signal.aborted || input.streamedText()) throw failure;
    }
  }
  if (!allowsFallback(failure)) throw failure;
  const code = classifyAiError(failure).code;
  let tried = 0;
  for (const endpoint of fallbacks) {
    tried += 1;
    try {
      const result = await attempt(endpoint);
      return {
        result,
        served: endpoint,
        fallback: { from: primary.label, to: endpoint.label, model: endpoint.model, code },
      };
    } catch (err) {
      // A fallback that settled a charge before failing owns the turn's spend; surface its error.
      if (err instanceof AiError && err.usage) throw err;
      if (signal.aborted || input.streamedText() || !allowsFallback(err)) throw failure;
    }
  }
  if (tried > 0 && failure instanceof AiError) {
    failure.details = { ...failure.details, fallbacksTried: tried };
  }
  throw failure;
}

/**
 * Runs a request that costs money once more after a short pause when it failed before the provider
 * could have started work (rate limit, 5xx, refused connection). Timeouts are never repeated.
 */
export async function retryBeforeWork<T>(run: () => Promise<T>, signal: AbortSignal): Promise<T> {
  try {
    return await run();
  } catch (err) {
    const delay = retryDelay(err);
    if (signal.aborted || !isTransientFailure(err) || delay === null) throw err;
    if (isDeadlineCode(classifyAiError(err).code)) throw err;
    await pause(delay, signal);
    return run();
  }
}
