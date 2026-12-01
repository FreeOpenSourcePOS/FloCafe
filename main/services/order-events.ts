import type Database from 'better-sqlite3';
import { AUDIT_ACTIONS, LEGACY_ORDER_ACTIONS } from '../../shared/audit';
import type { DomainEventType } from '../../shared/domain-events';
import { setOrderAuditObserver } from '../db';
import { emitDomainEvent } from './domain-events';

// Details copied into events: identifiers and states only, never customer data.
const EVENT_DETAIL_KEYS = ['from', 'to', 'amount_cents', 'bill_id', 'refund_id'] as const;

/**
 * `order_audit_log` already records these order mutations, so the matching
 * domain events are raised from its single writer, in the same transaction.
 */
setOrderAuditObserver((db, entry) => {
  const action = LEGACY_ORDER_ACTIONS[entry.action];
  const type = action ? AUDIT_ACTIONS[action].event : undefined;
  if (!type) return;
  const data: Record<string, unknown> = {
    entity_type: 'order',
    entity_id: String(entry.orderId),
    ...(entry.orderItemId == null ? {} : { order_item_id: String(entry.orderItemId) }),
  };
  for (const key of EVENT_DETAIL_KEYS) {
    if (entry.details?.[key] !== undefined) data[key] = entry.details[key];
  }
  const types: DomainEventType[] = [type];
  if (entry.action === 'status_changed') {
    if (data.to === 'completed') types.push('order.completed');
    if (data.to === 'cancelled') types.push('order.cancelled');
    if (data.to === 'completed' || data.to === 'cancelled') {
      emitTableReleased(db, entry.orderId);
    }
  }
  for (const eventType of types) emitDomainEvent(eventType, data, { db });
});

function emitTableReleased(db: Database.Database, orderId: number | string): void {
  const row = db
    .prepare(
      `SELECT t.id, t.status FROM orders o JOIN tables t ON t.id = o.table_id WHERE o.id = ?`,
    )
    .get(orderId) as { id: string; status: string } | undefined;
  if (!row) return;
  emitDomainEvent(
    'table.status_changed',
    { entity_type: 'table', entity_id: row.id, status: row.status },
    { db },
  );
}
