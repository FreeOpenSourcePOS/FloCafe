import api from '@/lib/api';
import type { Bill, Order } from '@/lib/types';

const LOOKUP_TIMEOUT_MS = 3_000;

/**
 * Attaches the printable lane and car to a drive-through order, with the call-out name standing in
 * for a missing customer. A failed lookup prints the ticket without them rather than blocking it.
 */
export async function withDriveThroughPrint<T extends Order>(order: T): Promise<T> {
  if (order?.type !== 'drive_through') return order;
  try {
    const { data } = await api.get(`/drive-through/orders/${order.id}`, {
      timeout: LOOKUP_TIMEOUT_MS,
    });
    const snap = data.driveThrough;
    const vehicle = [snap.vehicle_colour, snap.vehicle_make, snap.vehicle_model]
      .filter(Boolean)
      .join(' ');
    return {
      ...order,
      ...(!order.customer && snap.call_out_name
        ? { customer: { name: snap.call_out_name } as Order['customer'] }
        : {}),
      drive_through: { lane: snap.lane, vehicle: vehicle || null, plate: snap.print_plate ?? null },
    };
  } catch {
    return order;
  }
}

export async function withDriveThroughBill(bill: Bill): Promise<Bill> {
  return bill.order ? { ...bill, order: await withDriveThroughPrint(bill.order) } : bill;
}
