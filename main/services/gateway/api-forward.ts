/**
 * Carries an API request from the gateway to the integration API on this
 * computer. Only that API is reachable: the path is checked against a fixed
 * prefix and character set, and nothing else is forwarded.
 */
import { randomBytes, timingSafeEqual } from 'node:crypto';
import {
  GATEWAY_LIMITS,
  type ApiReplyPayload,
  type ApiRequestPayload,
} from '../../../shared/gateway-protocol';
import { INTEGRATION_API_BASE } from '../../../shared/integrations';
import { getServerPort } from '../../server-state';

export class ForwardError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);
const PATH = /^[A-Za-z0-9/_.-]+$/;
const QUERY = /^[A-Za-z0-9_.~%&=+,:-]*$/;
const KEY_HEADER = /^Bearer flo_ik_[A-Za-z0-9_-]{8,200}$/;
const IDEMPOTENCY = /^[\x21-\x7e]{1,200}$/;
const REPLY_HEADERS = ['content-type', 'retry-after', 'etag'];
const TIMEOUT_MS = 12_000;
const RELAY_CLIENT_ID = /^[a-f0-9]{16}$/;
const RELAY_SECRET = randomBytes(24).toString('hex');
const RELAY_SECRET_BYTES = Buffer.from(RELAY_SECRET, 'utf8');
export const GATEWAY_RELAY_HEADER = 'x-flo-gateway-relay';

/** Verifies the internal loopback relay header and returns its remote client bucket, or null. */
export function verifyGatewayRelayKey(header: unknown): string | null {
  if (typeof header !== 'string') return null;
  const separator = header.indexOf(':');
  if (separator <= 0) return null;
  const presented = Buffer.from(header.slice(0, separator), 'utf8');
  const clientId = header.slice(separator + 1);
  if (presented.length !== RELAY_SECRET_BYTES.length) return null;
  if (!timingSafeEqual(presented, RELAY_SECRET_BYTES)) return null;
  return RELAY_CLIENT_ID.test(clientId) ? clientId : 'default';
}

/** The request as it will be sent, or the reason it is refused. */
export function checkApiRequest(input: ApiRequestPayload): {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: Buffer | undefined;
} {
  const refuse = (code: string, status = 400): never => {
    throw new ForwardError(code, `The request is not allowed (${code})`, status);
  };
  if (!input || typeof input !== 'object') refuse('invalid_request');
  const { method, path, query, headers, body_base64: encoded } = input;
  if (typeof method !== 'string' || !METHODS.has(method)) refuse('method_not_allowed', 405);
  if (
    typeof path !== 'string' ||
    path.length > GATEWAY_LIMITS.apiPathLength ||
    !path.startsWith(`${INTEGRATION_API_BASE}/`) ||
    !PATH.test(path) ||
    path.includes('..') ||
    path.includes('//')
  ) {
    refuse('path_not_allowed');
  }
  if (
    typeof query !== 'string' ||
    query.length > GATEWAY_LIMITS.apiQueryLength ||
    !QUERY.test(query)
  ) {
    refuse('query_not_allowed');
  }
  const authorization = headers?.authorization;
  if (typeof authorization !== 'string' || !KEY_HEADER.test(authorization)) {
    refuse('invalid_api_key', 401);
  }
  const out: Record<string, string> = { Authorization: authorization };
  const idempotency = headers['idempotency-key'];
  if (idempotency !== undefined) {
    if (typeof idempotency !== 'string' || !IDEMPOTENCY.test(idempotency))
      refuse('invalid_request');
    out['Idempotency-Key'] = idempotency;
  }
  let body: Buffer | undefined;
  if (encoded !== null && encoded !== undefined) {
    if (typeof encoded !== 'string' || encoded.length > GATEWAY_LIMITS.apiBodyBytes * 1.4) {
      refuse('body_too_large', 413);
    }
    body = Buffer.from(encoded, 'base64');
    if (body.length > GATEWAY_LIMITS.apiBodyBytes) refuse('body_too_large', 413);
    out['Content-Type'] = 'application/json';
  }
  return {
    method,
    url: `http://127.0.0.1:${getServerPort()}${path}${query ? `?${query}` : ''}`,
    headers: out,
    body,
  };
}

export async function forwardApiRequest(input: ApiRequestPayload): Promise<ApiReplyPayload> {
  const request = checkApiRequest(input);
  const clientId =
    typeof input.client_id === 'string' && RELAY_CLIENT_ID.test(input.client_id)
      ? input.client_id
      : 'default';
  let response: Response;
  let bytes: Buffer;
  try {
    response = await fetch(request.url, {
      method: request.method,
      headers: {
        ...request.headers,
        [GATEWAY_RELAY_HEADER]: `${RELAY_SECRET}:${clientId}`,
      },
      body: request.body ? new Uint8Array(request.body) : undefined,
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    bytes = Buffer.from(await response.arrayBuffer());
  } catch {
    throw new ForwardError('pos_unavailable', 'The POS API did not answer', 502);
  }
  if (bytes.length > GATEWAY_LIMITS.apiReplyBytes) {
    throw new ForwardError('reply_too_large', 'The reply is too large to relay', 502);
  }
  const headers: Record<string, string> = {};
  for (const name of REPLY_HEADERS) {
    const value = response.headers.get(name);
    if (value) headers[name] = value;
  }
  return { status: response.status, headers, body_base64: bytes.toString('base64') };
}
