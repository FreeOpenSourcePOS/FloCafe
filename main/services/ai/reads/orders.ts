import { getCurrencyMinorUnitFactor } from '../../../countries';
import { getDatabase } from '../../../db';
import { AiError } from '../../ai-error';
import { currencyMeta, resolveBoundedDateRange, roundMoney } from '../../ai-tools-shared';
import { hasToolPermission, type AiToolExecutionContext } from '../../ai-tools-shared';
import { parseBoundedLimit, parseOptionalString, type Db, type ToolArgs } from './common';
import { safeText } from './privacy';

const ORDER_STATUSES = ['pending', 'preparing', 'ready', 'served', 'completed', 'cancelled'];
const BILL_STATUSES = ['unpaid', 'partial', 'paid', 'refunded'];
const MAX_ITEMS = 100;
const TERMINAL = "('cancelled', 'voided', 'void_adjustment')";

type PaymentLine = { method: string; amount: number; at: string | null };

/** Payment lines reduced to method, amount and time; transaction ids and other references are dropped. */
function paymentLines(db: Db, raw: string | null, digits: number): PaymentLine[] {
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  const list = Array.isArray(parsed) ? parsed : [parsed];
  const customName = db.prepare('SELECT name FROM payment_methods WHERE id = ?');
  const lines: PaymentLine[] = [];
  for (const entry of list.slice(0, 20)) {
    if (!entry || typeof entry !== 'object') continue;
    const line = entry as Record<string, unknown>;
    let method = typeof line.method === 'string' ? line.method : 'unknown';
    if (method === 'custom' && line.payment_method_id !== undefined) {
      const row = customName.get(line.payment_method_id) as { name?: string } | undefined;
      if (row?.name) method = row.name;
    }
    lines.push({
      method: safeText(method, 40) || 'unknown',
      amount: roundMoney(Number(line.amount || 0), digits),
      at: typeof line.timestamp === 'string' ? line.timestamp : null,
    });
  }
  return lines;
}

function orderRef(args: ToolArgs): { sql: string; value: string | number } {
  const orderId = args.order_id;
  const orderNumber = parseOptionalString(args.order_number, 'order_number', 64);
  if (typeof orderId === 'number' && Number.isInteger(orderId) && orderId > 0) {
    return { sql: 'o.id = ?', value: orderId };
  }
  if (orderNumber) return { sql: 'o.order_number = ?', value: orderNumber };
  throw new AiError(400, 'Provide order_id or order_number');
}

export function listOrders(_ctx: unknown, args: ToolArgs) {
  const db = getDatabase();
  const { fractionDigits, currency } = currencyMeta(db);
  const range = resolveBoundedDateRange(db, args);
  const limit = parseBoundedLimit(args.limit, 20);
  const clauses = ['o.created_at >= ?', 'o.created_at < ?'];
  const params: unknown[] = [range.windowStart, range.windowEnd];
  if (args.status !== undefined) {
    if (!ORDER_STATUSES.includes(String(args.status))) throw new AiError(400, 'Unknown status');
    clauses.push('o.status = ?');
    params.push(args.status);
  }
  const type = parseOptionalString(args.type, 'type', 30);
  if (type) {
    clauses.push('o.type = ?');
    params.push(type);
  }
  const search = parseOptionalString(args.order_number, 'order_number', 64);
  if (search) {
    clauses.push('o.order_number LIKE ?');
    params.push(`%${search}%`);
  }
  const where = clauses.join(' AND ');
  // No ownership filter: every staff member with order access sees every order.
  const rows = db
    .prepare(
      `SELECT o.id, o.order_number, o.type, o.status, o.total, o.created_at, o.completed_at,
        COALESCE(t.number, o.table_name) AS table_number, c.name AS customer_name,
        (SELECT COUNT(*) FROM order_items oi WHERE oi.order_id = o.id
           AND COALESCE(oi.status, 'active') NOT IN ${TERMINAL}) AS item_count
       FROM orders o
       LEFT JOIN tables t ON t.id = o.table_id
       LEFT JOIN customers c ON c.id = o.customer_id
       WHERE ${where}
       ORDER BY o.created_at DESC, o.id DESC
       LIMIT ?`,
    )
    .all(...params, limit + 1) as Record<string, unknown>[];
  const summary = db
    .prepare(
      `SELECT COUNT(*) AS n, COALESCE(SUM(o.total), 0) AS total FROM orders o WHERE ${where}`,
    )
    .get(...params) as { n: number; total: number };
  const truncated = rows.length > limit;
  return {
    truncated,
    data: {
      currency,
      timezone: range.timezone,
      startDate: range.startDate,
      endDate: range.endDate,
      matchingOrders: Number(summary.n),
      matchingTotal: roundMoney(Number(summary.total), fractionDigits),
      orders: rows.slice(0, limit).map((row) => ({
        id: row.id,
        orderNumber: row.order_number,
        type: row.type,
        status: row.status,
        tableNumber: row.table_number ? safeText(row.table_number, 20) : null,
        customerName: row.customer_name ? safeText(row.customer_name) : null,
        itemCount: Number(row.item_count || 0),
        total: roundMoney(Number(row.total || 0), fractionDigits),
        createdAt: row.created_at,
        completedAt: row.completed_at,
      })),
    },
  };
}

