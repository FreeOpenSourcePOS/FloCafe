/**
 * Credits protocol contract: validators against the shared fixtures, the shared signer, and the mock
 * gateway (signatures, replay, idempotency, ledger arithmetic, every error code).
 *
 * Usage: tsx --tsconfig tests/tsconfig.json -r ./tests/register-tsx.cjs tests/credits-protocol.test.ts
 */
import { assertEqualOrThrow, assertOrThrow } from './helpers/test-setup';
import { MockCreditsGateway, MOCK_PRICES } from './helpers/mock-credits-gateway';
import { buildSignedHeaders } from '../main/services/cloud-signer';
import * as protocol from '../shared/credits-protocol';
import {
  CREDITS_ERROR_CODES,
  CREDITS_ERROR_STATUS,
  CREDITS_PATHS,
  CREDITS_PROTOCOL_VERSION,
  ChatSseParser,
  isUpdateRequired,
  parseCreditsError,
  validateChatFinalEvent,
  validateChatRequest,
  validateCheckoutResponse,
  validateCreditsBalance,
  validateCreditsCatalog,
  validateCreditsErrorBody,
  validateEmbeddingsResponse,
  validateImageResponse,
  validateRedeemResponse,
  validateTranscribeResponse,
  validateUsageResponse,
  type ChatStreamEvent,
} from '../shared/credits-protocol';
import * as fx from '../shared/credits-fixtures';

type Fn = (v: unknown) => protocol.Validation<unknown>;

async function call(
  gw: MockCreditsGateway,
  method: 'GET' | 'POST',
  path: string,
  body?: unknown,
  opts: {
    key?: string;
    idem?: string | null;
    protocolVersion?: number;
    headers?: Record<string, string>;
  } = {},
): Promise<Response> {
  const text = body === undefined ? '' : JSON.stringify(body);
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...buildSignedHeaders(opts.key ?? gw.apiKey, gw.posHash, method, path, text),
    [protocol.CREDITS_PROTOCOL_HEADER]: String(opts.protocolVersion ?? CREDITS_PROTOCOL_VERSION),
    ...opts.headers,
  };
  if (opts.idem !== null && method === 'POST')
    headers['Idempotency-Key'] = opts.idem ?? `k-${Math.random()}`;
  return fetch(`${gw.url}${path}`, { method, headers, body: method === 'POST' ? text : undefined });
}

async function readStream(res: Response): Promise<ChatStreamEvent[]> {
  const parser = new ChatSseParser();
  return parser.push(await res.text());
}

