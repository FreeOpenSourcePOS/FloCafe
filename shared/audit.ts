/**
 * Closed audit action registry shared by the backend writer, the read API and
 * the renderer. An action id is `<entity>.<verb>`; both halves are translation
 * keys under `audit.entity` and `audit.verb`. Ids are persisted, so never reuse
 * one for a different meaning.
 */
import type { DomainEventType } from './domain-events';

export const AUDIT_CATEGORIES = [
  'orders',
  'payments',
  'refunds',
  'discounts',
  'catalog',
  'inventory',
  'customers',
  'staff',
  'tables',
  'cash',
  'expenses',
  'settings',
  'printing',
  'tax',
  'integrations',
  'security',
  'system',
] as const;
export type AuditCategory = (typeof AUDIT_CATEGORIES)[number];

export const AUDIT_SEVERITIES = ['info', 'notable', 'critical'] as const;
export type AuditSeverity = (typeof AUDIT_SEVERITIES)[number];

export const AUDIT_OUTCOMES = ['success', 'failure', 'denied', 'rate_limited'] as const;
export type AuditOutcome = (typeof AUDIT_OUTCOMES)[number];

export const AUDIT_SOURCES = ['pos', 'kds', 'server_app', 'api', 'qr', 'ai', 'system'] as const;
export type AuditSource = (typeof AUDIT_SOURCES)[number];

/** The category only holders of `audit.security.view` may read. */
export const AUDIT_SECURITY_CATEGORY: AuditCategory = 'security';

export type AuditActionDefinition = {
  category: AuditCategory;
  severity: AuditSeverity;
  /** Domain event emitted in the same transaction as the audit row. */
  event?: DomainEventType;
};

function action(
  category: AuditCategory,
  severity: AuditSeverity = 'info',
  event?: DomainEventType,
): AuditActionDefinition {
  return event ? { category, severity, event } : { category, severity };
}

