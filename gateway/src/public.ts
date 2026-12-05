/**
 * What a store's customers reach on its own domain: the ordering page, the
 * public JSON it calls, product photos, and order tracking. The gateway never
 * prices an order; it checks the shape of a request, rate-limits it, and hands
 * it to the POS, which decides.
 */
import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import {
  CHANNEL_LIMITS,
  MANUAL_REFERENCE_PATTERN,
  type ChannelOrderSubmission,
  type ManualPaymentInstructions,
} from '../../shared/channel-orders';
import type { PublicMenu, PublicProduct, SubmitReply } from '../../shared/gateway-protocol';
import { ASSIST_KINDS, TABLE_QR_TOKEN_PATTERN, type AssistKind } from '../../shared/table-qr';
import { HttpError, fail, readBody, send } from './http';
import type { Hub } from './hub';
import { RequestFailed } from './hub';
import { RateLimiter } from './limits';
import type { StoreRecord } from './store';

const BODY_LIMIT = 64 * 1024;
const REF_PATTERN = /^[A-Za-z0-9_-]{16,64}$/;
const ID_PATTERN = /^[A-Za-z0-9_.:-]{1,100}$/;
const ORDER_TOKEN_PATTERN = TABLE_QR_TOKEN_PATTERN;
const TRACK_MS = 48 * 3_600_000;
const FREE_ORDER_WINDOW_MS = 3_600_000;
const UNCERTAIN_SUBMISSION_MS = FREE_ORDER_WINDOW_MS;
const SUBMIT_COOLDOWN_MS = 15_000;
const ASSIST_COOLDOWN_MS = 60_000;
const TERMINAL_STATUSES = new Set(['completed', 'rejected', 'expired', 'cancelled']);
const MAX_REGISTRY = 20_000;
const MAX_MANUAL_PAYMENTS = 500;
const IMAGE_CACHE_BYTES = 64 * 1024 * 1024;
const IMAGE_TYPES = new Set(['image/webp', 'image/png', 'image/jpeg']);
const LANGUAGE_FILE = /^[a-z]{2,3}(-[a-z]{2,4})?$/;

const PAGE_HEADERS = {
  'Content-Security-Policy':
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'Cache-Control': 'no-store',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
};

/** The reasons a POS refuses an order, with the status a customer's browser gets. */
const REFUSALS: Record<string, number> = {
  ordering_paused: 409,
  ordering_unavailable: 409,
  table_unavailable: 409,
  table_busy: 429,
  inbox_full: 429,
  product_unavailable: 409,
  addon_unavailable: 409,
  invalid_items: 400,
  invalid_order_type: 400,
  contact_required: 400,
  invalid_source: 400,
  invalid_table: 400,
  invalid_reference: 400,
  invalid_payment_method: 400,
  invalid_payment_intent: 400,
  reference_in_use: 409,
  reference_already_sent: 409,
  payment_not_open: 409,
  pay_now_unavailable: 409,
};

type TokenEntry = { kind: 'table' | 'counter'; tableId: string | null; label: string };
type Index = {
  version: number;
  menu: PublicMenu;
  tokens: Map<string, TokenEntry>;
  products: Map<string, PublicProduct>;
};

/** What the POS returned for a payment, kept so a resent submission shows the same checkout. */
type PaymentReply = Pick<SubmitReply, 'checkout_url' | 'expires_at' | 'manual_payment'>;

type SubmitOutcome =
  | { ok: true; id: string; duplicate: boolean; payment: PaymentReply }
  | { ok: false; status: number; code: string };

type RefEntry = {
  id: string;
  at: number;
  fingerprint: string;
  submission: ChannelOrderSubmission | null;
  committed: boolean;
  uncertain: boolean;
  inFlight: Promise<SubmitOutcome> | null;
  payment: PaymentReply;
};

type Registry = {
  refs: Map<string, RefEntry>;
  orders: Map<string, { tableId: string | null; tokenHash: string; at: number }>;
  /** Instructions a customer may reopen after a reload; bounded because each holds a QR image. */
  manual: Map<string, ManualPaymentInstructions>;
  lastSubmit: Map<string, number>;
  lastAssist: Map<string, number>;
  freeReservations: Map<string, number>;
};

type Cached = { type: string; data: Buffer };

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const newId = () => randomBytes(16).toString('base64url');

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function text(value: unknown, max: number): string | null | undefined {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || value.length > max) return undefined;
  return value.trim() || null;
}

