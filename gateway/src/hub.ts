import { randomUUID } from 'node:crypto';
import type { WebSocket } from 'ws';
import {
  GATEWAY_LIMITS,
  GATEWAY_PROTOCOL_VERSION,
  MENU_COLLECTIONS,
  isPosMessageType,
  parseFrame,
  replyError,
  replyOk,
  type GatewayCapability,
  type GatewayMessageType,
  type GatewayMessages,
  type HelloPayload,
  type HelloReply,
  type MenuDelta,
  type OrderStatusUpdate,
  type PublicMenu,
  type ReplyFrame,
  type RequestFrame,
  type StoreStatus,
} from '../../shared/gateway-protocol';

type Pending = {
  resolve: (reply: ReplyFrame) => void;
  timer: NodeJS.Timeout;
};

/** What the gateway knows about a store, kept while its POS is away. */
export type Replica = {
  menu: PublicMenu | null;
  menuVersion: number;
  status: StoreStatus;
  orders: Map<string, OrderStatusUpdate>;
  /** When the POS last sent anything, in epoch milliseconds. */
  lastSeen: number | null;
};

export type Connection = {
  storeId: string;
  domain: string;
  socket: WebSocket;
  capabilities: GatewayCapability[];
  lastSeen: number;
  pending: Map<string, Pending>;
};

export class RequestFailed extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly status = 502,
  ) {
    super(message);
  }
}

const MAX_TRACKED_ORDERS = 5_000;

type Collection = { id: string }[];

function applyDelta(menu: PublicMenu, delta: MenuDelta): PublicMenu {
  const next: PublicMenu = { ...menu, store: delta.store ?? menu.store };
  for (const name of MENU_COLLECTIONS) {
    const change = delta.changes[name];
    if (!change) continue;
    const entries = new Map((menu[name] as Collection).map((entry) => [entry.id, entry]));
    for (const id of change.remove) entries.delete(id);
    for (const entry of change.upsert as Collection) entries.set(entry.id, entry);
    (next[name] as Collection) = change.order
      .map((id) => entries.get(id))
      .filter((entry): entry is { id: string } => entry !== undefined);
  }
  return next;
}

function isMenu(value: unknown): value is PublicMenu {
  if (!value || typeof value !== 'object') return false;
  const menu = value as Record<string, unknown>;
  return (
    typeof menu.store === 'object' &&
    menu.store !== null &&
    MENU_COLLECTIONS.every((name) => Array.isArray(menu[name]))
  );
}

/** The POS connections and the state each store has told the gateway. */
export class Hub {
  private readonly connections = new Map<string, Connection>();
  private readonly replicas = new Map<string, Replica>();

  constructor(private readonly clock: () => number = Date.now) {}

  replica(storeId: string): Replica {
    let replica = this.replicas.get(storeId);
    if (!replica) {
      replica = {
        menu: null,
        menuVersion: 0,
        status: { accepting: false, paused: false },
        orders: new Map(),
        lastSeen: null,
      };
      this.replicas.set(storeId, replica);
    }
    return replica;
  }

  lastSeen(storeId: string): number | null {
    return this.connections.get(storeId)?.lastSeen ?? this.replicas.get(storeId)?.lastSeen ?? null;
  }

  connection(storeId: string): Connection | undefined {
    return this.connections.get(storeId);
  }

  connected(storeId: string): boolean {
    return this.connections.has(storeId);
  }

  forget(storeId: string): void {
    this.connections.get(storeId)?.socket.close(4001, 'revoked');
    this.connections.delete(storeId);
    this.replicas.delete(storeId);
  }

  /** Takes a POS connection. A second connection for a store replaces the first. */
  attach(storeId: string, domain: string, socket: WebSocket): Connection {
    this.connections.get(storeId)?.socket.close(4000, 'replaced');
    const connection: Connection = {
      storeId,
      domain,
      socket,
      capabilities: [],
      lastSeen: this.clock(),
      pending: new Map(),
    };
    this.connections.set(storeId, connection);
    this.replica(storeId).lastSeen = connection.lastSeen;

    socket.on('message', (data) => {
      if (this.connections.get(storeId) !== connection) return;
      connection.lastSeen = this.clock();
      this.onFrame(connection, data.toString());
    });
    socket.on('close', () => {
      if (this.connections.get(storeId) === connection) {
        this.connections.delete(storeId);
        const existing = this.replicas.get(storeId);
        if (existing) existing.lastSeen = connection.lastSeen;
      }
      for (const entry of connection.pending.values()) {
        clearTimeout(entry.timer);
        entry.resolve(replyError('', 'disconnected', 'The POS disconnected', 503));
      }
      connection.pending.clear();
    });
    return connection;
  }

