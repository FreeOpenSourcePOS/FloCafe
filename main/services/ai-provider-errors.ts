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
  ) {
    super(502, `AI provider returned ${upstreamStatus}`);
  }
}