/** Fields a customer may send for each line. A price or a name is never among them. */
function parseItems(value: unknown): ChannelOrderSubmission['items'] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > CHANNEL_LIMITS.items) {
    return null;
  }
  const items: ChannelOrderSubmission['items'] = [];
  for (const raw of value) {
    if (!isObject(raw)) return null;
    for (const key of Object.keys(raw)) {
      if (
        !['product_id', 'variant_id', 'quantity', 'special_instructions', 'addons'].includes(key)
      ) {
        return null;
      }
    }
    const quantity = raw.quantity;
    if (
      typeof raw.product_id !== 'string' ||
      !ID_PATTERN.test(raw.product_id) ||
      typeof quantity !== 'number' ||
      !Number.isInteger(quantity) ||
      quantity < 1 ||
      quantity > CHANNEL_LIMITS.quantity
    ) {
      return null;
    }
    if (
      raw.variant_id != null &&
      (typeof raw.variant_id !== 'string' || !ID_PATTERN.test(raw.variant_id))
    ) {
      return null;
    }
    const instructions = text(raw.special_instructions, CHANNEL_LIMITS.text);
    if (instructions === undefined) return null;
    const addons: { id: string; quantity?: number }[] = [];
    if (raw.addons !== undefined) {
      if (!Array.isArray(raw.addons) || raw.addons.length > CHANNEL_LIMITS.addonsPerItem)
        return null;
      for (const addon of raw.addons) {
        if (!isObject(addon) || typeof addon.id !== 'string' || !ID_PATTERN.test(addon.id))
          return null;
        for (const key of Object.keys(addon)) if (key !== 'id' && key !== 'quantity') return null;
        const amount = addon.quantity ?? 1;
        if (typeof amount !== 'number' || !Number.isInteger(amount) || amount < 1 || amount > 99) {
          return null;
        }
        addons.push({ id: addon.id, quantity: amount });
      }
    }
    items.push({
      product_id: raw.product_id,
      variant_id: (raw.variant_id as string | null | undefined) ?? null,
      quantity,
      special_instructions: instructions,
      addons,
    });
  }
  return items;
}

export class PublicSite {
  private readonly registries = new Map<string, Registry>();
  private readonly indexes = new Map<string, Index>();
  private readonly images = new Map<string, Cached>();
  private readonly fetching = new Map<string, Promise<Cached | null>>();
  private imageBytes = 0;
  private readonly files = new Map<string, Buffer>();
  private readonly orderHits: RateLimiter;
  private readonly freeOrders: RateLimiter;
  private readonly freeOrderLimit: number;
  private readonly isFree: (store: StoreRecord) => boolean;
  private readonly quoteHits = new RateLimiter(30, 60_000);
  private readonly assistHits = new RateLimiter(10, 60_000);
  private readonly lookupHits = new RateLimiter(60, 60_000);
  private readonly badCodes = new RateLimiter(30, 60_000);
  private readonly assetHits = new RateLimiter(600, 60_000);
  private readonly trackHits = new RateLimiter(120, 60_000);
  private readonly claimHits = new RateLimiter(10, 60_000);

  constructor(
    private readonly hub: Hub,
    private readonly siteDir: string,
    private readonly clock: () => number = Date.now,
    options: {
      ordersPerMinute?: number;
      freeOrdersPerHour?: number;
      isFree?: (store: StoreRecord) => boolean;
    } = {},
  ) {
    this.orderHits = new RateLimiter(options.ordersPerMinute ?? 6, 60_000);
    this.freeOrderLimit = options.freeOrdersPerHour ?? 30;
    this.freeOrders = new RateLimiter(this.freeOrderLimit, FREE_ORDER_WINDOW_MS, this.clock);
    this.isFree = options.isFree ?? (() => false);
  }

  /** Forgets everything held for a store that was revoked. */
  forget(storeId: string): void {
    this.registries.delete(storeId);
    this.indexes.delete(storeId);
    for (const key of [...this.images.keys()]) {
      if (key.startsWith(`${storeId}:`)) this.deleteImage(key);
    }
  }

