/**
 * The POS side of the FloConnect protocol. The POS always dials out: it holds one WebSocket to the
 * server, answers its requests (pairing steps and encrypted reports) and sends a text `ping` every
 * 30 s. Nothing here listens on a port.
 */
import { randomUUID } from 'node:crypto';
import { WebSocket, type RawData } from 'ws';
import { app } from 'electron';
import {
  CloseCode,
  LIMITS,
  MAX_FRAME_BYTES,
  PING_INTERVAL_MS,
  PING_TEXT,
  OFFLINE_AFTER_MS,
  PROTO,
  QUERY_KEYS,
  RECONNECT,
  b64u,
  canonicalQuery,
  fromB64u,
  isB64uLen,
  normalizeCode,
  normalizeServerUrl,
  parseFrame,
  replyFail,
  replyOk,
  type ConnectConnection,
  type ConnectReply,
  type ConnectRequest,
  type ConnectStatus,
  type DeviceInfo,
  type ErrorCode,
  type HelloPayload,
  type HelloReply,
  type PairOpenReply,
} from '../../../shared/connect-protocol';
import { onDatabaseReplaced, withDatabaseRequest } from '../../db';
import { isDemoMode } from '../../demo/runtime';
import { publicLookup } from '../../security/outbound-url';
import { LIVE_REPORT_VIEWS, readLiveReportProfile, runLiveReport } from '../live-reports';
import { isOfflineMode, onOfflineModeDisabled, onOfflineModeEnabled } from '../offline-mode';
import { encryptReport, wrapForQr } from './crypto';
import {
  readCredential,
  readKeys,
  secureStorageAvailable,
  writeKeys,
  type StoredKeys,
} from './credential';
import { clearEnrollFailure, enrollFailure, enrollNow, enrollRetryDue } from './enroll';
import { connectSocketUrl, Link } from './link';
import { PairingError, PosPairing } from './pairing';
import {
  readClaimLog,
  readConnectSettings,
  readConnectStop,
  writeClaimLog,
  writeConnectStop,
} from './settings';

const WATCH_MS = 30_000;
const STOP_MS = RECONNECT.stopMs;
const BAN_MS = LIMITS.posBanMs + 5_000;
const DEVICE_LIST_CACHE_MS = 3_000;
const UNBOUND_KEY_GRACE_MS = LIMITS.attemptDeadlineMs + 30_000;
const PENDING_KEY_GRACE_MS = 60_000;
const MAX_PENDING_KEYS = 10;
const REQUEST_BUDGET = LIMITS.posRequestsPerMin - 8;
const HEX16 = /^[0-9a-f]{16}$/;
const NAME_RE = /^[^\u0000-\u001f\u007f]{1,64}$/;
const PLATFORM_RE = /^[a-z]{2,16}$/;

export class ConnectError extends Error {
  constructor(
    readonly code: string,
    readonly statusCode: number,
    message: string,
  ) {
    super(message);
    this.name = 'ConnectError';
  }
}

type Pending = {
  resolve: (reply: ConnectReply) => void;
  timer: NodeJS.Timeout;
};

export class ConnectConnector {
  private socket: WebSocket | null = null;
  private state: ConnectConnection = 'disconnected';
  private lastError: string | null = null;
  private lastConnected: string | null = null;
  private readonly link = new Link();
  private reconnectTimer: NodeJS.Timeout | null = null;
  private retryAt: number | null = null;
  private watchTimer: NodeJS.Timeout | null = null;
  private pingTimer: NodeJS.Timeout | null = null;
  private lastPong = 0;
  private holdMs = 0;
  private readonly pending = new Map<string, Pending>();
  private running = false;
  private unsubscribe: (() => void)[] = [];

  private pairing: PosPairing | null = null;
  private pairingFor = '';
  private session: {
    code: string;
    qr: string;
    expiresAt: number;
    keyId: string;
  } | null = null;
  private keys: StoredKeys | null = null;
  private requestTimes: number[] = [];
  private pairOpenTokens: number = LIMITS.pairOpenBurst;
  private pairOpenStamp = 0;
  /** Set by the service to audit phones that paired through the QR code. */
  onQrPaired: ((device: { device_id: string; name?: unknown; platform?: unknown }) => void) | null =
    null;
  private deviceCache: { at: number; devices: DeviceInfo[] } | null = null;

