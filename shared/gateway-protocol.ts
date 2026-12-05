/**
 * The protocol between a POS and an ordering gateway, shared by the POS connector,
 * the reference gateway in `gateway/` and the settings screen. The written
 * specification is docs/reference/gateway-protocol.md.
 */
import type { ChannelOrderSubmission, ManualPaymentInstructions } from './channel-orders';
import type { AssistKind, OrderingSiteSettings } from './table-qr';

export const GATEWAY_PROTOCOL_VERSION = 1;
export const GATEWAY_CONNECT_PATH = '/v1/pos/connect';
export const GATEWAY_ENROLL_PATH = '/v1/enroll';
export const GATEWAY_STATUS_PATH = '/v1/pos/status';
export const GATEWAY_VERIFY_PATH = '/v1/pos/verify';
export const GATEWAY_REVOKE_PATH = '/v1/pos/enrollment';

/** The gateway a store uses unless its owner enters another. */
export const DEFAULT_GATEWAY_URL = 'https://blue.flopos.com';

/** A free store has traffic limits; an operator moves a store to the paid plan. */
export const GATEWAY_PLANS = ['free', 'paid'] as const;
export type GatewayPlan = (typeof GATEWAY_PLANS)[number];

export const GATEWAY_CREDENTIAL_PREFIX = 'flo_gw_';
/** What the log sanitizer redacts: the credential and the one-time setup code. */
export const GATEWAY_CREDENTIAL_PATTERN = /flo_gw_[A-Za-z0-9]+_[A-Za-z0-9_-]+/g;

export const GATEWAY_LIMITS = {
  /** Largest frame either side accepts. A menu snapshot is the biggest. */
  frameBytes: 8 * 1024 * 1024,
  /** Body of a forwarded API request, and of its reply. */
  apiBodyBytes: 256 * 1024,
  apiReplyBytes: 1024 * 1024,
  apiPathLength: 300,
  apiQueryLength: 1000,
  requestTimeoutMs: 15_000,
  pingIntervalMs: 25_000,
  /** The POS reconnects after this long with no message from the gateway. */
  silenceMs: 70_000,
  backoffMs: { start: 2_000, max: 120_000 },
  domainLength: 253,
  labelLength: 63,
  /** Gateway order ids a POS keeps answering `order.status` for. */
  trackingHours: 48,
  /** Largest product photo sent to the gateway. */
  imageBytes: 400 * 1024,
} as const;

// ── Frames ──────────────────────────────────────────────────────────────────

export type RequestFrame<T extends string = string, P = unknown> = {
  v: typeof GATEWAY_PROTOCOL_VERSION;
  id: string;
  type: T;
  payload: P;
};

export type ReplyFrame<P = unknown> = {
  v: typeof GATEWAY_PROTOCOL_VERSION;
  type: 'reply';
  re: string;
  ok: boolean;
  payload?: P;
  error?: { code: string; message: string; status?: number };
};

/** Messages the POS sends. Each is answered by a reply. */
export type PosMessages = {
  hello: HelloPayload;
  'menu.snapshot': { version: number; menu: PublicMenu };
  'menu.delta': MenuDelta;
  'store.status': StoreStatus;
  'order.status': OrderStatusUpdate;
};

/** Messages the gateway sends. Each is answered by a reply. */
export type GatewayMessages = {
  'order.submit': ChannelOrderSubmission;
  'order.quote': QuoteRequest;
  'api.request': ApiRequestPayload;
  'table.assist': AssistRequest;
  'image.get': ImageRequest;
  'webhook.forward': WebhookForwardPayload;
  'payment.claim': PaymentClaimPayload;
  ping: Record<string, never>;
};

export type PosMessageType = keyof PosMessages;
export type GatewayMessageType = keyof GatewayMessages;

export const POS_MESSAGE_TYPES = [
  'hello',
  'menu.snapshot',
  'menu.delta',
  'store.status',
  'order.status',
] as const satisfies readonly PosMessageType[];

export const GATEWAY_MESSAGE_TYPES = [
  'order.submit',
  'order.quote',
  'api.request',
  'table.assist',
  'image.get',
  'webhook.forward',
  'payment.claim',
  'ping',
] as const satisfies readonly GatewayMessageType[];

// ── Payloads ────────────────────────────────────────────────────────────────

export type HelloPayload = {
  protocol: number;
  app_version: string;
  capabilities: GatewayCapability[];
  /** Version of the menu the gateway should expect a delta against, if any. */
  menu_version: number | null;
};

export const GATEWAY_CAPABILITIES = ['orders', 'api'] as const;
export type GatewayCapability = (typeof GATEWAY_CAPABILITIES)[number];

export type HelloReply = {
  protocol: number;
  domain: string;
  /** True when the gateway holds no menu or order state for this store. */
  resync: boolean;
  server_time: string;
};

