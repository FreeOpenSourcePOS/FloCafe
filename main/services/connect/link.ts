/** The FloConnect socket address, reconnect backoff and drop logging. */
import { PROTO, RECONNECT } from '../../../shared/connect-protocol';

/** A connection that stays up this long clears the backoff; a shorter one keeps climbing. */
const STABLE_MS = 60_000;

export function connectSocketUrl(origin: string): string {
  const url = new URL('/v1/pos/connect', origin);
  url.protocol = 'wss:';
  url.searchParams.set('proto', String(PROTO));
  return url.toString();
}

export class Link {
  private attempts = 0;
  private upSince: number | null = null;
  private cause: string | null = null;

  connected(): void {
    this.upSince = performance.now();
  }

  /** Records why the POS is ending the socket. The first cause wins. */
  ending(cause: string): void {
    this.cause ??= cause;
  }

  /** Logs only codes and fixed reason names: never credentials, server text or store data. */
  ended(code?: number): void {
    const upMs = this.upSince === null ? null : performance.now() - this.upSince;
    const up = upMs === null ? '' : ` up_s=${Math.round(upMs / 1000)}`;
    // `none`: the POS closed the socket itself, or the handshake was refused.
    console.log(
      `[Connect] socket closed code=${code || 'none'} reason=${this.cause ?? 'remote_close'}${up}`,
    );
    if (upMs !== null && upMs >= STABLE_MS) this.attempts = 0;
    this.upSince = null;
    this.cause = null;
  }

  reset(): void {
    this.attempts = 0;
  }

  nextDelay(rejected: boolean): number {
    const { minMs, maxMs } = RECONNECT;
    const base = rejected ? maxMs : Math.min(maxMs, minMs * 2 ** Math.min(this.attempts, 10));
    this.attempts += 1;
    return Math.round(base * (0.75 + Math.random() * 0.5));
  }
}
