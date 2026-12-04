/**
 * The POS side of manual pairing. The relay is the FloConnect server, so it can send `pair.claim` and
 * `pair.reveal` as often as it likes. The POS therefore enforces its own limits (protocol 5.2) and
 * never relies on the server for them: only the open session, one outstanding attempt, 3 attempts per
 * code, 20 claims per day, first reveal only.
 */
import type { ECDH } from 'node:crypto';
import {
  LIMITS,
  SIZES,
  b64u,
  commitment,
  fromB64u,
  pairCtx,
  sas,
  toHex,
  transcriptHash,
  type Bytes,
  type ErrorCode,
} from '../../../shared/connect-protocol';
import { newPairKeyPair, randomNonce, wrapForManual } from './crypto';

export class PairingError extends Error {
  constructor(
    readonly code: ErrorCode,
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'PairingError';
  }
}

export type ClaimLog = { read(): number[]; write(log: number[]): void };

type Attempt = {
  attemptId: string;
  deviceId: string;
  deviceName: string;
  platform: string;
  ecdh: ECDH;
  pkb: Bytes;
  nb: Bytes;
  ctx: Bytes;
  deadline: number;
  revealing?: boolean;
  revealed?: { pka: Bytes; t: Bytes; sas: string };
};

export type AttemptView = {
  attempt_id: string;
  device_name: string;
  platform: string;
  /** The number to compare; null until the phone has revealed its key. */
  sas: string | null;
  deadline: number;
};

const DAY_MS = 86_400_000;
const HEX16 = /^[0-9a-f]{16}$/;

export class PosPairing {
  private session: { code: string; expiresAt: number; claims: number } | null = null;
  private attempt: Attempt | null = null;
  private log: number[] | null = null;

  constructor(
    private readonly storeId: string,
    private readonly host: string,
    private readonly claimLog: ClaimLog,
    private readonly clock: () => number = () => Date.now(),
    private readonly proto = 1,
  ) {}

  /** Call with the `pair.open` reply: the only thing that makes `pair.claim` acceptable. */
  sessionOpened(code: string, expiresAt: number): void {
    this.attempt = null;
    this.session = { code, expiresAt, claims: 0 };
  }

  sessionExpiresAt(): number | null {
    return this.liveSession() ? this.session!.expiresAt : null;
  }

  /** Socket lost: an undecided attempt is over; the code's counters and the daily log stay. */
  socketLost(): void {
    this.attempt = null;
  }

  /** Stops accepting claims and drops any attempt (the owner approved or rejected, or the code is burned). */
  burn(): void {
    this.session = null;
    this.attempt = null;
  }

  current(): AttemptView | null {
    const attempt = this.liveAttempt();
    if (!attempt) return null;
    return {
      attempt_id: attempt.attemptId,
      device_name: attempt.deviceName,
      platform: attempt.platform,
      sas: attempt.revealed?.sas ?? null,
      deadline: attempt.deadline,
    };
  }

  private liveSession() {
    if (this.session && this.session.expiresAt <= this.clock()) this.session = null;
    return this.session;
  }

  private liveAttempt(): Attempt | null {
    if (this.attempt && this.attempt.deadline <= this.clock()) this.attempt = null;
    return this.attempt;
  }

  private claims(): number[] {
    this.log ??= this.claimLog.read();
    this.log = this.log.filter((t) => t > this.clock() - DAY_MS);
    return this.log;
  }

  async onClaim(input: {
    attemptId: string;
    deviceId: string;
    deviceName: string;
    platform: string;
  }): Promise<string> {
    const session = this.liveSession();
    if (!session) throw new PairingError('pair_unavailable', 409, 'No pairing code is open');
    if (
      !/^[0-9a-f]{40}$/.test(input.attemptId) ||
      !input.attemptId.startsWith(this.storeId) ||
      !HEX16.test(input.deviceId)
    ) {
      throw new PairingError('bad_request', 400, 'Invalid pairing request');
    }
    if (this.liveAttempt()) {
      throw new PairingError('pair_unavailable', 409, 'A pairing request is already waiting');
    }
    if (session.claims >= LIMITS.maxAttemptsPerCode) {
      this.session = null;
      throw new PairingError('pair_unavailable', 409, 'This code has been used up');
    }
    const log = this.claims();
    if (log.length >= LIMITS.posClaimsPerDay) {
      throw new PairingError('rate_limited', 429, 'Too many pairing requests today');
    }
    session.claims += 1;
    log.push(this.clock());
    this.claimLog.write(log);

    const { ecdh, publicKey: pkb } = newPairKeyPair();
    const nb = randomNonce();
    const ctx = pairCtx({
      proto: this.proto,
      host: this.host,
      storeId: this.storeId,
      deviceId: input.deviceId,
      code: session.code,
      deviceName: input.deviceName,
      platform: input.platform,
    });
    this.attempt = {
      attemptId: input.attemptId,
      deviceId: input.deviceId,
      deviceName: input.deviceName,
      platform: input.platform,
      ecdh,
      pkb,
      nb,
      ctx,
      deadline: this.clock() + LIMITS.attemptDeadlineMs,
    };
    return toHex(await commitment(ctx, pkb, nb));
  }

  /** Accepts only the first `(pka, Na)` of the attempt. */
  async onReveal(
    attemptId: string,
    pkaB64: unknown,
    naB64: unknown,
  ): Promise<{ pkb: string; nb: string }> {
    const attempt = this.liveAttempt();
    if (!attempt || attempt.attemptId !== attemptId || attempt.revealing || attempt.revealed) {
      throw new PairingError('pair_unavailable', 409, 'No pairing request is waiting');
    }
    let pka: Bytes;
    let na: Bytes;
    try {
      if (typeof pkaB64 !== 'string' || typeof naB64 !== 'string') throw new Error('type');
      pka = fromB64u(pkaB64);
      na = fromB64u(naB64);
      if (pka.length !== SIZES.pubkey || pka[0] !== 4 || na.length !== SIZES.nonceSas) {
        throw new Error('size');
      }
      attempt.ecdh.computeSecret(pka);
    } catch {
      this.attempt = null;
      throw new PairingError('bad_request', 400, 'Invalid pairing key');
    }
    attempt.revealing = true;
    const t = await transcriptHash(attempt.ctx, pka, attempt.pkb, na, attempt.nb);
    const digits = await sas(t);
    if (this.attempt !== attempt) {
      throw new PairingError('pair_unavailable', 409, 'No pairing request is waiting');
    }
    attempt.revealed = { pka, t, sas: digits };
    return { pkb: b64u(attempt.pkb), nb: b64u(attempt.nb) };
  }

  /** The owner tapped Approve: makes K_dev and wraps it. Burns the code. */
  async approve(attemptId: string): Promise<{
    deviceId: string;
    kDev: Bytes;
    keyId: string;
    wrappedKey: string;
  }> {
    const attempt = this.liveAttempt();
    if (!attempt || attempt.attemptId !== attemptId || !attempt.revealed) {
      throw new PairingError('pair_unavailable', 409, 'No pairing request is ready to approve');
    }
    const { revealed } = attempt;
    this.burn();
    const wrapped = await wrapForManual({
      storeId: this.storeId,
      deviceId: attempt.deviceId,
      ecdh: attempt.ecdh,
      pka: revealed.pka,
      t: revealed.t,
    });
    return { deviceId: attempt.deviceId, ...wrapped };
  }

  reject(attemptId: string): void {
    const attempt = this.liveAttempt();
    if (!attempt || attempt.attemptId !== attemptId) {
      throw new PairingError('pair_unavailable', 409, 'No pairing request is waiting');
    }
    this.burn();
  }
}
