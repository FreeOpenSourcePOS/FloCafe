import { getDatabase, parseDbTimestamp } from '../../../db';
import { getCustomerTopItems, getWalletBalance } from '../../../routes/customers';
import { listCustomersWithStats } from '../../customer-list';
import { AiError } from '../../ai-error';
import { currencyMeta, resolveBoundedDateRange, roundMoney } from '../../ai-tools-shared';
import {
  businessDayStart,
  parseBoundedLimit,
  parseIdArg,
  parseIntArg,
  parseOptionalString,
  shiftDate,
  storeTime,
  withContract,
  type Db,
  type ToolArgs,
} from './common';
import { safeText } from './privacy';

const TERMINAL = "('cancelled', 'voided', 'void_adjustment')";

type StatRow = {
  id: string;
  name: string;
  visits_count: number;
  total_spent: number;
  wallet_balance: number;
  last_visit_at: string | null;
};

function daysSince(timestamp: string | null): number | null {
  if (!timestamp) return null;
  const at = parseDbTimestamp(timestamp).getTime();
  if (Number.isNaN(at)) return null;
  return Math.max(0, Math.floor((Date.now() - at) / 86_400_000));
}

/** Contact fields (phone, e-mail, address) and notes are never selected into the result. */
function customerSummary(row: StatRow, digits: number) {
  const visits = Number(row.visits_count || 0);
  const spent = Number(row.total_spent || 0);
  return {
    id: row.id,
    name: safeText(row.name),
    visits,
    totalSpent: roundMoney(spent, digits),
    averageOrderValue: visits > 0 ? roundMoney(spent / visits, digits) : 0,
    loyaltyBalance: roundMoney(Number(row.wallet_balance || 0), digits),
    lastVisitAt: row.last_visit_at,
    daysSinceLastVisit: daysSince(row.last_visit_at),
  };
}

const SORTS = ['name', 'visits', 'spent', 'last_visit'];

export function customersSearch(_ctx: unknown, args: ToolArgs) {
  const db = getDatabase();
  const { currency, fractionDigits } = currencyMeta(db);
  const limit = parseBoundedLimit(args.limit, 20);
  const sort = args.sort === undefined ? 'name' : String(args.sort);
  if (!SORTS.includes(sort)) throw new AiError(400, 'Unknown sort');
  const rows = listCustomersWithStats(db, {
    search: parseOptionalString(args.query, 'query', 100),
    nameOnly: true,
    sort,
    order: sort === 'name' ? 'asc' : 'desc',
    limit: limit + 1,
  }) as unknown as StatRow[];
  return {
    truncated: rows.length > limit,
    data: {
      currency,
      customers: rows.slice(0, limit).map((row) => customerSummary(row, fractionDigits)),
    },
  };
}

function loadCustomer(db: Db, args: ToolArgs): StatRow & { created_at: string | null } {
  const id = parseIdArg(args.customer_id, 'customer_id');
  if (!id) throw new AiError(400, 'customer_id is required');
  const row = db
    .prepare(
      `SELECT c.id, c.name, c.created_at,
        (SELECT COUNT(*) FROM orders o WHERE o.customer_id = c.id) AS visits_count,
        (SELECT COALESCE(SUM(o.total), 0) FROM orders o WHERE o.customer_id = c.id) AS total_spent,
        (SELECT MAX(o.created_at) FROM orders o WHERE o.customer_id = c.id) AS last_visit_at
       FROM customers c WHERE c.id = ?`,
    )
    .get(id) as (StatRow & { created_at: string | null }) | undefined;
  if (!row) throw new AiError(404, 'Customer not found');
  row.wallet_balance = getWalletBalance(id);
  return row;
}

export function customersGet(_ctx: unknown, args: ToolArgs) {
  const db = getDatabase();
  const { currency, fractionDigits } = currencyMeta(db);
  const customer = loadCustomer(db, args);
  const topItems = getCustomerTopItems(db, customer.id).map((item) => ({
    productId: item.product_id,
    name: safeText(item.product_name),
    quantity: item.total_quantity,
    orders: item.order_count,
  }));
  return {
    data: {
      currency,
      customer: {
        ...customerSummary(customer, fractionDigits),
        customerSince: customer.created_at,
      },
      topItems,
    },
  };
}

