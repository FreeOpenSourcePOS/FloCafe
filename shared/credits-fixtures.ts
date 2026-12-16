/**
 * Contract fixtures for the credits protocol, used by the POS tests and by any gateway
 * implementation. Every amount here is synthetic test data, not a real price.
 */
import {
  CREDITS_ERROR_STATUS,
  buildCreditsError,
  encodeChatSseEvent,
  type ChatFinalEvent,
  type ChatRequest,
  type CreditsBalance,
  type CreditsCatalog,
  type CreditsErrorCode,
  type CheckoutResponse,
  type EmbeddingsResponse,
  type ImageResponse,
  type RedeemResponse,
  type TranscribeResponse,
  type UsageResponse,
} from './credits-protocol';

const AS_OF = '2026-01-15T10:00:00.000Z';

export const FIXTURE_BALANCE: CreditsBalance = {
  balance: 5_000_000,
  expiring: [{ amount: 1_000_000, expires_at: '2026-03-01T00:00:00.000Z' }],
  welcome_grant: { state: 'claimed', amount: 1_000_000 },
  packages: [
    {
      id: 'pkg_small',
      name: 'Small',
      credits: 10_000_000,
      prices: [{ currency: 'USD', amount_minor: 100 }],
    },
  ],
  enabled: true,
  min_protocol: 1,
  as_of: AS_OF,
};

export const FIXTURE_CATALOG: CreditsCatalog = {
  models: [
    {
      id: 'flo-chat-small',
      display_name: 'Flo Chat Small',
      capabilities: ['chat'],
      free_tier_eligible: true,
      limits: { context_tokens: 32_000, max_output_tokens: 1_024 },
      price: {
        input_micros_per_mtok: 100_000,
        output_micros_per_mtok: 200_000,
        per_image_micros: null,
        per_audio_second_micros: null,
      },
    },
    {
      id: 'flo-image',
      display_name: 'Flo Image',
      capabilities: ['images'],
      free_tier_eligible: false,
      limits: { context_tokens: null, max_output_tokens: null },
      price: {
        input_micros_per_mtok: null,
        output_micros_per_mtok: null,
        per_image_micros: 40_000,
        per_audio_second_micros: null,
      },
    },
    {
      id: 'flo-embed',
      display_name: 'Flo Embeddings',
      capabilities: ['embeddings'],
      free_tier_eligible: true,
      limits: { context_tokens: 8_000, max_output_tokens: null },
      price: {
        input_micros_per_mtok: 10_000,
        output_micros_per_mtok: null,
        per_image_micros: null,
        per_audio_second_micros: null,
      },
    },
    {
      id: 'flo-listen',
      display_name: 'Flo Transcribe',
      capabilities: ['transcribe'],
      free_tier_eligible: false,
      limits: { context_tokens: null, max_output_tokens: null },
      price: {
        input_micros_per_mtok: null,
        output_micros_per_mtok: null,
        per_image_micros: null,
        per_audio_second_micros: 1_000,
      },
    },
  ],
  as_of: AS_OF,
};

export const FIXTURE_CHAT_REQUEST: ChatRequest = {
  model: 'flo-chat-small',
  messages: [
    { role: 'system', content: 'You are a helpful assistant.' },
    { role: 'user', content: 'Say hello.' },
  ],
  max_tokens: 64,
  stream: true,
};

export const FIXTURE_CHAT_FINAL: ChatFinalEvent = {
  usage: { prompt_tokens: 20, completion_tokens: 5, total_tokens: 25 },
  credits_charged: 3_000,
  balance: 4_997_000,
  finish_reason: 'stop',
  request_id: 'req_fixture_1',
};

/** A complete chat stream: two chunks, the final event, then the done sentinel. */
export const FIXTURE_CHAT_STREAM: string = [
  encodeChatSseEvent({
    event: 'chunk',
    data: { id: 'c1', choices: [{ index: 0, delta: { role: 'assistant', content: 'Hello' } }] },
  }),
  encodeChatSseEvent({
    event: 'chunk',
    data: { id: 'c1', choices: [{ index: 0, delta: { content: ' there' } }] },
  }),
  encodeChatSseEvent({ event: 'final', data: FIXTURE_CHAT_FINAL }),
  encodeChatSseEvent({ event: 'done', data: null }),
].join('');