export type StoreStatus = {
  /** Ordering is on and not paused. */
  accepting: boolean;
  paused: boolean;
};

export type PublicOrdering = Pick<
  OrderingSiteSettings,
  'mode' | 'pay_note' | 'call_waiter' | 'request_bill' | 'ask_name' | 'ask_phone'
> & {
  /** Whether a counter or takeaway code is active. */
  counter: boolean;
};

export type PublicStore = {
  name: string;
  currency: string;
  fraction_digits: number;
  timezone: string;
  language: string;
  ordering: PublicOrdering;
  payments: {
    pay_now: boolean;
    provider_id: string | null;
    /** Manual-confirm methods the customer may choose; never an automatic payment. */
    manual_methods: { id: string; name: string }[];
  };
  /** SHA-256 of the counter code's token, or null when there is none. */
  counter_token_hash: string | null;
};

export type PublicCategory = {
  id: string;
  name: string;
  description: string | null;
  parent_id: string | null;
  sort_order: number;
};

export type PublicVariant = {
  id: string;
  name: string;
  price: number;
  available: boolean;
};

export type PublicProduct = {
  id: string;
  category_id: string | null;
  name: string;
  description: string | null;
  price: number;
  tags: string[];
  dietary_tags: string[];
  available: boolean;
  has_image: boolean;
  /** Changes when the photo does, so the gateway fetches it again. */
  image_version: string | null;
  variants: PublicVariant[];
  addon_group_ids: string[];
  sort_order: number;
};

export type PublicAddon = {
  id: string;
  name: string;
  price: number;
  available: boolean;
  max_quantity: number | null;
};

export type PublicAddonGroup = {
  id: string;
  name: string;
  required: boolean;
  min_selection: number;
  max_selection: number | null;
  allow_multiple_quantities: boolean;
  addons: PublicAddon[];
};

/** A table the customer may order for. The token itself never leaves the POS. */
export type PublicTable = { id: string; label: string; token_hash: string | null };

export type AssistRequest = { request_id: string; kind: AssistKind; table_id: string };
export type ImageRequest = { product_id: string; version: string };
export type ImageReply = { version: string; content_type: string; data_base64: string };

/** What a customer may see. Never costs, stock counts, staff or supplies. */
export type PublicMenu = {
  store: PublicStore;
  categories: PublicCategory[];
  products: PublicProduct[];
  addon_groups: PublicAddonGroup[];
  tables: PublicTable[];
};

export const MENU_COLLECTIONS = ['categories', 'products', 'addon_groups', 'tables'] as const;
export type MenuCollection = (typeof MENU_COLLECTIONS)[number];

export type MenuDelta = {
  base_version: number;
  version: number;
  store?: PublicStore;
  /** For each collection that changed: the entries to set, the ids to drop, and the final order. */
  changes: Partial<
    Record<MenuCollection, { upsert: unknown[]; remove: string[]; order: string[] }>
  >;
};

/** What the customer's tracking page shows. */
export const TRACKING_STATUSES = [
  'received',
  'accepted',
  'preparing',
  'ready',
  'completed',
  'rejected',
  'expired',
  'cancelled',
] as const;
export type TrackingStatus = (typeof TRACKING_STATUSES)[number];

export type OrderStatusUpdate = {
  gateway_order_id: string;
  status: TrackingStatus;
  /** One of the reject reasons, never free text. */
  reason: string | null;
  /** The number the customer is shown, the inbox number until staff accept. */
  display_number: string;
  order_number: string | null;
  updated_at: string;
};

export type QuoteRequest = Pick<ChannelOrderSubmission, 'order_type' | 'items'>;

export type QuoteReply = {
  currency: string;
  fraction_digits: number;
  subtotal: number;
  tax: number;
  total: number;
  /** Prices the POS would charge, in the order of the request. */
  lines: { unit_price: number; line_total: number }[];
};

export type SubmitReply = {
  /** Status of the inbox order: `pending_review`, or `accepted` when taken automatically. */
  status: string;
  duplicate: boolean;
  checkout_url?: string;
  expires_at?: string;
  manual_payment?: ManualPaymentInstructions;
};

/** The customer says they paid through a Manual-confirm method. The POS never treats it as payment. */
export type PaymentClaimPayload = { gateway_order_id: string; reference: string };
export type PaymentClaimReply = { claimed: true; reference: string; expires_at: string };

export type WebhookForwardPayload = {
  provider_id: string;
  body_base64: string;
  headers: Record<string, string | string[]>;
};

export type ApiRequestPayload = {
  method: string;
  /** Always under the integration API base path. */
  path: string;
  query: string;
  headers: Record<string, string>;
  body_base64: string | null;
  /** Opaque per-client hash for isolating relayed auth-failure limits. */
  client_id?: string;
};