  /** Sends a request to the POS and waits for its reply. */
  request<T extends GatewayMessageType>(
    storeId: string,
    type: T,
    payload: GatewayMessages[T],
    timeoutMs: number = GATEWAY_LIMITS.requestTimeoutMs,
  ): Promise<ReplyFrame> {
    const connection = this.connections.get(storeId);
    if (!connection || connection.socket.readyState !== connection.socket.OPEN) {
      return Promise.reject(new RequestFailed('pos_offline', 'The store is not connected', 503));
    }
    const id = randomUUID();
    const frame: RequestFrame = { v: GATEWAY_PROTOCOL_VERSION, id, type, payload };
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        connection.pending.delete(id);
        resolve(replyError(id, 'pos_timeout', 'The POS did not answer in time', 504));
      }, timeoutMs);
      connection.pending.set(id, { resolve, timer });
      connection.socket.send(JSON.stringify(frame));
    });
  }

  private send(connection: Connection, frame: ReplyFrame): void {
    if (connection.socket.readyState === connection.socket.OPEN) {
      connection.socket.send(JSON.stringify(frame));
    }
  }

  private onFrame(connection: Connection, raw: string): void {
    const frame = parseFrame(raw);
    if (!frame) {
      connection.socket.close(1008, 'invalid frame');
      return;
    }
    if (frame.type === 'reply') {
      const reply = frame as ReplyFrame;
      const entry = connection.pending.get(reply.re);
      if (!entry) return;
      clearTimeout(entry.timer);
      connection.pending.delete(reply.re);
      entry.resolve(reply);
      return;
    }
    const request = frame as RequestFrame;
    if (!isPosMessageType(request.type)) {
      this.send(connection, replyError(request.id, 'unknown_type', 'Unknown message type'));
      return;
    }
    this.send(connection, this.handle(connection, request));
  }

  private handle(connection: Connection, request: RequestFrame): ReplyFrame {
    const replica = this.replica(connection.storeId);
    const payload = request.payload as Record<string, unknown> | null;
    if (!payload || typeof payload !== 'object') {
      return replyError(request.id, 'invalid_payload', 'The payload is not an object');
    }
    switch (request.type) {
      case 'hello': {
        const hello = payload as unknown as HelloPayload;
        connection.capabilities = Array.isArray(hello.capabilities)
          ? hello.capabilities.filter((entry) => entry === 'orders' || entry === 'api')
          : [];
        const reply: HelloReply = {
          protocol: GATEWAY_PROTOCOL_VERSION,
          domain: connection.domain,
          resync: replica.menu === null || hello.menu_version !== replica.menuVersion,
          server_time: new Date(this.clock()).toISOString(),
        };
        return replyOk(request.id, reply);
      }
      case 'menu.snapshot': {
        const version = payload.version;
        if (!Number.isInteger(version) || !isMenu(payload.menu)) {
          return replyError(request.id, 'invalid_payload', 'The snapshot is not valid');
        }
        replica.menu = payload.menu;
        replica.menuVersion = version as number;
        return replyOk(request.id);
      }
      case 'menu.delta': {
        const delta = payload as unknown as MenuDelta;
        if (
          !replica.menu ||
          !Number.isInteger(delta.base_version) ||
          delta.base_version !== replica.menuVersion
        ) {
          return replyError(request.id, 'base_mismatch', 'Send a full snapshot');
        }
        if (
          !Number.isInteger(delta.version) ||
          !delta.changes ||
          typeof delta.changes !== 'object'
        ) {
          return replyError(request.id, 'invalid_payload', 'The delta is not valid');
        }
        try {
          replica.menu = applyDelta(replica.menu, delta);
        } catch {
          return replyError(request.id, 'invalid_payload', 'The delta is not valid');
        }
        replica.menuVersion = delta.version;
        return replyOk(request.id);
      }
      case 'store.status': {
        replica.status = {
          accepting: payload.accepting === true,
          paused: payload.paused === true,
        };
        return replyOk(request.id);
      }
      case 'order.status': {
        const update = payload as unknown as OrderStatusUpdate;
        if (typeof update.gateway_order_id !== 'string' || update.gateway_order_id.length > 100) {
          return replyError(request.id, 'invalid_payload', 'The order id is not valid');
        }
        if (
          replica.orders.size >= MAX_TRACKED_ORDERS &&
          !replica.orders.has(update.gateway_order_id)
        ) {
          const oldest = replica.orders.keys().next().value;
          if (oldest !== undefined) replica.orders.delete(oldest);
        }
        replica.orders.set(update.gateway_order_id, update);
        return replyOk(request.id);
      }
      default:
        return replyError(request.id, 'unknown_type', 'Unknown message type');
    }
  }

  /** Closes connections that have been silent too long. */
  closeSilent(): void {
    const limit = this.clock() - GATEWAY_LIMITS.silenceMs;
    for (const connection of this.connections.values()) {
      if (connection.lastSeen < limit) connection.socket.terminate();
    }
  }

  closeAll(): void {
    for (const connection of this.connections.values()) connection.socket.close(1001, 'shutdown');
  }
}
