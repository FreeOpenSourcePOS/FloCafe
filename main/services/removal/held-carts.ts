/** Held carts are live work: they block permanent deletion until discarded. */
import type Database from 'better-sqlite3';
import { now } from '../../db';
import { emitDomainEvent } from '../domain-events';

export type CartReference = 'product' | 'variant' | 'addon';

type Reference = { id?: unknown } | null | undefined;
type CartItem = { product?: Reference; variant?: Reference; addons?: Reference[] } | null;

function referencedIds(item: CartItem, kind: CartReference): unknown[] {
  if (kind === 'product') return [item?.product?.id];
  if (kind === 'variant') return [item?.variant?.id];
  return Array.isArray(item?.addons) ? item.addons.map((addon) => addon?.id) : [];
}

export function heldTablesContaining(
  db: Database.Database,
  kind: CartReference,
  ids: readonly string[],
): string[] {
  if (ids.length === 0) return [];
  const wanted = new Set(ids.map(String));
  const rows = db.prepare('SELECT table_id, items FROM held_orders').all() as {
    table_id: string;
    items: string;
  }[];
  return rows
    .filter((row) => {
      let items: unknown;
      try {
        items = JSON.parse(row.items);
      } catch {
        return false;
      }
      return (
        Array.isArray(items) &&
        items.some((item) =>
          referencedIds(item, kind).some((id) => id !== undefined && wanted.has(String(id))),
        )
      );
    })
    .map((row) => row.table_id);
}

export function discardHeldCarts(db: Database.Database, tableIds: readonly string[]): void {
  const timestamp = now();
  for (const tableId of tableIds) {
    db.prepare('DELETE FROM held_orders WHERE table_id = ?').run(tableId);
    const freed = db
      .prepare(
        `UPDATE tables SET status = 'available', updated_at = ? WHERE id = ? AND status = 'held'`,
      )
      .run(timestamp, tableId);
    if (freed.changes > 0) {
      emitDomainEvent('table.status_changed', {
        entity_type: 'table',
        entity_id: String(tableId),
        status: 'available',
      });
    }
  }
}
