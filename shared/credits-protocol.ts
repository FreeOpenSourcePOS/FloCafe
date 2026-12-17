/**
 * The wire protocol between the POS `flo-credits` adapter and the AI credits gateway.
 * The written specification is docs/reference/credits-protocol.md. Fixtures shared by both
 * sides are in shared/credits-fixtures.ts. Runtime validators are hand-written and dependency free.
 */

export const CREDITS_PROTOCOL_VERSION = 1;
export const CREDITS_PROTOCOL_HEADER = 'X-Flo-Protocol';
export const CREDITS_IDEMPOTENCY_HEADER = 'Idempotency-Key';

export const CREDITS_PATHS = {
  credits: '/v1/ai/credits',
  catalog: '/v1/ai/catalog',
  chat: '/v1/ai/chat',
  images: '/v1/ai/images',
  embeddings: '/v1/ai/embeddings',
  transcribe: '/v1/ai/transcribe',
  usage: '/v1/ai/usage',
  checkout: '/v1/ai/checkout',
  redeem: '/v1/ai/redeem',
} as const;

export const CREDITS_LIMITS = {
  /** Largest request body the gateway accepts; audio and images are base64 inside it. */
  requestBytes: 16 * 1024 * 1024,
  idempotencyKeyLength: 128,
  usagePageMax: 200,
  usagePageDefault: 50,
  redeemCodeLength: 64,
  requestTimeoutMs: 120_000,
} as const;

/** Integer micro-credits: 1_000_000 micro-credits is one credit. Never a float. */
export type MicroCredits = number;

// ── Errors ──────────────────────────────────────────────────────────────────

export const CREDITS_ERROR_STATUS = {
  insufficient_credits: 402,
  credits_disabled: 403,
  account_suspended: 403,
  model_unavailable: 404,
  rate_limited: 429,
  upstream_error: 502,
  bad_request: 400,
  update_required: 426,
} as const;

export type CreditsErrorCode = keyof typeof CREDITS_ERROR_STATUS;
export const CREDITS_ERROR_CODES = Object.keys(CREDITS_ERROR_STATUS) as CreditsErrorCode[];

export type CreditsErrorBody = {
  error: {
    code: CreditsErrorCode;
    message: string;
    request_id?: string;
    /** `rate_limited`: seconds to wait. */
    retry_after_seconds?: number;
    /** `insufficient_credits`: the balance and the estimate that did not fit. */
    balance?: MicroCredits;
    required?: MicroCredits;
    /** `update_required`: the lowest protocol the server speaks. */
    min_protocol?: number;
  };
};

export class CreditsProtocolError extends Error {
  constructor(
    readonly code: CreditsErrorCode,
    message: string,
    readonly status: number = CREDITS_ERROR_STATUS[code],
    readonly details: CreditsErrorBody['error'] = { code, message },
  ) {
    super(message);
    this.name = 'CreditsProtocolError';
  }
}

export function buildCreditsError(
  code: CreditsErrorCode,
  message: string,
  extra: Omit<CreditsErrorBody['error'], 'code' | 'message'> = {},
): CreditsErrorBody {
  return { error: { code, message, ...extra } };
}

/** Maps a failed HTTP reply to a typed error. Unknown shapes become `upstream_error`. */
export function parseCreditsError(status: number, body: unknown): CreditsProtocolError {
  const parsed = validateCreditsErrorBody(body);
  if (parsed.ok) {
    return new CreditsProtocolError(
      parsed.value.error.code,
      parsed.value.error.message,
      status,
      parsed.value.error,
    );
  }
  return new CreditsProtocolError(
    'upstream_error',
    `Unexpected gateway reply (HTTP ${status})`,
    status,
  );
}

/** True when the POS must stop using credits and show "update required". */
export function isUpdateRequired(error: unknown, serverMinProtocol?: number): boolean {
  if (typeof serverMinProtocol === 'number' && serverMinProtocol > CREDITS_PROTOCOL_VERSION) {
    return true;
  }
  return error instanceof CreditsProtocolError && error.code === 'update_required';
}

// ── Shapes ──────────────────────────────────────────────────────────────────

export const CREDITS_CAPABILITIES = ['chat', 'images', 'embeddings', 'transcribe'] as const;
export type CreditsCapability = (typeof CREDITS_CAPABILITIES)[number];

export const WELCOME_GRANT_STATES = [
  'available',
  'claimed',
  'unavailable',
  'requires_verified_email',
] as const;
export type WelcomeGrantState = (typeof WELCOME_GRANT_STATES)[number];

export type CreditsPackage = {
  id: string;
  name: string;
  credits: MicroCredits;
  prices: { currency: string; amount_minor: number }[];
};