export const AUDIT_ACTIONS = {
  // Orders
  'order.created': action('orders', 'info', 'order.created'),
  'order.scheduled': action('orders', 'info', 'order.scheduled'),
  'order.sent_to_payment': action('orders', 'info', 'order.updated'),
  'order.schedule_updated': action('orders', 'info', 'order.updated'),
  'order.items_added': action('orders', 'info', 'order.items_added'),
  'order.status_changed': action('orders', 'info', 'order.status_changed'),
  'order.customer_updated': action('orders', 'info', 'order.updated'),
  'order.converted': action('orders', 'notable', 'order.updated'),
  'order.released': action('orders', 'info', 'order.released'),
  'order.release_blocked': action('orders', 'notable', 'order.release_blocked'),
  'order.delivery_overridden': action('orders', 'notable', 'order.updated'),
  'order.charge_updated': action('orders', 'notable', 'order.updated'),
  'order.discounted': action('discounts', 'notable', 'order.discount_applied'),
  'order.coupon_applied': action('discounts', 'info', 'order.discount_applied'),
  'order.coupon_removed': action('discounts', 'info', 'order.updated'),
  'coupon.created': action('discounts', 'notable'),
  'coupon.updated': action('discounts', 'notable'),
  'coupon.archived': action('discounts', 'notable'),
  'coupon.deleted': action('discounts', 'notable'),
  'coupon.codes_issued': action('discounts', 'notable'),
  'coupon.code_withdrawn': action('discounts', 'notable'),
  'order.other': action('orders', 'info', 'order.updated'),
  'order_item.discounted': action('discounts', 'notable', 'order.discount_applied'),
  'order_item.price_overridden': action('discounts', 'notable', 'order.item.edited'),
  'order_item.status_changed': action('orders', 'info', 'order.item.status_changed'),
  'order_item.cancelled': action('orders', 'notable', 'order.item.cancelled'),
  'order_item.voided': action('orders', 'critical', 'order.item.voided'),
  'order_item.edited': action('orders', 'notable', 'order.item.edited'),
  'order_item.restored': action('orders', 'notable', 'order.item.restored'),
  'order_item.moved': action('orders', 'notable', 'order.item.edited'),
  'held_order.saved': action('orders'),
  'held_order.deleted': action('orders'),

  // Payments, bills, refunds
  'bill.generated': action('payments', 'info', 'bill.created'),
  'bill.split': action('payments', 'notable', 'bill.created'),
  'bill.split_undone': action('payments', 'notable', 'order.updated'),
  'bill.payment_recorded': action('payments', 'info', 'bill.payment_recorded'),
  'bill.payment_corrected': action('payments', 'critical', 'order.updated'),
  'bill.archived': action('payments', 'notable', 'order.updated'),
  'bill.restored': action('payments', 'notable', 'order.updated'),
  'bill.deleted': action('payments', 'critical', 'order.updated'),
  'refund.issued': action('refunds', 'critical', 'refund.created'),
  'payment_method.created': action('settings', 'notable'),
  'payment_method.updated': action('settings', 'notable'),
  'payment_method.archived': action('settings', 'notable'),
  'payment_method.restored': action('settings'),
  'payment_method.deleted': action('settings', 'critical'),
  'payment_method.merged': action('settings', 'critical'),
  'cash_drawer.opened': action('cash', 'notable'),

  // Catalog
  'product.created': action('catalog', 'info', 'menu.product.created'),
  'product.updated': action('catalog', 'info', 'menu.product.updated'),
  'product.price_changed': action('catalog', 'notable', 'menu.product.price_changed'),
  'product.availability_changed': action('catalog', 'info', 'menu.product.availability_changed'),
  'product.archived': action('catalog', 'notable', 'menu.product.archived'),
  'product.restored': action('catalog', 'info', 'menu.product.restored'),
  'product.deleted': action('catalog', 'critical', 'menu.product.deleted'),
  'product_variant.archived': action('catalog', 'notable'),
  'product_variant.restored': action('catalog'),
  'product_variant.deleted': action('catalog', 'critical'),
  'catalog.cleared': action('catalog', 'critical'),
  'product.imported': action('catalog', 'notable', 'menu.product.updated'),
  'product.bulk_updated': action('catalog', 'notable', 'menu.product.updated'),
  'category.created': action('catalog', 'info', 'menu.category.created'),
  'category.updated': action('catalog', 'info', 'menu.category.updated'),
  'category.reordered': action('catalog', 'info', 'menu.category.updated'),
  'category.archived': action('catalog', 'notable', 'menu.category.archived'),
  'category.restored': action('catalog', 'info', 'menu.category.restored'),
  'category.deleted': action('catalog', 'critical', 'menu.category.deleted'),
  'category.imported': action('catalog', 'notable', 'menu.category.updated'),
  'addon_group.created': action('catalog', 'info', 'menu.addon_group.created'),
  'addon_group.updated': action('catalog', 'info', 'menu.addon_group.updated'),
  'addon_group.archived': action('catalog', 'notable', 'menu.addon_group.archived'),
  'addon_group.restored': action('catalog', 'info', 'menu.addon_group.restored'),
  'addon_group.deleted': action('catalog', 'critical', 'menu.addon_group.deleted'),
  'addon.created': action('catalog', 'info', 'menu.addon_group.updated'),
  'addon.updated': action('catalog', 'info', 'menu.addon_group.updated'),
  'addon.price_changed': action('catalog', 'notable', 'menu.addon_group.updated'),
  'addon.archived': action('catalog', 'notable', 'menu.addon_group.updated'),
  'addon.restored': action('catalog', 'info', 'menu.addon_group.updated'),
  'addon.deleted': action('catalog', 'critical', 'menu.addon_group.updated'),
  'addon.imported': action('catalog', 'notable', 'menu.addon_group.updated'),

  // Inventory
  'product.stock_adjusted': action('inventory', 'notable'),
  'supply.created': action('inventory'),
  'supply.updated': action('inventory'),
  'supply.archived': action('inventory', 'notable'),
  'supply.restored': action('inventory'),
  'supply.deleted': action('inventory', 'critical'),
  'supply.stock_adjusted': action('inventory', 'notable'),
  'supply.imported': action('inventory', 'notable'),
  'supply.import_undone': action('inventory', 'notable'),
  'recipe.imported': action('inventory', 'notable', 'menu.product.updated'),
  'recipe.import_undone': action('inventory', 'notable', 'menu.product.updated'),
  'recipe.updated': action('inventory', 'info', 'menu.product.updated'),
  'recipe.deleted': action('inventory', 'notable', 'menu.product.updated'),

  // Customers
  'customer.created': action('customers', 'info', 'customer.created'),
  'customer.updated': action('customers', 'info', 'customer.updated'),
  'customer.imported': action('customers', 'notable', 'customer.updated'),
  'customer.deleted': action('customers', 'critical', 'customer.deleted'),
  'customer.anonymized': action('customers', 'critical', 'customer.anonymized'),
  'customer.repaired': action('customers', 'notable', 'customer.updated'),

  // Staff
  'staff.created': action('staff', 'notable'),
  'staff.updated': action('staff'),
  'staff.role_changed': action('staff', 'critical'),
  'staff.credentials_changed': action('security', 'critical'),
  'staff.archived': action('staff', 'critical', 'staff.archived'),
  'staff.restored': action('staff', 'notable', 'staff.restored'),
  'staff.deleted': action('staff', 'critical', 'staff.deleted'),

  // Tables and floor plan
  'table.created': action('tables', 'info', 'table.created'),
  'table.updated': action('tables', 'info', 'table.updated'),
  'table.moved': action('tables', 'info', 'table.updated'),
  'table.archived': action('tables', 'notable', 'table.archived'),
  'table.restored': action('tables', 'info', 'table.restored'),
  'table.deleted': action('tables', 'critical', 'table.deleted'),
  'table.status_changed': action('tables', 'info', 'table.status_changed'),
  'table.order_moved': action('tables', 'notable', 'table.status_changed'),
  'table.items_moved': action('tables', 'notable', 'table.status_changed'),
  'floor.updated': action('tables', 'info', 'table.updated'),
  'floor.deleted': action('tables', 'notable', 'table.updated'),
  'kitchen_station.created': action('settings'),
  'kitchen_station.updated': action('settings'),
  'kitchen_station.assigned': action('settings', 'notable'),
  'kitchen_station.archived': action('settings', 'notable'),
  'kitchen_station.restored': action('settings'),
  'kitchen_station.deleted': action('settings', 'critical'),
  'counter.created': action('settings'),
  'counter.updated': action('settings'),
  'counter.deleted': action('settings', 'notable'),

  // Cash and expenses
  'cash_session.opened': action('cash', 'notable', 'shift.opened'),
  'cash_session.closed': action('cash', 'notable', 'shift.closed'),
  'cash_movement.recorded': action('cash', 'notable'),
  'cash_movement.voided': action('cash', 'critical'),
  'cash_day.closed': action('cash', 'critical', 'cash.day_closed'),
  'cash_variance.reviewed': action('cash', 'notable'),
  'expense_category.created': action('expenses'),
  'expense_category.updated': action('expenses'),
  'expense_category.archived': action('expenses', 'notable'),
  'expense_category.restored': action('expenses'),
  'expense_category.deleted': action('expenses', 'critical'),
  'expense.created': action('expenses', 'notable'),
  'expense.voided': action('expenses', 'critical'),
  'expense.replaced': action('expenses', 'critical'),
  'expense.paid': action('expenses', 'notable'),
  'expense.payment_reversed': action('expenses', 'critical'),

  // Settings, printing, tax
  'settings.updated': action('settings', 'notable'),
  'charges.updated': action('settings', 'notable'),
  'kds_pairing.created': action('settings', 'notable'),
  'display_token.created': action('settings', 'notable'),
  'display_token.revoked': action('settings', 'notable'),
  'printer.created': action('printing', 'notable'),
  'printer.updated': action('printing', 'notable'),
  'printer.default_changed': action('printing'),
  'printer.deleted': action('printing', 'critical'),
  'print_template.created': action('printing'),
  'print_template.updated': action('printing'),
  'print_template.activated': action('printing', 'notable'),
  'print_template.archived': action('printing', 'notable'),
  'print_template.rolled_back': action('printing', 'notable'),
  'print_template.imported': action('printing', 'notable'),
  'tax_config.changed': action('tax', 'critical'),
  'sound.created': action('settings'),
  'sound.updated': action('settings'),
  'sound.replaced': action('settings'),
  'sound.deleted': action('settings', 'notable'),

  // Integrations
  'whatsapp.updated': action('integrations', 'notable'),
  'whatsapp.connected': action('integrations', 'notable'),
  'whatsapp.disconnected': action('integrations', 'notable'),
  'whatsapp_message.sent': action('integrations'),
  'cloud.updated': action('integrations', 'notable'),
  'cloud_data.deleted': action('integrations', 'critical'),
  'mobile_access.rotated': action('security', 'critical'),
  'google_drive.updated': action('integrations', 'notable'),
  'google_drive.connected': action('integrations', 'critical'),
  'google_drive.disconnected': action('integrations', 'critical'),
  'dropbox.updated': action('integrations', 'notable'),
  'dropbox.connected': action('integrations', 'critical'),
  'dropbox.disconnected': action('integrations', 'critical'),

  // Security
  'auth.login': action('security'),
  'auth.pin_login': action('security'),
  'auth.password_changed': action('security', 'notable'),
  'auth.pin_changed': action('security', 'notable'),
  'auth.password_recovered': action('security', 'critical'),
  'approval_pin.failed': action('security', 'critical'),
  'master_pin.changed': action('security', 'critical'),
  'master_pin.failed': action('security', 'critical'),
  'permission.changed': action('security', 'critical'),
  'menu_access.updated': action('security', 'critical'),
  'secure_network.updated': action('security', 'critical'),
  'database.exported': action('security', 'critical'),
  'database.imported': action('security', 'critical'),
  'database.restored': action('security', 'critical'),
  'database.initialized': action('security', 'critical'),
  'database.currency_reset': action('security', 'critical'),
  'database.cleared': action('security', 'critical'),
  'demo_mode.entered': action('security', 'critical'),
  'demo_mode.exited': action('security', 'critical'),
  'demo_data.reset': action('security', 'notable'),
  'demo_data.deleted': action('security', 'notable'),
  'partner.connected': action('settings', 'notable'),
  'partner.updated': action('settings', 'notable'),
  'partner.disconnected': action('settings', 'notable'),
  'partner.queue_retried': action('settings', 'info'),
  'partner.queue_cleared': action('settings', 'notable'),
  'delivery_job.created': action('orders', 'info'),
  'delivery_job.updated': action('orders', 'info'),
  'channel_order.received': action('orders', 'info', 'channel_order.received'),
  'channel_order.accepted': action('orders', 'info', 'channel_order.accepted'),
  'channel_order.edited': action('orders', 'notable'),
  'channel_order.rejected': action('orders', 'notable', 'channel_order.rejected'),
  'channel_order.expired': action('orders', 'notable', 'channel_order.expired'),
  'channel_order_settings.updated': action('settings', 'notable'),
  'online_payment.settings_updated': action('payments', 'critical'),
  'online_payment.checkout_created': action('payments', 'info', 'payment.online.pending'),
  'online_payment.verified': action('payments', 'notable', 'payment.online.succeeded'),
  'online_payment.mismatch': action('payments', 'critical'),
  'online_payment.failed': action('payments', 'notable', 'payment.online.failed'),
  'online_payment.expired': action('payments', 'notable', 'payment.online.expired'),
  'online_payment.refunded': action('payments', 'critical', 'payment.online.refunded'),
  'online_payment.refund_requested': action('payments', 'critical'),
  'online_payment.refund_failed': action('payments', 'critical'),
  'online_payment.manual_refund_required': action('payments', 'critical'),
  'online_payment.manual_started': action('payments', 'info', 'payment.online.pending'),
  'online_payment.manual_declined': action('payments', 'notable', 'payment.online.failed'),
  'online_payment.manual_claimed': action('payments', 'notable'),
  'online_payment.manual_confirmed': action('payments', 'critical', 'payment.online.succeeded'),
  'api_key.created': action('security', 'critical'),
  'api_key.updated': action('security', 'critical'),
  'api_key.revoked': action('security', 'critical'),
  'gateway.connected': action('integrations', 'critical'),
  'gateway.disconnected': action('integrations', 'critical'),
  'gateway.updated': action('integrations', 'notable'),
  'connect.enabled': action('integrations', 'critical'),
  'connect.disabled': action('integrations', 'critical'),
  'connect.server_changed': action('integrations', 'critical'),
  'connect.device_paired': action('security', 'critical'),
  'connect.device_renamed': action('security', 'notable'),
  'connect.device_revoked': action('security', 'critical'),
  'table_qr.updated': action('settings', 'notable'),
  'table_qr.rotated': action('security', 'notable'),
  'table_assist.received': action('orders', 'info', 'table.assist_requested'),
  'table_assist.cleared': action('orders', 'info'),
  'integration_settings.updated': action('integrations', 'notable'),
  'integration_mapping.updated': action('integrations'),
  'integration_mapping.deleted': action('integrations'),
  'webhook.created': action('integrations', 'critical'),
  'webhook.updated': action('integrations', 'notable'),
  'webhook.deleted': action('integrations', 'notable'),
  'webhook.rotated': action('integrations', 'critical'),
  'webhook.sent': action('integrations'),
  'webhook.replayed': action('integrations'),
  'audit.exported': action('security', 'critical'),
  'audit.pruned': action('security', 'critical'),
  'ai_mcp.enabled': action('security', 'critical'),
  'ai_mcp.disabled': action('security', 'notable'),
  'ai_mcp.rotated': action('security', 'critical'),
  'ai_mcp.tool_called': action('integrations', 'info'),
  'ai_mcp_token.created': action('security', 'critical'),
  'ai_mcp_token.updated': action('security', 'critical'),
  'ai_mcp_token.revoked': action('security', 'critical'),
  'ai_mcp_request.created': action('integrations', 'notable'),
  'ai_mcp_request.reviewed': action('security', 'critical'),

  // System
  'database.repaired': action('system', 'notable'),
  'store.initialized': action('system', 'critical'),
  'backup.created': action('system', 'info', 'backup.completed'),
  'backup.failed': action('system', 'critical', 'backup.failed'),
  'backup.deleted': action('system', 'critical'),
} as const satisfies Record<string, AuditActionDefinition>;

