/**
 * The POS side of the ordering gateway protocol. The POS always dials out: it
 * holds one WebSocket to the gateway, answers the gateway's requests from an
 * allow-list, and tells the gateway about the menu, whether it is taking orders,
 * and what became of each order. Nothing here listens on a port.
 */
import { PARTNER_WEBHOOK_PREFIX } from '../../../shared/partners';
import { processPartnerWebhook } from '../partners/webhooks';
import { randomUUID } from 'node:crypto';
import { WebSocket, type RawData } from 'ws';
import { app } from 'electron';
import {
  GATEWAY_CAPABILITIES,
  GATEWAY_CONNECT_PATH,
  GATEWAY_LIMITS,
  GATEWAY_PROTOCOL_VERSION,
  isGatewayMessageType,
  parseFrame,
  replyError,
  replyOk,
  type ApiRequestPayload,
  type AssistRequest,
  type ConnectionState,
  type GatewayCapability,
  type GatewayStatus,
  type HelloPayload,
  type HelloReply,
  type PaymentClaimPayload,
  type ImageRequest,
  type PublicMenu,
  type QuoteRequest,
  type ReplyFrame,
  type RequestFrame,
  type StoreStatus,
  type TrackingStatus,
  type WebhookForwardPayload,
} from '../../../shared/gateway-protocol';
import type { ChannelOrderSubmission } from '../../../shared/channel-orders';
import { getDatabase, onDatabaseReplaced, withDatabaseRequest } from '../../db';
import { isDemoMode } from '../../demo/runtime';
import { isLocalDevelopmentUrl, publicLookup } from '../../security/outbound-url';
import {
  ChannelOrderError,
  expireChannelOrder,
  onChannelSettingsChanged,
  readChannelSettings,
  receiveChannelOrder,
} from '../channel-orders';
import { runAsChannel } from '../change-context';
import { emitDomainEvent, subscribeDomainEvents } from '../domain-events';
import { isOfflineMode, onOfflineModeDisabled, onOfflineModeEnabled } from '../offline-mode';
import { AssistError, receiveAssist } from '../table-assist';
import { isQrOrderingOpen, readOrderingSite } from '../table-qr';
import { ForwardError, forwardApiRequest } from './api-forward';
import { deleteCredential, readCredential, secureStorageAvailable } from './credential';
import { buildPublicMenu, diffMenu, readProductImage } from './menu';
import { quoteChannelOrder } from './quote';
import { normalizeGatewayUrl, readGatewaySettings } from './settings';
import {
  assertHostedCheckoutAvailable,
  createOnlineCheckout,
  hasBlockingPaymentAttempt,
  onlinePaymentSummary,
  processOnlinePaymentWebhook,
  reconcileOnlinePayments,
} from '../online-payments/lifecycle';
import { claimManualPayment, startManualPayment } from '../online-payments/manual';

const WATCH_MS = 30_000;
const MENU_DEBOUNCE_MS = 2_000;
const ORDER_DEBOUNCE_MS = 300;
const MENU_REFRESH_MS = 5 * 60_000;
const DISCONNECT_ALERT_GAP_MS = 5 * 60_000;
const SOURCES_FROM_GATEWAY = /^(qr|orderflow:[a-z0-9_-]{1,40})$/;
const MENU_EVENT =
  /^(menu\.|table\.(created|updated|archived|restored|deleted)$|inventory\.stock_changed$)/;
const ORDER_EVENT = /^(order\.|channel_order\.|bill\.paid$)/;

type Pending = { resolve: (reply: ReplyFrame) => void; timer: NodeJS.Timeout };

/** The websocket URL for a gateway address. */
export function connectUrl(gatewayUrl: string): string {
  const url = new URL(GATEWAY_CONNECT_PATH, gatewayUrl);
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
  return url.toString();
}

/** What the customer's tracking page shows for an inbox order and the order made from it. */
export function trackingStatus(row: {
  status: string;
  order_status: string | null;
}): TrackingStatus {
  if (row.status === 'pending_review') return 'received';
  if (row.status === 'rejected') return 'rejected';
  if (row.status === 'expired') return 'expired';
  switch (row.order_status) {
    case 'preparing':
      return 'preparing';
    case 'ready':
      return 'ready';
    case 'served':
    case 'completed':
      return 'completed';
    case 'cancelled':
      return 'cancelled';
    default:
      return 'accepted';
  }
}

