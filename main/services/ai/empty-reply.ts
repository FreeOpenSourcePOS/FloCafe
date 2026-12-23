import { AiCodedError, type AiUsageSnapshot } from '../ai-error';

/** A reply with no text and no tool call; `length` means the output limit ended it first. */
export function emptyReplyError(
  finishReason: string | null,
  usage?: AiUsageSnapshot,
): AiCodedError {
  return finishReason === 'length'
    ? new AiCodedError(502, 'output_limit', 'The AI model used its whole output limit', { usage })
    : new AiCodedError(502, 'empty_reply', 'AI provider returned an empty response', {
        retryable: true,
        usage,
      });
}