type OrderRow = Record<string, unknown> & { id: number };

function loadOrder(db: Db, args: ToolArgs): OrderRow {
  const ref = orderRef(args);
  const order = db
    .prepare(
      `SELECT o.*, COALESCE(t.number, o.table_name) AS table_number, c.name AS customer_name
       FROM orders o LEFT JOIN tables t ON t.id = o.table_id
       LEFT JOIN customers c ON c.id = o.customer_id WHERE ${ref.sql}`,
    )
    .get(ref.value) as OrderRow | undefined;
  if (!order) throw new AiError(404, 'Order not found');
  return order;
}

function orderItems(db: Db, orderId: number, digits: number) {
  const rows = db
    .prepare(
      `SELECT product_name, quantity, unit_price, subtotal, discount_amount, tax_amount, total, status
       FROM order_items WHERE order_id = ? ORDER BY id LIMIT ?`,
    )
    .all(orderId, MAX_ITEMS + 1) as Record<string, unknown>[];
  return {
    truncated: rows.length > MAX_ITEMS,
    items: rows.slice(0, MAX_ITEMS).map((row) => ({
      name: safeText(row.product_name),
      quantity: Number(row.quantity),
      unitPrice: roundMoney(Number(row.unit_price || 0), digits),
      subtotal: roundMoney(Number(row.subtotal || 0), digits),
      discount: roundMoney(Number(row.discount_amount || 0), digits),
      tax: roundMoney(Number(row.tax_amount || 0), digits),
      total: roundMoney(Number(row.total || 0), digits),
      status: row.status ?? 'active',
    })),
  };
}

function orderHeader(order: OrderRow, digits: number) {
  const money = (key: string) => roundMoney(Number(order[key] || 0), digits);
  return {
    id: order.id,
    orderNumber: order.order_number,
    type: order.type,
    status: order.status,
    tableNumber: order.table_number ? safeText(order.table_number, 20) : null,
    customerName: order.customer_name ? safeText(order.customer_name) : null,
    guestCount: order.guest_count ?? null,
    createdAt: order.created_at,
    completedAt: order.completed_at ?? null,
    cancelledAt: order.cancelled_at ?? null,
    subtotal: money('subtotal'),
    discount: money('discount_amount'),
    tax: money('tax_amount'),
    serviceCharge: money('service_charge'),
    packagingCharge: money('packaging_charge'),
    deliveryCharge: money('delivery_charge'),
    roundOff: money('round_off'),
    total: money('total'),
  };
}