export type AuditActionId = keyof typeof AUDIT_ACTIONS;

export const AUDIT_ACTION_IDS = Object.keys(AUDIT_ACTIONS) as AuditActionId[];

export function isAuditActionId(value: unknown): value is AuditActionId {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(AUDIT_ACTIONS, value);
}

export function auditActionDefinition(id: AuditActionId): AuditActionDefinition {
  return AUDIT_ACTIONS[id];
}

export function auditActionParts(id: string): { entity: string; verb: string } {
  const separator = id.indexOf('.');
  return { entity: id.slice(0, separator), verb: id.slice(separator + 1) };
}

/** `order_audit_log.action` values, mapped onto the registry for the unified view. */
export const LEGACY_ORDER_ACTIONS: Readonly<Record<string, AuditActionId>> = {
  order_scheduled: 'order.scheduled',
  order_sent_to_payment: 'order.sent_to_payment',
  schedule_updated: 'order.schedule_updated',
  items_added: 'order.items_added',
  status_changed: 'order.status_changed',
  customer_updated: 'order.customer_updated',
  converted_to_takeaway: 'order.converted',
  order_released: 'order.released',
  release_blocked: 'order.release_blocked',
  kitchen_delivery_override: 'order.delivery_overridden',
  order_charge_updated: 'order.charge_updated',
  order_discount_applied: 'order.discounted',
  coupon_applied: 'order.coupon_applied',
  coupon_removed: 'order.coupon_removed',
  item_discount_applied: 'order_item.discounted',
  item_price_overridden: 'order_item.price_overridden',
  item_cancelled: 'order_item.cancelled',
  item_voided: 'order_item.voided',
  item_edited: 'order_item.edited',
  item_restored: 'order_item.restored',
  item_moved: 'order_item.moved',
  'bill.payment_method.corrected': 'bill.payment_corrected',
  bill_archive: 'bill.archived',
  bill_restore: 'bill.restored',
  bill_delete: 'bill.deleted',
  refund_issued: 'refund.issued',
};

