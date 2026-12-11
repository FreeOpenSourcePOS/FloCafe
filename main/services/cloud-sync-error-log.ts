/**
 * Keeps a retrying cloud request from filling app.log: the first occurrence of each message is
 * logged, then one line per interval with its repeat count, and everything else stays quiet.
 */
export const REPEATED_ERROR_LOG_INTERVAL = 30;

export class RepeatedErrorLogGate {
  private readonly counts = new Map<string, number>();

  /** 0 means stay quiet; otherwise the occurrence count to log with. */
  next(message: string): number {
    const count = (this.counts.get(message) ?? 0) + 1;
    this.counts.set(message, count);
    if (count === 1 || count % REPEATED_ERROR_LOG_INTERVAL === 0) return count;
    return 0;
  }

  /** Called after a successful request so the next failure is logged again. */
  reset(prefix?: string): void {
    for (const message of [...this.counts.keys()]) {
      if (prefix === undefined || message.startsWith(prefix)) this.counts.delete(message);
    }
  }
}

/** The server's own reason for a rejected request, e.g. `: timestamp outside tolerance`. */
export function serverErrorReason(body: unknown): string {
  if (!body || typeof body !== 'object') return '';
  const { error } = body as { error?: unknown };
  if (typeof error !== 'string') return '';
  const reason = error
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .trim()
    .slice(0, 160);
  return reason ? `: ${reason}` : '';
}
