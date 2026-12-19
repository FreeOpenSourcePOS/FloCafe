// FloConnect wire contract for the POS side: protocol constants and envelope helpers, the pairing and
// report crypto transcript (byte-exact with the other FloConnect clients and checked against the shared
// test vectors), and the Server URL rules. Dependency-free; uses only `TextEncoder`, `URL` and the
// global `crypto.subtle`. Normative description: docs/reference/connect-protocol.md.

// ---- protocol ----

/** Current protocol version. Raise only for changes old peers cannot ignore. */
export const PROTO = 1;

/** Largest accepted WebSocket frame, in bytes. */
export const MAX_FRAME_BYTES = 1024 * 1024;

/** Text message the POS sends every 30 s. The server answers it itself. */
export const PING_TEXT = 'ping';
export const PONG_TEXT = 'pong';
export const PING_INTERVAL_MS = 30_000;

/** The POS counts as offline when its last auto-response is older than this. */
export const OFFLINE_AFTER_MS = 75_000;

/** WebSocket close codes (application range 4000-4999). */
export const CloseCode = {
  /** A newer connection for the same store replaced this one. */
  Replaced: 4000,
  /** Operator blocked the store. Do not reconnect. */
  Blocked: 4403,
  /** The POS did not answer a request in time; the server dropped the socket. */
  PosTimeout: 4408,
  /** Protocol too old. Stop reconnecting for at least 1 hour and ask the owner to update. */
  UpdateRequired: 4426,
  /** The POS sent too many requests on this socket. Reconnects are refused (429) for a while. */
  TooManyRequests: 4429,
} as const;

/** Reconnect guidance for clients, in milliseconds. */
export const RECONNECT = {
  minMs: 2_000,
  maxMs: 120_000,
  /** After 4426 or 4403. */
  stopMs: 60 * 60 * 1000,
} as const;

export type ErrorCode =
  | 'bad_request'
  | 'payload_too_large'
  | 'unauthorized'
  | 'device_revoked'
  | 'not_found'
  | 'store_blocked'
  | 'pos_update_required'
  | 'app_update_required'
  | 'rate_limited'
  | 'enrol_capped'
  | 'store_offline'
  | 'pos_timeout'
  | 'busy'
  | 'bad_reply'
  | 'reply_too_large'
  | 'pair_unavailable'
  | 'pair_rejected'
  | 'pair_timeout'
  | 'pair_expired'
  | 'device_limit'
  | 'unknown_type'
  | 'not_ready'
  | 'internal';

export interface ErrorBody {
  code: ErrorCode;
  message: string;
  status?: number;
  min_version?: string;
  /** `pair_timeout` on `finish`: true when the attempt is over and polling again is pointless. */
  final?: boolean;
}

/** Limits shared by the server and the clients (docs/design.md sections 5, 7). */
export const LIMITS = {
  maxDevices: 10,
  maxAttemptsPerCode: 3,
  maxClaimsPerHour: 10,
  pairTtlMs: 5 * 60 * 1000,
  attemptDeadlineMs: 120_000,
  finishPollMs: 25_000,
  reportsPerDevicePerMin: 30,
  reportsPerStorePerMin: 120,
  maxInFlight: 4,
  maxBodyBytes: 4096,
  posReplyTimeoutMs: 15_000,
  /** Per POS socket: requests (not replies) per minute, and the `pair.open` bucket (burst, then one per refill). */
  posRequestsPerMin: 60,
  pairOpenBurst: 3,
  pairOpenRefillMs: 10_000,
  /** After close 4429 the store's reconnects are refused this long. */
  posBanMs: 60_000,
  /** The POS's own pairing limits (protocol.md 5.2). A malicious relay ignores the server's, so the POS enforces these. */
  posClaimsPerDay: 20,
} as const;

const DEVICE_TOKEN_RE = /^flo_dv_([0-9a-f]{24})_([0-9a-f]{16})_([A-Za-z0-9_-]{43})$/;

/** Splits `flo_dv_<store_id>_<device_id>_<secret>`; returns null when the shape is wrong. */
export function parseDeviceToken(
  value: string,
): { storeId: string; deviceId: string; secret: string } | null {
  const m = DEVICE_TOKEN_RE.exec(value);
  return m ? { storeId: m[1]!, deviceId: m[2]!, secret: m[3]! } : null;
}

/** An HTTP answer produced inside the Durable Object. The Worker turns it into a Response. */
export interface ApiResult {
  status: number;
  body: unknown;
  headers?: Record<string, string>;
}