/** A customer-page order needs an open code, and a counter order says who it is for. */
function checkQrSubmission(submission: ChannelOrderSubmission): void {
  if (submission.order_type === 'delivery') {
    throw new ChannelOrderError(400, 'invalid_order_type', 'The page does not take deliveries');
  }
  const dineIn = submission.order_type === 'dine_in';
  if (dineIn) {
    const active = getDatabase()
      .prepare('SELECT 1 FROM tables WHERE id = ? AND is_active = 1')
      .get(submission.table_id ?? '');
    if (!active)
      throw new ChannelOrderError(409, 'table_unavailable', 'The table is not available');
  }
  if (!isQrOrderingOpen(dineIn ? (submission.table_id ?? null) : null)) {
    throw new ChannelOrderError(409, 'ordering_unavailable', 'Ordering is not available here');
  }
  if (!dineIn) {
    const site = readOrderingSite();
    if (!submission.customer?.name || (site.ask_phone && !submission.customer.phone)) {
      throw new ChannelOrderError(400, 'contact_required', 'A name is needed for this order');
    }
  }
}

export class GatewayConnector {
  private socket: WebSocket | null = null;
  private state: ConnectionState = 'not_configured';
  private lastError: string | null = null;
  private lastHeartbeat: string | null = null;
  private attempts = 0;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private watchTimer: NodeJS.Timeout | null = null;
  private refreshTimer: NodeJS.Timeout | null = null;
  private silenceTimer: NodeJS.Timeout | null = null;
  private menuTimer: NodeJS.Timeout | null = null;
  private orderTimer: NodeJS.Timeout | null = null;
  private readonly pending = new Map<string, Pending>();
  private queue: Promise<unknown> = Promise.resolve();
  private view: { version: number; menu: PublicMenu } | null = null;
  private sentStatus: string | null = null;
  private lastDisconnectAlert = 0;
  private running = false;
  private unsubscribe: (() => void)[] = [];

  /** Starts watching for the conditions to connect. Nothing connects until the owner enrolls. */
  start(): void {
    if (this.running) return;
    this.running = true;
    this.unsubscribe = [
      onOfflineModeEnabled(() => this.reconcile()),
      onOfflineModeDisabled(() => this.reconcile()),
      onDatabaseReplaced(() => this.resume()),
      subscribeDomainEvents((event) => {
        if (MENU_EVENT.test(event.type)) this.scheduleMenu();
        if (ORDER_EVENT.test(event.type)) this.scheduleOrders();
      }),
      onChannelSettingsChanged(() => {
        this.enqueue(() => this.pushStatus(false));
        this.scheduleMenu();
      }),
    ];
    this.watchTimer = setInterval(() => this.reconcile(), WATCH_MS);
    this.watchTimer.unref?.();
    this.reconcile();
  }

  stop(): void {
    this.running = false;
    for (const off of this.unsubscribe) off();
    this.unsubscribe = [];
    for (const timer of [this.watchTimer, this.refreshTimer, this.menuTimer, this.orderTimer]) {
      if (timer) clearTimeout(timer);
    }
    this.watchTimer = this.refreshTimer = this.menuTimer = this.orderTimer = null;
    this.closeSocket('stopped');
  }

  /** Compares what should be true with what is, and connects or disconnects to match. */
  reconcile(): void {
    if (!this.running) return;
    const blocked = this.safeBlockedState();
    if (blocked) {
      this.closeSocket('blocked');
      this.state = blocked;
      return;
    }
    if (!this.socket && !this.reconnectTimer) this.connect();
  }

  /** Drops any prior connection and cached sync state so the next connect resyncs cleanly. */
  resume(): void {
    if (!this.running) return;
    this.view = null;
    this.sentStatus = null;
    this.closeSocket('resume');
    this.attempts = 0;
    this.reconcile();
  }

  /** While the database is unavailable, for example during a restore, nothing is configured. */
  private safeBlockedState(): ConnectionState | null {
    try {
      return this.blockedState();
    } catch {
      return 'not_configured';
    }
  }

  private blockedState(): ConnectionState | null {
    if (isDemoMode()) return 'demo';
    if (isOfflineMode()) return 'offline_mode';
    const settings = readGatewaySettings();
    if (!settings.url || !settings.domain || !settings.storeId) {
      if (readCredential()) deleteCredential();
      return 'not_configured';
    }
    if (!secureStorageAvailable()) return 'secure_storage_unavailable';
    const credential = readCredential();
    if (!credential || credential.storeId !== settings.storeId) return 'not_configured';
    return null;
  }

