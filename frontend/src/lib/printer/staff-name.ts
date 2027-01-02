import api from '@/lib/api';
import type { Bill } from '@/lib/types';

/** Name printed on the settings test page when the line is on. */
export const SAMPLE_STAFF_NAME = 'Alex';

/**
 * The order with the name of the staff member who took it. Unchanged when the store has the line
 * off; a failed lookup prints without the name.
 */
export async function withStaffName<T extends { id?: number | string; staff_name?: string }>(
  order: T,
  document: 'receipt' | 'kot',
  enabled: boolean,
): Promise<T> {
  // '' keeps the name off: the retry after a refused receipt.
  if (!enabled || !order.id || order.staff_name !== undefined) return order;
  try {
    const { data } = await api.get<{ staff_name?: string | null }>(
      `/printers/staff-name/${order.id}`,
      { params: { document } },
    );
    return data.staff_name ? { ...order, staff_name: data.staff_name } : order;
  } catch {
    return order;
  }
}

export async function billWithStaffName(bill: Bill, enabled: boolean): Promise<Bill> {
  if (!enabled || !bill.order) return bill;
  const order = await withStaffName(bill.order, 'receipt', enabled);
  return order === bill.order ? bill : { ...bill, order };
}
