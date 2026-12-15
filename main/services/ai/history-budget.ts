import type { AiChatMessage } from '../ai-provider';

/** What one request may carry besides the tool list; older and larger parts are cut first. */
export const AI_HISTORY_MESSAGE_CHARS = 6_000;
export const AI_HISTORY_TOTAL_CHARS = 40_000;
export const AI_TOOL_CONTEXT_CHARS = 120_000;

const CUT = ' …[shortened]';

/**
 * Keeps the newest turns that fit: each message is cut to a size cap, then the oldest messages
 * are dropped until the whole history fits. The stored conversation is never changed.
 */
export function boundHistory<T extends { role: string; content: string }>(
  messages: T[],
  perMessage = AI_HISTORY_MESSAGE_CHARS,
  total = AI_HISTORY_TOTAL_CHARS,
): T[] {
  const cut = messages.map((message) =>
    message.content.length > perMessage
      ? { ...message, content: message.content.slice(0, perMessage) + CUT }
      : message,
  );
  let size = 0;
  let keepFrom = cut.length;
  while (keepFrom > 0 && size + cut[keepFrom - 1].content.length <= total) {
    size += cut[keepFrom - 1].content.length;
    keepFrom -= 1;
  }
  // A history never starts with a reply that has lost the question it answered.
  while (keepFrom < cut.length && cut[keepFrom].role === 'assistant') keepFrom += 1;
  // System notes at the front (page context, confirmations) always stay.
  const notes = cut.slice(0, keepFrom).filter((message) => message.role === 'system');
  return [...notes, ...cut.slice(keepFrom)];
}

/**
 * Tool outputs are resent on every round. When they pile up past the budget, the oldest ones are
 * replaced by a short stub so the request stays small; the answer's figures were already bound to
 * the full results.
 */
export function compactToolResults(
  messages: AiChatMessage[],
  budget = AI_TOOL_CONTEXT_CHARS,
): void {
  let size = 0;
  for (const message of messages) if (message.role === 'tool') size += message.content?.length ?? 0;
  for (const message of messages) {
    if (size <= budget) return;
    if (message.role !== 'tool' || !message.content || message.content.length < 400) continue;
    size -= message.content.length;
    message.content = '[An earlier tool result was left out to keep this request small.]';
    size += message.content.length;
  }
}