  /** Answers a request that belongs to the ordering page. Returns false for anything else. */
  async serve(
    request: IncomingMessage,
    response: ServerResponse,
    url: URL,
    store: StoreRecord,
    ip: string,
  ): Promise<boolean> {
    const method = request.method ?? 'GET';
    const pathname = url.pathname;
    if (method === 'GET' && (pathname === '/' || /^\/[to]\/[A-Za-z0-9_-]{22}$/.test(pathname))) {
      this.page(response);
      return true;
    }
    if (method === 'GET' && pathname.startsWith('/assets/')) {
      if (!this.assetHits.hit(ip)) return (fail(response, 429, 'rate_limited'), true);
      this.asset(response, pathname.slice('/assets/'.length));
      return true;
    }
    if (!pathname.startsWith('/api/v1/')) return false;
    const route = pathname.slice('/api/v1/'.length);
    if (method === 'GET' && route.startsWith('images/')) {
      if (!this.assetHits.hit(ip)) return (fail(response, 429, 'rate_limited'), true);
      await this.image(response, store, route.slice('images/'.length), url);
      return true;
    }
    if (method === 'GET' && route.startsWith('table/')) {
      this.table(response, store, route.slice('table/'.length), ip);
      return true;
    }
    if (method === 'GET' && route.startsWith('orders/')) {
      if (!this.trackHits.hit(ip)) return (fail(response, 429, 'rate_limited'), true);
      this.track(response, store, route.slice('orders/'.length));
      return true;
    }
    if (method === 'POST') {
      if (route === 'quote') return (await this.quote(request, response, store, ip), true);
      if (route === 'orders') return (await this.submit(request, response, store, ip), true);
      if (route === 'assist') return (await this.assist(request, response, store, ip), true);
      const claim = /^orders\/([A-Za-z0-9_-]{22})\/payment$/.exec(route);
      if (claim) return (await this.claimPayment(request, response, store, ip, claim[1]), true);
      const nested = /^orders\/([A-Za-z0-9_-]{22})\/assist$/.exec(route);
      if (nested) return (await this.assist(request, response, store, ip, nested[1]), true);
    }
    return false;
  }

  // ── Files ─────────────────────────────────────────────────────────────────

  private file(name: string): Buffer | null {
    const cached = this.files.get(name);
    if (cached) return cached;
    const resolved = path.resolve(this.siteDir, name);
    if (!resolved.startsWith(path.resolve(this.siteDir) + path.sep)) return null;
    try {
      const data = fs.readFileSync(resolved);
      this.files.set(name, data);
      return data;
    } catch {
      return null;
    }
  }

  private page(response: ServerResponse): void {
    const html = this.file('index.html');
    if (!html) return fail(response, 503, 'site_unavailable');
    response.writeHead(200, {
      ...PAGE_HEADERS,
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Length': html.length,
    });
    response.end(html);
  }

  private asset(response: ServerResponse, name: string): void {
    let type: string | null = null;
    let file = '';
    if (name === 'order.js') {
      type = 'text/javascript; charset=utf-8';
      file = 'order.js';
    } else if (name === 'order.css') {
      type = 'text/css; charset=utf-8';
      file = 'order.css';
    } else {
      const match = /^i18n\/([a-z]{2,3}(?:-[a-z]{2,4})?)\.json$/.exec(name);
      if (match && LANGUAGE_FILE.test(match[1])) {
        type = 'application/json; charset=utf-8';
        file = `i18n/${match[1]}.json`;
      }
    }
    const data = type ? this.file(file) : null;
    if (!type || !data) return fail(response, 404, 'not_found');
    response.writeHead(200, {
      'Content-Type': type,
      'Content-Length': data.length,
      'Cache-Control': 'public, max-age=300',
      'X-Content-Type-Options': 'nosniff',
    });
    response.end(data);
  }

  // ── State ─────────────────────────────────────────────────────────────────

  private registry(storeId: string): Registry {
    let registry = this.registries.get(storeId);
    if (!registry) {
      registry = {
        refs: new Map(),
        orders: new Map(),
        manual: new Map(),
        lastSubmit: new Map(),
        lastAssist: new Map(),
        freeReservations: new Map(),
      };
      this.registries.set(storeId, registry);
    }
    return registry;
  }

  private activeFreeReservations(registry: Registry, now: number): number {
    for (const [id, at] of registry.freeReservations) {
      if (now - at >= FREE_ORDER_WINDOW_MS) registry.freeReservations.delete(id);
    }
    return registry.freeReservations.size;
  }

  private prune(registry: Registry): void {
    const now = this.clock();
    const limit = now - TRACK_MS;
    for (const entry of registry.refs.values()) {
      if (!entry.inFlight && entry.submission && now - entry.at >= UNCERTAIN_SUBMISSION_MS) {
        entry.submission = null;
      }
    }
    if (registry.refs.size >= MAX_REGISTRY) {
      for (const [key, entry] of registry.refs) {
        if (!entry.inFlight && entry.at < limit) registry.refs.delete(key);
      }
      for (const [key, entry] of registry.refs) {
        if (registry.refs.size < MAX_REGISTRY) break;
        if (!entry.inFlight) registry.refs.delete(key);
      }
    }
    if (registry.orders.size >= MAX_REGISTRY) {
      for (const [key, entry] of registry.orders) {
        if (entry.at < limit) registry.orders.delete(key);
      }
      while (registry.orders.size >= MAX_REGISTRY) {
        const oldest = registry.orders.keys().next().value;
        if (oldest === undefined) break;
        registry.orders.delete(oldest);
      }
    }
    for (const map of [registry.lastSubmit, registry.lastAssist]) {
      if (map.size > MAX_REGISTRY) map.clear();
    }
    this.activeFreeReservations(registry, now);
  }