  /** Starts watching for the conditions to connect. Nothing connects until the owner turns FloConnect on. */
  start(): void {
    if (this.running) return;
    this.running = true;
    this.unsubscribe = [
      onOfflineModeEnabled(() => this.reconcile()),
      onOfflineModeDisabled(() => this.reconcile()),
      onDatabaseReplaced(() => this.resume()),
    ];
    this.watchTimer = setInterval(() => this.reconcile(), WATCH_MS);
    this.watchTimer.unref?.();
    this.reconcile();
  }

  stop(): void {
    this.running = false;
    for (const off of this.unsubscribe) off();
    this.unsubscribe = [];
    if (this.watchTimer) clearInterval(this.watchTimer);
    this.watchTimer = null;
    this.closeSocket('stopped');
  }

  /** Drops the connection and cached state so the next connect starts clean (wake from sleep, restore). */
  resume(): void {
    if (!this.running) return;
    this.resetLocalState();
    this.closeSocket('resume');
    this.link.reset();
    this.reconcile();
  }

  /** The owner changed what FloConnect is allowed to do: apply it now. */
  settingsChanged(): void {
    if (!this.running) return;
    this.resetLocalState();
    this.closeSocket('settings');
    this.link.reset();
    this.reconcile();
  }

  /** Forgets pairing and key caches, for example after re-enrolling or disconnecting. */
  resetLocalState(): void {
    this.pairing = null;
    this.pairingFor = '';
    this.session = null;
    this.keys = null;
    this.deviceCache = null;
  }

  reconcile(): void {
    if (!this.running) return;
    const blocked = this.safeBlockedState();
    if (blocked) {
      this.closeSocket('blocked');
      this.state = blocked;
      if (blocked === 'not_enrolled' && readConnectSettings().enabled && enrollRetryDue()) {
        void enrollNow()
          .then(() => this.reconcile())
          .catch(() => undefined);
      }
      return;
    }
    if (!this.socket && !this.reconnectTimer) this.connect();
  }

  private safeBlockedState(): ConnectConnection | null {
    try {
      return this.blockedState();
    } catch {
      return 'disabled';
    }
  }

  private blockedState(): ConnectConnection | null {
    if (isDemoMode()) return 'demo';
    if (isOfflineMode()) return 'offline_mode';
    const settings = readConnectSettings();
    if (!settings.enabled) return 'disabled';
    if (settings.serverUrlInvalid) return 'disconnected';
    if (!secureStorageAvailable()) return 'secure_storage_unavailable';
    const stop = readConnectStop();
    if (stop && stop.version === app.getVersion()) {
      if (stop.until > Date.now()) return stop.code;
    }
    const credential = readCredential();
    if (
      !credential ||
      credential.storeId !== settings.storeId ||
      credential.origin !== settings.serverUrl
    ) {
      return 'not_enrolled';
    }
    return null;
  }

  status(): ConnectStatus {
    const settings = readConnectSettings();
    const blocked = this.running ? this.safeBlockedState() : 'disabled';
    const connection = blocked ?? (this.socket ? this.state : 'disconnected');
    const failure = enrollFailure();
    const stop = readConnectStop();
    const session = this.liveSession();
    return {
      enabled: settings.enabled,
      connection,
      server_url: settings.serverUrl,
      default_server_url: 'https://connect.flo.best',
      store_id: settings.storeId,
      last_error: settings.serverUrlInvalid
        ? 'invalid_server_url'
        : (this.lastError ?? (connection === 'not_enrolled' ? (failure?.code ?? null) : null)),
      retry_at: settings.serverUrlInvalid
        ? null
        : connection === 'update_required' || connection === 'blocked'
          ? (stop?.until ?? null)
          : connection === 'not_enrolled'
            ? (failure?.retryAt ?? null)
            : this.retryAt,
      last_connected_at: this.lastConnected,
      pairing: session
        ? { code: session.code, qr: session.qr, expires_at: session.expiresAt }
        : null,
      attempt: this.pairing?.current() ?? null,
    };
  }

  private liveSession() {
    if (this.session && this.session.expiresAt <= Date.now()) this.session = null;
    return this.state === 'connected' ? this.session : null;
  }

