import { AiCodedError, type AiError } from '../ai-error';

/** How long AI calls may take. Tests shorten these; nothing else changes them. */
export const aiDeadlines = {
  /** Streaming: until the first body byte. A cold or busy model can take over a minute. */
  firstByteMs: 120_000,
  /** Streaming: the longest silence between two chunks. */
  idleMs: 90_000,
  /** Streaming: a hard cap, however steadily the reply arrives. */
  streamMaxMs: 15 * 60_000,
  /** A whole reply that is not streamed. */
  requestMs: 180_000,
  /** The short connection test, long enough for a cold model start. */
  testMs: 90_000,
  /** The summary that condenses a long conversation. */
  summaryMs: 120_000,
};

const DEADLINE_CODES = new Set(['timeout', 'no_first_response', 'stalled']);

export function isDeadlineCode(code: string | undefined): boolean {
  return code !== undefined && DEADLINE_CODES.has(code);
}

export type AiDeadline = {
  signal: AbortSignal;
  /** Call for every chunk received; restarts the silence limit. */
  touch: () => void;
  /** The typed failure once a limit has passed, otherwise null. */
  error: () => AiError | null;
  dispose: () => void;
};

/** `maxMs` limits the whole call. A stream also gets the first-byte and silence limits. */
export function startAiDeadline(options: { stream: boolean; maxMs?: number }): AiDeadline {
  const controller = new AbortController();
  let failure: AiError | null = null;
  let quiet: NodeJS.Timeout | undefined;
  const expire = (code: string, message: string) => {
    if (failure) return;
    failure = new AiCodedError(504, code, message, { retryable: true });
    controller.abort();
  };
  const given = options.maxMs;
  const maxMs =
    typeof given === 'number' && Number.isFinite(given) && given > 0
      ? given
      : options.stream
        ? aiDeadlines.streamMaxMs
        : aiDeadlines.requestMs;
  const total = setTimeout(() => expire('timeout', 'The AI provider timed out'), maxMs);
  if (options.stream) {
    quiet = setTimeout(
      () => expire('no_first_response', 'The AI provider timed out before replying'),
      aiDeadlines.firstByteMs,
    );
  }
  return {
    signal: controller.signal,
    touch: () => {
      if (!options.stream || failure) return;
      clearTimeout(quiet);
      quiet = setTimeout(
        () => expire('stalled', 'The AI provider timed out in the middle of a reply'),
        aiDeadlines.idleMs,
      );
    },
    error: () => failure,
    dispose: () => {
      clearTimeout(total);
      clearTimeout(quiet);
    },
  };
}