export type CreditsBalance = {
  balance: MicroCredits;
  /** Portions of the balance that expire, soonest first. */
  expiring: { amount: MicroCredits; expires_at: string }[];
  welcome_grant: { state: WelcomeGrantState; amount: MicroCredits | null };
  packages: CreditsPackage[];
  /** False when the server turned credits off for this store. */
  enabled: boolean;
  /** The lowest protocol version the server accepts. */
  min_protocol: number;
  as_of: string;
};

export type CreditsModel = {
  id: string;
  display_name: string;
  capabilities: CreditsCapability[];
  free_tier_eligible: boolean;
  limits: { context_tokens: number | null; max_output_tokens: number | null };
  price: {
    input_micros_per_mtok: MicroCredits | null;
    output_micros_per_mtok: MicroCredits | null;
    per_image_micros: MicroCredits | null;
    per_audio_second_micros: MicroCredits | null;
  };
};

export type CreditsCatalog = { models: CreditsModel[]; as_of: string };

export type ChatMessage = {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  name?: string;
  tool_call_id?: string;
  tool_calls?: unknown[];
};

export type ChatRequest = {
  model: string;
  messages: ChatMessage[];
  max_tokens?: number;
  temperature?: number;
  tools?: unknown[];
  tool_choice?: unknown;
  /** The gateway always streams; the field is accepted for OpenAI compatibility. */
  stream?: true;
};

export type TokenUsage = { prompt_tokens: number; completion_tokens: number; total_tokens: number };

export type ChargeInfo = { credits_charged: MicroCredits; balance: MicroCredits };

/** One OpenAI-style `chat.completion.chunk`, passed through opaque. */
export type ChatChunk = { id?: string; choices: unknown[]; [key: string]: unknown };

export type ChatFinalEvent = ChargeInfo & {
  usage: TokenUsage;
  finish_reason: string | null;
  request_id: string;
};

export type ChatStreamEvent =
  | { event: 'chunk'; data: ChatChunk }
  | { event: 'final'; data: ChatFinalEvent }
  | { event: 'error'; data: CreditsErrorBody }
  | { event: 'done'; data: null };

export type ImageRequest = { model: string; prompt: string; size?: string; n?: number };
export type ImageResponse = ChargeInfo & {
  data: { b64_json: string; mime_type: string }[];
  request_id: string;
};

export type EmbeddingsRequest = { model: string; input: string[] };
export type EmbeddingsResponse = ChargeInfo & {
  data: { index: number; embedding: number[] }[];
  usage: { prompt_tokens: number; total_tokens: number };
  request_id: string;
};

export type TranscribeRequest = {
  model: string;
  audio_base64: string;
  mime_type: string;
  duration_seconds: number;
  language?: string;
};
export type TranscribeResponse = ChargeInfo & {
  text: string;
  duration_seconds: number;
  request_id: string;
};

export const LEDGER_LINE_TYPES = [
  'grant',
  'purchase',
  'promo',
  'hold',
  'settle',
  'release',
  'refund',
  'adjustment',
  'expiry',
] as const;
export type LedgerLineType = (typeof LEDGER_LINE_TYPES)[number];

export type UsageLine = {
  id: string;
  type: LedgerLineType;
  /** Signed: negative spends, positive adds. */
  amount: MicroCredits;
  balance_after: MicroCredits;
  capability: CreditsCapability | null;
  model: string | null;
  prompt_tokens: number | null;
  completion_tokens: number | null;
  status: 'ok' | 'aborted' | 'failed' | null;
  duration_ms: number | null;
  request_id: string | null;
  created_at: string;
};

export type UsageQuery = { from?: string; to?: string; limit?: number; cursor?: string };
export type UsageResponse = { lines: UsageLine[]; next_cursor: string | null };

export type CheckoutRequest = { package_id: string; currency: string };
export type CheckoutResponse = { checkout_url: string; expires_at: string };

export type RedeemRequest = { code: string };
export type RedeemResponse = { credited: MicroCredits; balance: MicroCredits };

// ── Validators ──────────────────────────────────────────────────────────────

export type Validation<T> = { ok: true; value: T } | { ok: false; error: string };

type Rec = Record<string, unknown>;
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === 'string';
const isNonEmpty = (v: unknown): v is string => isStr(v) && v.length > 0;
const isInt = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v);
const isUInt = (v: unknown): v is number => isInt(v) && v >= 0;
const isIso = (v: unknown): v is string => isStr(v) && !Number.isNaN(Date.parse(v));
const isNullable = (v: unknown, test: (x: unknown) => boolean): boolean => v === null || test(v);
const oneOf = <T extends string>(list: readonly T[], v: unknown): v is T =>
  isStr(v) && (list as readonly string[]).includes(v);