export function customersPurchaseHistory(_ctx: unknown, args: ToolArgs) {
  const db = getDatabase();
  const { currency, fractionDigits } = currencyMeta(db);
  const customer = loadCustomer(db, args);
  const limit = parseBoundedLimit(args.limit, 10);
  const hasRange = args.start_date !== undefined || args.end_date !== undefined;
  const range = hasRange ? resolveBoundedDateRange(db, args, { defaultLookbackDays: 29 }) : null;
  const where = range ? 'AND o.created_at >= ? AND o.created_at < ?' : '';
  const params = range ? [customer.id, range.windowStart, range.windowEnd] : [customer.id];
  const orders = db
    .prepare(
      `SELECT o.id, o.order_number, o.type, o.status, o.total, o.created_at,
        (SELECT COUNT(*) FROM order_items oi WHERE oi.order_id = o.id
           AND COALESCE(oi.status, 'active') NOT IN ${TERMINAL}) AS item_count
       FROM orders o WHERE o.customer_id = ? ${where}
       ORDER BY o.created_at DESC, o.id DESC LIMIT ?`,
    )
    .all(...params, limit + 1) as Record<string, unknown>[];
  const itemStmt = db.prepare(
    `SELECT product_name, quantity FROM order_items
     WHERE order_id = ? AND COALESCE(status, 'active') NOT IN ${TERMINAL} ORDER BY id LIMIT 8`,
  );
  return {
    truncated: orders.length > limit,
    data: {
      currency,
      customer: { id: customer.id, name: safeText(customer.name) },
      ...(range ? { startDate: range.startDate, endDate: range.endDate } : {}),
      orders: orders.slice(0, limit).map((order) => ({
        orderNumber: order.order_number,
        type: order.type,
        status: order.status,
        total: roundMoney(Number(order.total || 0), fractionDigits),
        createdAt: order.created_at,
        itemCount: Number(order.item_count || 0),
        items: (itemStmt.all(order.id) as { product_name: string; quantity: number }[]).map(
          (item) => ({ name: safeText(item.product_name), quantity: Number(item.quantity) }),
        ),
      })),
    },
  };
}

export function customersActivity(_ctx: unknown, args: ToolArgs) {
  const db = getDatabase();
  const { currency, fractionDigits } = currencyMeta(db);
  const customer = loadCustomer(db, args);
  const range = resolveBoundedDateRange(db, args, { defaultLookbackDays: 29 });
  const orders = db
    .prepare(
      `SELECT COUNT(*) AS n, COALESCE(SUM(total), 0) AS spent,
        MIN(created_at) AS first_at, MAX(created_at) AS last_at
       FROM orders WHERE customer_id = ? AND status != 'cancelled' AND created_at >= ? AND created_at < ?`,
    )
    .get(customer.id, range.windowStart, range.windowEnd) as {
    n: number;
    spent: number;
    first_at: string | null;
    last_at: string | null;
  };
  const ledger = db
    .prepare(
      `SELECT type, COALESCE(SUM(amount), 0) AS total FROM loyalty_ledger
       WHERE customer_id = ? AND created_at >= ? AND created_at < ? GROUP BY type`,
    )
    .all(customer.id, range.windowStart, range.windowEnd) as { type: string; total: number }[];
  const sum = (type: string) => Number(ledger.find((row) => row.type === type)?.total || 0);
  const count = Number(orders.n || 0);
  return {
    data: {
      currency,
      timezone: range.timezone,
      customer: { id: customer.id, name: safeText(customer.name) },
      startDate: range.startDate,
      endDate: range.endDate,
      orders: count,
      spent: roundMoney(Number(orders.spent || 0), fractionDigits),
      averageOrderValue: count > 0 ? roundMoney(Number(orders.spent) / count, fractionDigits) : 0,
      firstOrderAt: orders.first_at,
      lastOrderAt: orders.last_at,
      loyaltyEarned: roundMoney(sum('credit'), fractionDigits),
      loyaltyRedeemed: roundMoney(sum('debit'), fractionDigits),
      loyaltyBalanceNow: roundMoney(Number(customer.wallet_balance || 0), fractionDigits),
      daysSinceLastVisitOverall: daysSince(customer.last_visit_at),
    },
  };
}

export function customersLapsed(_ctx: unknown, args: ToolArgs) {
  const db = getDatabase();
  const { currency, fractionDigits } = currencyMeta(db);
  const days = parseIntArg(args.days_inactive, 'days_inactive', 30, 1, 365);
  const minVisits = parseIntArg(args.min_visits, 'min_visits', 2, 1, 1000);
  const limit = parseBoundedLimit(args.limit, 20);
  const { today } = storeTime(db);
  const cutoff = businessDayStart(db, shiftDate(today, -days));
  const rows = listCustomersWithStats(db, {
    lastVisitBefore: cutoff,
    minVisits,
    sort: 'spent',
    order: 'desc',
    limit: limit + 1,
  }) as unknown as StatRow[];
  return {
    truncated: rows.length > limit,
    data: withContract({
      currency,
      basisNote: `Customers with at least ${minVisits} orders and no order in the last ${days} business days (before ${today}).`,
      customers: rows.slice(0, limit).map((row) => customerSummary(row, fractionDigits)),
    }),
  };
}
