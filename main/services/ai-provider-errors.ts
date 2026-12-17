import { sanitizeLogTail } from '../lib/log-sanitizer';
import { AiError } from './ai-error';

export function sanitizeProviderTransportError(err: unknown): string {
  if (!(err instanceof Error) || !err.message) return 'AI provider request failed';
  const cleaned = sanitizeLogTail(err.message)
    .replace(/\bhttps?:\/\/\S+/gi, '<url>')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200);
  return cleaned || 'AI provider request failed';
}

export class ProviderHttpError extends AiError {
  constructor(
    public readonly upstreamStatus: number,
    public readonly upstreamBody: string,
    /** The provider's Retry-After hint in milliseconds, when it sent one. */
    public readonly retryAfterMs?: number,
  ) {
    super(502, `AI provider returned ${upstreamStatus}`);
  }
}

/** Reads a Retry-After header (seconds or an HTTP date) as milliseconds, capped at one hour. */
export function parseRetryAfterMs(value: string | string[] | undefined): number | undefined {
  const raw = Array.isArray(value) ? value[0] : value;
  if (!raw) return undefined;
  const seconds = Number(raw);
  const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(raw) - Date.now();
  return Number.isFinite(ms) && ms >= 0 ? Math.min(Math.round(ms), 3_600_000) : undefined;
}
