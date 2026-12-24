import { getDatabase } from '../db';
import { dtKds } from './drive-through';
import { partnerKds } from './partners/kds';

/** Adds the facts a ticket header shows beyond the core order fields, in a fixed number of queries. */
export function withKdsExtras<T extends { id: number; type?: string }>(orders: T[]) {
  const db = getDatabase();
  const driveThrough = dtKds(db, orders);
  const partner = partnerKds(
    db,
    orders.map((order) => order.id),
  );
  return orders.map((order) => ({ ...order, ...driveThrough(order.id), ...partner(order.id) }));
}