/** Runs checks and reports the first failing field. */
function check<T>(value: unknown, rules: [string, boolean][]): Validation<T> {
  for (const [field, passed] of rules) if (!passed) return { ok: false, error: `invalid ${field}` };
  return { ok: true, value: value as T };
}

function all<T>(items: unknown, test: (item: unknown) => boolean): items is T[] {
  return Array.isArray(items) && items.every(test);
}

function validateTokenUsage(v: unknown): boolean {
  return (
    isRec(v) && isUInt(v.prompt_tokens) && isUInt(v.completion_tokens) && isUInt(v.total_tokens)
  );
}

function chargeRules(v: Rec): [string, boolean][] {
  return [
    ['credits_charged', isUInt(v.credits_charged)],
    ['balance', isUInt(v.balance)],
  ];
}

export function validateCreditsErrorBody(v: unknown): Validation<CreditsErrorBody> {
  if (!isRec(v) || !isRec(v.error)) return { ok: false, error: 'invalid error' };
  const e = v.error;
  return check<CreditsErrorBody>(v, [
    ['error.code', oneOf(CREDITS_ERROR_CODES, e.code)],
    ['error.message', isStr(e.message)],
    ['error.request_id', e.request_id === undefined || isStr(e.request_id)],
    [
      'error.retry_after_seconds',
      e.retry_after_seconds === undefined || isUInt(e.retry_after_seconds),
    ],
    ['error.balance', e.balance === undefined || isUInt(e.balance)],
    ['error.required', e.required === undefined || isUInt(e.required)],
    ['error.min_protocol', e.min_protocol === undefined || isUInt(e.min_protocol)],
  ]);
}

function validPackage(p: unknown): boolean {
  return (
    isRec(p) &&
    isNonEmpty(p.id) &&
    isStr(p.name) &&
    isUInt(p.credits) &&
    all(p.prices, (x) => isRec(x) && isNonEmpty(x.currency) && isUInt(x.amount_minor))
  );
}

export function validateCreditsBalance(v: unknown): Validation<CreditsBalance> {
  if (!isRec(v)) return { ok: false, error: 'invalid body' };
  const grant = v.welcome_grant;
  return check<CreditsBalance>(v, [
    ['balance', isUInt(v.balance)],
    ['expiring', all(v.expiring, (x) => isRec(x) && isUInt(x.amount) && isIso(x.expires_at))],
    [
      'welcome_grant',
      isRec(grant) && oneOf(WELCOME_GRANT_STATES, grant.state) && isNullable(grant.amount, isUInt),
    ],
    ['packages', all(v.packages, validPackage)],
    ['enabled', typeof v.enabled === 'boolean'],
    ['min_protocol', isUInt(v.min_protocol)],
    ['as_of', isIso(v.as_of)],
  ]);
}

function validModel(m: unknown): boolean {
  if (!isRec(m) || !isRec(m.limits) || !isRec(m.price)) return false;
  const price = m.price;
  return (
    isNonEmpty(m.id) &&
    isStr(m.display_name) &&
    all(m.capabilities, (c) => oneOf(CREDITS_CAPABILITIES, c)) &&
    typeof m.free_tier_eligible === 'boolean' &&
    isNullable(m.limits.context_tokens, isUInt) &&
    isNullable(m.limits.max_output_tokens, isUInt) &&
    isNullable(price.input_micros_per_mtok, isUInt) &&
    isNullable(price.output_micros_per_mtok, isUInt) &&
    isNullable(price.per_image_micros, isUInt) &&
    isNullable(price.per_audio_second_micros, isUInt)
  );
}

export function validateCreditsCatalog(v: unknown): Validation<CreditsCatalog> {
  if (!isRec(v)) return { ok: false, error: 'invalid body' };
  return check<CreditsCatalog>(v, [
    ['models', all(v.models, validModel)],
    ['as_of', isIso(v.as_of)],
  ]);
}

const CHAT_ROLES = ['system', 'user', 'assistant', 'tool'] as const;

