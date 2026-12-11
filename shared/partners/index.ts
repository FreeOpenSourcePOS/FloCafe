/**
 * Partner registry: marketplaces and logistics companies the hub can connect to.
 * Only capabilities verified against the partner's official documentation may be true;
 * unresearched partners stay `manual-confirm` with no capabilities.
 */
export const PARTNER_CAPABILITY_KEYS = [
  'inboundOrders',
  'orderStatusPush',
  'menuSync',
  'availabilitySync',
  'outboundDispatch',
  'quote',
  'tracking',
  'cancel',
  'proofOfDelivery',
  'settlementData',
] as const;
export type PartnerCapability = (typeof PARTNER_CAPABILITY_KEYS)[number];

export type PartnerLevel = 'automated' | 'aggregator-covered' | 'manual-confirm';
export type PartnerStatus = 'verified' | 'unverified' | 'deprecated';

export interface PartnerCredentialField {
  key: string;
  label: string;
  secret: boolean;
  helpUrl?: string;
}

export interface PartnerDefinition {
  id: string;
  name: string;
  /** ISO country codes; `*` means everywhere. */
  countries: readonly string[];
  level: PartnerLevel;
  status: PartnerStatus;
  capabilities: Readonly<Record<PartnerCapability, boolean>>;
  credentialFields: readonly PartnerCredentialField[];
  onboarding: string;
  docsUrl: string | null;
  verifiedAt: string | null;
  /** Shown only for installs that already depend on it. */
  legacy?: boolean;
  /** The partner pushes events to a gateway webhook URL (`partner-<id>`), verified by its adapter. */
  inboundWebhook?: boolean;
}

const none = Object.fromEntries(PARTNER_CAPABILITY_KEYS.map((k) => [k, false])) as Record<
  PartnerCapability,
  boolean
>;
const all = Object.fromEntries(PARTNER_CAPABILITY_KEYS.map((k) => [k, true])) as Record<
  PartnerCapability,
  boolean
>;

const requestAccess = (id: string, name: string, countries: string[]): PartnerDefinition => ({
  id,
  name,
  countries,
  level: 'manual-confirm',
  status: 'unverified',
  capabilities: none,
  credentialFields: [],
  onboarding: `${name} opens its API to approved POS partners. Request access from ${name}; no adapter is available yet.`,
  docsUrl: null,
  verifiedAt: null,
});

export const PARTNERS: readonly PartnerDefinition[] = [
  {
    id: 'mock',
    name: 'Demo partner (simulated)',
    inboundWebhook: true,
    countries: ['*'],
    level: 'automated',
    status: 'verified',
    capabilities: all,
    credentialFields: [
      { key: 'store_id', label: 'Store ID', secret: false },
      { key: 'api_key', label: 'API key', secret: true },
    ],
    onboarding: 'Simulates orders, riders and tracking on this computer. No network is used.',
    docsUrl: null,
    verifiedAt: '2026-12-11',
  },
  {
    id: 'custom_api',
    name: 'Custom API (your own fleet or platform)',
    countries: ['*'],
    level: 'automated',
    status: 'verified',
    capabilities: {
      ...none,
      inboundOrders: true,
      orderStatusPush: true,
      outboundDispatch: true,
      tracking: true,
      cancel: true,
    },
    credentialFields: [],
    onboarding:
      'Uses the Integration API: create a key with channel-order scopes and subscribe a signed webhook.',
    docsUrl: null,
    verifiedAt: '2026-12-11',
  },
  {
    ...requestAccess('chowdeck', 'Chowdeck', ['NG']),
    onboarding:
      'Chowdeck has a public API (orders, menu, delivery). Create an API key in the Chowdeck dashboard under Settings > Developers. The adapter is not available yet.',
    docsUrl: 'https://chowdeck-api.readme.io',
  },
  requestAccess('zomato', 'Zomato', ['IN']),
  requestAccess('swiggy', 'Swiggy', ['IN']),
];

export function partnerById(id: string): PartnerDefinition | undefined {
  return PARTNERS.find((partner) => partner.id === id);
}

/** Partners offered for a store country; `legacyIds` are installs that already depend on one. */
export function partnersForCountry(country: string, legacyIds: readonly string[] = []) {
  const code = country.toUpperCase();
  return PARTNERS.filter(
    (p) =>
      (!p.legacy || legacyIds.includes(p.id)) &&
      (p.countries.includes('*') || p.countries.includes(code)),
  );
}

/** Gateway webhook provider id for a partner; payment providers never start with this prefix. */
export const PARTNER_WEBHOOK_PREFIX = 'partner-';
export const partnerWebhookId = (id: string) => `${PARTNER_WEBHOOK_PREFIX}${id}`;
export const PARTNER_WEBHOOK_IDS: readonly string[] = PARTNERS.filter((p) => p.inboundWebhook).map(
  (p) => partnerWebhookId(p.id),
);