  /** The lookup tables for the menu the POS last sent, rebuilt when the menu changes. */
  private index(store: StoreRecord): Index | null {
    const replica = this.hub.replica(store.id);
    if (!replica.menu) return null;
    const known = this.indexes.get(store.id);
    if (known && known.version === replica.menuVersion && known.menu === replica.menu) return known;
    const tokens = new Map<string, TokenEntry>();
    for (const table of replica.menu.tables) {
      if (table.token_hash) {
        tokens.set(table.token_hash, { kind: 'table', tableId: table.id, label: table.label });
      }
    }
    if (replica.menu.store.counter_token_hash && replica.menu.store.ordering.counter) {
      tokens.set(replica.menu.store.counter_token_hash, {
        kind: 'counter',
        tableId: null,
        label: '',
      });
    }
    const index: Index = {
      version: replica.menuVersion,
      menu: replica.menu,
      tokens,
      products: new Map(replica.menu.products.map((product) => [product.id, product])),
    };
    this.indexes.set(store.id, index);
    return index;
  }

  /** The code in a request, or a refusal. Unknown codes are counted against the caller. */
  private resolveCode(
    response: ServerResponse,
    store: StoreRecord,
    token: unknown,
    ip: string,
  ): { index: Index; entry: TokenEntry; hash: string } | null {
    if (this.badCodes.blocked(ip)) return (fail(response, 429, 'rate_limited'), null);
    const index = this.index(store);
    if (!index) return (fail(response, 503, 'menu_unavailable'), null);
    const valid = typeof token === 'string' && TABLE_QR_TOKEN_PATTERN.test(token);
    const hash = valid ? sha256(token) : '';
    const entry = index.tokens.get(hash);
    if (!entry) {
      this.badCodes.hit(ip);
      fail(response, 404, 'unknown_code');
      return null;
    }
    return { index, entry, hash };
  }

  /** Why ordering is closed right now, or null when it is open. */
  private closedReason(store: StoreRecord, index: Index): string | null {
    if (index.menu.store.ordering.mode === 'menu_only') return 'menu_only';
    if (!this.hub.connected(store.id)) return 'offline';
    const status = this.hub.replica(store.id).status;
    if (status.paused) return 'paused';
    if (!status.accepting) return 'closed';
    return null;
  }