  private stopRecorded(): boolean {
    const stop = readConnectStop();
    return Boolean(stop && stop.until > Date.now() && stop.version === app.getVersion());
  }

  // ── Connecting ────────────────────────────────────────────────────────────

  private connect(): void {
    const settings = readConnectSettings();
    const credential = readCredential();
    if (!credential) return;
    const normalized = normalizeServerUrl(settings.serverUrl);
    if (!normalized.ok) {
      this.fail('unreachable');
      return;
    }
    this.state = 'connecting';
    this.retryAt = null;
    let socket: WebSocket;
    try {
      socket = new WebSocket(connectSocketUrl(normalized.origin), {
        headers: { Authorization: `Bearer ${credential.credential}` },
        handshakeTimeout: 10_000,
        maxPayload: MAX_FRAME_BYTES,
        followRedirects: false,
        lookup: publicLookup,
      });
    } catch {
      this.fail('unreachable');
      return;
    }
    this.socket = socket;
    socket.on('open', () => void this.onOpen(socket));
    socket.on('message', (data, isBinary) => this.onMessage(socket, data, isBinary));
    socket.on('unexpected-response', (request, response) => {
      this.onRefused(response.statusCode ?? 0, response.headers['retry-after']);
      this.link.ending(`refused_${response.statusCode ?? 0}`);
      response.resume();
      request.destroy();
      try {
        socket.terminate();
      } catch {
        /* already closed */
      }
      this.onClose(socket, 0);
    });
    socket.on('error', (error: NodeJS.ErrnoException) => {
      if (this.socket === socket) this.link.ending(`error_${error.code ?? 'unknown'}`);
      this.lastError ??= 'unreachable';
    });
    socket.on('close', (code) => this.onClose(socket, code));
  }

