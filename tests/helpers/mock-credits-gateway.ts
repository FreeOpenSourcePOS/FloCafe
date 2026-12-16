/**
 * In-process credits gateway for tests. It listens on an ephemeral 127.0.0.1 port, verifies the
 * signed headers with the shared signer, and keeps a deterministic balance and ledger. It stores
 * no content. Amounts are synthetic: tokens and units are priced by the constants below.
 */
import * as http from 'node:http';
import type { AddressInfo } from 'node:net';
import { verifySignedHeaders } from '../../main/services/cloud-signer';
import {
  CREDITS_ERROR_STATUS,
  CREDITS_PATHS,
  CREDITS_PROTOCOL_HEADER,
  CREDITS_PROTOCOL_VERSION,
  buildCreditsError,
  encodeChatSseEvent,
  validateChatRequest,
  validateCheckoutRequest,
  validateEmbeddingsRequest,
  validateImageRequest,
  validateRedeemRequest,
  validateTranscribeRequest,
  type CreditsErrorBody,
  type CreditsErrorCode,
  type UsageLine,
  type Validation,
} from '../../shared/credits-protocol';
import { FIXTURE_BALANCE, FIXTURE_CATALOG } from '../../shared/credits-fixtures';
import { sha256Hex } from '../../main/services/cloud-signer';

export const MOCK_PRICES = {
  promptTokenMicros: 10,
  completionTokenMicros: 20,
  imageMicros: 40_000,
  embedTokenMicros: 1,
  audioSecondMicros: 1_000,
  defaultMaxTokens: 256,
} as const;

export type MockGatewayOptions = {
  apiKey?: string;
  initialBalance?: number;
  minProtocol?: number;
  rateLimit?: { max: number; windowMs: number };
  /** Delay between streamed chunks, to let a test abort mid-stream. */
  chunkDelayMs?: number;
  redeemCodes?: Record<string, number>;
  /** Fixed listen port, for a server that reads the gateway address at launch. */
  port?: number;
};

type Forced = {
  code: CreditsErrorCode;
  extra?: Omit<CreditsErrorBody['error'], 'code' | 'message'>;
  times: number;
};
type Stored = { bodyHash: string; status: number; contentType: string; payload: string };
type Internal = UsageLine & { holdId?: string };

/** A PNG signature followed by padding: enough for the POS to recognise an image. */
const PNG_B64 = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(24)]).toString(
  'base64',
);

const REPLY_WORDS = ['Hello', ' there', ', how', ' can', ' I', ' help?'];

export class MockCreditsGateway {
  readonly apiKey: string;
  readonly posHash = 'a'.repeat(64);
  balance: number;
  ledger: Internal[] = [];
  /** Requests as seen on the wire, after authentication. */
  requests: { method: string; path: string; idempotencyKey: string | null }[] = [];
  /** Hold and release lines carry no amount: `amount` is the change to the settled balance. */
  /** Number of upstream calls made, so tests can prove idempotent retries cost nothing. */
  upstreamCalls = 0;
  holds = new Map<string, number>();
  private server: http.Server | null = null;
  private nonces = new Set<string>();
  private idem = new Map<string, Stored>();
  private forced = new Map<string, Forced>();
  private redeemed = new Set<string>();
  private hits = new Map<string, number[]>();
  private seq = 0;
  private opts: MockGatewayOptions;
  enabled = true;
  /** Settles a chat that streams no text, to prove a charged empty answer is still recorded. */
  emptyReply = false;
  /** Sends 200 headers for the balance call and then stalls the body. */
  stallBalanceBody = false;
  /** Returns image bytes that are not an image, after the charge. */
  corruptImage = false;

  constructor(opts: MockGatewayOptions = {}) {
    this.opts = opts;
    this.apiKey = opts.apiKey ?? 'flo_test_api_key';
    this.balance = opts.initialBalance ?? FIXTURE_BALANCE.balance;
  }

  get url(): string {
    const addr = this.server?.address() as AddressInfo | null;
    if (!addr) throw new Error('mock gateway is not running');
    return `http://127.0.0.1:${addr.port}`;
  }

  async start(): Promise<void> {
    this.server = http.createServer((req, res) => {
      void this.handle(req, res).catch(() => {
        if (!res.headersSent) this.sendError(res, 'upstream_error', 'mock failure');
        else res.end();
      });
    });
    await new Promise<void>((resolve) =>
      this.server!.listen(this.opts.port ?? 0, '127.0.0.1', resolve),
    );
  }

