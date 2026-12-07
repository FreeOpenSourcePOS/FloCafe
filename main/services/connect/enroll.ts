/** Enrolling this store with a FloConnect server: one HTTPS call that returns the store's credential. */
import * as https from 'node:https';
import { app } from 'electron';
import {
  PROTO,
  STORE_ID_RE,
  normalizeServerUrl,
  parseCredential,
  type EnrollReply,
  type EnrollRequest,
} from '../../../shared/connect-protocol';
import { getSettingValue, withTxn } from '../../db';
import { isDemoMode } from '../../demo/runtime';
import { publicLookup } from '../../security/outbound-url';
import { getOfflineModeAbortSignal, isOfflineMode } from '../offline-mode';
import {
  deleteCredential,
  deleteKeys,
  readCredential,
  saveCredential,
  secureStorageAvailable,
} from './credential';
import { readConnectSettings, saveConnectEnrollment, writeConnectStop } from './settings';

const TIMEOUT_MS = 15_000;
const MAX_REPLY_BYTES = 8 * 1024;
const RETRY_DEFAULT_MS = 5 * 60_000;
const RETRY_MAX_MS = 60 * 60_000;

export class EnrollError extends Error {
  constructor(
    readonly code:
      | 'offline_mode'
      | 'not_enabled'
      | 'invalid_server_url'
      | 'secure_storage_unavailable'
      | 'unreachable'
      | 'update_required'
      | 'enrol_capped'
      | 'rate_limited'
      | 'enroll_failed',
    message: string,
    readonly retryAfterMs: number = RETRY_DEFAULT_MS,
  ) {
    super(message);
    this.name = 'EnrollError';
  }
}

let inflight: Promise<void> | null = null;
let failure: { code: string; retryAt: number } | null = null;

/** The last failed enrolment and when the connector will try again. */
export function enrollFailure(): { code: string; retryAt: number } | null {
  return failure;
}

export function clearEnrollFailure(): void {
  failure = null;
}

export function enrollRetryDue(): boolean {
  return !failure || failure.retryAt <= Date.now();
}

function retryAfter(header: string | null): number {
  const seconds = Number(header);
  return Number.isFinite(seconds) && seconds > 0
    ? Math.min(RETRY_MAX_MS, Math.max(60_000, seconds * 1000))
    : RETRY_DEFAULT_MS;
}