export const AUDIT_DATE_PRESETS = [
  'today',
  'yesterday',
  'business_day',
  'shift',
  'last_7_days',
  'last_30_days',
  'custom',
] as const;
export type AuditDatePreset = (typeof AUDIT_DATE_PRESETS)[number];

export type AuditQuickFilter = {
  id: string;
  actions?: readonly AuditActionId[];
  outcomes?: readonly AuditOutcome[];
  sources?: readonly AuditSource[];
  actorTypes?: readonly string[];
  timeFrom?: string;
  timeTo?: string;
};

export const AUDIT_QUICK_FILTERS: readonly AuditQuickFilter[] = [
  {
    id: 'failed_logins',
    actions: ['auth.login', 'auth.pin_login', 'master_pin.failed', 'approval_pin.failed'],
    outcomes: ['failure', 'denied', 'rate_limited'],
  },
  { id: 'voids', actions: ['order_item.voided', 'order_item.cancelled', 'expense.voided'] },
  { id: 'refunds', actions: ['refund.issued'] },
  { id: 'discounts', actions: ['order.discounted', 'order_item.discounted'] },
  { id: 'price_overrides', actions: ['order_item.price_overridden', 'product.price_changed'] },
  {
    id: 'deletes',
    actions: AUDIT_ACTION_IDS.filter((id) => /\.(deleted|archived)$/.test(id)),
  },
  {
    id: 'permission_changes',
    actions: ['permission.changed', 'menu_access.updated', 'staff.role_changed'],
  },
  {
    id: 'restores_exports',
    actions: [
      'database.exported',
      'database.imported',
      'database.restored',
      'database.initialized',
      'database.currency_reset',
      'database.cleared',
      'audit.exported',
      'audit.pruned',
    ],
  },
  { id: 'after_hours', timeFrom: '23:00', timeTo: '06:00' },
  { id: 'api_activity', actorTypes: ['api_key', 'channel'] },
];

export type AuditChange = { from: unknown; to: unknown };

export type AuditEntry = {
  id: string;
  occurred_at: string;
  actor: { type: string; id: string | null; name: string | null; role: string | null };
  category: AuditCategory;
  action: AuditActionId;
  entity: { type: string; id: string | null; name: string | null };
  severity: AuditSeverity;
  outcome: AuditOutcome;
  source: AuditSource | null;
  terminal: string | null;
  amount: number | null;
  correlation_id: string | null;
  changes: Record<string, AuditChange> | null;
  details: Record<string, unknown> | null;
};

export const AUDIT_PAGE_SIZE_DEFAULT = 50;
export const AUDIT_PAGE_SIZE_MAX = 200;
export const AUDIT_EXPORT_ROW_CAP = 20_000;
export const AUDIT_PRUNE_MIN_MONTHS = 1;