export function getOrder(_ctx: unknown, args: ToolArgs) {
  const db = getDatabase();
  const { fractionDigits, currency } = currencyMeta(db);
  const order = loadOrder(db, args);
  const { items, truncated } = orderItems(db, order.id, fractionDigits);
  const bill = db
    .prepare(
      'SELECT id, bill_number, payment_status FROM bills WHERE order_id = ? ORDER BY id LIMIT 5',
    )
    .all(order.id) as { id: number; bill_number: string; payment_status: string }[];
  return {
    truncated,
    data: {
      currency,
      order: orderHeader(order, fractionDigits),
      items,
      bills: bill.map((b) => ({
        id: b.id,
        billNumber: b.bill_number,
        paymentStatus: b.payment_status,
      })),
    },
  };
}

type BillRow = Record<string, unknown> & { id: number; order_id: number };

function loadBill(db: Db, args: ToolArgs): BillRow {
  const billId = args.bill_id;
  const billNumber = parseOptionalString(args.bill_number, 'bill_number', 64);
  let where: string;
  let value: string | number;
  if (typeof billId === 'number' && Number.isInteger(billId) && billId > 0) {
    where = 'b.id = ?';
    value = billId;
  } else if (billNumber) {
    where = 'b.bill_number = ?';
    value = billNumber;
  } else if (args.order_id !== undefined || args.order_number !== undefined) {
    const ref = orderRef(args);
    where = `b.order_id = (SELECT o.id FROM orders o WHERE ${ref.sql})`;
    value = ref.value;
  } else {
    throw new AiError(400, 'Provide bill_id, bill_number, order_id or order_number');
  }
  const bill = db
    .prepare(
      `SELECT b.*, o.order_number, o.type AS order_type, c.name AS customer_name
       FROM bills b JOIN orders o ON o.id = b.order_id
       LEFT JOIN customers c ON c.id = b.customer_id
       WHERE ${where} ORDER BY b.id DESC LIMIT 1`,
    )
    .get(value) as BillRow | undefined;
  if (!bill) throw new AiError(404, 'Bill not found');
  return bill;
}

function billHeader(bill: BillRow, digits: number) {
  const money = (key: string) => roundMoney(Number(bill[key] || 0), digits);
  return {
    id: bill.id,
    billNumber: bill.bill_number,
    orderNumber: bill.order_number,
    orderType: bill.order_type,
    customerName: bill.customer_name ? safeText(bill.customer_name) : null,
    paymentStatus: bill.payment_status,
    subtotal: money('subtotal'),
    discount: money('discount_amount'),
    tax: money('tax_amount'),
    serviceCharge: money('service_charge'),
    packagingCharge: money('packaging_charge'),
    deliveryCharge: money('delivery_charge'),
    roundOff: money('round_off'),
    total: money('total'),
    paidAmount: money('paid_amount'),
    balance: money('balance'),
    createdAt: bill.created_at,
    paidAt: bill.paid_at ?? null,
    printedAt: bill.printed_at ?? null,
  };
}

export function getBill(_ctx: unknown, args: ToolArgs) {
  const db = getDatabase();
  const { fractionDigits, currency } = currencyMeta(db);
  return { data: { currency, bill: billHeader(loadBill(db, args), fractionDigits) } };
}

function billRefunds(db: Db, billId: number, currency: string, digits: number) {
  const factor = getCurrencyMinorUnitFactor(currency);
  const rows = db
    .prepare(
      'SELECT amount_cents, method, created_at FROM refunds WHERE bill_id = ? ORDER BY id LIMIT 50',
    )
    .all(billId) as { amount_cents: number; method: string; created_at: string }[];
  return rows.map((row) => ({
    amount: roundMoney(Number(row.amount_cents) / factor, digits),
    method: safeText(row.method, 40),
    at: row.created_at,
  }));
}