  private onRefused(status: number, retryAfter: string | string[] | undefined): void {
    if (status === 426) this.stopFor('update_required');
    else if (status === 403) this.stopFor('blocked');
    else if (status === 401 || status === 404) this.lastError = 'rejected';
    else if (status === 429) {
      this.lastError = 'rate_limited';
      const seconds = Number(Array.isArray(retryAfter) ? retryAfter[0] : retryAfter);
      this.holdMs =
        Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds * 1000, 10 * 60_000) : BAN_MS;
    } else this.lastError ??= 'unreachable';
  }

  private stopFor(code: 'update_required' | 'blocked'): void {
    this.lastError = code;
    writeConnectStop({
      until: Date.now() + STOP_MS,
      code,
      version: app.getVersion(),
    });
  }

  private fail(code: string): void {
    this.lastError = code;
    this.socket = null;
    this.state = 'disconnected';
    this.deviceCache = null;
    this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    if (!this.running || this.reconnectTimer) return;
    let delay = this.link.nextDelay(this.lastError === 'rejected');
    if (this.holdMs > 0) delay = Math.max(delay, this.holdMs);
    this.holdMs = 0;
    this.retryAt = Date.now() + delay;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.reconcile();
    }, delay);
    this.reconnectTimer.unref?.();
  }

  private closeSocket(reason: string): void {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
    this.stopPing();
    const socket = this.socket;
    this.socket = null;
    this.pairing?.socketLost();
    this.deviceCache = null;
    if (!socket) return;
    socket.removeAllListeners();
    socket.on('error', () => undefined);
    try {
      socket.terminate();
    } catch {
      /* already closed */
    }
    this.link.ending(reason);
    this.link.ended();
    this.failPending(reason);
    this.state = 'disconnected';
  }

  private failPending(reason: string): void {
    for (const [id, entry] of this.pending) {
      clearTimeout(entry.timer);
      entry.resolve(replyFail(id, 'store_offline', reason, 503));
    }
    this.pending.clear();
  }

  private onClose(socket: WebSocket, code: number): void {
    if (this.socket !== socket) return;
    this.socket = null;
    this.state = 'disconnected';
    this.deviceCache = null;
    this.stopPing();
    this.pairing?.socketLost();
    this.link.ended(code);
    this.failPending('closed');
    if (code === CloseCode.UpdateRequired) this.stopFor('update_required');
    else if (code === CloseCode.Blocked) this.stopFor('blocked');
    else if (code === CloseCode.TooManyRequests) {
      this.lastError = 'rate_limited';
      this.holdMs = BAN_MS;
    } else if (code === CloseCode.PosTimeout) this.lastError = 'timeout';
    else if (code === CloseCode.Replaced) this.lastError = 'replaced';
    if (this.stopRecorded()) {
      this.reconcile();
      return;
    }
    this.scheduleReconnect();
  }

  private startPing(socket: WebSocket): void {
    this.stopPing();
    this.lastPong = Date.now();
    this.pingTimer = setInterval(() => {
      if (this.socket !== socket) return;
      if (Date.now() - this.lastPong > OFFLINE_AFTER_MS) {
        this.link.ending('ping_timeout');
        socket.terminate();
        return;
      }
      if (socket.readyState === WebSocket.OPEN) socket.send(PING_TEXT);
    }, PING_INTERVAL_MS);
    this.pingTimer.unref?.();
  }

  private stopPing(): void {
    if (this.pingTimer) clearInterval(this.pingTimer);
    this.pingTimer = null;
  }

  private async onOpen(socket: WebSocket): Promise<void> {
    this.startPing(socket);
    let hello: HelloPayload;
    try {
      hello = await withDatabaseRequest(async () => ({
        proto: PROTO,
        app: 'flocafe',
        app_version: app.getVersion(),
        report_contract: [1],
        profile: readLiveReportProfile(),
      }));
    } catch {
      if (this.socket !== socket) return;
      this.lastError = 'store_not_configured';
      this.link.ending('hello_failed');
      socket.terminate();
      return;
    }
    const reply = await this.ask('hello', hello);
    if (this.socket !== socket) return;
    if (!reply.ok) {
      if (reply.error.code === 'pos_update_required') this.stopFor('update_required');
      else this.lastError = 'rejected';
      this.link.ending('hello_rejected');
      socket.terminate();
      return;
    }
    const helloReply = reply.payload as HelloReply | undefined;
    if (Array.isArray(helloReply?.devices)) {
      this.reconcileDevices(helloReply.devices);
    } else {
      const listReply = await this.ask('devices.list', {});
      if (this.socket !== socket) return;
      if (listReply.ok) {
        const rawList = (listReply.payload as { devices?: unknown } | undefined)?.devices;
        if (Array.isArray(rawList)) {
          this.reconcileDevices(rawList);
        }
      }
    }
    this.state = 'connected';
    this.link.connected();
    this.lastError = null;
    this.retryAt = null;
    this.lastConnected = new Date().toISOString();
    clearEnrollFailure();
  }

  // ── Frames ────────────────────────────────────────────────────────────────

  private send(frame: unknown, target: WebSocket | null = this.socket): boolean {
    if (!target || this.socket !== target || target.readyState !== WebSocket.OPEN) return false;
    target.send(JSON.stringify(frame));
    return true;
  }

  private ask(type: string, payload: unknown): Promise<ConnectReply> {
    const id = randomUUID();
    const frame: ConnectRequest = { v: 1, id, type, payload };
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        resolve(replyFail(id, 'pos_timeout', 'No reply', 504));
      }, LIMITS.posReplyTimeoutMs);
      this.pending.set(id, { resolve, timer });
      if (!this.send(frame)) {
        clearTimeout(timer);
        this.pending.delete(id);
        resolve(replyFail(id, 'store_offline', 'Not connected', 503));
      }
    });
  }

  /** The server closes a socket that sends more than 60 requests a minute, so the POS paces itself. */
  private spendRequest(): void {
    const now = Date.now();
    this.requestTimes = this.requestTimes.filter((t) => t > now - 60_000);
    if (this.requestTimes.length >= REQUEST_BUDGET) {
      throw new ConnectError('rate_limited', 429, 'Too many requests; try again in a minute');
    }
    this.requestTimes.push(now);
  }

  private onMessage(socket: WebSocket, data: RawData, isBinary: boolean): void {
    if (this.socket !== socket) return;
    if (isBinary) {
      this.link.ending('binary_frame');
      socket.close(1008, 'text frames only');
      return;
    }
    const text = data.toString();
    if (text === 'pong') {
      this.lastPong = Date.now();
      return;
    }
    const frame = parseFrame(text);
    if (!frame) {
      this.link.ending('invalid_frame');
      socket.close(1008, 'invalid frame');
      return;
    }
    if (frame.kind === 'reply') {
      const entry = this.pending.get(frame.reply.re);
      if (!entry) return;
      clearTimeout(entry.timer);
      this.pending.delete(frame.reply.re);
      entry.resolve(frame.reply);
      return;
    }
    const request = frame.req;
    void this.answer(request).then((reply) => {
      if (reply) this.send(reply, socket);
    });
  }

  private async answer(request: ConnectRequest): Promise<ConnectReply | null> {
    try {
      switch (request.type) {
        case 'pair.claim':
          return replyOk(request.id, await this.onPairClaim(request.payload));
        case 'pair.reveal':
          return replyOk(request.id, await this.onPairReveal(request.payload));
        case 'report.get':
          return await this.onReportGet(request);
        case 'device.event':
          this.onDeviceEvent(request.payload);
          return null;
        default:
          return replyFail(request.id, 'unknown_type', 'Unknown message type');
      }
    } catch (error) {
      if (error instanceof PairingError) {
        return replyFail(request.id, error.code, error.message, error.status);
      }
      return replyFail(request.id, 'internal', 'The POS could not handle the request', 500);
    }
  }

  // ── Pairing ───────────────────────────────────────────────────────────────

  private posPairing(): PosPairing {
    const settings = readConnectSettings();
    const normalized = normalizeServerUrl(settings.serverUrl);
    if (!settings.storeId || !normalized.ok)
      throw new ConnectError('not_enrolled', 409, 'Not enrolled');
    const key = `${settings.storeId}|${normalized.host}`;
    if (!this.pairing || this.pairingFor !== key) {
      this.pairing = new PosPairing(settings.storeId, normalized.host, {
        read: readClaimLog,
        write: writeClaimLog,
      });
      this.pairingFor = key;
    }
    return this.pairing;
  }

  private async onPairClaim(payload: unknown): Promise<{ commit: string }> {
    const p = payload as Record<string, unknown> | null;
    if (
      !p ||
      typeof p.attempt_id !== 'string' ||
      typeof p.device_id !== 'string' ||
      typeof p.device_name !== 'string' ||
      !NAME_RE.test(p.device_name) ||
      typeof p.platform !== 'string' ||
      !PLATFORM_RE.test(p.platform)
    ) {
      throw new PairingError('bad_request', 400, 'Invalid pairing request');
    }
    const commit = await this.posPairing().onClaim({
      attemptId: p.attempt_id,
      deviceId: p.device_id,
      deviceName: p.device_name,
      platform: p.platform,
    });
    return { commit };
  }

  private async onPairReveal(payload: unknown): Promise<{ pkb: string; nb: string }> {
    const p = payload as Record<string, unknown> | null;
    if (!p || typeof p.attempt_id !== 'string') {
      throw new PairingError('bad_request', 400, 'Invalid pairing request');
    }
    return this.posPairing().onReveal(p.attempt_id, p.pka, p.na);
  }

  private loadKeys(): StoredKeys {
    const storeId = readConnectSettings().storeId;
    if (!storeId) throw new ConnectError('not_enrolled', 409, 'Not enrolled');
    if (!this.keys || this.keys.storeId !== storeId) this.keys = readKeys(storeId);
    return this.keys;
  }

  private saveKeys(keys: StoredKeys): void {
    this.keys = keys;
    writeKeys(keys);
  }

  private onDeviceEvent(payload: unknown): void {
    const p = payload as {
      kind?: unknown;
      device?: Record<string, unknown>;
    } | null;
    const device = p?.device;
    if (!device || typeof device.device_id !== 'string' || !HEX16.test(device.device_id)) return;
    this.deviceCache = null;
    const keys = this.loadKeys();
    if (p?.kind === 'revoked') {
      if (!Object.hasOwn(keys.devices, device.device_id)) return;
      delete keys.devices[device.device_id];
      this.saveKeys(keys);
      return;
    }
    if (
      p?.kind === 'paired' &&
      this.bindPending(keys, { ...device, device_id: device.device_id })
    ) {
      this.saveKeys(keys);
    }
  }

  /** Moves a pending QR key to the phone the server says used it. */
  private bindPending(
    keys: StoredKeys,
    device: {
      device_id: string;
      key_id?: unknown;
      name?: unknown;
      platform?: unknown;
    },
  ): boolean {
    const deviceId = device.device_id;
    const keyId = device.key_id;
    if (!isB64uLen(keyId, 8) || !Object.hasOwn(keys.pending, keyId)) return false;
    const pending = keys.pending[keyId];
    delete keys.pending[keyId];
    keys.devices[deviceId] = {
      k: pending.k,
      keyId: pending.keyId,
      at: Date.now(),
    };
    if (this.session?.keyId === keyId) {
      this.session = null;
      this.pairing?.burn();
    }
    this.onQrPaired?.(device);
    return true;
  }

  /** Reconciles local device/pending keys against the server's authoritative device list. */
  private reconcileDevices(rawDevices: unknown[]): DeviceInfo[] {
    const devices = (rawDevices as DeviceInfo[]).filter((d) => HEX16.test(String(d?.device_id)));
    const storeId = readConnectSettings().storeId;
    if (!storeId) return devices;
    const now = Date.now();
    const keys = this.loadKeys();
    const known = new Map<string, string>();
    let changed = false;
    for (const device of devices) {
      const serverKeyId = typeof device.key_id === 'string' ? device.key_id : '';
      known.set(device.device_id, serverKeyId);
      const existing = Object.hasOwn(keys.devices, device.device_id)
        ? keys.devices[device.device_id]
        : undefined;
      if (!existing || (serverKeyId && existing.keyId !== serverKeyId)) {
        if (this.bindPending(keys, device)) {
          changed = true;
        }
      } else if (existing.unconfirmed) {
        delete existing.unconfirmed;
        changed = true;
      }
    }
    for (const [id, key] of Object.entries(keys.devices)) {
      const serverKeyId = known.get(id);
      const matchesServer =
        serverKeyId !== undefined && (!serverKeyId || serverKeyId === key.keyId);
      if (!matchesServer && (!key.unconfirmed || now - key.at > UNBOUND_KEY_GRACE_MS)) {
        delete keys.devices[id];
        changed = true;
      }
    }
    for (const [kid, key] of Object.entries(keys.pending)) {
      if (key.expiresAt < now) {
        delete keys.pending[kid];
        changed = true;
      }
    }
    if (changed) this.saveKeys(keys);
    this.deviceCache = { at: now, devices };
    return devices;
  }

  /** Shows a new code and QR. `revokeAll` first revokes every paired phone. */
  async openPairing(revokeAll = false): Promise<NonNullable<ConnectStatus['pairing']>> {
    this.requireConnected();
    const settings = readConnectSettings();
    const normalized = normalizeServerUrl(settings.serverUrl);
    if (!settings.storeId || !normalized.ok)
      throw new ConnectError('not_enrolled', 409, 'Not enrolled');
    const now = Date.now();
    this.pairOpenTokens = Math.min(
      LIMITS.pairOpenBurst,
      this.pairOpenTokens + (now - this.pairOpenStamp) / LIMITS.pairOpenRefillMs,
    );
    this.pairOpenStamp = now;
    if (this.pairOpenTokens < 1) {
      throw new ConnectError('rate_limited', 429, 'Wait a few seconds before showing a new code');
    }
    this.spendRequest();
    this.pairOpenTokens -= 1;

    const wrap = await wrapForQr(settings.storeId);
    const reply = await this.ask('pair.open', {
      wrapped_key: wrap.wrappedKey,
      key_id: wrap.keyId,
      ...(revokeAll ? { revoke_all: true } : {}),
    });
    if (!reply.ok) throw this.fromReply(reply.error);
    const answer = reply.payload as PairOpenReply;
    const code = typeof answer?.code === 'string' ? normalizeCode(answer.code) : null;
    let qrBase: string | null = null;
    try {
      const qr = new URL(String(answer?.qr));
      const keys = [...qr.searchParams.keys()].sort().join(',');
      if (
        qr.protocol === 'flo:' &&
        qr.host === 'pair' &&
        qr.pathname === '' &&
        qr.hash === '' &&
        keys === 'h,p,s' &&
        qr.searchParams.get('s') === settings.storeId &&
        qr.searchParams.get('h') === normalized.host &&
        isB64uLen(qr.searchParams.get('p'), 16)
      ) {
        qrBase = `flo://pair?s=${settings.storeId}&p=${qr.searchParams.get('p')}&h=${normalized.host}`;
      }
    } catch {
      qrBase = null;
    }
    if (
      !code ||
      !qrBase ||
      !Number.isFinite(answer.expires_at) ||
      answer.expires_at <= Date.now()
    ) {
      throw new ConnectError('bad_reply', 502, 'The server sent an invalid pairing code');
    }
    const expiresAt = Math.min(answer.expires_at, Date.now() + LIMITS.pairTtlMs);

    const nowAfterReply = Date.now();
    if (readConnectSettings().storeId !== settings.storeId) {
      throw new ConnectError('not_enrolled', 409, 'Not enrolled');
    }
    const keys = this.loadKeys();
    if (revokeAll) {
      keys.devices = {};
      keys.pending = {};
    } else {
      for (const [kid, key] of Object.entries(keys.pending)) {
        if (key.expiresAt < nowAfterReply) delete keys.pending[kid];
      }
      const entries = Object.entries(keys.pending);
      if (entries.length >= MAX_PENDING_KEYS) {
        entries.sort(([, a], [, b]) => a.at - b.at);
        for (const [kid] of entries.slice(0, entries.length - (MAX_PENDING_KEYS - 1))) {
          delete keys.pending[kid];
        }
      }
    }
    keys.pending[wrap.keyId] = {
      k: b64u(wrap.kDev),
      keyId: wrap.keyId,
      at: nowAfterReply,
      expiresAt: expiresAt + PENDING_KEY_GRACE_MS,
    };
    this.saveKeys(keys);
    this.deviceCache = null;
    this.posPairing().sessionOpened(code, expiresAt);
    this.session = {
      code,
      qr: `${qrBase}&k=${b64u(wrap.p)}`,
      expiresAt,
      keyId: wrap.keyId,
    };
    return { code, qr: this.session.qr, expires_at: expiresAt };
  }

  /** Approve or reject the phone that is waiting. Approve is allowed only once the number is shown. */
  async decide(attemptId: string, approve: boolean): Promise<void> {
    this.requireConnected();
    const pairing = this.posPairing();
    this.spendRequest();
    if (!approve) {
      pairing.reject(attemptId);
      this.session = null;
      await this.ask('pair.decision', {
        attempt_id: attemptId,
        approve: false,
      });
      await this.openPairing(false).catch(() => undefined);
      return;
    }
    const storeId = readConnectSettings().storeId;
    if (!storeId) throw new ConnectError('not_enrolled', 409, 'Not enrolled');
    const result = await pairing.approve(attemptId);
    this.session = null;
    if (readConnectSettings().storeId !== storeId) {
      throw new ConnectError('not_enrolled', 409, 'Not enrolled');
    }
    const keys = this.loadKeys();
    keys.devices[result.deviceId] = {
      k: b64u(result.kDev),
      keyId: result.keyId,
      at: Date.now(),
      unconfirmed: true,
    };
    this.saveKeys(keys);
    this.deviceCache = null;
    const reply = await this.ask('pair.decision', {
      attempt_id: attemptId,
      approve: true,
      wrapped_key: result.wrappedKey,
      key_id: result.keyId,
    });
    if (!reply.ok) {
      const uncertain = reply.error.code === 'store_offline' || reply.error.code === 'pos_timeout';
      if (!uncertain && readConnectSettings().storeId === storeId) {
        this.keys = null;
        const latest = this.loadKeys();
        if (latest.devices[result.deviceId]?.keyId === result.keyId) {
          delete latest.devices[result.deviceId];
          this.saveKeys(latest);
        }
      }
      throw this.fromReply(reply.error);
    }
    if (readConnectSettings().storeId === storeId) {
      this.keys = null;
      const latest = this.loadKeys();
      const entry = latest.devices[result.deviceId];
      if (entry?.keyId === result.keyId && entry.unconfirmed) {
        delete entry.unconfirmed;
        this.saveKeys(latest);
      }
    }
  }

  async listDevices(): Promise<DeviceInfo[]> {
    this.requireConnected();
    if (this.deviceCache && Date.now() - this.deviceCache.at < DEVICE_LIST_CACHE_MS) {
      return this.deviceCache.devices;
    }
    this.spendRequest();
    const reply = await this.ask('devices.list', {});
    if (!reply.ok) throw this.fromReply(reply.error);
    const rawList = (reply.payload as { devices?: unknown } | undefined)?.devices;
    if (!Array.isArray(rawList)) {
      throw new ConnectError('bad_reply', 502, 'The server sent an invalid device list');
    }
    return this.reconcileDevices(rawList);
  }

  /** The key goes first, so a device the owner revoked gets nothing more even if the server misbehaves. */
  async revokeDevice(target: { deviceId: string } | { all: true }): Promise<number> {
    this.requireConnected();
    if ('deviceId' in target && !HEX16.test(target.deviceId)) {
      throw new ConnectError('bad_request', 400, 'Invalid device');
    }
    this.spendRequest();
    const keys = this.loadKeys();
    if ('all' in target) keys.devices = {};
    else delete keys.devices[target.deviceId];
    this.saveKeys(keys);
    this.deviceCache = null;
    const reply = await this.ask(
      'device.revoke',
      'all' in target ? { all: true } : { device_id: target.deviceId },
    );
    if (!reply.ok) throw this.fromReply(reply.error);
    return Number((reply.payload as { revoked?: number })?.revoked ?? 0);
  }

  private requireConnected(): void {
    if (this.state !== 'connected' || !this.socket) {
      throw new ConnectError('store_offline', 409, 'FloConnect is not connected');
    }
  }

  private fromReply(error: { code: ErrorCode; message: string; status?: number }): ConnectError {
    const status = error.status;
    const safe =
      Number.isInteger(status) &&
      status! >= 400 &&
      status! < 600 &&
      status !== 401 &&
      status !== 403;
    return new ConnectError(
      error.code,
      safe ? status! : 502,
      String(error.message ?? '').slice(0, 200),
    );
  }

  // ── Reports ───────────────────────────────────────────────────────────────

  private async onReportGet(request: ConnectRequest): Promise<ConnectReply> {
    const p = request.payload as Record<string, unknown> | null;
    if (
      !p ||
      !isB64uLen(p.rid, 16) ||
      typeof p.device_id !== 'string' ||
      !HEX16.test(p.device_id) ||
      typeof p.query !== 'object' ||
      p.query === null ||
      Array.isArray(p.query)
    ) {
      return replyFail(request.id, 'bad_request', 'Invalid report request');
    }
    const raw = p.query as Record<string, unknown>;
    const query: Record<string, string | number> = {};
    for (const key of QUERY_KEYS) {
      const value = raw[key];
      if (value === undefined || value === null || value === '') continue;
      if (typeof value !== 'string' && typeof value !== 'number') {
        return replyFail(request.id, 'bad_request', `Invalid ${key}`);
      }
      query[key] = value;
    }
    if (!(LIVE_REPORT_VIEWS as readonly unknown[]).includes(query.view)) {
      return replyFail(request.id, 'bad_request', 'Unsupported report view');
    }
    try {
      canonicalQuery(query);
    } catch {
      return replyFail(request.id, 'bad_request', 'Invalid report query');
    }

    const deviceKey = this.loadKeys().devices[p.device_id];
    if (!deviceKey || (p.kid !== undefined && p.kid !== deviceKey.keyId)) {
      return replyFail(request.id, 'not_found', 'This phone has no key; pair it again', 404);
    }

    let result: unknown;
    try {
      result = await withDatabaseRequest(async () => runLiveReport(query));
    } catch (error) {
      return replyFail(
        request.id,
        'bad_request',
        String((error as Error)?.message ?? 'Report failed').slice(0, 200),
      );
    }
    const sealed = await encryptReport({
      storeId: readConnectSettings().storeId ?? '',
      deviceId: p.device_id,
      kDev: fromB64u(deviceKey.k),
      keyId: deviceKey.keyId,
      rid: p.rid,
      query,
      result,
    });
    if (JSON.stringify(sealed).length > MAX_FRAME_BYTES - 1024) {
      return replyFail(request.id, 'reply_too_large', 'The report is too large', 413);
    }
    return replyOk(request.id, sealed);
  }

  /** Clears a recorded 1 h stop, for example after the owner changed the server. */
  clearStop(): void {
    writeConnectStop(null);
  }
}

export const connectConnector = new ConnectConnector();