export const FIXTURE_IMAGE_RESPONSE: ImageResponse = {
  data: [{ b64_json: 'aGVsbG8=', mime_type: 'image/png' }],
  credits_charged: 40_000,
  balance: 4_960_000,
  request_id: 'req_fixture_2',
};

export const FIXTURE_EMBEDDINGS_RESPONSE: EmbeddingsResponse = {
  data: [{ index: 0, embedding: [0.1, -0.2, 0.3] }],
  usage: { prompt_tokens: 3, total_tokens: 3 },
  credits_charged: 1,
  balance: 4_999_999,
  request_id: 'req_fixture_3',
};

export const FIXTURE_TRANSCRIBE_RESPONSE: TranscribeResponse = {
  text: 'two coffees please',
  duration_seconds: 4.5,
  credits_charged: 4_500,
  balance: 4_995_500,
  request_id: 'req_fixture_4',
};

export const FIXTURE_USAGE: UsageResponse = {
  lines: [
    {
      id: 'led_1',
      type: 'settle',
      amount: -3_000,
      balance_after: 4_997_000,
      capability: 'chat',
      model: 'flo-chat-small',
      prompt_tokens: 20,
      completion_tokens: 5,
      status: 'ok',
      duration_ms: 850,
      request_id: 'req_fixture_1',
      created_at: '2026-01-15T10:05:00.000Z',
    },
    {
      id: 'led_0',
      type: 'grant',
      amount: 1_000_000,
      balance_after: 5_000_000,
      capability: null,
      model: null,
      prompt_tokens: null,
      completion_tokens: null,
      status: null,
      duration_ms: null,
      request_id: null,
      created_at: '2026-01-15T09:00:00.000Z',
    },
  ],
  next_cursor: null,
};

export const FIXTURE_CHECKOUT_RESPONSE: CheckoutResponse = {
  checkout_url: 'https://checkout.example.test/session/abc123',
  expires_at: '2026-01-15T11:00:00.000Z',
};

export const FIXTURE_REDEEM_RESPONSE: RedeemResponse = { credited: 500_000, balance: 5_500_000 };

/** One error body per code, with the extra fields the code carries. */
export const FIXTURE_ERRORS: Record<CreditsErrorCode, { status: number; body: unknown }> = {
  insufficient_credits: {
    status: CREDITS_ERROR_STATUS.insufficient_credits,
    body: buildCreditsError('insufficient_credits', 'Not enough credits', {
      balance: 10,
      required: 500,
    }),
  },
  credits_disabled: {
    status: CREDITS_ERROR_STATUS.credits_disabled,
    body: buildCreditsError('credits_disabled', 'Credits are disabled for this store'),
  },
  account_suspended: {
    status: CREDITS_ERROR_STATUS.account_suspended,
    body: buildCreditsError('account_suspended', 'Account suspended'),
  },
  model_unavailable: {
    status: CREDITS_ERROR_STATUS.model_unavailable,
    body: buildCreditsError('model_unavailable', 'Model unavailable'),
  },
  rate_limited: {
    status: CREDITS_ERROR_STATUS.rate_limited,
    body: buildCreditsError('rate_limited', 'Slow down', { retry_after_seconds: 5 }),
  },
  upstream_error: {
    status: CREDITS_ERROR_STATUS.upstream_error,
    body: buildCreditsError('upstream_error', 'Upstream failed'),
  },
  bad_request: {
    status: CREDITS_ERROR_STATUS.bad_request,
    body: buildCreditsError('bad_request', 'Bad request'),
  },
  update_required: {
    status: CREDITS_ERROR_STATUS.update_required,
    body: buildCreditsError('update_required', 'Update FloCafe', { min_protocol: 2 }),
  },
};