export type ApiReplyPayload = {
  status: number;
  headers: Record<string, string>;
  body_base64: string;
};

// ── Domain and connection state ─────────────────────────────────────────────

export const CHECK_STATES = ['unknown', 'pending', 'ok', 'failed'] as const;
export type CheckState = (typeof CHECK_STATES)[number];

/** What the gateway reports about the store's domain, the authority on both checks. */
export type GatewayDomainStatus = {
  domain: string;
  plan: GatewayPlan;
  dns: CheckState;
  tls: CheckState;
  connected: boolean;
  last_seen: string | null;
  checked_at: string | null;
  detail: string | null;
};

export type DnsInstructions = {
  cname: { name: string; value: string };
  txt: { name: string; value: string };
};

export type EnrollReply = {
  store_id: string;
  /** The domain the gateway will serve: the one asked for, or a free name it chose. */
  domain: string;
  plan: GatewayPlan;
  /** Shown once. The POS keeps it in the operating system's secure storage. */
  credential: string;
  dns: DnsInstructions;
};

export const CONNECTION_STATES = [
  'not_configured',
  'offline_mode',
  'demo',
  'secure_storage_unavailable',
  'disconnected',
  'connecting',
  'connected',
] as const;
export type ConnectionState = (typeof CONNECTION_STATES)[number];

export type GatewayStatus = {
  connection: ConnectionState;
  gateway_url: string | null;
  domain: string | null;
  dns_instructions: DnsInstructions | null;
  remote: GatewayDomainStatus | null;
  /** The gateway could not be asked just now. */
  remote_error: string | null;
  last_heartbeat: string | null;
  last_error: string | null;
  ordering: 'accepting' | 'paused' | 'off';
  expose_api: boolean;
};

export const GATEWAY_ERROR_CODES = [
  'invalid_domain',
  'domain_taken',
  'invalid_gateway_url',
  'enroll_failed',
  'setup_code_required',
  'secure_storage_unavailable',
  'offline_mode',
  'not_configured',
  'gateway_unreachable',
  'gateway_rejected',
  'gateway_full',
] as const;
export type GatewayErrorCode = (typeof GATEWAY_ERROR_CODES)[number];

// ── Validation shared by the POS and the gateway ────────────────────────────

const LABEL = /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/;

/**
 * A lowercase ASCII host name with at least two labels. International names are
 * converted to punycode; IP addresses, ports, paths and credentials are refused.
 * Returns null when the input is not a plain domain.
 */
export function normalizeStoreDomain(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const trimmed = input.trim().toLowerCase();
  if (!trimmed || trimmed.length > GATEWAY_LIMITS.domainLength * 3) return null;
  if (/[\s/?#@:\\%[\]]/.test(trimmed)) return null;
  let host: string;
  try {
    host = new URL(`https://${trimmed}`).hostname;
  } catch {
    return null;
  }
  host = host.replace(/\.$/, '');
  if (host !== host.toLowerCase() || host.length > GATEWAY_LIMITS.domainLength) return null;
  const labels = host.split('.');
  if (labels.length < 2) return null;
  if (labels.every((label) => /^\d+$/.test(label))) return null;
  for (const label of labels) {
    if (label.length > GATEWAY_LIMITS.labelLength || !LABEL.test(label)) return null;
  }
  if (/^\d+$/.test(labels[labels.length - 1])) return null;
  return host;
}

export function isGatewayMessageType(value: unknown): value is GatewayMessageType {
  return (GATEWAY_MESSAGE_TYPES as readonly unknown[]).includes(value);
}

export function isPosMessageType(value: unknown): value is PosMessageType {
  return (POS_MESSAGE_TYPES as readonly unknown[]).includes(value);
}

export function parseFrame(raw: string): RequestFrame | ReplyFrame | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const frame = value as Record<string, unknown>;
  if (frame.v !== GATEWAY_PROTOCOL_VERSION) return null;
  if (frame.type === 'reply') {
    if (typeof frame.re !== 'string' || typeof frame.ok !== 'boolean') return null;
    return frame as unknown as ReplyFrame;
  }
  if (typeof frame.type !== 'string' || typeof frame.id !== 'string' || frame.id.length > 100) {
    return null;
  }
  return frame as unknown as RequestFrame;
}

export function replyOk<P>(re: string, payload?: P): ReplyFrame<P> {
  return { v: GATEWAY_PROTOCOL_VERSION, type: 'reply', re, ok: true, payload };
}

export function replyError(re: string, code: string, message: string, status?: number): ReplyFrame {
  return {
    v: GATEWAY_PROTOCOL_VERSION,
    type: 'reply',
    re,
    ok: false,
    error: { code, message, ...(status ? { status } : {}) },
  };
}
