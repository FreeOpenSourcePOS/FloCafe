export const PARTNER_CAPABILITY_CHOICES = [
  ['inboundOrders', 'capReceive'],
  ['orderStatusPush', 'capStatus'],
  ['menuSync', 'capMenu'],
  ['outboundDispatch', 'capDispatch'],
  ['quote', 'capQuote'],
] as const;

export interface PartnerCredentialField {
  key: string;
  label: string;
  secret: boolean;
}

export interface PartnerCard {
  id: string;
  name: string;
  countries: string[];
  level: 'automated' | 'aggregator-covered' | 'manual-confirm';
  status: 'verified' | 'unverified' | 'deprecated';
  capabilities: Record<string, boolean>;
  credentialFields: PartnerCredentialField[];
  onboarding: string;
  connection: {
    enabled: boolean;
    capabilities: Record<string, boolean>;
    status: string;
    last_error: string | null;
  } | null;
  credentials: Record<string, string>;
}

export interface PendingMapping {
  id: string;
  provider: string;
  external_order_id: string;
  unmapped: {
    kind: 'item' | 'modifier';
    external_id: string;
    name: string;
    items?: { external_id: string; product_id: string | null }[];
  }[];
}

export interface DispatchSettings {
  default_provider: string;
  fallback_provider: string;
  policy: 'manual' | 'when_accepted' | 'when_ready';
  auto_dispatch_unpaid: boolean;
}

export interface MappingProduct {
  id: string;
  name: string;
  /** The sizes on sale. */
  variants?: { id: string; name: string }[];
  addon_groups?: { id: string; name: string; addons?: { id: string; name: string }[] }[];
}

/** The add-ons every one of these products offers, labelled with their group. */
export function sharedAddons(
  products: readonly MappingProduct[],
  productIds: readonly string[],
): { id: string; label: string }[] {
  const offered = productIds.map((id) =>
    (products.find((p) => p.id === id)?.addon_groups ?? []).flatMap((group) =>
      (group.addons ?? []).map((addon) => ({
        id: addon.id,
        label: `${group.name}: ${addon.name}`,
      })),
    ),
  );
  return (offered[0] ?? []).filter((addon) =>
    offered.every((list) => list.some((other) => other.id === addon.id)),
  );
}

export interface DeliveryJob {
  id: string;
  provider: string;
  status: string;
  rider_name: string | null;
  rider_phone: string | null;
  tracking_url: string | null;
  quote_minor: number | null;
  customer_fee_minor: number;
  partner_fee_minor: number;
  failure_reason?: string | null;
}

export const DELIVERY_STATUS_KEYS: Record<string, string> = {
  requested: 'statusRequested',
  assigned: 'statusAssigned',
  picked_up: 'statusPickedUp',
  delivered: 'statusDelivered',
  cancelled: 'statusCancelled',
  failed: 'statusFailed',
};

export interface PartnerQueueStatus {
  provider: string;
  pending: number;
  gave_up: number;
  next_attempt_at: number | null;
  attempts: number;
  last_error: string | null;
}

export interface MappingSuggestion {
  provider: string;
  external_id: string;
  candidates: { product_id: string; name: string; variant_id: string | null }[];
}

/** Two providers can reuse one external id, so a suggestion is keyed by both. */
export const suggestionKey = (provider: string, externalId: string) =>
  `${provider}\u0000${externalId}`;

/** The top candidate for each unmatched item, keyed by provider and external id. */
export function topSuggestions(
  list: readonly MappingSuggestion[],
): Record<string, MappingSuggestion['candidates'][number]> {
  return Object.fromEntries(
    list
      .filter((s) => s.candidates.length > 0)
      .map((s) => [suggestionKey(s.provider, s.external_id), s.candidates[0]]),
  );
}
