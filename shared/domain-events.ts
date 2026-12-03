/**
 * Closed catalogue of domain events written to `integration_events`. Types are
 * persistence keys and consumer contracts: never reuse one for a new meaning.
 */
export const DOMAIN_EVENT_TYPES = [
  'order.created',
  'order.updated',
  'order.status_changed',
  'order.items_added',
  'order.completed',
  'order.cancelled',
  'order.discount_applied',
  'order.item.status_changed',
  'order.item.cancelled',
  'order.item.voided',
  'order.item.edited',
  'order.item.restored',
  'order.scheduled',
  'order.released',
  'order.release_blocked',
  'kitchen.ticket_printed',
  'bill.created',
  'bill.payment_recorded',
  'bill.paid',
  'refund.created',
  'table.created',
  'table.updated',
  'table.archived',
  'table.restored',
  'table.deleted',
  'table.status_changed',
  'table.assistance_requested',
  'table.bill_requested',
  'channel_order.received',
  'channel_order.accepted',
  'channel_order.rejected',
  'channel_order.expired',
  'payment.online.pending',
  'payment.online.succeeded',
  'payment.online.failed',
  'payment.online.expired',
  'payment.online.refunded',
  'menu.product.created',
  'menu.product.updated',
  'menu.product.deleted',
  'menu.product.archived',
  'menu.product.restored',
  'menu.product.availability_changed',
  'menu.product.price_changed',
  'menu.category.created',
  'menu.category.updated',
  'menu.category.deleted',
  'menu.category.archived',
  'menu.category.restored',
  'menu.addon_group.created',
  'menu.addon_group.updated',
  'menu.addon_group.deleted',
  'menu.addon_group.archived',
  'menu.addon_group.restored',
  'customer.created',
  'customer.updated',
  'customer.deleted',
  'customer.anonymized',
  'staff.archived',
  'staff.restored',
  'staff.deleted',
  'inventory.stock_changed',
  'inventory.low_stock',
  'shift.opened',
  'shift.closed',
  'cash.day_closed',
  'printer.failed',
  'backup.completed',
  'backup.failed',
  'gateway.connected',
  'gateway.disconnected',
  'table.assist_requested',
] as const;

export type DomainEventType = (typeof DOMAIN_EVENT_TYPES)[number];

export const DOMAIN_EVENT_VERSION = 1;

export type ActorType = 'staff' | 'api_key' | 'channel' | 'system';

export type DomainEventActor = {
  type: ActorType;
  id: string | null;
  role: string | null;
};

export type DomainEvent = {
  seq: number;
  id: string;
  type: DomainEventType;
  version: number;
  occurred_at: string;
  actor: DomainEventActor;
  correlation_id: string | null;
  data: Record<string, unknown>;
};
