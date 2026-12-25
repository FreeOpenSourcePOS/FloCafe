/** What an adapter hands the hub for an order a customer placed on the partner's platform. */
export interface PartnerInboundOrder {
  external_order_id: string;
  order_type: 'delivery' | 'takeaway';
  customer?: { name?: string | null; phone?: string | null };
  note?: string | null;
  payment: 'prepaid' | 'cod';
  fulfilled_by: 'platform' | 'own' | 'customer_pickup';
  /** Pickup code or OTP shown to staff for the rider handoff. */
  pickup_code?: string | null;
  items: PartnerInboundItem[];
  /** Set by the server, never read from a sender: came in on the inbox route. */
  inbox_route?: true;
}

export interface PartnerInboundItem {
  external_id: string;
  name: string;
  quantity: number;
  special_instructions?: string | null;
  modifiers?: { external_id: string; name: string; quantity?: number }[];
}

export interface PartnerQuote {
  provider: string;
  fee_minor: number;
  eta_minutes: number;
}

export interface PartnerDispatchRequest {
  order_id: number;
  /** The hub's delivery job id, set when the hub dispatches. */
  job_id?: string;
  pickup_address: string;
  dropoff_address: string;
  dropoff_phone?: string | null;
}

export interface PartnerJobUpdate {
  event_id: string;
  external_id: string;
  status: 'requested' | 'assigned' | 'picked_up' | 'delivered' | 'cancelled' | 'failed';
  rider_name?: string | null;
  rider_phone?: string | null;
  rider_vehicle?: string | null;
  tracking_url?: string | null;
  eta_minutes?: number | null;
  proof_code?: string | null;
  failure_reason?: string | null;
}

export interface PartnerWebhookResult {
  orders: PartnerInboundOrder[];
  jobUpdates: { external_id: string; update: PartnerJobUpdate }[];
}

export interface AvailabilityItem {
  external_id: string;
  in_stock: boolean;
}

/** A sellable line on a partner menu: a product, or one variant of a product. */
export interface PartnerMenuItem {
  product_id: string;
  variant_id: string | null;
  category_id: string | null;
  name: string;
  description: string | null;
  price_minor: number;
  available: boolean;
  modifier_group_ids: string[];
  sort_order: number;
}

export interface PartnerMenuModifierGroup {
  id: string;
  name: string;
  required: boolean;
  min_selection: number;
  max_selection: number | null;
  modifiers: {
    addon_id: string;
    name: string;
    price_minor: number;
    available: boolean;
  }[];
}

/** Partner-neutral view of the POS catalog, derived from the public menu; prices are minor units. */
export interface PartnerMenuSnapshot {
  currency: string;
  categories: {
    id: string;
    name: string;
    parent_id: string | null;
    sort_order: number;
  }[];
  items: PartnerMenuItem[];
  modifier_groups: PartnerMenuModifierGroup[];
}

/** The ids the partner assigned, so inbound orders map without the fix-up screen. */
export interface PartnerMenuPushResult {
  items: {
    product_id: string;
    variant_id: string | null;
    external_id: string;
  }[];
  modifiers: { addon_id: string; external_id: string }[];
}

/** Each adapter implements only the capabilities its partner's real API offers. */
export interface PartnerAdapter {
  id: string;
  testConnection?(credentials: Record<string, string>): Promise<{ ok: boolean; message?: string }>;
  pollInboundOrders?(credentials: Record<string, string>): Promise<PartnerInboundOrder[]>;
  pushOrderStatus?(externalOrderId: string, status: string): Promise<void>;
  quote?(request: PartnerDispatchRequest): Promise<PartnerQuote>;
  /** Throw PartnerError only when no rider will come; other errors count as unconfirmed. */
  dispatch?(request: PartnerDispatchRequest): Promise<PartnerJobUpdate>;
  cancel?(externalId: string): Promise<PartnerJobUpdate>;
  /** Delivers a queued signed webhook body to the partner's own endpoint. */
  pushWebhook?(event: string, body: string): Promise<void>;
  /** Verifies the partner's signature and turns a pushed webhook into orders and delivery updates. */
  parseWebhook?(
    rawBody: Buffer,
    headers: Record<string, string | string[]>,
    credentials: Record<string, string>,
  ): PartnerWebhookResult;
  pushAvailability?(credentials: Record<string, string>, items: AvailabilityItem[]): Promise<void>;
  /** Replaces the partner's menu with the snapshot and reports the external ids it assigned. */
  pushMenu?(
    credentials: Record<string, string>,
    snapshot: PartnerMenuSnapshot,
  ): Promise<PartnerMenuPushResult>;
  /** Opens or closes the partner storefront (the POS paused switch). */
  pushStoreOpen?(credentials: Record<string, string>, open: boolean): Promise<void>;
}