  async stop(): Promise<void> {
    const server = this.server;
    this.server = null;
    if (!server) return;
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  /** Makes the next `times` requests to `path` (or `*`) fail with `code`. */
  fail(path: string, code: CreditsErrorCode, extra?: Forced['extra'], times = 1): void {
    this.forced.set(path, { code, extra, times });
  }

  clearFailures(): void {
    this.forced.clear();
  }

  private nextId(prefix: string): string {
    this.seq += 1;
    return `${prefix}_${this.seq}`;
  }

  private sendJson(
    res: http.ServerResponse,
    status: number,
    body: unknown,
    extra: Record<string, string> = {},
  ): void {
    res.writeHead(status, { 'Content-Type': 'application/json', ...extra });
    res.end(JSON.stringify(body));
  }

  private sendError(
    res: http.ServerResponse,
    code: CreditsErrorCode,
    message: string,
    extra: Omit<CreditsErrorBody['error'], 'code' | 'message'> = {},
    status: number = CREDITS_ERROR_STATUS[code],
  ): void {
    const headers: Record<string, string> = {};
    if (extra.retry_after_seconds !== undefined)
      headers['Retry-After'] = String(extra.retry_after_seconds);
    this.sendJson(res, status, buildCreditsError(code, message, extra), headers);
  }

  private append(line: Omit<Internal, 'id' | 'balance_after' | 'created_at'>): void {
    this.ledger.push({
      ...line,
      id: this.nextId('led'),
      balance_after: this.balance,
      created_at: new Date().toISOString(),
    });
  }

  private async readBody(req: http.IncomingMessage): Promise<string> {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      size += (chunk as Buffer).length;
      if (size > 20 * 1024 * 1024) throw new Error('too large');
      chunks.push(chunk as Buffer);
    }
    return Buffer.concat(chunks).toString('utf8');
  }

  private async handle(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const method = (req.method ?? 'GET').toUpperCase();
    const signedPath = req.url ?? '/';
    const path = signedPath.split('?')[0];
    const body = await this.readBody(req);

    // Authentication: signature, skew, replay.
    const check = verifySignedHeaders(req.headers, method, signedPath, body, this.apiKey);
    if (!check.ok) {
      return this.sendError(
        res,
        'bad_request',
        `signature rejected: ${(check as { reason: string }).reason}`,
        {},
        401,
      );
    }
    if (this.nonces.has(check.nonce)) {
      return this.sendError(res, 'bad_request', 'signature rejected: replayed nonce', {}, 401);
    }
    this.nonces.add(check.nonce);

    const protocol = Number(req.headers[CREDITS_PROTOCOL_HEADER.toLowerCase()]);
    const minProtocol = this.opts.minProtocol ?? 1;
    if (!Number.isInteger(protocol) || protocol < minProtocol) {
      return this.sendError(res, 'update_required', 'Update FloCafe to keep using credits', {
        min_protocol: minProtocol,
      });
    }

    const idemKey = (req.headers['idempotency-key'] as string | undefined) ?? null;
    this.requests.push({ method, path, idempotencyKey: idemKey });

    const forced = this.forced.get(path) ?? this.forced.get('*');
    if (forced && forced.times > 0) {
      forced.times -= 1;
      return this.sendError(res, forced.code, `forced ${forced.code}`, forced.extra);
    }

    if (this.opts.rateLimit) {
      const now = Date.now();
      const recent = (this.hits.get(check.posHash) ?? []).filter(
        (t) => now - t < this.opts.rateLimit!.windowMs,
      );
      if (recent.length >= this.opts.rateLimit.max) {
        return this.sendError(res, 'rate_limited', 'Too many requests', { retry_after_seconds: 1 });
      }
      recent.push(now);
      this.hits.set(check.posHash, recent);
    }
    if (!this.enabled && path !== CREDITS_PATHS.credits) {
      return this.sendError(res, 'credits_disabled', 'Credits are disabled for this store');
    }

    if (method === 'GET') return this.handleGet(path, signedPath, res);
    if (method !== 'POST') return this.sendError(res, 'bad_request', 'method not allowed', {}, 405);

    if (!idemKey || idemKey.length > 128) {
      return this.sendError(res, 'bad_request', 'Idempotency-Key header is required');
    }
    const bodyHash = sha256Hex(body);
    const prior = this.idem.get(idemKey);
    if (prior) {
      if (prior.bodyHash !== bodyHash) {
        return this.sendError(res, 'bad_request', 'Idempotency-Key reused with a different body');
      }
      res.writeHead(prior.status, {
        'Content-Type': prior.contentType,
        'Idempotent-Replay': 'true',
      });
      return void res.end(prior.payload);
    }

    let json: unknown;
    try {
      json = body ? JSON.parse(body) : {};
    } catch {
      return this.sendError(res, 'bad_request', 'Body is not JSON');
    }
    return this.handlePost(path, json, idemKey, bodyHash, req, res);
  }