export function getPayments(ctx: AiToolExecutionContext, args: ToolArgs) {
  const db = getDatabase();
  const { fractionDigits, currency } = currencyMeta(db);
  const bill = loadBill(db, args);
  const header = billHeader(bill, fractionDigits);
  const canSeeRefunds = hasToolPermission(ctx, 'refunds.view');
  const refunds = canSeeRefunds ? billRefunds(db, bill.id, currency, fractionDigits) : undefined;
  return {
    data: {
      currency,
      bill: {
        id: header.id,
        billNumber: header.billNumber,
        total: header.total,
        paidAmount: header.paidAmount,
        balance: header.balance,
        paymentStatus: header.paymentStatus,
        paidAt: header.paidAt,
      },
      payments: paymentLines(db, bill.payment_details as string | null, fractionDigits),
      ...(refunds
        ? {
            refunds,
            refundedTotal: roundMoney(
              refunds.reduce((sum, entry) => sum + entry.amount, 0),
              fractionDigits,
            ),
          }
        : { refunds: 'hidden: the signed-in user cannot view refunds' }),
    },
  };
}

/** One sale end to end: bill, order lines and payment methods. */
export function getSalesTransaction(ctx: AiToolExecutionContext, args: ToolArgs) {
  const db = getDatabase();
  const { fractionDigits, currency } = currencyMeta(db);
  const bill = loadBill(db, args);
  const order = loadOrder(db, { order_id: bill.order_id });
  const { items, truncated } = orderItems(db, order.id, fractionDigits);
  const payments = getPayments(ctx, { bill_id: bill.id }).data;
  return {
    truncated,
    data: {
      currency,
      bill: billHeader(bill, fractionDigits),
      order: orderHeader(order, fractionDigits),
      items,
      payments: payments.payments,
      refunds: payments.refunds,
    },
  };
}

/** Paid bills (or all bills) in a business-date window, for sales.records. */
export function listBills(args: ToolArgs, options: { paidOnly: boolean }) {
  const db = getDatabase();
  const { fractionDigits, currency } = currencyMeta(db);
  const range = resolveBoundedDateRange(db, args);
  const limit = parseBoundedLimit(args.limit, 20);
  const column = options.paidOnly ? 'b.paid_at' : 'b.created_at';
  const clauses = [`${column} >= ?`, `${column} < ?`];
  const params: unknown[] = [range.windowStart, range.windowEnd];
  if (args.payment_status !== undefined) {
    if (!BILL_STATUSES.includes(String(args.payment_status))) {
      throw new AiError(400, 'Unknown payment_status');
    }
    clauses.push('b.payment_status = ?');
    params.push(args.payment_status);
  }
  const where = clauses.join(' AND ');
  const rows = db
    .prepare(
      `SELECT b.id, b.bill_number, b.total, b.paid_amount, b.balance, b.payment_status,
        b.paid_at, b.created_at, b.payment_details, o.order_number, o.type AS order_type
       FROM bills b JOIN orders o ON o.id = b.order_id
       WHERE ${where} ORDER BY ${column} DESC, b.id DESC LIMIT ?`,
    )
    .all(...params, limit + 1) as Record<string, unknown>[];
  const summary = db
    .prepare(
      `SELECT COUNT(*) AS n, COALESCE(SUM(b.total), 0) AS total, COALESCE(SUM(b.paid_amount), 0) AS paid
       FROM bills b WHERE ${where}`,
    )
    .get(...params) as { n: number; total: number; paid: number };
  return {
    truncated: rows.length > limit,
    data: {
      currency,
      timezone: range.timezone,
      startDate: range.startDate,
      endDate: range.endDate,
      matchingBills: Number(summary.n),
      matchingBilled: roundMoney(Number(summary.total), fractionDigits),
      matchingPaid: roundMoney(Number(summary.paid), fractionDigits),
      records: rows.slice(0, limit).map((row) => ({
        id: row.id,
        billNumber: row.bill_number,
        orderNumber: row.order_number,
        orderType: row.order_type,
        total: roundMoney(Number(row.total || 0), fractionDigits),
        paidAmount: roundMoney(Number(row.paid_amount || 0), fractionDigits),
        balance: roundMoney(Number(row.balance || 0), fractionDigits),
        paymentStatus: row.payment_status,
        paidAt: row.paid_at ?? null,
        methods: [
          ...new Set(
            paymentLines(db, row.payment_details as string | null, fractionDigits).map(
              (line) => line.method,
            ),
          ),
        ],
      })),
    },
  };
}
