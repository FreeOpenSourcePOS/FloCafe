/**
 * Contracts of the integration API, its keys, webhooks and menu sync, shared by
 * the backend and the renderer. Scope and field group ids are persisted.
 */
import { DOMAIN_EVENT_TYPES, type DomainEventType } from './domain-events';
import type { PermissionId } from './permissions';

export const INTEGRATION_API_BASE = '/api/integrations/v1';
export const API_KEY_PREFIX = 'flo_ik_';
export const WEBHOOK_SECRET_PREFIX = 'whsec_';

export const INTEGRATION_SCOPES = [
  'menu:read',
  'menu:write',
  'orders:read',
  'orders:write',
  'payments:record',
  'inventory:read',
  'inventory:write',
  'customers:read',
  'tables:read',
  'events:read',
  'tables:write',
  'coupons:read',
  'coupons:write',
  'customers:write',
  'reports:read',
  'webhooks:manage',
] as const;
export type IntegrationScope = (typeof INTEGRATION_SCOPES)[number];

/** Never preselected: these record money, give discounts, or reach personal data or webhooks. */
export const SENSITIVE_SCOPES: readonly IntegrationScope[] = [
  'payments:record',
  'coupons:write',
  'customers:write',
  'reports:read',
  'webhooks:manage',
];

/**
 * The staff permission behind each scope. A key never does more than the person
 * accountable for it may do.
 */
export const SCOPE_PERMISSIONS: Readonly<Record<IntegrationScope, PermissionId | null>> = {
  'menu:read': 'catalog.view',
  'menu:write': 'catalog.manage',
  'orders:read': 'orders.read',
  'orders:write': 'orders.create',
  'payments:record': 'payments.take',
  'inventory:read': 'inventory.view',
  'inventory:write': 'inventory.manage',
  'customers:read': 'customers.view',
  'tables:read': 'tables.view',
  'events:read': null,
  'tables:write': 'tables.manage',
  'coupons:read': 'coupons.manage',
  'coupons:write': 'coupons.manage',
  'customers:write': 'customers.edit',
  'reports:read': 'reports.view',
  'webhooks:manage': 'integrations.manage',
};

/** Menu fields an owner may let a website change. All are off by default. */
export const MENU_FIELD_GROUPS = ['price', 'availability', 'description', 'images'] as const;
export type MenuFieldGroup = (typeof MENU_FIELD_GROUPS)[number];

export const MAPPING_ENTITY_TYPES = [
  'product',
  'product_variant',
  'category',
  'addon_group',
  'addon',
] as const;
export type MappingEntityType = (typeof MAPPING_ENTITY_TYPES)[number];

export const MAX_API_KEYS = 20;
export const MAX_WEBHOOK_ENDPOINTS = 10;
export const MAX_LABEL_LENGTH = 60;
export const EXTERNAL_SYSTEM_PATTERN = /^[a-z0-9][a-z0-9_-]{0,39}$/;

/** Receivers reject signatures older than this. */
export const WEBHOOK_REPLAY_WINDOW_SECONDS = 300;
/** Delay before each retry, in seconds. A delivery that fails them all is dead. */
export const WEBHOOK_RETRY_DELAYS = [10, 60, 300, 1800, 7200, 21600, 43200, 86400] as const;
export const WEBHOOK_TEST_EVENT = 'webhook.test';

export type WebhookDeliveryStatus = 'pending' | 'delivered' | 'dead';

export type ApiKeySummary = {
  id: string;
  label: string;
  hint: string;
  scopes: IntegrationScope[];
  external_system: string;
  created_at: string;
  last_used_at: string | null;
};

export type WebhookSummary = {
  id: string;
  label: string;
  url: string;
  event_types: DomainEventType[];
  enabled: boolean;
  api_key_id: string | null;
  needs_secret: boolean;
  pending: number;
  dead: number;
  last_delivered_at: string | null;
  last_error: string | null;
};

export type WebhookDelivery = {
  id: number;
  event_id: string;
  event_type: string;
  status: WebhookDeliveryStatus;
  attempts: number;
  last_status_code: number | null;
  last_error: string | null;
  created_at: string;
  next_attempt_at: string | null;
  delivered_at: string | null;
};

export type IntegrationSettings = {
  api_enabled: boolean;
  menu_write_groups: MenuFieldGroup[];
  /** False when this computer cannot encrypt secrets, so webhooks cannot be added. */
  webhooks_supported: boolean;
};

export function isIntegrationScope(value: unknown): value is IntegrationScope {
  return (INTEGRATION_SCOPES as readonly unknown[]).includes(value);
}

export function isDomainEventType(value: unknown): value is DomainEventType {
  return (DOMAIN_EVENT_TYPES as readonly unknown[]).includes(value);
}

/** The read scope an event needs beyond `events:read`. Null: identifiers only, no extra scope. */
export function eventScope(type: string): IntegrationScope | null {
  const family = type.split('.')[0];
  if (family === 'menu') return 'menu:read';
  if (['order', 'kitchen', 'bill', 'refund', 'channel_order', 'payment'].includes(family)) {
    return 'orders:read';
  }
  if (family === 'table') return 'tables:read';
  if (family === 'customer') return 'customers:read';
  if (family === 'inventory') return 'inventory:read';
  return null;
}
