import { createHash, randomUUID } from 'node:crypto';
import {
  CREDITS_IDEMPOTENCY_HEADER,
  CREDITS_LIMITS,
  CREDITS_PROTOCOL_HEADER,
  CREDITS_PROTOCOL_VERSION,
  CreditsProtocolError,
  parseCreditsError,
  type Validation,
} from '../../../../shared/credits-protocol';
import { AiCodedError, AiError } from '../../ai-error';
import { ProviderHttpError, sanitizeProviderTransportError } from '../../ai-provider-errors';
import { buildSignedHeaders } from '../../cloud-signer';
import { getOfflineModeAbortSignal } from '../../offline-mode';
import { assertNetworkAllowed } from '../chat-support';
import { creditsBlocker, readCreditsIdentity } from './availability';
import { noteServerBalance, setCreditsFlag } from './state';

export type CreditsCall = {
  signal?: AbortSignal;
  idempotencyKey?: string;
  timeoutMs?: number;
};

const OFFLINE_TEXT = 'AI network calls are unavailable in Offline mode';

/** Turns a gateway failure into the error the chat loop, fallbacks and the panel already understand. */
export function mapCreditsError(err: CreditsProtocolError): AiError {
  const d = err.details;
  switch (err.code) {
    case 'insufficient_credits':
      if (typeof d.balance === 'number') noteServerBalance(d.balance);
      return new AiCodedError(
        402,
        'insufficient_credits',
        'Not enough Flo Credits for this request. Add credits or choose another provider.',
        {
          retryable: false,
          details: {
            ...(typeof d.balance === 'number' ? { balance: d.balance } : {}),
            ...(typeof d.required === 'number' ? { required: d.required } : {}),
          },
        },
      );
    case 'rate_limited': {
      const seconds = typeof d.retry_after_seconds === 'number' ? d.retry_after_seconds : undefined;
      // A provider-style 429 so the one automatic retry honours the wait.
      return new ProviderHttpError(429, '', seconds === undefined ? undefined : seconds * 1000);
    }
    case 'upstream_error':
      return new ProviderHttpError(502, '');
    case 'credits_disabled':
      setCreditsFlag('disabled');
      return new AiCodedError(
        403,
        'credits_disabled',
        'Flo Credits is turned off for this store.',
        {
          retryable: false,
        },
      );
    case 'account_suspended':
      return new AiCodedError(
        403,
        'account_suspended',
        'The Flo Credits account for this store is suspended. Contact Flo support.',
        { retryable: false },
      );
    case 'update_required':
      setCreditsFlag('update_required');
      return new AiCodedError(
        409,
        'credits_update_required',
        'Update FloCafe to keep using Flo Credits.',
        { retryable: false },
      );
    case 'model_unavailable':
      return new AiCodedError(
        404,
        'model_unavailable',
        'This model is not available from Flo Credits.',
        {
          retryable: false,
        },
      );
    default:
      return new AiCodedError(400, 'invalid_request', 'Flo Credits did not accept this request.', {
        retryable: false,
      });
  }
}

/** Identical failed requests share one key, so a retry can never charge twice. */
const pendingKeys = new Map<string, { key: string; at: number }>();
const KEY_TTL_MS = 5 * 60_000;

export function idempotencyKeyFor(path: string, body: string): string {
  const id = createHash('sha256').update(`${path}\n${body}`).digest('hex');
  const now = Date.now();
  for (const [k, v] of pendingKeys) if (now - v.at > KEY_TTL_MS) pendingKeys.delete(k);
  const found = pendingKeys.get(id);
  if (found) return found.key;
  const key = randomUUID();
  pendingKeys.set(id, { key, at: now });
  return key;
}

/** A finished or cancelled request starts fresh next time; only a failed one keeps its key. */
export function settleIdempotencyKey(path: string, body: string): void {
  pendingKeys.delete(createHash('sha256').update(`${path}\n${body}`).digest('hex'));
}