  status(): Pick<GatewayStatus, 'connection' | 'last_heartbeat' | 'last_error' | 'ordering'> {
    const blocked = this.running ? this.safeBlockedState() : 'not_configured';
    const connection = blocked ?? (this.socket ? this.state : 'disconnected');
    const ordering =
      connection !== 'connected' ? 'off' : readChannelSettings().paused ? 'paused' : 'accepting';
    return {
      connection,
      last_heartbeat: this.lastHeartbeat,
      last_error: this.lastError,
      ordering,
    };
  }

  // ── Connecting ────────────────────────────────────────────────────────────

  private connect(): void {
    const settings = readGatewaySettings();
    const credential = readCredential();
    if (!settings.url || !credential) return;
    const validUrl = normalizeGatewayUrl(settings.url);
    if (!validUrl) {
      this.fail('gateway_unreachable');
      return;
    }
    const local = isLocalDevelopmentUrl(new URL(validUrl), !app.isPackaged);
    this.state = 'connecting';
    let socket: WebSocket;
    try {
      socket = new WebSocket(connectUrl(validUrl), {
        headers: { Authorization: `Bearer ${credential.credential}` },
        handshakeTimeout: 10_000,
        maxPayload: GATEWAY_LIMITS.frameBytes,
        followRedirects: false,
        ...(local ? {} : { lookup: publicLookup }),
      });
    } catch {
      this.fail('gateway_unreachable');
      return;
    }
    this.socket = socket;
    socket.on('open', () => void this.onOpen(socket));
    socket.on('message', (data) => this.onMessage(socket, data));
    socket.on('unexpected-response', (request, response) => {
      this.lastError = response.statusCode === 401 ? 'gateway_rejected' : 'gateway_unreachable';
      response.resume();
      request.destroy();
      try {
        socket.terminate();
      } catch {
        /* already closed */
      }
      this.onClose(socket);
    });
    socket.on('error', () => {
      this.lastError ??= 'gateway_unreachable';
    });
    socket.on('close', () => this.onClose(socket));
  }