async function request(origin: string, name: string): Promise<EnrollReply> {
  const normalized = normalizeServerUrl(origin);
  if (!normalized.ok) {
    throw new EnrollError('unreachable', 'The FloConnect server could not be reached');
  }
  const body: EnrollRequest = {
    proto: PROTO,
    product: 'flocafe',
    app_version: app.getVersion(),
    name,
  };
  const payload = JSON.stringify(body);
  const target = new URL('/v1/enroll', normalized.origin);
  const signal = AbortSignal.any([getOfflineModeAbortSignal(), AbortSignal.timeout(TIMEOUT_MS)]);
  let status: number;
  let retryAfterHeader: string | null;
  let text: string;
  try {
    ({ status, retryAfterHeader, text } = await new Promise<{
      status: number;
      retryAfterHeader: string | null;
      text: string;
    }>((resolve, reject) => {
      const req = https.request(
        target,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Content-Length': String(Buffer.byteLength(payload)),
          },
          signal,
          agent: false,
          lookup: publicLookup,
        },
        (res) => {
          const chunks: Buffer[] = [];
          let received = 0;
          let settled = false;
          const rawRetry = res.headers['retry-after'];
          const retryHeader = Array.isArray(rawRetry) ? (rawRetry[0] ?? null) : (rawRetry ?? null);
          const finish = () => {
            if (settled) return;
            settled = true;
            const raw = Buffer.concat(chunks, received).toString('utf8');
            resolve({
              status: res.statusCode ?? 0,
              retryAfterHeader: retryHeader,
              text: raw,
            });
          };
          const failOversized = () => {
            if (settled) return;
            settled = true;
            const code = res.statusCode ?? 0;
            const wait = retryAfter(retryHeader);
            res.destroy();
            if (code === 426) {
              reject(new EnrollError('update_required', 'Please update FloCafe', RETRY_MAX_MS));
            } else if (code === 429) {
              reject(new EnrollError('rate_limited', 'Too many attempts', wait));
            } else {
              reject(
                new EnrollError('enroll_failed', 'The server did not enroll this store', wait),
              );
            }
          };
          res.on('data', (chunk: Buffer) => {
            if (settled) return;
            received += chunk.length;
            if (received > MAX_REPLY_BYTES) {
              failOversized();
              return;
            }
            chunks.push(chunk);
          });
          res.on('end', finish);
          res.on('close', () => {
            if (!settled) {
              settled = true;
              reject(new Error('connect_response_truncated'));
            }
          });
          res.on('error', () => {
            if (!settled) {
              settled = true;
              reject(new Error('connect_response_error'));
            }
          });
        },
      );
      req.on('error', reject);
      req.end(payload);
    }));
  } catch (error) {
    if (error instanceof EnrollError) throw error;
    throw new EnrollError('unreachable', 'The FloConnect server could not be reached');
  }
  let parsed: { error?: { code?: string } } | null = null;
  try {
    parsed = text ? JSON.parse(text) : null;
  } catch {
    parsed = null;
  }
  const wait = retryAfter(retryAfterHeader);
  if (status === 426) {
    throw new EnrollError('update_required', 'Please update FloCafe', RETRY_MAX_MS);
  }
  if (status === 503 && parsed?.error?.code === 'enrol_capped') {
    throw new EnrollError('enrol_capped', 'The server is not enrolling new stores right now', wait);
  }
  if (status === 429) throw new EnrollError('rate_limited', 'Too many attempts', wait);
  const reply = parsed as unknown as EnrollReply | null;
  const credential =
    typeof reply?.credential === 'string' ? parseCredential(reply.credential) : null;
  if (
    status !== 201 ||
    !reply ||
    !STORE_ID_RE.test(String(reply.store_id)) ||
    credential?.storeId !== reply.store_id
  ) {
    throw new EnrollError('enroll_failed', 'The server did not enroll this store', wait);
  }
  return reply;
}

/**
 * Enrols the store at the configured server and keeps the credential. Concurrent calls share one
 * request. A failure is remembered with a retry time so the connector does not hammer the server.
 */
export function enrollNow(): Promise<void> {
  if (inflight) return inflight;
  const run = (async () => {
    try {
      if (isDemoMode() || isOfflineMode()) {
        throw new EnrollError('offline_mode', 'FloConnect is off in Offline and Demo mode');
      }
      const settings = readConnectSettings();
      if (!settings.enabled) throw new EnrollError('not_enabled', 'FloConnect is off');
      if (settings.serverUrlInvalid) {
        throw new EnrollError(
          'invalid_server_url',
          'The saved FloConnect server address is not valid',
        );
      }
      if (!secureStorageAvailable()) {
        throw new EnrollError(
          'secure_storage_unavailable',
          'This computer has no secure storage for the FloConnect credential',
        );
      }
      const origin = settings.serverUrl;
      const current = readCredential();
      if (current?.storeId === settings.storeId && current.origin === origin) return;
      const reply = await request(origin, (getSettingValue('business_name') ?? '').slice(0, 60));
      // The settings may have changed while the request was out: the credential is bound to its origin.
      const now = readConnectSettings();
      if (!now.enabled || now.serverUrl !== origin) return;
      deleteKeys();
      saveCredential({
        storeId: reply.store_id,
        credential: reply.credential,
        origin,
      });
      withTxn(() => saveConnectEnrollment(reply.store_id, origin));
      failure = null;
    } catch (error) {
      if (error instanceof EnrollError && error.code !== 'invalid_server_url') {
        failure = {
          code: error.code,
          retryAt: Date.now() + error.retryAfterMs,
        };
        if (error.code === 'update_required') {
          writeConnectStop({
            until: Date.now() + RETRY_MAX_MS,
            code: 'update_required',
            version: app.getVersion(),
          });
        }
      }
      throw error;
    }
  })();
  inflight = run.finally(() => {
    inflight = null;
  });
  return inflight;
}

/** Removes the stored credential and keys of a store this POS no longer uses. */
export function forgetEnrollment(): void {
  deleteCredential();
  deleteKeys();
  failure = null;
}