export function validateChatRequest(v: unknown): Validation<ChatRequest> {
  if (!isRec(v)) return { ok: false, error: 'invalid body' };
  return check<ChatRequest>(v, [
    ['model', isNonEmpty(v.model)],
    [
      'messages',
      Array.isArray(v.messages) &&
        v.messages.length > 0 &&
        v.messages.every(
          (m) => isRec(m) && oneOf(CHAT_ROLES, m.role) && (m.content === null || isStr(m.content)),
        ),
    ],
    ['max_tokens', v.max_tokens === undefined || (isInt(v.max_tokens) && v.max_tokens > 0)],
    [
      'temperature',
      v.temperature === undefined ||
        (typeof v.temperature === 'number' && v.temperature >= 0 && v.temperature <= 2),
    ],
    ['tools', v.tools === undefined || Array.isArray(v.tools)],
    ['stream', v.stream === undefined || v.stream === true],
  ]);
}

export function validateChatFinalEvent(v: unknown): Validation<ChatFinalEvent> {
  if (!isRec(v)) return { ok: false, error: 'invalid body' };
  return check<ChatFinalEvent>(v, [
    ...chargeRules(v),
    ['usage', validateTokenUsage(v.usage)],
    ['finish_reason', isNullable(v.finish_reason, isStr)],
    ['request_id', isNonEmpty(v.request_id)],
  ]);
}

export function validateImageRequest(v: unknown): Validation<ImageRequest> {
  if (!isRec(v)) return { ok: false, error: 'invalid body' };
  return check<ImageRequest>(v, [
    ['model', isNonEmpty(v.model)],
    ['prompt', isNonEmpty(v.prompt)],
    ['size', v.size === undefined || isStr(v.size)],
    ['n', v.n === undefined || (isInt(v.n) && v.n >= 1 && v.n <= 4)],
  ]);
}

export function validateImageResponse(v: unknown): Validation<ImageResponse> {
  if (!isRec(v)) return { ok: false, error: 'invalid body' };
  return check<ImageResponse>(v, [
    ...chargeRules(v),
    ['data', all(v.data, (x) => isRec(x) && isNonEmpty(x.b64_json) && isNonEmpty(x.mime_type))],
    ['request_id', isNonEmpty(v.request_id)],
  ]);
}

export function validateEmbeddingsRequest(v: unknown): Validation<EmbeddingsRequest> {
  if (!isRec(v)) return { ok: false, error: 'invalid body' };
  return check<EmbeddingsRequest>(v, [
    ['model', isNonEmpty(v.model)],
    ['input', Array.isArray(v.input) && v.input.length > 0 && v.input.every(isStr)],
  ]);
}

export function validateEmbeddingsResponse(v: unknown): Validation<EmbeddingsResponse> {
  if (!isRec(v)) return { ok: false, error: 'invalid body' };
  return check<EmbeddingsResponse>(v, [
    ...chargeRules(v),
    [
      'data',
      all(
        v.data,
        (x) =>
          isRec(x) &&
          isUInt(x.index) &&
          all(x.embedding, (n) => typeof n === 'number' && Number.isFinite(n)),
      ),
    ],
    ['usage', isRec(v.usage) && isUInt(v.usage.prompt_tokens) && isUInt(v.usage.total_tokens)],
    ['request_id', isNonEmpty(v.request_id)],
  ]);
}

export function validateTranscribeRequest(v: unknown): Validation<TranscribeRequest> {
  if (!isRec(v)) return { ok: false, error: 'invalid body' };
  return check<TranscribeRequest>(v, [
    ['model', isNonEmpty(v.model)],
    ['audio_base64', isNonEmpty(v.audio_base64)],
    ['mime_type', isNonEmpty(v.mime_type)],
    [
      'duration_seconds',
      typeof v.duration_seconds === 'number' && v.duration_seconds > 0 && v.duration_seconds <= 60,
    ],
    ['language', v.language === undefined || isStr(v.language)],
  ]);
}

export function validateTranscribeResponse(v: unknown): Validation<TranscribeResponse> {
  if (!isRec(v)) return { ok: false, error: 'invalid body' };
  return check<TranscribeResponse>(v, [
    ...chargeRules(v),
    ['text', isStr(v.text)],
    ['duration_seconds', typeof v.duration_seconds === 'number' && v.duration_seconds >= 0],
    ['request_id', isNonEmpty(v.request_id)],
  ]);
}

function validUsageLine(l: unknown): boolean {
  return (
    isRec(l) &&
    isNonEmpty(l.id) &&
    oneOf(LEDGER_LINE_TYPES, l.type) &&
    isInt(l.amount) &&
    isUInt(l.balance_after) &&
    isNullable(l.capability, (c) => oneOf(CREDITS_CAPABILITIES, c)) &&
    isNullable(l.model, isStr) &&
    isNullable(l.prompt_tokens, isUInt) &&
    isNullable(l.completion_tokens, isUInt) &&
    isNullable(l.status, (s) => oneOf(['ok', 'aborted', 'failed'] as const, s)) &&
    isNullable(l.duration_ms, isUInt) &&
    isNullable(l.request_id, isStr) &&
    isIso(l.created_at)
  );
}