/** The store as the phone sees it (summary and pairing answers). */
export interface StoreInfo {
  id: string;
  name: string;
  currency: string;
  currency_symbol: string;
  locale: string;
  timezone: string;
  business_day_start: string;
}

export interface DeviceInfo {
  device_id: string;
  name: string;
  platform: string;
  key_id: string;
  created_at: number;
  last_used_day: string | null;
}

export interface PairOpenPayload {
  revoke_all?: boolean;
  wrapped_key: string;
  key_id: string;
}

export interface PairOpenReply {
  code: string;
  /** `flo://pair?s=..&p=..&h=..`. The POS appends `&k=<P>`. */
  qr: string;
  expires_at: number;
}

export interface PairingBundle {
  device_token: string;
  store: StoreInfo & { paired_at: string };
  generation: number;
  key_id: string;
  wrapped_key: string;
}

/** Encrypted report reply carried in `report.get`'s reply and in the HTTP body. */
export interface EncReport {
  enc: 1;
  kid: string;
  n: string;
  ct: string;
}

/** `{ v:1, id, type, payload }` request, in either direction. */
export interface ConnectRequest<T = unknown> {
  v: 1;
  id: string;
  type: string;
  payload: T;
}

/** `{ v:1, type:"reply", re, ok, payload | error }`. */
export type ConnectReply<T = unknown> =
  | { v: 1; type: 'reply'; re: string; ok: true; payload: T }
  | { v: 1; type: 'reply'; re: string; ok: false; error: ErrorBody };

export interface StoreProfile {
  name: string;
  currency: string;
  symbol: string;
  locale: string;
  timezone: string;
  business_day_start: string;
}

export interface HelloPayload {
  proto: number;
  app: string;
  app_version: string;
  report_contract: number[];
  profile: StoreProfile;
}

export interface HelloReply {
  server_time: number;
  min_proto: number;
  devices?: DeviceInfo[];
}

export interface EnrollRequest {
  proto: number;
  product: string;
  app_version: string;
  name: string;
}

export interface EnrollReply {
  store_id: string;
  credential: string;
}

export const STORE_ID_RE = /^[0-9a-f]{24}$/;
const CREDENTIAL_RE = /^flo_cn_([0-9a-f]{24})_([A-Za-z0-9_-]{43})$/;

/** Splits `flo_cn_<store_id>_<secret>`; returns null when the shape is wrong. */
export function parseCredential(value: string): { storeId: string; secret: string } | null {
  const m = CREDENTIAL_RE.exec(value);
  return m ? { storeId: m[1]!, secret: m[2]! } : null;
}

export function replyOk<T>(re: string, payload: T): ConnectReply<T> {
  return { v: 1, type: 'reply', re, ok: true, payload };
}

export function replyFail(
  re: string,
  code: ErrorCode,
  message: string,
  status = 400,
): ConnectReply<never> {
  return { v: 1, type: 'reply', re, ok: false, error: { code, message, status } };
}

export type Frame =
  | { kind: 'request'; req: ConnectRequest }
  | { kind: 'reply'; reply: ConnectReply };

/** Parses a text frame into a request or reply envelope, or null if malformed. */
export function parseFrame(text: string): Frame | null {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof data !== 'object' || data === null) return null;
  const r = data as Record<string, unknown>;
  if (r.v !== 1) return null;
  if (r.type === 'reply') {
    if (typeof r.re !== 'string' || typeof r.ok !== 'boolean') return null;
    // A failed reply always carries an error object; a POS that sends none gets `bad_reply`.
    if (!r.ok && (typeof r.error !== 'object' || r.error === null || Array.isArray(r.error))) {
      r.error = { code: 'bad_reply', message: 'The POS reported an error', status: 502 };
    }
    return { kind: 'reply', reply: r as unknown as ConnectReply };
  }
  if (typeof r.id !== 'string' || r.id.length === 0 || r.id.length > 64) return null;
  if (typeof r.type !== 'string') return null;
  return { kind: 'request', req: { v: 1, id: r.id, type: r.type, payload: r.payload } };
}

// ---- transcript ----

const textEncoder = new TextEncoder();

export type Bytes = Uint8Array;

/** Bytes of a string (UTF-8). */
export function utf8(s: string): Bytes {
  return textEncoder.encode(s);
}

