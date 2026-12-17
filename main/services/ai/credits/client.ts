import { randomUUID } from 'node:crypto';
import { AI_RESPONSE_MAX_BYTES } from '../../../../shared/ai';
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
import { getSettingValue } from '../../../db';
import { buildSignedHeaders } from '../../cloud-signer';
import { getOfflineModeAbortSignal } from '../../offline-mode';
import { assertNetworkAllowed } from '../chat-support';
import { CREDITS_CONSENT_ADDRESS_KEY, creditsBlocker, readCreditsIdentity } from './availability';
import { noteServerBalance, setCreditsFlag } from './state';

export type CreditsCall = {
  signal?: AbortSignal;
  /** One key per logical operation; a retry of that operation reuses it, a new operation never does. */
  idempotencyKey?: string;
  timeoutMs?: number;
  /** Largest JSON reply accepted; images raise it, everything else keeps the default. */
  maxBytes?: number;
  /** Purchases and code redemption carry no store data, so they need no AI consent. */
  consentFree?: boolean;
};

const ERROR_BODY_MAX_BYTES = 64 * 1024;

/** Reads a body up to `maxBytes`; a larger one is refused instead of being buffered. */
async function readBoundedText(response: Response, maxBytes: number): Promise<string> {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new AiError(502, 'AI response exceeded the size limit');
      }
      text += decoder.decode(value, { stream: true });
    }
    return text + decoder.decode();
  } finally {
    reader.releaseLock();
  }
}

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
  return (await creditsRequest(method, signedPathWithQuery, body, call)).response;
}

async function creditsRequest(
  method: 'GET' | 'POST',
  signedPathWithQuery: string,
  body: string,
  call: CreditsCall,
): Promise<{ response: Response; abortError: () => AiError | null }> {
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
  // Consent covers one gateway address; every POST that carries data checks it where it is sent.
  if (
    method === 'POST' &&
    !call.consentFree &&
    getSettingValue(CREDITS_CONSENT_ADDRESS_KEY) !== identity.baseUrl
  ) {
    throw new AiError(400, 'Owner consent is required before sending data to Flo Credits');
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
      let text = '';
      try {
        text = await readBoundedText(response, ERROR_BODY_MAX_BYTES);
      } catch {
        // A stalled or cancelled error body is the abort; an unreadable one is an upstream failure.
        const aborted = abortError();
        if (aborted) throw aborted;
      }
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
    return { response, abortError };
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
  // Each call is one logical operation, so it owns its key unless its caller scopes one to a retry.
  const key = method === 'POST' ? (call.idempotencyKey ?? randomUUID()) : undefined;
  const { response, abortError } = await creditsRequest(method, path, body, {
    ...call,
    idempotencyKey: key,
  });
  let json: unknown;
  try {
    json = JSON.parse(await readBoundedText(response, call.maxBytes ?? AI_RESPONSE_MAX_BYTES));
  } catch (error) {
    if (error instanceof SyntaxError) throw new ProviderHttpError(502, '');
    if (error instanceof AiError) throw error;
    // A deadline, Offline mode or cancel during the body read is classified like one before it.
    throw (
      abortError() ??
      new AiCodedError(502, 'provider_unreachable', sanitizeProviderTransportError(error), {
        retryable: true,
      })
    );
  }
  const checked = validate(json);
  if (!checked.ok) throw new ProviderHttpError(502, '');
  return checked.value;
}