export function validateUsageResponse(v: unknown): Validation<UsageResponse> {
  if (!isRec(v)) return { ok: false, error: 'invalid body' };
  return check<UsageResponse>(v, [
    ['lines', all(v.lines, validUsageLine)],
    ['next_cursor', isNullable(v.next_cursor, isStr)],
  ]);
}

export function validateCheckoutRequest(v: unknown): Validation<CheckoutRequest> {
  if (!isRec(v)) return { ok: false, error: 'invalid body' };
  return check<CheckoutRequest>(v, [
    ['package_id', isNonEmpty(v.package_id)],
    ['currency', isStr(v.currency) && /^[A-Z]{3}$/.test(v.currency)],
  ]);
}

export function validateCheckoutResponse(v: unknown): Validation<CheckoutResponse> {
  if (!isRec(v)) return { ok: false, error: 'invalid body' };
  return check<CheckoutResponse>(v, [
    ['checkout_url', isStr(v.checkout_url) && /^https:\/\/[^\s/]+/.test(v.checkout_url)],
    ['expires_at', isIso(v.expires_at)],
  ]);
}

export function validateRedeemRequest(v: unknown): Validation<RedeemRequest> {
  if (!isRec(v)) return { ok: false, error: 'invalid body' };
  return check<RedeemRequest>(v, [
    ['code', isNonEmpty(v.code) && v.code.length <= CREDITS_LIMITS.redeemCodeLength],
  ]);
}

export function validateRedeemResponse(v: unknown): Validation<RedeemResponse> {
  if (!isRec(v)) return { ok: false, error: 'invalid body' };
  return check<RedeemResponse>(v, [
    ['credited', isUInt(v.credited)],
    ['balance', isUInt(v.balance)],
  ]);
}

// ── Server-sent events ──────────────────────────────────────────────────────

/** Encodes one chat stream event. `done` is the literal `[DONE]` sentinel. */
export function encodeChatSseEvent(event: ChatStreamEvent): string {
  if (event.event === 'done') return 'event: done\ndata: [DONE]\n\n';
  return `event: ${event.event}\ndata: ${JSON.stringify(event.data)}\n\n`;
}

/** Incremental parser for the chat stream; feed it text, collect events. */
export class ChatSseParser {
  private buffer = '';
  /** A trailing carriage return waits for the next chunk, which may start with its line feed. */
  private carry = '';

  push(text: string): ChatStreamEvent[] {
    let input = this.carry + text;
    this.carry = '';
    if (input.endsWith('\r')) {
      this.carry = '\r';
      input = input.slice(0, -1);
    }
    this.buffer += input.replace(/\r\n/g, '\n');
    const events: ChatStreamEvent[] = [];
    let idx: number;
    while ((idx = this.buffer.indexOf('\n\n')) !== -1) {
      const frame = this.buffer.slice(0, idx);
      this.buffer = this.buffer.slice(idx + 2);
      const parsed = parseSseFrame(frame);
      if (parsed) events.push(parsed);
    }
    return events;
  }
}

function parseSseFrame(frame: string): ChatStreamEvent | null {
  let name = 'chunk';
  const data: string[] = [];
  for (const line of frame.split('\n')) {
    if (line.startsWith(':')) continue;
    if (line.startsWith('event:')) name = line.slice(6).trim();
    else if (line.startsWith('data:')) data.push(line.slice(5).replace(/^ /, ''));
  }
  if (data.length === 0) return null;
  const payload = data.join('\n');
  if (name === 'done' || payload === '[DONE]') return { event: 'done', data: null };
  let json: unknown;
  try {
    json = JSON.parse(payload);
  } catch {
    throw new CreditsProtocolError('upstream_error', 'Malformed stream event', 502);
  }
  if (name === 'chunk') {
    if (!isRec(json) || !Array.isArray(json.choices)) {
      throw new CreditsProtocolError('upstream_error', 'Malformed stream chunk', 502);
    }
    return { event: 'chunk', data: json as ChatChunk };
  }
  if (name === 'final') {
    const final = validateChatFinalEvent(json);
    if (!final.ok)
      throw new CreditsProtocolError(
        'upstream_error',
        `Malformed final event: ${(final as { error: string }).error}`,
        502,
      );
    return { event: 'final', data: final.value };
  }
  if (name === 'error') {
    const err = validateCreditsErrorBody(json);
    if (!err.ok) throw new CreditsProtocolError('upstream_error', 'Malformed error event', 502);
    return { event: 'error', data: err.value };
  }
  return null;
}
