import { isServerBillPrintingEnabled } from '../db';
import { hasPermission } from './authorization';

/** The server role prints bills with `bills.print` or the store-wide server bill printing setting. */
export function mayPrintBills(user: { role?: string; userId?: string } | undefined): boolean {
  if (user?.role !== 'server') return true;
  return isServerBillPrintingEnabled() || hasPermission(user.userId ?? '', 'bills.print');
}
