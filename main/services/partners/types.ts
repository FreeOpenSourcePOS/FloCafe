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

/** Each adapter implements only the capabilities its partner's real API offers. */
export interface PartnerAdapter {
  id: string;
  testConnection?(credentials: Record<string, string>): Promise<{ ok: boolean; message?: string }>;
  pollInboundOrders?(credentials: Record<string, string>): Promise<PartnerInboundOrder[]>;
  pushOrderStatus?(externalOrderId: string, status: string): Promise<void>;
  quote?(request: PartnerDispatchRequest): Promise<PartnerQuote>;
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
}
