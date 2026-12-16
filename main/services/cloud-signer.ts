import * as crypto from 'crypto';

export const SIGNATURE_MAX_SKEW_MS = 5 * 60 * 1000;

export function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function hmacHex(secret: string, value: string): string {
  return crypto.createHmac('sha256', secret).update(value).digest('hex');
}

function signatureBase(
  method: string,
  signedPath: string,
  timestamp: string,
  nonce: string,
  bodyHash: string,
): string {
  return [method.toUpperCase(), signedPath, timestamp, nonce, bodyHash].join('\n');
}

/** Shared HMAC signing used by every signed HTTP call to FloAdmin and the credits gateway. */
export function buildSignedHeaders(
  apiKey: string,
  posHash: string,
  method: string,
  signedPath: string,
  body: string,
): Record<string, string> {
  const timestamp = new Date().toISOString();
  const nonce = crypto.randomUUID();
  const bodyHash = sha256Hex(body);
  const signature = hmacHex(apiKey, signatureBase(method, signedPath, timestamp, nonce, bodyHash));
  return {
    Authorization: `Bearer ${apiKey}`,
    'X-Flo-POS-Hash': posHash,
    'X-Flo-Timestamp': timestamp,
    'X-Flo-Nonce': nonce,
    'X-Flo-Body-SHA256': bodyHash,
    'X-Flo-Signature': `sha256=${signature}`,
  };
}

export type SignatureCheck =
  | { ok: true; apiKey: string; posHash: string; nonce: string }
  | {
      ok: false;
      reason: 'missing_headers' | 'stale_timestamp' | 'body_mismatch' | 'bad_signature';
    };

/** Verifier for a server that already knows the api key; headers are lower-cased node headers. */
export function verifySignedHeaders(
  headers: Record<string, string | string[] | undefined>,
  method: string,
  signedPath: string,
  body: string,
  apiKey: string,
  now: number = Date.now(),
): SignatureCheck {
  const get = (name: string): string => {
    const value = headers[name];
    return typeof value === 'string' ? value : '';
  };
  const auth = get('authorization');
  const posHash = get('x-flo-pos-hash');
  const timestamp = get('x-flo-timestamp');
  const nonce = get('x-flo-nonce');
  const bodyHash = get('x-flo-body-sha256');
  const signature = get('x-flo-signature');
  if (!auth || !posHash || !timestamp || !nonce || !bodyHash || !signature) {
    return { ok: false, reason: 'missing_headers' };
  }
  const ts = Date.parse(timestamp);
  if (!Number.isFinite(ts) || Math.abs(now - ts) > SIGNATURE_MAX_SKEW_MS) {
    return { ok: false, reason: 'stale_timestamp' };
  }
  if (bodyHash !== sha256Hex(body)) return { ok: false, reason: 'body_mismatch' };
  const expected = `sha256=${hmacHex(apiKey, signatureBase(method, signedPath, timestamp, nonce, bodyHash))}`;
  const a = Buffer.from(expected);
  const b = Buffer.from(signature);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b) || auth !== `Bearer ${apiKey}`) {
    return { ok: false, reason: 'bad_signature' };
  }
  return { ok: true, apiKey, posHash, nonce };
}