  private async json(request: IncomingMessage): Promise<Record<string, unknown>> {
    const type = (request.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
    if (type !== 'application/json') throw new HttpError(415, 'unsupported_media_type');
    let body: unknown;
    try {
      body = JSON.parse((await readBody(request, BODY_LIMIT)).toString('utf8') || 'null');
    } catch (error) {
      if (error instanceof HttpError) throw error;
      throw new HttpError(400, 'invalid_json');
    }
    if (!isObject(body)) throw new HttpError(400, 'invalid_json');
    return body;
  }

  // ── Reading ───────────────────────────────────────────────────────────────

  private table(response: ServerResponse, store: StoreRecord, token: string, ip: string): void {
    if (!this.lookupHits.hit(ip)) return fail(response, 429, 'rate_limited');
    const found = this.resolveCode(response, store, token, ip);
    if (!found) return;
    const { index, entry } = found;
    const { ordering } = index.menu.store;
    send(response, 200, {
      kind: entry.kind,
      label: entry.label,
      closed: this.closedReason(store, index),
      call_waiter: entry.kind === 'table' && ordering.call_waiter,
      request_bill: entry.kind === 'table' && ordering.request_bill,
      ask_name: entry.kind === 'counter' || ordering.ask_name,
      ask_phone: ordering.ask_phone,
      name_required: entry.kind === 'counter',
      phone_required: entry.kind === 'counter' && ordering.ask_phone,
      pay_note: ordering.pay_note,
    });
  }

  private track(response: ServerResponse, store: StoreRecord, token: string): void {
    if (!ORDER_TOKEN_PATTERN.test(token)) return fail(response, 404, 'unknown_order');
    const replica = this.hub.replica(store.id);
    const registry = this.registry(store.id);
    const now = this.clock();
    let placed = registry.orders.get(token);
    if (placed && now - placed.at > TRACK_MS) {
      registry.orders.delete(token);
      placed = undefined;
    }
    let status = replica.orders.get(token);
    if (status) {
      const updated = Date.parse(status.updated_at);
      if (Number.isFinite(updated) && now - updated > TRACK_MS) {
        replica.orders.delete(token);
        status = undefined;
      }
    }
    if (!status && !placed) return fail(response, 404, 'unknown_order');
    const index = this.index(store);
    const tableActive =
      Boolean(placed?.tableId) &&
      Boolean(
        index?.menu.tables.some(
          (t) => t.id === placed!.tableId && t.token_hash && t.token_hash === placed!.tokenHash,
        ),
      );
    send(response, 200, {
      status: status?.status ?? 'received',
      reason: status?.reason ?? null,
      display_number: status?.display_number ?? null,
      order_number: status?.order_number ?? null,
      updated_at: status?.updated_at ?? null,
      connected: this.hub.connected(store.id),
      ...(registry.manual.get(token) && !['rejected', 'expired', 'cancelled'].includes(status?.status ?? '')
        ? { manual_payment: registry.manual.get(token) }
        : {}),
      can_assist: tableActive && (status === undefined || !TERMINAL_STATUSES.has(status.status)),
    });
  }

  private async image(
    response: ServerResponse,
    store: StoreRecord,
    id: string,
    url: URL,
  ): Promise<void> {
    if (!ID_PATTERN.test(id)) return fail(response, 404, 'not_found');
    const product = this.index(store)?.products.get(id);
    if (!product?.image_version) return fail(response, 404, 'not_found');
    const key = `${store.id}:${id}:${product.image_version}`;
    let image: Cached | null | undefined = this.images.get(key);
    if (!image) {
      let pending = this.fetching.get(key);
      if (!pending) {
        pending = this.fetchImage(store.id, id, product.image_version, key).finally(() =>
          this.fetching.delete(key),
        );
        this.fetching.set(key, pending);
      }
      try {
        image = await pending;
      } catch (error) {
        if (error instanceof RequestFailed) return fail(response, error.status, error.code);
        throw error;
      }
    }
    if (!image) return fail(response, 404, 'not_found');
    const current = url.searchParams.get('v') === product.image_version;
    response.writeHead(200, {
      'Content-Type': image.type,
      'Content-Length': image.data.length,
      'Cache-Control': current ? 'public, max-age=86400, immutable' : 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
    });
    response.end(image.data);
  }

  private async fetchImage(
    storeId: string,
    productId: string,
    version: string,
    key: string,
  ): Promise<Cached | null> {
    const reply = await this.hub.request(
      storeId,
      'image.get',
      { product_id: productId, version },
      8_000,
    );
    const payload = reply.payload as { content_type?: unknown; data_base64?: unknown } | undefined;
    if (
      !reply.ok ||
      typeof payload?.content_type !== 'string' ||
      !IMAGE_TYPES.has(payload.content_type) ||
      typeof payload.data_base64 !== 'string' ||
      payload.data_base64.length > 600_000
    ) {
      return null;
    }
    const data = Buffer.from(payload.data_base64, 'base64');
    if (data.length === 0 || data.length > 450_000) return null;
    this.images.set(key, { type: payload.content_type, data });
    this.imageBytes += data.length;
    while (this.imageBytes > IMAGE_CACHE_BYTES) {
      const oldest = this.images.keys().next().value;
      if (oldest === undefined) break;
      this.deleteImage(oldest);
    }
    return { type: payload.content_type, data };
  }

  private deleteImage(key: string): void {
    const cached = this.images.get(key);
    if (cached) this.imageBytes -= cached.data.length;
    this.images.delete(key);
  }

  // ── Writing ───────────────────────────────────────────────────────────────

  private async quote(
    request: IncomingMessage,
    response: ServerResponse,
    store: StoreRecord,
    ip: string,
  ): Promise<void> {
    if (!this.quoteHits.hit(ip)) return fail(response, 429, 'rate_limited');
    const body = await this.json(request);
    const found = this.resolveCode(response, store, body.token, ip);
    if (!found) return;
    const items = parseItems(body.items);
    if (!items) return fail(response, 400, 'invalid_items');
    const closed = this.closedReason(store, found.index);
    if (closed) return fail(response, 409, closed === 'offline' ? 'pos_offline' : closed);
    await this.relay(response, store, 'order.quote', {
      order_type: found.entry.kind === 'table' ? 'dine_in' : 'takeaway',
      items,
    });
  }

  private async submit(
    request: IncomingMessage,
    response: ServerResponse,
    store: StoreRecord,
    ip: string,
  ): Promise<void> {
    if (!this.orderHits.hit(ip)) return fail(response, 429, 'rate_limited');
    const body = await this.json(request);
    for (const key of Object.keys(body)) {
      if (!['token', 'client_ref', 'items', 'customer', 'note', 'payment_intent', 'manual_method_id'].includes(key)) {
        return fail(response, 400, 'invalid_request');
      }
    }
    const found = this.resolveCode(response, store, body.token, ip);
    if (!found) return;
    if (typeof body.client_ref !== 'string' || !REF_PATTERN.test(body.client_ref)) {
      return fail(response, 400, 'invalid_client_ref');
    }
    const items = parseItems(body.items);
    if (!items) return fail(response, 400, 'invalid_items');
    const note = text(body.note, CHANNEL_LIMITS.text);
    let name: string | null | undefined = null;
    let phone: string | null | undefined = null;
    if (body.customer !== undefined && body.customer !== null) {
      if (!isObject(body.customer)) return fail(response, 400, 'invalid_request');
      name = text(body.customer.name, CHANNEL_LIMITS.name);
      phone = text(body.customer.phone, CHANNEL_LIMITS.phone);
    }
    if (note === undefined || name === undefined || phone === undefined) {
      return fail(response, 400, 'invalid_request');
    }
    const paymentIntent = body.payment_intent ?? 'pay_later';
    if (paymentIntent !== 'pay_later' && paymentIntent !== 'pay_now') {
      return fail(response, 400, 'invalid_payment_intent');
    }
    const manualMethodId = body.manual_method_id;
    const payments = found.index.menu.store.payments;
    if (manualMethodId !== undefined) {
      if (
        paymentIntent !== 'pay_now' ||
        typeof manualMethodId !== 'string' ||
        !ID_PATTERN.test(manualMethodId) ||
        !(payments?.manual_methods ?? []).some((method) => method.id === manualMethodId)
      ) {
        return fail(response, 400, 'invalid_payment_method');
      }
    } else if (paymentIntent === 'pay_now' && !payments?.pay_now) {
      return fail(response, 409, 'pay_now_unavailable');
    }
    const { ordering } = found.index.menu.store;
    const counter = found.entry.kind === 'counter';
    const orderType = counter ? 'takeaway' : 'dine_in';
    const fingerprint = sha256(
      JSON.stringify({
        token_hash: found.hash,
        order_type: orderType,
        table_id: found.entry.tableId,
        customer: { name, phone },
        note,
        items,
        payment_intent: paymentIntent,
        manual_method_id: manualMethodId ?? null,
      }),
    );

    const registry = this.registry(store.id);
    const now = this.clock();
    const clientRef = body.client_ref;
    let known = registry.refs.get(clientRef);
    if (known && !known.inFlight && now - known.at > TRACK_MS) {
      registry.refs.delete(clientRef);
      known = undefined;
    }
    if (
      known &&
      !known.inFlight &&
      known.submission &&
      now - known.at >= UNCERTAIN_SUBMISSION_MS
    ) {
      known.submission = null;
    }
    const sameKnown = known && known.fingerprint === fingerprint ? known : undefined;
    if (known && !sameKnown) {
      return fail(response, 409, 'client_ref_conflict');
    }
    if (sameKnown?.committed) {
      return send(response, 201, {
        order_token: sameKnown.id,
        status: 'received',
        duplicate: true,
        ...sameKnown.payment,
      });
    }
    if (sameKnown?.inFlight) {
      const outcome = await sameKnown.inFlight;
      if (!outcome.ok) return fail(response, outcome.status, outcome.code);
      return send(response, 201, {
        order_token: outcome.id,
        status: 'received',
        duplicate: true,
        ...outcome.payment,
      });
    }
    if (!sameKnown && counter && (!name || (ordering.ask_phone && !phone))) {
      return fail(response, 400, 'contact_required');
    }
    const closed = this.closedReason(store, found.index);
    if (closed && (!sameKnown || closed === 'offline')) {
      return fail(response, 409, closed === 'offline' ? 'pos_offline' : closed);
    }

    const previous = registry.lastSubmit.get(found.hash) ?? 0;
    if (!sameKnown && now - previous < SUBMIT_COOLDOWN_MS) {
      return fail(response, 429, 'slow_down');
    }

    const id = sameKnown?.id ?? newId();
    const free = this.isFree(store);
    const activeReservations = this.activeFreeReservations(registry, now);
    const needsFreeSlot = free && !registry.freeReservations.has(id);
    if (
      needsFreeSlot &&
      this.freeOrders.count(store.id) + activeReservations >= this.freeOrderLimit
    ) {
      return fail(response, 429, 'plan_limit');
    }

    const submission: ChannelOrderSubmission = sameKnown?.submission ?? {
      gateway_order_id: id,
      source: 'qr',
      order_type: orderType,
      table_id: found.entry.tableId,
      customer: {
        name: counter || ordering.ask_name ? name : null,
        phone: counter || ordering.ask_phone ? phone : null,
      },
      note,
      items,
      payment_intent: paymentIntent,
      ...(typeof manualMethodId === 'string' ? { manual_method_id: manualMethodId } : {}),
    };

    this.prune(registry);
    const entry: RefEntry = sameKnown ?? {
      id,
      at: now,
      fingerprint,
      submission,
      committed: false,
      uncertain: false,
      inFlight: null,
      payment: {},
    };
    registry.refs.set(clientRef, entry);
    if (!sameKnown) registry.lastSubmit.set(found.hash, now);
    if (needsFreeSlot) registry.freeReservations.set(id, now);

    const run = (async (): Promise<SubmitOutcome> => {
      let reply;
      try {
        reply = await this.hub.request(store.id, 'order.submit', submission);
      } catch (error) {
        const unsent =
          error instanceof RequestFailed && error.code === 'pos_offline' && !entry.uncertain;
        if (unsent) {
          if (needsFreeSlot) registry.freeReservations.delete(id);
          if (!sameKnown) registry.refs.delete(clientRef);
          if (!sameKnown && registry.lastSubmit.get(found.hash) === now) {
            if (previous) registry.lastSubmit.set(found.hash, previous);
            else registry.lastSubmit.delete(found.hash);
          }
        } else {
          entry.uncertain = true;
        }
        if (error instanceof RequestFailed) {
          return { ok: false, status: error.status, code: error.code };
        }
        throw error;
      }
      if (!reply.ok) {
        const code = reply.error?.code ?? 'pos_error';
        const status = REFUSALS[code] ?? reply.error?.status ?? 502;
        const definitive = code in REFUSALS || (status >= 400 && status < 500);
        if (definitive && !entry.uncertain) {
          registry.freeReservations.delete(id);
          registry.refs.delete(clientRef);
          if (!sameKnown && registry.lastSubmit.get(found.hash) === now) {
            if (previous) registry.lastSubmit.set(found.hash, previous);
            else registry.lastSubmit.delete(found.hash);
          }
        } else if (!definitive) {
          entry.uncertain = true;
        }
        return { ok: false, status, code };
      }
      const result = reply.payload as SubmitReply | undefined;
      const duplicate = result?.duplicate === true;
      const wasReserved = registry.freeReservations.delete(id);
      if (free && (wasReserved || !duplicate)) {
        this.freeOrders.hit(store.id);
      }
      const payment: PaymentReply = {
        ...(result?.checkout_url ? { checkout_url: result.checkout_url } : {}),
        ...(result?.expires_at ? { expires_at: result.expires_at } : {}),
        ...(result?.manual_payment ? { manual_payment: result.manual_payment } : {}),
      };
      entry.committed = true;
      entry.uncertain = false;
      entry.submission = null;
      entry.payment = payment;
      registry.orders.set(id, { tableId: found.entry.tableId, tokenHash: found.hash, at: now });
      if (result?.manual_payment) this.rememberManual(registry, id, result.manual_payment);
      return { ok: true, id, duplicate, payment };
    })().finally(() => {
      entry.inFlight = null;
      if (entry.submission && this.clock() - entry.at >= UNCERTAIN_SUBMISSION_MS) {
        entry.submission = null;
      }
    });

    entry.inFlight = run;
    const outcome = await run;
    if (!outcome.ok) return fail(response, outcome.status, outcome.code);
    send(response, 201, {
      order_token: outcome.id,
      status: 'received',
      duplicate: outcome.duplicate,
      ...outcome.payment,
    });
  }

  private rememberManual(
    registry: Registry,
    token: string,
    payment: ManualPaymentInstructions,
  ): void {
    registry.manual.delete(token);
    registry.manual.set(token, payment);
    while (registry.manual.size > MAX_MANUAL_PAYMENTS) {
      const oldest = registry.manual.keys().next().value;
      if (oldest === undefined) break;
      registry.manual.delete(oldest);
    }
  }

  /** The customer says they paid. The POS records the claim; only staff can confirm it. */
  private async claimPayment(
    request: IncomingMessage,
    response: ServerResponse,
    store: StoreRecord,
    ip: string,
    orderToken: string,
  ): Promise<void> {
    if (!this.claimHits.hit(ip)) return fail(response, 429, 'rate_limited');
    const body = await this.json(request);
    for (const key of Object.keys(body)) {
      if (key !== 'reference') return fail(response, 400, 'invalid_request');
    }
    const registry = this.registry(store.id);
    const shown = registry.manual.get(orderToken);
    if (!shown) {
      this.badCodes.hit(ip);
      return fail(response, 404, 'unknown_order');
    }
    const reference =
      typeof body.reference === 'string' ? body.reference.trim().replace(/\s+/g, ' ') : '';
    if (!MANUAL_REFERENCE_PATTERN.test(reference)) return fail(response, 400, 'invalid_reference');
    let reply;
    try {
      reply = await this.hub.request(store.id, 'payment.claim', {
        gateway_order_id: orderToken,
        reference,
      });
    } catch (error) {
      if (error instanceof RequestFailed) return fail(response, error.status, error.code);
      throw error;
    }
    if (!reply.ok) {
      const code = reply.error?.code ?? 'pos_error';
      return fail(response, REFUSALS[code] ?? reply.error?.status ?? 502, code);
    }
    registry.manual.set(orderToken, { ...shown, claimed_reference: reference });
    send(response, 200, { claimed: true, reference });
  }

  private async assist(
    request: IncomingMessage,
    response: ServerResponse,
    store: StoreRecord,
    ip: string,
    orderToken?: string,
  ): Promise<void> {
    if (!this.assistHits.hit(ip)) return fail(response, 429, 'rate_limited');
    const body = await this.json(request);
    const kind = body.kind as AssistKind;
    if (!(ASSIST_KINDS as readonly unknown[]).includes(kind))
      return fail(response, 400, 'invalid_request');
    const index = this.index(store);
    if (!index) return fail(response, 503, 'menu_unavailable');
    const registry = this.registry(store.id);
    const now = this.clock();
    let tableId: string | null = null;
    let key = '';
    if (orderToken) {
      if (this.badCodes.blocked(ip)) return fail(response, 429, 'rate_limited');
      const placed = registry.orders.get(orderToken);
      if (!placed) {
        this.badCodes.hit(ip);
        return fail(response, 404, 'unknown_order');
      }
      if (now - placed.at > TRACK_MS) {
        registry.orders.delete(orderToken);
        return fail(response, 409, 'assist_unavailable');
      }
      if (!placed.tableId) return fail(response, 409, 'assist_unavailable');
      const status = this.hub.replica(store.id).orders.get(orderToken)?.status;
      if (status && TERMINAL_STATUSES.has(status)) {
        return fail(response, 409, 'assist_unavailable');
      }
      const table = index.menu.tables.find((t) => t.id === placed.tableId);
      if (!table?.token_hash || table.token_hash !== placed.tokenHash) {
        return fail(response, 409, 'assist_unavailable');
      }
      tableId = placed.tableId;
      key = `order:${tableId}:${kind}`;
    } else {
      const found = this.resolveCode(response, store, body.token, ip);
      if (!found) return;
      tableId = found.entry.tableId;
      key = `${found.hash}:${kind}`;
    }
    const offered =
      kind === 'call_waiter'
        ? index.menu.store.ordering.call_waiter
        : index.menu.store.ordering.request_bill;
    if (!tableId || !offered) return fail(response, 409, 'assist_unavailable');
    if (!this.hub.connected(store.id)) return fail(response, 503, 'pos_offline');
    const previousAssist = registry.lastAssist.get(key) ?? 0;
    if (now - previousAssist < ASSIST_COOLDOWN_MS) {
      return fail(response, 429, 'slow_down');
    }
    registry.lastAssist.set(key, now);
    let ok = false;
    try {
      ok = await this.relay(response, store, 'table.assist', {
        request_id: newId(),
        kind,
        table_id: tableId,
      });
      if (ok) registry.lastAssist.set(key, this.clock());
    } finally {
      if (!ok && registry.lastAssist.get(key) === now) {
        if (previousAssist) registry.lastAssist.set(key, previousAssist);
        else registry.lastAssist.delete(key);
      }
    }
  }

  /** Passes a request to the POS and answers with its reply. */
  private async relay(
    response: ServerResponse,
    store: StoreRecord,
    type: 'order.quote' | 'table.assist',
    payload: unknown,
  ): Promise<boolean> {
    let reply;
    try {
      reply = await this.hub.request(store.id, type, payload as never);
    } catch (error) {
      if (error instanceof RequestFailed) return (fail(response, error.status, error.code), false);
      throw error;
    }
    if (!reply.ok) {
      const code = reply.error?.code ?? 'pos_error';
      return (fail(response, REFUSALS[code] ?? reply.error?.status ?? 502, code), false);
    }
    send(response, 200, reply.payload ?? {});
    return true;
  }
}