function requestSignal(call: CreditsCall) {
  const offline = getOfflineModeAbortSignal();
  const timeout = AbortSignal.timeout(call.timeoutMs ?? CREDITS_LIMITS.requestTimeoutMs);
  const signal = AbortSignal.any([offline, timeout, ...(call.signal ? [call.signal] : [])]);
  const abortError = (): AiError | null => {
    if (offline.aborted) return new AiError(400, OFFLINE_TEXT);
    if (timeout.aborted) {
      return new AiCodedError(504, 'timeout', 'Flo Credits did not respond in time', {
        retryable: true,
      });
    }
    return call.signal?.aborted ? new AiError(499, 'The AI request was cancelled') : null;
  };
  return { signal, abortError };
}

/** Refuses a credits call for a known reason before anything is sent. */
export function assertCreditsUsable(): void {
  const blocker = creditsBlocker();
  if (blocker === null) return;
  if (blocker === 'offline' || blocker === 'demo') {
    throw new AiError(400, OFFLINE_TEXT);
  }
  if (blocker === 'disabled') {
    throw new AiCodedError(403, 'credits_disabled', 'Flo Credits is turned off for this store.', {
      retryable: false,
    });
  }
  if (blocker === 'update_required') {
    throw new AiCodedError(
      409,
      'credits_update_required',
      'Update FloCafe to keep using Flo Credits.',
      {
        retryable: false,
      },
    );
  }
  throw new AiCodedError(
    409,
    'credits_unavailable',
    'Flo Credits needs cloud services to be turned on.',
    {
      retryable: false,
    },
  );
}

/** Sends one signed request. `body` is the exact JSON text that is signed and sent. */
export async function creditsSend(
  method: 'GET' | 'POST',
  signedPathWithQuery: string,
  body: string,
  call: CreditsCall = {},
): Promise<Response> {
  assertNetworkAllowed('flo-credits');
  const identity = readCreditsIdentity();
  if (!identity) {
    throw new AiCodedError(
      409,
      'credits_unavailable',
      'Flo Credits needs cloud services to be turned on.',
      { retryable: false },
    );
  }
  const url = new URL(signedPathWithQuery, `${identity.baseUrl}/`);
  const { signal, abortError } = requestSignal(call);
  const signed = buildSignedHeaders(
    identity.apiKey,
    identity.posHash,
    method,
    `${url.pathname}${url.search}`,
    method === 'GET' ? '' : body,
  );
  try {
    const response = await fetch(url, {
      method,
      redirect: 'error',
      signal,
      headers: {
        ...signed,
        [CREDITS_PROTOCOL_HEADER]: String(CREDITS_PROTOCOL_VERSION),
        ...(method === 'POST'
          ? {
              'Content-Type': 'application/json',
              [CREDITS_IDEMPOTENCY_HEADER]: call.idempotencyKey ?? randomUUID(),
            }
          : {}),
      },
      body: method === 'POST' ? body : undefined,
    });
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      let parsed: unknown = null;
      try {
        parsed = JSON.parse(text);
      } catch {
        // An unreadable body is an upstream failure.
      }
      const failure = mapCreditsError(parseCreditsError(response.status, parsed));
      // The signature, timestamp and replay failures are a bad request from the gateway's side.
      throw failure;
    }
    return response;
  } catch (error) {
    if (error instanceof AiError) throw error;
    throw (
      abortError() ??
      new AiCodedError(502, 'provider_unreachable', sanitizeProviderTransportError(error), {
        retryable: true,
      })
    );
  }
}

/** A JSON call whose reply is checked against the shared validator before anything uses it. */
export async function creditsJson<T>(
  method: 'GET' | 'POST',
  path: string,
  payload: unknown,
  validate: (value: unknown) => Validation<T>,
  call: CreditsCall = {},
): Promise<T> {
  const body = method === 'POST' ? JSON.stringify(payload) : '';
  const key =
    method === 'POST' ? (call.idempotencyKey ?? idempotencyKeyFor(path, body)) : undefined;
  let json: unknown;
  try {
    const response = await creditsSend(method, path, body, { ...call, idempotencyKey: key });
    json = await response.json();
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw new ProviderHttpError(502, '');
    }
    // A cancelled call is a new intent next time; a failed one keeps its key for the retry.
    if (method === 'POST' && error instanceof AiError && error.statusCode === 499) {
      settleIdempotencyKey(path, body);
    }
    throw error;
  }
  const checked = validate(json);
  if (!checked.ok) throw new ProviderHttpError(502, '');
  if (method === 'POST') settleIdempotencyKey(path, body);
  return checked.value;
}