async function main(): Promise<void> {
  // ── Validators accept the fixtures ──
  const accepts: [string, Fn, unknown][] = [
    ['balance', validateCreditsBalance, fx.FIXTURE_BALANCE],
    ['catalog', validateCreditsCatalog, fx.FIXTURE_CATALOG],
    ['chat request', validateChatRequest, fx.FIXTURE_CHAT_REQUEST],
    ['chat final', validateChatFinalEvent, fx.FIXTURE_CHAT_FINAL],
    ['image', validateImageResponse, fx.FIXTURE_IMAGE_RESPONSE],
    ['embeddings', validateEmbeddingsResponse, fx.FIXTURE_EMBEDDINGS_RESPONSE],
    ['transcribe', validateTranscribeResponse, fx.FIXTURE_TRANSCRIBE_RESPONSE],
    ['usage', validateUsageResponse, fx.FIXTURE_USAGE],
    ['checkout', validateCheckoutResponse, fx.FIXTURE_CHECKOUT_RESPONSE],
    ['redeem', validateRedeemResponse, fx.FIXTURE_REDEEM_RESPONSE],
  ];
  for (const [name, validate, payload] of accepts) {
    const result = validate(payload);
    assertOrThrow(
      result.ok,
      `${name} fixture must validate: ${result.ok ? '' : (result as { error: string }).error}`,
    );
  }

  // ── Validators reject malformed payloads ──
  for (const bad of fx.FIXTURE_INVALID) {
    const validate = (protocol as unknown as Record<string, Fn>)[bad.validator];
    assertOrThrow(typeof validate === 'function', `unknown validator ${bad.validator}`);
    assertOrThrow(!validate(bad.payload).ok, `${bad.name} must be rejected`);
  }
  for (const nonObject of [null, 'x', 5, [], undefined]) {
    assertOrThrow(!validateCreditsBalance(nonObject).ok, 'non-object balance rejected');
    assertOrThrow(!validateChatRequest(nonObject).ok, 'non-object chat rejected');
  }

  // ── Error codes: one fixture each, status table, round trip ──
  assertEqualOrThrow(CREDITS_ERROR_STATUS.insufficient_credits, 402, 'insufficient_credits is 402');
  assertEqualOrThrow(CREDITS_ERROR_STATUS.rate_limited, 429, 'rate_limited is 429');
  assertEqualOrThrow(CREDITS_ERROR_STATUS.upstream_error, 502, 'upstream_error is 502');
  assertEqualOrThrow(CREDITS_ERROR_STATUS.credits_disabled, 403, 'credits_disabled is 403');
  assertEqualOrThrow(CREDITS_ERROR_STATUS.account_suspended, 403, 'account_suspended is 403');
  for (const code of CREDITS_ERROR_CODES) {
    const sample = fx.FIXTURE_ERRORS[code];
    assertOrThrow(sample !== undefined, `fixture for ${code}`);
    assertEqualOrThrow(sample.status, CREDITS_ERROR_STATUS[code], `${code} fixture status`);
    assertOrThrow(validateCreditsErrorBody(sample.body).ok, `${code} fixture validates`);
    const parsed = parseCreditsError(sample.status, sample.body);
    assertEqualOrThrow(parsed.code, code, `${code} parses back`);
  }
  assertEqualOrThrow(
    parseCreditsError(500, '<html>').code,
    'upstream_error',
    'unknown error shape',
  );
  assertOrThrow(
    isUpdateRequired(parseCreditsError(426, fx.FIXTURE_ERRORS.update_required.body)),
    'update_required',
  );
  assertOrThrow(isUpdateRequired(null, CREDITS_PROTOCOL_VERSION + 1), 'newer server minimum');
  assertOrThrow(!isUpdateRequired(null, CREDITS_PROTOCOL_VERSION), 'same version is fine');

  // ── SSE parsing, incremental and malformed ──
  const events = new ChatSseParser().push(fx.FIXTURE_CHAT_STREAM);
  assertEqualOrThrow(
    events.map((e) => e.event).join(','),
    'chunk,chunk,final,done',
    'fixture stream shape',
  );
  const split = new ChatSseParser();
  const out: ChatStreamEvent[] = [];
  for (let i = 0; i < fx.FIXTURE_CHAT_STREAM.length; i += 7)
    out.push(...split.push(fx.FIXTURE_CHAT_STREAM.slice(i, i + 7)));
  assertEqualOrThrow(out.length, 4, 'chunked delivery yields the same events');
  const crlf = fx.FIXTURE_CHAT_STREAM.replace(/\n/g, '\r\n');
  assertEqualOrThrow(
    new ChatSseParser()
      .push(crlf)
      .map((e) => e.event)
      .join(','),
    'chunk,chunk,final,done',
    'a CRLF stream parses whole',
  );
  // Every possible split point, including between "\r\n\r" and "\n", yields the same events.
  for (let cut = 1; cut < crlf.length; cut += 1) {
    const parser = new ChatSseParser();
    const seen = [...parser.push(crlf.slice(0, cut)), ...parser.push(crlf.slice(cut))];
    assertEqualOrThrow(
      seen.map((e) => e.event).join(','),
      'chunk,chunk,final,done',
      `a CRLF stream split at ${cut} keeps every frame`,
    );
  }
  let threw = false;
  try {
    new ChatSseParser().push('event: final\ndata: {"balance":1}\n\n');
  } catch {
    threw = true;
  }
  assertOrThrow(threw, 'a final event without usage is rejected');

  // ── Mock gateway ──
  const gw = new MockCreditsGateway({ initialBalance: 1_000_000 });
  await gw.start();
  try {
    // Signature
    const ok = await call(gw, 'GET', CREDITS_PATHS.credits);
    assertEqualOrThrow(ok.status, 200, 'signed GET accepted');
    const bal = validateCreditsBalance(await ok.json());
    assertOrThrow(bal.ok && bal.value.balance === 1_000_000, 'balance served');

    const bad = await call(gw, 'GET', CREDITS_PATHS.credits, undefined, { key: 'wrong-key' });
    assertEqualOrThrow(bad.status, 401, 'wrong key rejected');
    const unsigned = await fetch(`${gw.url}${CREDITS_PATHS.credits}`);
    assertEqualOrThrow(unsigned.status, 401, 'unsigned rejected');

    const replayHeaders = buildSignedHeaders(
      gw.apiKey,
      gw.posHash,
      'GET',
      CREDITS_PATHS.credits,
      '',
    );
    const first = await fetch(`${gw.url}${CREDITS_PATHS.credits}`, {
      headers: { ...replayHeaders, [protocol.CREDITS_PROTOCOL_HEADER]: '1' },
    });
    const second = await fetch(`${gw.url}${CREDITS_PATHS.credits}`, {
      headers: { ...replayHeaders, [protocol.CREDITS_PROTOCOL_HEADER]: '1' },
    });
    assertEqualOrThrow(first.status, 200, 'first use of a nonce passes');
    assertEqualOrThrow(second.status, 401, 'replayed nonce rejected');

    const tampered = buildSignedHeaders(
      gw.apiKey,
      gw.posHash,
      'POST',
      CREDITS_PATHS.redeem,
      '{"code":"A"}',
    );
    const tamperRes = await fetch(`${gw.url}${CREDITS_PATHS.redeem}`, {
      method: 'POST',
      headers: { ...tampered, 'Idempotency-Key': 't1', [protocol.CREDITS_PROTOCOL_HEADER]: '1' },
      body: '{"code":"B"}',
    });
    assertEqualOrThrow(tamperRes.status, 401, 'body tampering rejected');

    const wrongPath = buildSignedHeaders(gw.apiKey, gw.posHash, 'GET', CREDITS_PATHS.catalog, '');
    const wrongPathRes = await fetch(`${gw.url}${CREDITS_PATHS.credits}`, {
      headers: { ...wrongPath, [protocol.CREDITS_PROTOCOL_HEADER]: '1' },
    });
    assertEqualOrThrow(wrongPathRes.status, 401, 'signature is bound to the path');

    // Protocol version
    const old = await call(gw, 'GET', CREDITS_PATHS.catalog, undefined, { protocolVersion: 0 });
    assertEqualOrThrow(old.status, 426, 'too-old protocol gets 426');
    const catalog = validateCreditsCatalog(
      await (await call(gw, 'GET', CREDITS_PATHS.catalog)).json(),
    );
    assertOrThrow(catalog.ok, 'catalog validates');

    // Chat: stream, ledger, final event
    const chatReq = { ...fx.FIXTURE_CHAT_REQUEST, max_tokens: 64 };
    const chat = await call(gw, 'POST', CREDITS_PATHS.chat, chatReq, { idem: 'chat-1' });
    assertEqualOrThrow(chat.status, 200, 'chat streams');
    assertOrThrow(
      (chat.headers.get('content-type') ?? '').startsWith('text/event-stream'),
      'chat is SSE',
    );
    const stream = await readStream(chat);
    const final = stream.find((e) => e.event === 'final');
    assertOrThrow(final?.event === 'final', 'final event present');
    if (final?.event !== 'final') throw new Error('unreachable');
    assertEqualOrThrow(stream[stream.length - 1].event, 'done', 'stream ends with done');
    const { usage, credits_charged, balance } = final.data;
    const expected =
      usage.prompt_tokens * MOCK_PRICES.promptTokenMicros +
      usage.completion_tokens * MOCK_PRICES.completionTokenMicros;
    assertEqualOrThrow(credits_charged, expected, 'charge is the real cost, not the hold');
    assertEqualOrThrow(balance, 1_000_000 - expected, 'balance reflects the charge');
    assertEqualOrThrow(gw.balance, balance, 'gateway balance matches the event');
    assertEqualOrThrow(gw.holds.size, 0, 'no hold left open');
    const types = gw.ledger.map((l) => l.type).join(',');
    assertEqualOrThrow(types, 'hold,settle,release', 'hold, settle, release lines');
    assertEqualOrThrow(
      gw.ledger.reduce((n, l) => n + l.amount, 0),
      -expected,
      'ledger sums to the charge',
    );

    // Idempotent retry: same key and body replays, no second charge
    const upstreamBefore = gw.upstreamCalls;
    const retry = await call(gw, 'POST', CREDITS_PATHS.chat, chatReq, { idem: 'chat-1' });
    assertEqualOrThrow(retry.headers.get('idempotent-replay'), 'true', 'retry is a replay');
    const replayFinal = (await readStream(retry)).find((e) => e.event === 'final');
    assertOrThrow(
      replayFinal?.event === 'final' && replayFinal.data.credits_charged === expected,
      'replay carries the same charge',
    );
    assertEqualOrThrow(gw.upstreamCalls, upstreamBefore, 'retry makes no upstream call');
    assertEqualOrThrow(gw.balance, 1_000_000 - expected, 'retry costs nothing');
    const conflict = await call(
      gw,
      'POST',
      CREDITS_PATHS.chat,
      { ...chatReq, max_tokens: 65 },
      { idem: 'chat-1' },
    );
    assertEqualOrThrow(conflict.status, 400, 'same key with another body is rejected');
    const noKey = await call(gw, 'POST', CREDITS_PATHS.chat, chatReq, { idem: null });
    assertEqualOrThrow(noKey.status, 400, 'POST without an idempotency key is rejected');

    // Other capabilities
    const img = validateImageResponse(
      await (
        await call(
          gw,
          'POST',
          CREDITS_PATHS.images,
          { model: 'flo-image', prompt: 'a cup' },
          { idem: 'img-1' },
        )
      ).json(),
    );
    assertOrThrow(img.ok && img.value.credits_charged === MOCK_PRICES.imageMicros, 'image charged');
    const emb = validateEmbeddingsResponse(
      await (
        await call(
          gw,
          'POST',
          CREDITS_PATHS.embeddings,
          { model: 'flo-embed', input: ['abcd', 'efgh'] },
          { idem: 'emb-1' },
        )
      ).json(),
    );
    assertOrThrow(emb.ok && emb.value.data.length === 2, 'embeddings returned');
    const tr = validateTranscribeResponse(
      await (
        await call(
          gw,
          'POST',
          CREDITS_PATHS.transcribe,
          {
            model: 'flo-listen',
            audio_base64: 'AA==',
            mime_type: 'audio/webm',
            duration_seconds: 2,
          },
          { idem: 'tr-1' },
        )
      ).json(),
    );
    assertOrThrow(
      tr.ok && tr.value.credits_charged === 2 * MOCK_PRICES.audioSecondMicros,
      'transcribe charged',
    );
    const wrongModel = await call(
      gw,
      'POST',
      CREDITS_PATHS.images,
      { model: 'flo-chat-small', prompt: 'x' },
      { idem: 'img-2' },
    );
    assertEqualOrThrow(wrongModel.status, 404, 'a model without the capability is unavailable');
    assertEqualOrThrow(
      parseCreditsError(404, await wrongModel.json()).code,
      'model_unavailable',
      'model_unavailable code',
    );

    // Usage, redeem, checkout
    const usageRes = await call(gw, 'GET', `${CREDITS_PATHS.usage}?limit=2`);
    const usage2 = validateUsageResponse(await usageRes.json());
    assertOrThrow(
      usage2.ok && usage2.value.lines.length === 2 && usage2.value.next_cursor !== null,
      'usage pages',
    );
    const redeemed = validateRedeemResponse(
      await (
        await call(gw, 'POST', CREDITS_PATHS.redeem, { code: 'WELCOME500' }, { idem: 'rd-1' })
      ).json(),
    );
    assertOrThrow(redeemed.ok && redeemed.value.credited === 500_000, 'promo redeemed');
    const reuse = await call(
      gw,
      'POST',
      CREDITS_PATHS.redeem,
      { code: 'WELCOME500' },
      { idem: 'rd-2' },
    );
    assertEqualOrThrow(reuse.status, 400, 'a code redeems once');
    const co = validateCheckoutResponse(
      await (
        await call(
          gw,
          'POST',
          CREDITS_PATHS.checkout,
          { package_id: 'pkg_small', currency: 'USD' },
          { idem: 'co-1' },
        )
      ).json(),
    );
    assertOrThrow(co.ok, 'checkout url returned');

    // Insufficient credits (real hold check, not forced)
    const poor = new MockCreditsGateway({ initialBalance: 100 });
    await poor.start();
    try {
      const res = await call(poor, 'POST', CREDITS_PATHS.chat, chatReq, { idem: 'p-1' });
      assertEqualOrThrow(res.status, 402, 'short balance gets 402');
      const err = parseCreditsError(res.status, await res.json());
      assertEqualOrThrow(err.code, 'insufficient_credits', '402 code');
      assertEqualOrThrow(poor.balance, 100, 'a rejected request holds nothing');
    } finally {
      await poor.stop();
    }

    // Abort: only the usage incurred is charged
    const slow = new MockCreditsGateway({ initialBalance: 1_000_000, chunkDelayMs: 30 });
    await slow.start();
    try {
      const ctrl = new AbortController();
      const text = JSON.stringify(chatReq);
      const res = await fetch(`${slow.url}${CREDITS_PATHS.chat}`, {
        method: 'POST',
        signal: ctrl.signal,
        headers: {
          'Content-Type': 'application/json',
          ...buildSignedHeaders(slow.apiKey, slow.posHash, 'POST', CREDITS_PATHS.chat, text),
          'Idempotency-Key': 'ab-1',
          [protocol.CREDITS_PROTOCOL_HEADER]: '1',
        },
        body: text,
      });
      const reader = res.body!.getReader();
      await reader.read();
      ctrl.abort();
      await reader.cancel().catch(() => undefined);
      await new Promise((r) => setTimeout(r, 150));
      const settle = slow.ledger.find((l) => l.type === 'settle');
      assertOrThrow(settle?.status === 'aborted', 'aborted request is settled as aborted');
      assertOrThrow(
        slow.balance > 900_000 && slow.holds.size === 0,
        'abort releases the rest of the hold',
      );
    } finally {
      await slow.stop();
    }

    // Every error code can be forced and round-trips over HTTP
    for (const code of CREDITS_ERROR_CODES) {
      gw.fail('*', code);
      const res = await call(gw, 'GET', CREDITS_PATHS.credits);
      assertEqualOrThrow(res.status, CREDITS_ERROR_STATUS[code], `${code} status over HTTP`);
      const parsed = parseCreditsError(res.status, await res.json());
      assertEqualOrThrow(parsed.code, code, `${code} round-trips`);
    }
    gw.fail('*', 'rate_limited', { retry_after_seconds: 7 });
    const limited = await call(gw, 'GET', CREDITS_PATHS.credits);
    assertEqualOrThrow(limited.headers.get('retry-after'), '7', 'Retry-After header set');

    // Disabled store
    gw.enabled = false;
    const disabled = await call(gw, 'GET', CREDITS_PATHS.catalog);
    assertEqualOrThrow(disabled.status, 403, 'disabled store gets 403');
    const status = validateCreditsBalance(
      await (await call(gw, 'GET', CREDITS_PATHS.credits)).json(),
    );
    assertOrThrow(
      status.ok && !status.value.enabled,
      'balance endpoint still reports enabled=false',
    );
    gw.enabled = true;
  } finally {
    await gw.stop();
  }

  // Built-in rate limit
  const limitedGw = new MockCreditsGateway({ rateLimit: { max: 2, windowMs: 60_000 } });
  await limitedGw.start();
  try {
    await call(limitedGw, 'GET', CREDITS_PATHS.credits);
    await call(limitedGw, 'GET', CREDITS_PATHS.credits);
    const third = await call(limitedGw, 'GET', CREDITS_PATHS.credits);
    assertEqualOrThrow(third.status, 429, 'rate limit applies per account');
  } finally {
    await limitedGw.stop();
  }

  console.log('credits-protocol tests passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
