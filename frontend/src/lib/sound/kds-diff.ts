import type { SoundAlertKey } from '@shared/sound-alerts';

export type KdsSnapshotOrder = {
  id: number | string;
  scheduled_for?: string | null;
  items?: { id: number | string; status?: string; quantity: number }[];
};

type SeenItem = { status: string; quantity: number };
export type KdsSeen = Map<string, Map<string, SeenItem>>;

export type KdsAlert = { key: SoundAlertKey; subject: string };

const WORKING = new Set(['pending', 'preparing']);
const WITHDRAWN = new Set(['voided', 'cancelled']);

function index(orders: readonly KdsSnapshotOrder[]): KdsSeen {
  return new Map(
    orders.map((order) => [
      String(order.id),
      new Map(
        (order.items ?? []).map((item) => [
          String(item.id),
          { status: item.status || 'pending', quantity: Number(item.quantity) },
        ]),
      ),
    ]),
  );
}

/**
 * Compares two kitchen snapshots. The server already limits a snapshot to the
 * viewer's stations and categories, so another station's orders can never alert.
 * Pass `previous = null` for the first snapshot after connecting: it only sets
 * the baseline.
 */
export function diffKdsSnapshot(
  previous: KdsSeen | null,
  orders: readonly KdsSnapshotOrder[],
): { seen: KdsSeen; alerts: KdsAlert[] } {
  const seen = index(orders);
  const alerts: KdsAlert[] = [];
  if (!previous) return { seen, alerts };
  for (const order of orders) {
    const subject = String(order.id);
    const items = seen.get(subject)!;
    const before = previous.get(subject);
    if (!before) {
      if ([...items.values()].some((item) => WORKING.has(item.status))) {
        alerts.push({
          key: order.scheduled_for ? 'scheduled_release' : 'new_kitchen_order',
          subject,
        });
      }
      continue;
    }
    const withdrawn = [...before].some(([itemId, old]) => {
      if (!WORKING.has(old.status) && old.status !== 'ready') return false;
      const current = items.get(itemId);
      // An item still being cooked that vanished was cancelled or replaced.
      if (!current) return WORKING.has(old.status);
      return WITHDRAWN.has(current.status) || current.quantity !== old.quantity;
    });
    if (withdrawn) {
      alerts.push({ key: 'kitchen_order_changed', subject });
    } else if (
      [...items].some(([itemId, item]) => !before.has(itemId) && WORKING.has(item.status))
    ) {
      alerts.push({ key: 'new_kitchen_order', subject });
    }
  }
  for (const [subject, items] of previous) {
    if (!seen.has(subject) && [...items.values()].some((item) => WORKING.has(item.status))) {
      alerts.push({ key: 'kitchen_order_changed', subject });
    }
  }
  return { seen, alerts };
}