/** Payloads each validator must reject. `validator` names a function in credits-protocol. */
export const FIXTURE_INVALID: { name: string; validator: string; payload: unknown }[] = [
  {
    name: 'balance as float',
    validator: 'validateCreditsBalance',
    payload: { ...FIXTURE_BALANCE, balance: 1.5 },
  },
  {
    name: 'balance negative',
    validator: 'validateCreditsBalance',
    payload: { ...FIXTURE_BALANCE, balance: -1 },
  },
  {
    name: 'balance missing as_of',
    validator: 'validateCreditsBalance',
    payload: { ...FIXTURE_BALANCE, as_of: 'nope' },
  },
  {
    name: 'balance bad grant state',
    validator: 'validateCreditsBalance',
    payload: { ...FIXTURE_BALANCE, welcome_grant: { state: 'x', amount: null } },
  },
  {
    name: 'catalog models not array',
    validator: 'validateCreditsCatalog',
    payload: { models: {}, as_of: AS_OF },
  },
  {
    name: 'catalog bad capability',
    validator: 'validateCreditsCatalog',
    payload: { models: [{ ...FIXTURE_CATALOG.models[0], capabilities: ['video'] }], as_of: AS_OF },
  },
  {
    name: 'chat without messages',
    validator: 'validateChatRequest',
    payload: { model: 'm', messages: [] },
  },
  {
    name: 'chat bad role',
    validator: 'validateChatRequest',
    payload: { model: 'm', messages: [{ role: 'god', content: 'x' }] },
  },
  {
    name: 'chat stream false',
    validator: 'validateChatRequest',
    payload: { ...FIXTURE_CHAT_REQUEST, stream: false },
  },
  {
    name: 'final without usage',
    validator: 'validateChatFinalEvent',
    payload: { credits_charged: 1, balance: 1, finish_reason: 'stop', request_id: 'r' },
  },
  {
    name: 'final float charge',
    validator: 'validateChatFinalEvent',
    payload: { ...FIXTURE_CHAT_FINAL, credits_charged: 0.5 },
  },
  { name: 'image without prompt', validator: 'validateImageRequest', payload: { model: 'm' } },
  {
    name: 'image response empty b64',
    validator: 'validateImageResponse',
    payload: { ...FIXTURE_IMAGE_RESPONSE, data: [{ b64_json: '', mime_type: 'image/png' }] },
  },
  {
    name: 'embeddings empty input',
    validator: 'validateEmbeddingsRequest',
    payload: { model: 'm', input: [] },
  },
  {
    name: 'embeddings non-finite vector',
    validator: 'validateEmbeddingsResponse',
    payload: { ...FIXTURE_EMBEDDINGS_RESPONSE, data: [{ index: 0, embedding: ['a'] }] },
  },
  {
    name: 'transcribe too long',
    validator: 'validateTranscribeRequest',
    payload: { model: 'm', audio_base64: 'AA==', mime_type: 'audio/webm', duration_seconds: 61 },
  },
  {
    name: 'transcribe response without text',
    validator: 'validateTranscribeResponse',
    payload: { ...FIXTURE_TRANSCRIBE_RESPONSE, text: 1 },
  },
  {
    name: 'usage bad type',
    validator: 'validateUsageResponse',
    payload: { lines: [{ ...FIXTURE_USAGE.lines[0], type: 'steal' }], next_cursor: null },
  },
  {
    name: 'checkout http url',
    validator: 'validateCheckoutResponse',
    payload: { ...FIXTURE_CHECKOUT_RESPONSE, checkout_url: 'http://insecure.example.test' },
  },
  {
    name: 'checkout lower-case currency',
    validator: 'validateCheckoutRequest',
    payload: { package_id: 'p', currency: 'usd' },
  },
  { name: 'redeem empty code', validator: 'validateRedeemRequest', payload: { code: '' } },
  {
    name: 'redeem float credit',
    validator: 'validateRedeemResponse',
    payload: { credited: 1.2, balance: 1 },
  },
  {
    name: 'error unknown code',
    validator: 'validateCreditsErrorBody',
    payload: { error: { code: 'teapot', message: 'x' } },
  },
];
