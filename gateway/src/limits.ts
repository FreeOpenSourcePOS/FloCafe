import type { IncomingMessage } from 'node:http';

const MAX_TRACKED = 50_000;

/** A fixed-window counter per key, held in memory and bounded in size. */
export class RateLimiter {
  private readonly windows = new Map<string, { start: number; count: number }>();

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
    private readonly clock: () => number = Date.now,
  ) {}

  /** Counts one hit and says whether it is within the limit. */
  hit(key: string): boolean {
    const time = this.clock();
    const entry = this.windows.get(key);
    if (!entry || time - entry.start >= this.windowMs) {
      if (this.windows.size >= MAX_TRACKED) this.sweep(time);
      if (this.windows.size >= MAX_TRACKED) return false;
      this.windows.set(key, { start: time, count: 1 });
      return true;
    }
    entry.count += 1;
    return entry.count <= this.limit;
  }

  /** Hits recorded in the current window for `key`, without counting. */
  count(key: string): number {
    const entry = this.windows.get(key);
    return entry && this.clock() - entry.start < this.windowMs ? entry.count : 0;
  }

  /** Whether the key is already over the limit, without counting. */
  blocked(key: string): boolean {
    return this.count(key) >= this.limit;
  }

  private sweep(time: number): void {
    for (const [key, entry] of this.windows) {
      if (time - entry.start >= this.windowMs) this.windows.delete(key);
    }
  }
}

/**
 * The client address. Behind a trusted proxy it is the last X-Forwarded-For
 * entry, which the proxy appended; the entries before it came from the client.
 */
export function clientAddress(request: IncomingMessage, trustProxy: boolean): string {
  if (trustProxy) {
    const forwarded = request.headers['x-forwarded-for'];
    const value = Array.isArray(forwarded) ? forwarded[forwarded.length - 1] : forwarded;
    const last = value?.split(',').pop()?.trim();
    if (last) return last;
  }
  return request.socket.remoteAddress ?? 'unknown';
}
