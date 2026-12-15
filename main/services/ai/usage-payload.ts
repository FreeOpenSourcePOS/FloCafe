/** Reads provider usage payloads; pure, so providers and tests can share it. */

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

/** A non-negative whole number, or null when the provider did not send one. */
function count(value: unknown): number | null {
  const n = typeof value === 'string' && value.trim() !== '' ? Number(value) : value;
  return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
}

export type NormalizedUsage = {
  inputTokens: number | null;
  outputTokens: number | null;
  cachedTokens: number | null;
  /** Provider-reported cost in millionths of a dollar, or null when none was sent. */
  reportedCostMicros: number | null;
};

/**
 * Reads a provider's usage block. Fields the provider did not send stay null, never zero.
 * Covers the OpenAI shape (OpenRouter adds `cost`) and Gemini's native `usageMetadata`.
 */
export function normalizeProviderUsage(raw: unknown): NormalizedUsage {
  const body = record(raw);
  const gemini = record(body.usageMetadata);
  const usage = Object.keys(gemini).length > 0 ? gemini : record(body.usage ?? raw);
  const details = record(usage.prompt_tokens_details ?? usage.input_tokens_details);
  const cost = usage.cost === null ? null : Number(usage.cost);
  return {
    inputTokens: count(usage.prompt_tokens ?? usage.input_tokens ?? usage.promptTokenCount),
    outputTokens: count(
      usage.completion_tokens ?? usage.output_tokens ?? usage.candidatesTokenCount,
    ),
    cachedTokens: count(details.cached_tokens ?? usage.cachedContentTokenCount),
    reportedCostMicros:
      cost !== null && usage.cost !== undefined && Number.isFinite(cost) && cost >= 0
        ? Math.round(cost * 1e6)
        : null,
  };
}