/** Concatenates byte arrays. */
export function cat(...parts: Bytes[]): Bytes {
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Uint8Array(n);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/** 4-byte big-endian length followed by the bytes (or the UTF-8 of a string). */
export function lp(x: Bytes | string): Bytes {
  const b = typeof x === 'string' ? utf8(x) : x;
  const out = new Uint8Array(4 + b.length);
  new DataView(out.buffer).setUint32(0, b.length, false);
  out.set(b, 4);
  return out;
}

export function b64u(b: Bytes): string {
  let s = '';
  for (let i = 0; i < b.length; i++) s += String.fromCharCode(b[i]!);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromB64u(s: string): Bytes {
  if (!/^[A-Za-z0-9_-]*$/.test(s) || s.length % 4 === 1) throw new Error('bad base64url');
  const std = s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4);
  const bin = atob(std);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function toHex(b: Bytes): string {
  let s = '';
  for (let i = 0; i < b.length; i++) s += b[i]!.toString(16).padStart(2, '0');
  return s;
}

export function fromHex(s: string): Bytes {
  if (!/^(?:[0-9a-f]{2})*$/.test(s)) throw new Error('bad hex');
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(s.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export async function sha256(data: Bytes): Promise<Bytes> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', data as unknown as ArrayBuffer));
}

// ---- constants ----

export const LABEL = {
  commit: 'fc-commit',
  sas: 'fc-sas',
  pairCtx: 'floconnect-pair-v1',
  wrapInfoQr: 'floconnect-wrap-v1',
  wrapInfoManual: 'floconnect-wrap-v2',
  wrapAadQr: 'wrap',
  wrapAadManual: 'wrap2',
  reportAad: 'rep1',
} as const;

// ---- pairing code ----

export const CODE_ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/**
 * Canonical form of a typed code: upper-case, spaces and hyphens removed,
 * O->0, I->1, L->1 (Crockford). Returns null unless the result is 8 characters
 * of the alphabet. Both sides and the server use this before hashing or `ctx`.
 */
export function normalizeCode(input: string): string | null {
  const s = input.toUpperCase().replace(/[\s-]/g, '').replace(/O/g, '0').replace(/[IL]/g, '1');
  return /^[0-9A-HJKMNP-TV-Z]{8}$/.test(s) ? s : null;
}

// ---- canonical query ----

/** The only query fields that exist, in canonical (alphabetical) order. */
export const QUERY_KEYS = [
  'date',
  'from',
  'group_by',
  'limit',
  'range',
  'sort_by',
  'to',
  'view',
] as const;
export type QueryKey = (typeof QUERY_KEYS)[number];
export type Query = Partial<Record<QueryKey, string | number>>;

function pct(s: string): string {
  let out = '';
  for (const b of utf8(s)) {
    const c = String.fromCharCode(b);
    out += /[A-Za-z0-9\-._~]/.test(c) ? c : '%' + b.toString(16).toUpperCase().padStart(2, '0');
  }
  return out;
}

/**
 * Canonical query string. Rules (the same on every side):
 *  1. Only the eight QUERY_KEYS count. Any other key is ignored by every party.
 *  2. A value that is undefined, null or the empty string counts as absent.
 *  3. Numbers (`limit`) are written as decimal integers with no sign, leading
 *     zeros or exponent, so `5` and `"5"` are equal; a non-integer number throws.
 *  4. Keys are sorted by their byte order (the QUERY_KEYS order), written as
 *     `key=value`, joined by `&`, with no leading `?`. An empty query is "".
 *  5. Keys are ASCII. Values are percent-encoded from their UTF-8 bytes: every
 *     byte except A-Z a-z 0-9 `-` `.` `_` `~` becomes `%XX` (upper-case hex).
 */
export function canonicalQuery(query: Record<string, unknown>): string {
  const parts: string[] = [];
  for (const k of QUERY_KEYS) {
    const v = query[k];
    if (v === undefined || v === null || v === '') continue;
    let s: string;
    if (typeof v === 'number') {
      if (!Number.isSafeInteger(v) || v < 0) throw new Error(`bad number for ${k}`);
      s = String(v);
    } else if (typeof v === 'string') {
      s = k === 'limit' && /^[0-9]+$/.test(v) ? String(Number(v)) : v;
    } else {
      throw new Error(`bad value for ${k}`);
    }
    parts.push(`${k}=${pct(s)}`);
  }
  return parts.join('&');
}

/** SHA-256 of the canonical query (32 bytes), as used in the report AAD. */
export async function queryHash(query: Record<string, unknown>): Promise<Bytes> {
  return sha256(utf8(canonicalQuery(query)));
}

// ---- manual pairing: commitment, T, SAS ----

export interface PairCtxInput {
  proto: number;
  /** The caller's own configured server host, lower-case, with a port only if not 443. */
  host: string;
  storeId: string;
  deviceId: string;
  /** Canonical 8-character code (see normalizeCode). */
  code: string;
  deviceName: string;
  platform: string;
}

/** ctx = lp("floconnect-pair-v1") || lp(proto) || lp(host) || lp(store_id) || lp(device_id) || lp(code) || lp(device_name) || lp(platform). */
export function pairCtx(i: PairCtxInput): Bytes {
  return cat(
    lp(LABEL.pairCtx),
    lp(String(i.proto)),
    lp(i.host),
    lp(i.storeId),
    lp(i.deviceId),
    lp(i.code),
    lp(i.deviceName),
    lp(i.platform),
  );
}

/** C = SHA-256(lp("fc-commit") || ctx || lp(pkb) || lp(Nb)), 32 bytes. */
export async function commitment(ctx: Bytes, pkb: Bytes, nb: Bytes): Promise<Bytes> {
  return sha256(cat(lp(LABEL.commit), ctx, lp(pkb), lp(nb)));
}

/** T = SHA-256(ctx || lp(pka) || lp(pkb) || lp(Na) || lp(Nb)), 32 bytes. */
export async function transcriptHash(
  ctx: Bytes,
  pka: Bytes,
  pkb: Bytes,
  na: Bytes,
  nb: Bytes,
): Promise<Bytes> {
  return sha256(cat(ctx, lp(pka), lp(pkb), lp(na), lp(nb)));
}

/** SAS = u32be(SHA-256("fc-sas" || T)[0..4]) mod 10^6, as 6 digits with leading zeros. */
export async function sas(t: Bytes): Promise<string> {
  const h = await sha256(cat(utf8(LABEL.sas), t));
  const n = new DataView(h.buffer, h.byteOffset, 4).getUint32(0, false) % 1_000_000;
  return String(n).padStart(6, '0');
}

// ---- keys and AAD ----

/** key_id = b64u(SHA-256(K_dev)[0..8]). */
export async function keyId(kDev: Bytes): Promise<string> {
  return b64u((await sha256(kDev)).slice(0, 8));
}

/** QR route: salt = lp(store_id) || lp(key_id); info = "floconnect-wrap-v1". IKM is P. */
export function wrapSaltQr(storeId: string, kid: string): Bytes {
  return cat(lp(storeId), lp(kid));
}

/** QR route AAD = lp("wrap") || lp(store_id) || lp(key_id). */
export function wrapAadQr(storeId: string, kid: string): Bytes {
  return cat(lp(LABEL.wrapAadQr), lp(storeId), lp(kid));
}

/** Manual route AAD = lp("wrap2") || lp(store_id) || lp(device_id) || lp(key_id). Salt is T; IKM is the ECDH x-coordinate. */
export function wrapAadManual(storeId: string, deviceId: string, kid: string): Bytes {
  return cat(lp(LABEL.wrapAadManual), lp(storeId), lp(deviceId), lp(kid));
}

/** Report AAD = lp("rep1") || lp(store_id) || lp(device_id) || lp(key_id) || lp(rid) || lp(SHA-256(canonical query)). */
export async function reportAad(
  storeId: string,
  deviceId: string,
  kid: string,
  rid: string,
  query: Record<string, unknown>,
): Promise<Bytes> {
  return cat(
    lp(LABEL.reportAad),
    lp(storeId),
    lp(deviceId),
    lp(kid),
    lp(rid),
    lp(await queryHash(query)),
  );
}

// ---- wire shapes of the crypto fields ----

export const SIZES = {
  nonceGcm: 12,
  nonceSas: 16,
  pubkey: 65,
  kDev: 32,
  pSecret: 32,
  rid: 16,
  commit: 32,
} as const;

/** True for an unpadded base64url string that decodes to exactly `len` bytes. */
export function isB64uLen(s: unknown, len: number): s is string {
  if (typeof s !== 'string') return false;
  const expect = Math.ceil((len * 4) / 3);
  if (s.length !== expect || !/^[A-Za-z0-9_-]+$/.test(s)) return false;
  try {
    return fromB64u(s).length === len;
  } catch {
    return false;
  }
}

/** True for a plausible uncompressed P-256 point (length and 0x04 prefix only; the curve check happens on import). */
export function isPubkeyB64u(s: unknown): s is string {
  return isB64uLen(s, SIZES.pubkey) && fromB64u(s)[0] === 0x04;
}

// ---- server URL ----

export const DEFAULT_SERVER_ORIGIN = 'https://connect.flo.best';

export type ServerUrlResult =
  | { ok: true; origin: string; host: string }
  | {
      ok: false;
      reason:
        | 'empty'
        | 'invalid'
        | 'not_https'
        | 'userinfo'
        | 'not_bare_origin'
        | 'ip_literal'
        | 'localhost';
    };

/**
 * Accepts only a bare public `https` origin (no userinfo, path, query, fragment, IP literal, or
 * local/internal host) and returns the normalised origin (lower-case host, default port dropped).
 */
export function normalizeServerUrl(input: string): ServerUrlResult {
  const raw = input.trim();
  if (!raw) return { ok: false, reason: 'empty' };
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return { ok: false, reason: 'invalid' };
  }
  if (u.protocol !== 'https:') return { ok: false, reason: 'not_https' };
  if (u.username || u.password) return { ok: false, reason: 'userinfo' };
  if ((u.pathname !== '/' && u.pathname !== '') || u.search || u.hash || /[?#]/.test(raw))
    return { ok: false, reason: 'not_bare_origin' };
  const h = u.hostname.toLowerCase();
  if (h.startsWith('.') || h.endsWith('.') || h.includes('..'))
    return { ok: false, reason: 'invalid' };
  if (
    h.startsWith('[') ||
    /^\d{1,3}(\.\d{1,3}){3}$/.test(h) ||
    /^(0x[0-9a-f]+|\d+)(\.(0x[0-9a-f]+|\d+))*$/.test(h)
  )
    return { ok: false, reason: 'ip_literal' };
  if (
    h === 'localhost' ||
    h.endsWith('.localhost') ||
    h.endsWith('.local') ||
    h.endsWith('.internal') ||
    !h.includes('.')
  )
    return { ok: false, reason: 'localhost' };
  return { ok: true, origin: `https://${u.host.toLowerCase()}`, host: u.host.toLowerCase() };
}

/**
 * A scanned QR carries `h=<host>`. The phone proceeds silently only when it equals the default host or
 * the host in the user's own saved field; anything else needs an explicit confirmation first.
 */
export function qrHostNeedsConfirm(qrHost: string, savedOrigin: string | null): boolean {
  const h = qrHost.toLowerCase();
  const trusted = [new URL(DEFAULT_SERVER_ORIGIN).host];
  if (savedOrigin) {
    const n = normalizeServerUrl(savedOrigin);
    if (n.ok) trusted.push(n.host);
  }
  return !trusted.includes(h);
}

/** A stored token may be sent only to the origin saved with its store, never after a redirect. */
export function sameOrigin(storedOrigin: string, requestUrl: string): boolean {
  try {
    return new URL(requestUrl).origin === new URL(storedOrigin).origin;
  } catch {
    return false;
  }
}

// ---- POS settings API ----

export type ConnectConnection =
  | 'disabled'
  | 'demo'
  | 'offline_mode'
  | 'secure_storage_unavailable'
  | 'not_enrolled'
  | 'connecting'
  | 'connected'
  | 'disconnected'
  | 'update_required'
  | 'blocked';

export const DEVICE_LABEL_MAX_LENGTH = 40;

/** A paired phone as the settings page lists it. `label` is the owner's own name, kept only on this POS. */
export interface NamedDevice extends DeviceInfo {
  label: string | null;
}

/** What the settings page shows. `qr` carries the pairing secret and is for the signed-in owner only. */
export interface ConnectStatus {
  enabled: boolean;
  connection: ConnectConnection;
  server_url: string;
  default_server_url: string;
  store_id: string | null;
  last_error: string | null;
  /** Epoch ms of the next automatic attempt (reconnect, enrolment retry or end of a 1 h stop). */
  retry_at: number | null;
  last_connected_at: string | null;
  pairing: { code: string; qr: string; expires_at: number; qr_data_url?: string } | null;
  /** A phone waiting for the owner. `sas` is null until the phone revealed its key; Approve is allowed only once it is set. */
  attempt: {
    attempt_id: string;
    device_name: string;
    platform: string;
    sas: string | null;
    deadline: number;
  } | null;
}
