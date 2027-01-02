/** Resolves the name printed as "Served by": the staff member who took the order. */

import type { getDatabase } from '../db';
import { safePrinterText, type PrintWarning } from '../printers/formatting-helpers';
import { hasFinancialPrintWarning } from '../../shared/print/warnings';
import { cleanStaffName } from '../../shared/print/staff-name';

export type StaffNameSetting = 'bill_show_staff_name' | 'kot_show_staff_name';

type Database = ReturnType<typeof getDatabase>;

/**
 * The taker's name, or null when staff did not take the order. Accepted channel orders keep the
 * accepting user_id, so they are matched by the order number the channel gave them.
 */
export function orderStaffName(db: Database, orderId: unknown): string | null {
  const row = db
    .prepare(
      `SELECT u.name FROM orders o JOIN users u ON u.id = o.user_id
       WHERE o.id = ?
         AND NOT EXISTS (SELECT 1 FROM channel_orders c
           WHERE c.order_id = o.id AND c.display_number = o.external_order_id)
         AND NOT EXISTS (SELECT 1 FROM integration_order_origins i WHERE i.order_id = o.id)`,
    )
    .get(orderId) as { name: string | null } | undefined;
  return safePrinterText(cleanStaffName(row?.name)) || null;
}

/** The name for one document type, or null when the store has it off. A failed read never throws. */
export function printedStaffName(
  db: Database,
  setting: StaffNameSetting,
  orderId: unknown,
): string | null {
  try {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(setting) as
      | { value?: string }
      | undefined;
    return row?.value === 'true' ? orderStaffName(db, orderId) : null;
  } catch (error) {
    console.warn('[Printer] Staff name lookup failed:', (error as Error).message);
    return null;
  }
}

/**
 * The order with `staff_name` set from the store, replacing whatever the caller passed.
 * An explicit null keeps the name off, for the retry in `withoutStaffName`.
 */
export function withStaffName<T>(db: () => Database, setting: StaffNameSetting, order: T): T {
  const source = order as { id?: unknown; staff_name?: unknown } | null | undefined;
  if (!source?.id || source.staff_name === null) return order;
  let name: string | null = null;
  try {
    name = printedStaffName(db(), setting, source.id);
  } catch {
    name = null;
  }
  const rest = { ...source };
  delete rest.staff_name;
  return (name ? { ...rest, staff_name: name } : rest) as T;
}

/**
 * Renders again without the name when it would cost a receipt: a name only an image can print
 * sends the whole receipt to the rasterizer, whose failure refuses the financial rows.
 */
export async function withoutStaffName<O, T extends { warnings: PrintWarning[] }>(
  order: O,
  render: (order: O) => Promise<T>,
): Promise<T> {
  const first = await render(order);
  const name = (order as { staff_name?: string | null } | null | undefined)?.staff_name;
  if (!name || !hasFinancialPrintWarning(first.warnings)) return first;
  const second = await render({ ...order, staff_name: null } as O);
  if (hasFinancialPrintWarning(second.warnings)) return second;
  const message = '"Served by" was left off because it could not be printed.';
  const omitted: PrintWarning = {
    field: 'receipt line',
    text: name,
    message,
    kind: 'line',
  };
  return { ...second, warnings: [...second.warnings, omitted] };
}
