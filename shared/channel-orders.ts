/** External orders wait for acceptance before becoming POS orders. */

export const CHANNEL_ORDER_STATUSES = [
  'pending_review',
  'accepted',
  'rejected',
  'expired',
] as const;
export type ChannelOrderStatus = (typeof CHANNEL_ORDER_STATUSES)[number];

/** Pay later is the only state in use until online payments exist. */
export const CHANNEL_PAYMENT_STATES = [
  'pay_later',
  'pay_now_pending',
  'paid',
  'needs_attention',
] as const;
export type ChannelPaymentState = (typeof CHANNEL_PAYMENT_STATES)[number];

export const CHANNEL_ORDER_TYPES = ['dine_in', 'takeaway', 'delivery'] as const;
export type ChannelOrderType = (typeof CHANNEL_ORDER_TYPES)[number];

export const CHANNEL_ACCEPTANCE_MODES = ['cashier', 'auto'] as const;
export type ChannelAcceptanceMode = (typeof CHANNEL_ACCEPTANCE_MODES)[number];

export const CHANNEL_REJECT_REASONS = [
  'out_of_stock',
  'kitchen_busy',
  'closed',
  'invalid_order',
  'other',
] as const;
export type ChannelRejectReason = (typeof CHANNEL_REJECT_REASONS)[number];

export const CHANNEL_LIMITS = {
  items: 50,
  quantity: 99,
  addonsPerItem: 20,
  text: 500,
  name: 80,
  phone: 30,
  sourceId: 64,
  gatewayOrderId: 100,
  /** Open orders one table may have in the inbox at once. */
  pendingPerTable: 3,
  /** Open orders the inbox holds in all. */
  pendingTotal: 100,
  expiryMinutes: { min: 1, max: 240, default: 15 },
  /** Name and phone are erased this long after a decision; held partner orders: arrival or release. */
  contactRetentionDays: 14,
} as const;

export type ChannelOrderItem = {
  product_id: string;
  variant_id?: string | null;
  quantity: number;
  special_instructions?: string | null;
  addons?: { id: string; quantity?: number }[];
};

export type ChannelOrderSubmission = {
  gateway_order_id: string;
  /** `qr`, `api`, `api:<external_system>`, `simulator`, or `orderflow:<provider>`. */
  source: string;
  order_type: ChannelOrderType;
  table_id?: string | null;
  customer?: { name?: string | null; phone?: string | null } | null;
  note?: string | null;
  items: ChannelOrderItem[];
  payment_intent?: 'pay_later' | 'pay_now';
  /** With `pay_now`: pay through this owner-configured Manual-confirm method instead of the provider. */
  manual_method_id?: string;
};

export const MANUAL_QR_KINDS = ['none', 'upi', 'pix', 'promptpay'] as const;
export type ManualQrKind = (typeof MANUAL_QR_KINDS)[number];

export const MANUAL_REFERENCE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9 ._:/#-]{2,63}$/;

/** What the customer sees after choosing a Manual-confirm method; the order is never paid by this alone. */
export type ManualPaymentInstructions = {
  method_id: string;
  name: string;
  instructions: string;
  payment_url: string | null;
  /** SVG of the standard QR with the exact amount, base64, or null when the method has none. */
  qr_svg_base64: string | null;
  amount: string;
  currency: string;
  expires_at: string;
  /** The reference the customer entered, once they said they paid. */
  claimed_reference: string | null;
};

export type ChannelOrderManualPayment = {
  method_name: string;
  amount: string;
  currency: string;
  /** Null until the customer says they paid. */
  reference: string | null;
  claimed_at: string | null;
  state: 'awaiting_customer' | 'customer_says_paid' | 'confirmed' | 'declined' | 'expired';
};

export type ChannelOrderLineAddon = {
  id: string;
  name: string;
  quantity: number;
};

export type ChannelOrderLine = Omit<ChannelOrderItem, 'addons'> & {
  name: string;
  variant_name: string | null;
  addons?: ChannelOrderLineAddon[];
};

export type ChannelOrder = {
  id: string;
  gateway_order_id: string;
  source: string;
  order_type: ChannelOrderType;
  table_id: string | null;
  table_label: string | null;
  display_number: string;
  customer_name: string | null;
  customer_phone: string | null;
  note: string | null;
  items: ChannelOrderLine[];
  estimated_subtotal: number;
  currency: string;
  status: ChannelOrderStatus;
  reason: string | null;
  last_error: string | null;
  payment_state: ChannelPaymentState;
  manual_payment: ChannelOrderManualPayment | null;
  order_id: number | null;
  order_number: string | null;
  edited: boolean;
  received_at: string;
  expires_at: string;
  decided_at: string | null;
  decided_by: string | null;
};

export type ChannelOrderSummary = {
  pending: number;
  /** Customers waiting for the waiter or the bill. */
  assists: number;
  paused: boolean;
  /** Orders whose online payment needs a manual refund or review. */
  payments_attention: number;
  simulate_available: boolean;
};

export type ChannelOrderSettings = {
  acceptance_mode: ChannelAcceptanceMode;
  auto_accept_types: ChannelOrderType[];
  expiry_minutes: number;
  paused: boolean;
};

export type ChannelOrderEdit = { index: number; quantity?: number; remove?: boolean };

export function isChannelRejectReason(value: unknown): value is ChannelRejectReason {
  return (CHANNEL_REJECT_REASONS as readonly unknown[]).includes(value);
}