  private fail(code: string): void {
    this.lastError = code;
    this.socket = null;
    this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    if (!this.running || this.reconnectTimer) return;
    const { start, max } = GATEWAY_LIMITS.backoffMs;
    const rejected = this.lastError === 'gateway_rejected';
    const base = rejected ? max : Math.min(max, start * 2 ** Math.min(this.attempts, 10));
    this.attempts += 1;
    const delay = Math.round(base * (0.75 + Math.random() * 0.5));
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.reconcile();
    }, delay);
    this.reconnectTimer.unref?.();
  }

  private closeSocket(reason: string): void {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    if (this.silenceTimer) clearTimeout(this.silenceTimer);
    this.silenceTimer = null;
    if (this.refreshTimer) clearInterval(this.refreshTimer);
    this.refreshTimer = null;
    this.view = null;
    this.sentStatus = null;
    const socket = this.socket;
    this.socket = null;
    if (!socket) return;
    const wasConnected = this.state === 'connected';
    socket.removeAllListeners();
    socket.on('error', () => undefined);
    try {
      socket.terminate();
    } catch {
      /* already closed */
    }
    this.failPending(reason);
    if (wasConnected && reason !== 'stopped') this.announceDisconnect(false);
    this.state = 'disconnected';
  }

  private failPending(reason: string): void {
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer);
      entry.resolve(replyError('', 'disconnected', reason, 503));
    }
    this.pending.clear();
  }

  private onClose(socket: WebSocket): void {
    if (this.socket !== socket) return;
    const wasConnected = this.state === 'connected';
    this.socket = null;
    this.state = 'disconnected';
    if (this.silenceTimer) clearTimeout(this.silenceTimer);
    if (this.refreshTimer) clearInterval(this.refreshTimer);
    this.silenceTimer = this.refreshTimer = null;
    this.failPending('closed');
    if (wasConnected) this.announceDisconnect(true);
    this.scheduleReconnect();
  }

  private announceDisconnect(unexpected: boolean): void {
    if (!unexpected || Date.now() - this.lastDisconnectAlert < DISCONNECT_ALERT_GAP_MS) return;
    this.lastDisconnectAlert = Date.now();
    this.emit('gateway.disconnected');
  }

  private emit(type: 'gateway.connected' | 'gateway.disconnected'): void {
    void withDatabaseRequest(() => emitDomainEvent(type, {})).catch(() => undefined);
  }

  private armSilenceTimer(): void {
    if (this.silenceTimer) clearTimeout(this.silenceTimer);
    this.silenceTimer = setTimeout(() => this.socket?.terminate(), GATEWAY_LIMITS.silenceMs);
    this.silenceTimer.unref?.();
  }

  private async onOpen(socket: WebSocket): Promise<void> {
    this.armSilenceTimer();
    const hello: HelloPayload = {
      protocol: GATEWAY_PROTOCOL_VERSION,
      app_version: app.getVersion(),
      capabilities: this.capabilities(),
      menu_version: this.view?.version ?? null,
    };
    const reply = await this.ask('hello', hello);
    if (this.socket !== socket) return;
    if (!reply.ok) {
      this.lastError = 'gateway_rejected';
      socket.terminate();
      return;
    }
    const answer = reply.payload as HelloReply;
    this.state = 'connected';
    this.attempts = 0;
    this.lastError = null;
    this.stamp();
    this.emit('gateway.connected');
    this.refreshTimer = setInterval(() => this.scheduleMenu(), MENU_REFRESH_MS);
    this.refreshTimer.unref?.();
    this.sentStatus = null;
    if (answer.resync) {
      this.view = null;
      this.enqueue(() => this.forgetSyncedStatuses());
    }
    this.enqueue(async () => {
      await this.pushMenu();
      await this.pushStatus(true);
      await this.syncOrders();
      await reconcileOnlinePayments();
    });
  }

  private capabilities(): GatewayCapability[] {
    return GATEWAY_CAPABILITIES.filter((name) => name !== 'api' || readGatewaySettings().exposeApi);
  }

  // ── Frames ────────────────────────────────────────────────────────────────

  private stamp(): void {
    this.lastHeartbeat = new Date().toISOString();
  }

  private send(frame: unknown, target: WebSocket | null = this.socket): boolean {
    if (!target || this.socket !== target || target.readyState !== WebSocket.OPEN) return false;
    target.send(JSON.stringify(frame));
    return true;
  }

  private ask(type: string, payload: unknown): Promise<ReplyFrame> {
    const id = randomUUID();
    const frame: RequestFrame = { v: GATEWAY_PROTOCOL_VERSION, id, type, payload };
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        resolve(replyError(id, 'timeout', 'No reply', 504));
      }, GATEWAY_LIMITS.requestTimeoutMs);
      this.pending.set(id, { resolve, timer });
      if (!this.send(frame)) {
        clearTimeout(timer);
        this.pending.delete(id);
        resolve(replyError(id, 'disconnected', 'Not connected', 503));
      }
    });
  }

  private onMessage(socket: WebSocket, data: RawData): void {
    if (this.socket !== socket) return;
    this.armSilenceTimer();
    this.stamp();
    const frame = parseFrame(data.toString());
    if (!frame) {
      socket.close(1008, 'invalid frame');
      return;
    }
    if (frame.type === 'reply') {
      const reply = frame as ReplyFrame;
      const entry = this.pending.get(reply.re);
      if (!entry) return;
      clearTimeout(entry.timer);
      this.pending.delete(reply.re);
      entry.resolve(reply);
      return;
    }
    const request = frame as RequestFrame;
    void this.answer(request).then((reply) => this.send(reply, socket));
  }

  private async answer(request: RequestFrame): Promise<ReplyFrame> {
    if (!isGatewayMessageType(request.type)) {
      return replyError(request.id, 'unknown_type', 'Unknown message type');
    }
    try {
      const payload = await withDatabaseRequest(() => this.handle(request));
      return replyOk(request.id, payload);
    } catch (error) {
      if (error instanceof ChannelOrderError) {
        return replyError(request.id, error.code, error.message, error.statusCode);
      }
      if (error instanceof ForwardError) {
        return replyError(request.id, error.code, error.message, error.status);
      }
      if (error instanceof AssistError) {
        return replyError(request.id, error.code, error.message, error.statusCode);
      }
      return replyError(request.id, 'internal_error', 'The POS could not handle the request', 500);
    }
  }

  private async handle(request: RequestFrame): Promise<unknown> {
    switch (request.type) {
      case 'ping':
        return {};
      case 'order.quote':
        return quoteChannelOrder(request.payload as QuoteRequest);
      case 'order.submit': {
        const submission = request.payload as ChannelOrderSubmission;
        const source = typeof submission?.source === 'string' ? submission.source : '';
        if (!SOURCES_FROM_GATEWAY.test(source)) {
          throw new ChannelOrderError(400, 'invalid_source', 'source is not valid');
        }
        if (submission.payment_intent === 'pay_now' && !submission.manual_method_id) {
          try {
            assertHostedCheckoutAvailable();
          } catch {
            throw new ChannelOrderError(409, 'pay_now_unavailable', 'Pay now is unavailable');
          }
        }
        const { order, duplicate } = await runAsChannel(source, 'Online ordering', () =>
          receiveChannelOrder(submission, {
            viaGateway: true,
            checkNewOrder: source === 'qr' ? checkQrSubmission : undefined,
          }),
        );
        if (submission.payment_intent === 'pay_now' && submission.manual_method_id) {
          const manual = await runAsChannel(source, 'Online ordering payment', () =>
            startManualPayment(order.id, submission.manual_method_id as string),
          ).catch((error) => {
            if (!duplicate) expireChannelOrder(order.id);
            throw error;
          });
          return {
            status: order.status,
            duplicate,
            manual_payment: manual,
            expires_at: manual.expires_at,
          };
        }
        if (submission.payment_intent === 'pay_now') {
          if (duplicate && hasBlockingPaymentAttempt(order.id, { includePending: false })) {
            return { status: order.status, duplicate };
          }
          const domain = readGatewaySettings().domain;
          const returnUrl = domain ? `https://${domain}/o/${order.gateway_order_id}` : undefined;
          const existing = duplicate ? onlinePaymentSummary(order.id) : null;
          const reusable =
            existing && existing.status === 'pending' && Boolean(existing.checkoutUrl);
          const checkout = reusable
            ? existing
            : await runAsChannel(source, 'Online ordering payment', () =>
                createOnlineCheckout(
                  order.id,
                  returnUrl ? { returnUrl, cancelUrl: returnUrl } : undefined,
                ),
              ).catch(() => {
                if (duplicate && hasBlockingPaymentAttempt(order.id, { includePending: false })) {
                  return null;
                }
                if (!duplicate) {
                  // The customer is told it failed, so no live order may remain for staff to prepare.
                  expireChannelOrder(order.id);
                }
                throw new ChannelOrderError(409, 'pay_now_unavailable', 'Pay now is unavailable');
              });
          if (!checkout) {
            if (duplicate && hasBlockingPaymentAttempt(order.id, { includePending: false })) {
              return { status: order.status, duplicate };
            }
            throw new ChannelOrderError(409, 'checkout_unavailable', 'Checkout is unavailable');
          }
          let checkoutUrl = checkout.checkoutUrl;
          if (checkoutUrl?.startsWith('flocafe-simulator:') && domain) {
            const reference = decodeURIComponent(
              new URL(checkoutUrl).pathname.split('/').pop() ?? '',
            );
            checkoutUrl = `https://${domain}/simulator/checkout/${encodeURIComponent(reference)}?order=${encodeURIComponent(order.gateway_order_id)}`;
          }
          return {
            status: order.status,
            duplicate,
            checkout_url: checkoutUrl,
            expires_at: checkout.expiresAt,
          };
        }
        return { status: order.status, duplicate };
      }
      case 'webhook.forward': {
        const payload = request.payload as WebhookForwardPayload;
        if (
          !payload ||
          typeof payload.provider_id !== 'string' ||
          typeof payload.body_base64 !== 'string' ||
          !payload.headers ||
          typeof payload.headers !== 'object'
        ) {
          throw new ChannelOrderError(400, 'invalid_webhook', 'Webhook payload is invalid');
        }
        const rawBody = Buffer.from(payload.body_base64, 'base64');
        if (rawBody.length > 256 * 1024) {
          throw new ChannelOrderError(413, 'webhook_too_large', 'Webhook payload is too large');
        }
        const partnerEvent = payload.provider_id.startsWith(PARTNER_WEBHOOK_PREFIX);
        return runAsChannel(
          `${partnerEvent ? 'partner' : 'payment'}:${payload.provider_id}`,
          partnerEvent ? 'Partner webhook' : 'Online payment webhook',
          () =>
            (partnerEvent ? processPartnerWebhook : processOnlinePaymentWebhook)({
              providerId: payload.provider_id,
              rawBody,
              headers: payload.headers,
            }),
        ).catch((error) => {
          const status = (error as { statusCode?: number }).statusCode;
          if (status && status >= 400 && status < 500) {
            throw new ChannelOrderError(status, 'webhook_refused', 'The webhook was refused');
          }
          throw error;
        });
      }
      case 'payment.claim': {
        const claim = request.payload as PaymentClaimPayload;
        return runAsChannel('manual', 'Customer payment claim', () =>
          claimManualPayment(String(claim?.gateway_order_id ?? ''), claim?.reference),
        );
      }
      case 'table.assist':
        return receiveAssist(request.payload as AssistRequest);
      case 'image.get':
        return readProductImage(request.payload as ImageRequest);
      case 'api.request':
        if (!readGatewaySettings().exposeApi) {
          throw new ForwardError('api_disabled', 'API access through the gateway is off', 403);
        }
        return forwardApiRequest(request.payload as ApiRequestPayload);
      default:
        throw new ForwardError('unknown_type', 'Unknown message type', 400);
    }
  }

  // ── Telling the gateway ───────────────────────────────────────────────────

  /** One update at a time, so a delta never overtakes the snapshot it builds on. */
  private enqueue(job: () => Promise<unknown>): void {
    this.queue = this.queue
      .then(() => (this.state === 'connected' ? job() : undefined))
      .catch(() => undefined);
  }

  private scheduleMenu(): void {
    if (this.menuTimer || this.state !== 'connected') return;
    this.menuTimer = setTimeout(() => {
      this.menuTimer = null;
      this.enqueue(() => this.pushMenu());
    }, MENU_DEBOUNCE_MS);
    this.menuTimer.unref?.();
  }

  private scheduleOrders(): void {
    if (this.orderTimer || this.state !== 'connected') return;
    this.orderTimer = setTimeout(() => {
      this.orderTimer = null;
      this.enqueue(() => this.syncOrders());
    }, ORDER_DEBOUNCE_MS);
    this.orderTimer.unref?.();
  }

  private async pushMenu(): Promise<void> {
    const menu = await withDatabaseRequest(() => buildPublicMenu());
    const last = this.view;
    if (last) {
      const delta = diffMenu(last.menu, menu, last.version, last.version + 1);
      if (!delta) return;
      const reply = await this.ask('menu.delta', delta);
      if (reply.ok) {
        this.view = { version: delta.version, menu };
        return;
      }
      if (reply.error?.code !== 'base_mismatch') return;
    }
    const version = (last?.version ?? 0) + 1;
    const reply = await this.ask('menu.snapshot', { version, menu });
    if (reply.ok) this.view = { version, menu };
  }

  private async pushStatus(force: boolean): Promise<void> {
    const paused = readChannelSettings().paused;
    const status: StoreStatus = { accepting: !paused, paused };
    const key = JSON.stringify(status);
    if (!force && key === this.sentStatus) return;
    const reply = await this.ask('store.status', status);
    if (reply.ok) this.sentStatus = key;
  }

  /** A gateway that lost its state needs every recent order's status again. */
  private async forgetSyncedStatuses(): Promise<void> {
    await withDatabaseRequest(() =>
      getDatabase()
        .prepare('UPDATE channel_orders SET gateway_synced_status = NULL WHERE via_gateway = 1')
        .run(),
    );
  }

  /** Sends the status of every gateway order whose last reported status is out of date. */
  private async syncOrders(): Promise<void> {
    const rows = await withDatabaseRequest(
      () =>
        getDatabase()
          .prepare(
            `SELECT c.id, c.gateway_order_id, c.display_number, c.status, c.reason,
                    c.gateway_synced_status, o.status AS order_status, o.order_number
             FROM channel_orders c LEFT JOIN orders o ON o.id = c.order_id
             WHERE c.via_gateway = 1 AND c.received_at >= datetime('now', ?)`,
          )
          .all(`-${GATEWAY_LIMITS.trackingHours} hours`) as {
          id: string;
          gateway_order_id: string;
          display_number: string;
          status: string;
          reason: string | null;
          gateway_synced_status: string | null;
          order_status: string | null;
          order_number: string | null;
        }[],
    );
    for (const row of rows) {
      const tracking = trackingStatus(row);
      const key = `${tracking}|${row.reason ?? ''}`;
      if (key === row.gateway_synced_status) continue;
      const reply = await this.ask('order.status', {
        gateway_order_id: row.gateway_order_id,
        status: tracking,
        reason: row.reason,
        display_number: row.display_number,
        order_number: row.order_number,
        updated_at: new Date().toISOString(),
      });
      if (!reply.ok) return;
      await withDatabaseRequest(() =>
        getDatabase()
          .prepare('UPDATE channel_orders SET gateway_synced_status = ? WHERE id = ?')
          .run(key, row.id),
      );
    }
  }
}

export const gatewayConnector = new GatewayConnector();