  private handleGet(path: string, signedPath: string, res: http.ServerResponse): void {
    if (path === CREDITS_PATHS.credits) {
      if (this.stallBalanceBody) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.write('{"balance":');
        return;
      }
      const expiring = FIXTURE_BALANCE.expiring.map((e) => ({
        ...e,
        amount: Math.min(e.amount, this.balance),
      }));
      return this.sendJson(res, 200, {
        ...FIXTURE_BALANCE,
        balance: this.balance,
        expiring,
        enabled: this.enabled,
        min_protocol: this.opts.minProtocol ?? CREDITS_PROTOCOL_VERSION,
        as_of: new Date().toISOString(),
      });
    }
    if (path === CREDITS_PATHS.catalog) {
      return this.sendJson(res, 200, { ...FIXTURE_CATALOG, as_of: new Date().toISOString() });
    }
    if (path === CREDITS_PATHS.usage) {
      const params = new URL(signedPath, 'http://x').searchParams;
      const limit = Math.min(Math.max(Number(params.get('limit')) || 50, 1), 200);
      const from = params.get('from');
      const to = params.get('to');
      const visible = this.ledger
        .filter((l) => l.type !== 'hold' && l.type !== 'release')
        .filter((l) => (!from || l.created_at >= from) && (!to || l.created_at <= to))
        .reverse();
      const start = Number(params.get('cursor')) || 0;
      const page = visible.slice(start, start + limit).map(({ holdId: _h, ...line }) => line);
      const next = start + limit < visible.length ? String(start + limit) : null;
      return this.sendJson(res, 200, { lines: page, next_cursor: next });
    }
    return this.sendError(res, 'bad_request', 'unknown endpoint', {}, 404);
  }

  private reply(
    res: http.ServerResponse,
    idemKey: string,
    bodyHash: string,
    status: number,
    payload: unknown,
  ): void {
    const text = JSON.stringify(payload);
    this.idem.set(idemKey, { bodyHash, status, contentType: 'application/json', payload: text });
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(text);
  }

  private modelFor(id: string, capability: string): boolean {
    return FIXTURE_CATALOG.models.some(
      (m) => m.id === id && (m.capabilities as string[]).includes(capability),
    );
  }

  /** Holds `amount`, runs `work` (the upstream call), and settles the real cost. */
  private charge(
    res: http.ServerResponse,
    estimate: number,
    capability: UsageLine['capability'],
    model: string,
    fn: (hold: string) => { cost: number; done: (charged: number, balance: number) => void },
  ): void {
    if (this.balance < estimate) {
      return this.sendError(res, 'insufficient_credits', 'Not enough credits', {
        balance: this.balance,
        required: estimate,
      });
    }
    const holdId = this.nextId('hold');
    this.balance -= estimate;
    this.holds.set(holdId, estimate);
    this.append({
      type: 'hold',
      amount: 0,
      capability,
      model,
      prompt_tokens: null,
      completion_tokens: null,
      status: null,
      duration_ms: null,
      request_id: holdId,
    });
    this.upstreamCalls += 1;
    const { cost, done } = fn(holdId);
    this.settle(holdId, cost, capability, model, 'ok', null, null);
    done(cost, this.balance);
  }

  /** Settles `cost` against a hold and releases the difference. */
  private settle(
    holdId: string,
    cost: number,
    capability: UsageLine['capability'],
    model: string,
    status: 'ok' | 'aborted',
    promptTokens: number | null,
    completionTokens: number | null,
  ): void {
    const held = this.holds.get(holdId) ?? 0;
    this.holds.delete(holdId);
    const charged = Math.min(cost, held);
    const release = held - charged;
    this.balance += release;
    this.append({
      type: 'settle',
      amount: -charged,
      capability,
      model,
      prompt_tokens: promptTokens,
      completion_tokens: completionTokens,
      status,
      duration_ms: 1,
      request_id: holdId,
    });
    if (release > 0) {
      this.append({
        type: 'release',
        amount: 0,
        capability,
        model,
        prompt_tokens: null,
        completion_tokens: null,
        status: null,
        duration_ms: null,
        request_id: holdId,
      });
    }
  }

  private handlePost(
    path: string,
    json: unknown,
    idemKey: string,
    bodyHash: string,
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): void {
    const invalid = (v: Validation<unknown>): boolean => {
      if (v.ok) return false;
      this.sendError(res, 'bad_request', (v as { error: string }).error);
      return true;
    };
    const requestId = this.nextId('req');

    if (path === CREDITS_PATHS.chat) {
      const v = validateChatRequest(json);
      if (invalid(v) || !v.ok) return;
      if (!this.modelFor(v.value.model, 'chat')) {
        return this.sendError(res, 'model_unavailable', `Model ${v.value.model} is not available`);
      }
      const promptTokens = Math.ceil(JSON.stringify(v.value.messages).length / 4);
      const maxTokens = v.value.max_tokens ?? MOCK_PRICES.defaultMaxTokens;
      const estimate =
        promptTokens * MOCK_PRICES.promptTokenMicros +
        maxTokens * MOCK_PRICES.completionTokenMicros;
      return this.streamChat(
        res,
        req,
        v.value.model,
        promptTokens,
        maxTokens,
        estimate,
        idemKey,
        bodyHash,
        requestId,
      );
    }
    if (path === CREDITS_PATHS.images) {
      const v = validateImageRequest(json);
      if (invalid(v) || !v.ok) return;
      if (!this.modelFor(v.value.model, 'images'))
        return this.sendError(res, 'model_unavailable', 'Model unavailable');
      const count = v.value.n ?? 1;
      const cost = count * MOCK_PRICES.imageMicros;
      return this.charge(res, cost, 'images', v.value.model, () => ({
        cost,
        done: (charged, balance) =>
          this.reply(res, idemKey, bodyHash, 200, {
            data: Array.from({ length: count }, () => ({
              b64_json: this.corruptImage ? 'AAAA' : PNG_B64,
              mime_type: 'image/png',
            })),
            credits_charged: charged,
            balance,
            request_id: requestId,
          }),
      }));
    }
    if (path === CREDITS_PATHS.embeddings) {
      const v = validateEmbeddingsRequest(json);
      if (invalid(v) || !v.ok) return;
      if (!this.modelFor(v.value.model, 'embeddings'))
        return this.sendError(res, 'model_unavailable', 'Model unavailable');
      const tokens = v.value.input.reduce((n, s) => n + Math.ceil(s.length / 4), 0);
      const cost = tokens * MOCK_PRICES.embedTokenMicros;
      return this.charge(res, cost, 'embeddings', v.value.model, () => ({
        cost,
        done: (charged, balance) =>
          this.reply(res, idemKey, bodyHash, 200, {
            data: v.value.input.map((_s, index) => ({ index, embedding: [0.1, -0.2, 0.3] })),
            usage: { prompt_tokens: tokens, total_tokens: tokens },
            credits_charged: charged,
            balance,
            request_id: requestId,
          }),
      }));
    }
    if (path === CREDITS_PATHS.transcribe) {
      const v = validateTranscribeRequest(json);
      if (invalid(v) || !v.ok) return;
      if (!this.modelFor(v.value.model, 'transcribe'))
        return this.sendError(res, 'model_unavailable', 'Model unavailable');
      const cost = Math.ceil(v.value.duration_seconds * MOCK_PRICES.audioSecondMicros);
      return this.charge(res, cost, 'transcribe', v.value.model, () => ({
        cost,
        done: (charged, balance) =>
          this.reply(res, idemKey, bodyHash, 200, {
            text: 'two coffees please',
            duration_seconds: v.value.duration_seconds,
            credits_charged: charged,
            balance,
            request_id: requestId,
          }),
      }));
    }
    if (path === CREDITS_PATHS.checkout) {
      const v = validateCheckoutRequest(json);
      if (invalid(v) || !v.ok) return;
      if (!FIXTURE_BALANCE.packages.some((p) => p.id === v.value.package_id)) {
        return this.sendError(res, 'bad_request', 'Unknown package');
      }
      return this.reply(res, idemKey, bodyHash, 200, {
        checkout_url: `https://checkout.example.test/session/${requestId}`,
        expires_at: new Date(Date.now() + 3_600_000).toISOString(),
      });
    }
    if (path === CREDITS_PATHS.redeem) {
      const v = validateRedeemRequest(json);
      if (invalid(v) || !v.ok) return;
      const codes = this.opts.redeemCodes ?? { WELCOME500: 500_000 };
      const amount = codes[v.value.code];
      if (amount === undefined || this.redeemed.has(v.value.code)) {
        return this.sendError(res, 'bad_request', 'Code is not valid');
      }
      this.redeemed.add(v.value.code);
      this.balance += amount;
      this.append({
        type: 'promo',
        amount,
        capability: null,
        model: null,
        prompt_tokens: null,
        completion_tokens: null,
        status: null,
        duration_ms: null,
        request_id: requestId,
      });
      return this.reply(res, idemKey, bodyHash, 200, { credited: amount, balance: this.balance });
    }
    return this.sendError(res, 'bad_request', 'unknown endpoint', {}, 404);
  }

  private streamChat(
    res: http.ServerResponse,
    req: http.IncomingMessage,
    model: string,
    promptTokens: number,
    maxTokens: number,
    estimate: number,
    idemKey: string,
    bodyHash: string,
    requestId: string,
  ): void {
    if (this.balance < estimate) {
      return this.sendError(res, 'insufficient_credits', 'Not enough credits', {
        balance: this.balance,
        required: estimate,
      });
    }
    const holdId = this.nextId('hold');
    this.balance -= estimate;
    this.holds.set(holdId, estimate);
    this.append({
      type: 'hold',
      amount: 0,
      capability: 'chat',
      model,
      prompt_tokens: null,
      completion_tokens: null,
      status: null,
      duration_ms: null,
      request_id: holdId,
    });
    this.upstreamCalls += 1;

    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
    const words = this.emptyReply ? [] : REPLY_WORDS.slice(0, Math.max(1, maxTokens));
    let sent = 0;
    let finished = false;
    const costFor = (completion: number) =>
      promptTokens * MOCK_PRICES.promptTokenMicros + completion * MOCK_PRICES.completionTokenMicros;

    res.on('close', () => {
      if (finished) return;
      finished = true;
      this.settle(holdId, costFor(sent), 'chat', model, 'aborted', promptTokens, sent);
    });

    const step = () => {
      if (finished) return;
      if (sent < words.length) {
        const delta =
          sent === 0 ? { role: 'assistant', content: words[sent] } : { content: words[sent] };
        res.write(
          encodeChatSseEvent({
            event: 'chunk',
            data: { id: requestId, choices: [{ index: 0, delta }] },
          }),
        );
        sent += 1;
        setTimeout(step, this.opts.chunkDelayMs ?? 0);
        return;
      }
      finished = true;
      this.settle(holdId, costFor(sent), 'chat', model, 'ok', promptTokens, sent);
      const charged = costFor(sent);
      const finalEvent = {
        usage: {
          prompt_tokens: promptTokens,
          completion_tokens: sent,
          total_tokens: promptTokens + sent,
        },
        credits_charged: charged,
        balance: this.balance,
        finish_reason: 'stop',
        request_id: requestId,
      };
      const text =
        encodeChatSseEvent({ event: 'final', data: finalEvent }) +
        encodeChatSseEvent({ event: 'done', data: null });
      res.write(text);
      res.end();
      this.idem.set(idemKey, {
        bodyHash,
        status: 200,
        contentType: 'text/event-stream',
        payload: this.replayStream(requestId, words, text),
      });
    };
    void req;
    step();
  }

  /** What an idempotent retry of a finished chat gets back: the same stream, no new charge. */
  private replayStream(requestId: string, words: string[], tail: string): string {
    const chunks = words.map((w, i) =>
      encodeChatSseEvent({
        event: 'chunk',
        data: {
          id: requestId,
          choices: [
            { index: 0, delta: i === 0 ? { role: 'assistant', content: w } : { content: w } },
          ],
        },
      }),
    );
    return chunks.join('') + tail;
  }
}
