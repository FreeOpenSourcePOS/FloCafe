import {
  getBill,
  getOrder,
  getPayments,
  getSalesTransaction,
  listOrders,
} from '../../reads/orders';
import {
  salesBusiestPeriods,
  salesComparePeriods,
  salesRecords,
  salesTrend,
} from '../../reads/sales';
import type { AiTool } from '../types';
import { dateRangeProperties, limitProperty, objectSchema, readTool } from './read-support';

const billRef = {
  bill_id: { type: 'integer', minimum: 1, description: 'Bill id.' },
  bill_number: { type: 'string', description: 'Bill (invoice) number.' },
  order_id: { type: 'integer', minimum: 1, description: 'Order id.' },
  order_number: { type: 'string', description: 'Order number.' },
} as const;

const SALES_KINDS = ['general', 'sales'] as const;

export const READ_SALES_TOOLS: readonly AiTool[] = [
  readTool({
    id: 'sales.records',
    permissions: ['ai.use', 'reports.view'],
    contexts: SALES_KINDS,
    description:
      'List paid bills in a business-date range, newest first, with totals and payment methods. Contains no customer or staff details and no payment references. Counts and sums are computed by the store, not estimated.',
    inputSchema: objectSchema({
      ...dateRangeProperties,
      payment_status: {
        type: 'string',
        enum: ['unpaid', 'partial', 'paid', 'refunded'],
        description: 'Only bills in this payment state.',
      },
      limit: limitProperty(20),
    }),
    run: salesRecords,
  }),
  readTool({
    id: 'sales.transaction.get',
    permissions: ['ai.use', 'reports.view', 'bills.read'],
    contexts: SALES_KINDS,
    description:
      'Read one sale end to end: bill totals, order lines and payment methods. Give a bill or order id or number. Contains no customer contact details or payment references.',
    inputSchema: objectSchema(billRef),
    run: getSalesTransaction,
  }),
  readTool({
    id: 'sales.compare_periods',
    permissions: ['ai.use', 'reports.view'],
    contexts: SALES_KINDS,
    description:
      'Compare two business-date ranges (each up to 90 days): orders, paid bills, net collected and average paid ticket, with the change and percent change computed by the store.',
    inputSchema: objectSchema(
      {
        a_start_date: { type: 'string', description: 'Period A start, YYYY-MM-DD.' },
        a_end_date: { type: 'string', description: 'Period A end, YYYY-MM-DD.' },
        b_start_date: { type: 'string', description: 'Period B start, YYYY-MM-DD.' },
        b_end_date: { type: 'string', description: 'Period B end, YYYY-MM-DD.' },
      },
      ['a_start_date', 'a_end_date', 'b_start_date', 'b_end_date'],
    ),
    run: salesComparePeriods,
  }),
  readTool({
    id: 'sales.trend',
    permissions: ['ai.use', 'reports.view'],
    contexts: SALES_KINDS,
    description:
      'Net collected and order counts per business day or week over a range of up to 90 days (default last 30 days), with best and worst period and the change between the first and second half.',
    inputSchema: objectSchema({
      ...dateRangeProperties,
      granularity: {
        type: 'string',
        enum: ['day', 'week'],
        description: 'Bucket size (default day).',
      },
    }),
    run: salesTrend,
  }),
  readTool({
    id: 'sales.busiest_periods',
    permissions: ['ai.use', 'reports.view'],
    contexts: SALES_KINDS,
    description:
      'Busiest hours of the day or weekdays over a range of up to 90 days, ranked by the store from its own records.',
    inputSchema: objectSchema({
      ...dateRangeProperties,
      by: {
        type: 'string',
        enum: ['hour', 'weekday'],
        description: 'What to rank (default hour).',
      },
      limit: limitProperty(5, 24),
    }),
    run: salesBusiestPeriods,
  }),
  readTool({
    id: 'orders.list',
    permissions: ['ai.use', 'orders.read'],
    contexts: ['general', 'sales', 'customers'],
    description:
      'List orders created in a business-date range, newest first, for any staff member. Returns number, type, status, table, customer name and total; no delivery address, notes or contact details.',
    inputSchema: objectSchema({
      ...dateRangeProperties,
      status: {
        type: 'string',
        enum: ['pending', 'preparing', 'ready', 'served', 'completed', 'cancelled'],
        description: 'Only orders in this status.',
      },
      type: { type: 'string', description: 'Order type such as dine_in, takeaway or delivery.' },
      order_number: { type: 'string', description: 'Order number fragment.' },
      limit: limitProperty(20),
    }),
    run: listOrders,
  }),
  readTool({
    id: 'orders.get',
    permissions: ['ai.use', 'orders.read'],
    contexts: ['general', 'sales', 'customers'],
    description:
      'Read one order with its lines and linked bills. Give order_id or order_number. Notes, delivery address and contact details are never included.',
    inputSchema: objectSchema({
      order_id: billRef.order_id,
      order_number: billRef.order_number,
    }),
    run: getOrder,
  }),
  readTool({
    id: 'bills.get',
    permissions: ['ai.use', 'bills.read'],
    contexts: SALES_KINDS,
    description:
      'Read one bill: totals, tax, charges, paid amount, balance and payment status. Give a bill or order id or number.',
    inputSchema: objectSchema(billRef),
    run: getBill,
  }),
  readTool({
    id: 'payments.get',
    permissions: ['ai.use', 'bills.read'],
    optionalPermissions: ['refunds.view'],
    contexts: SALES_KINDS,
    description:
      'Read the payments on one bill: method, amount and time per payment, plus refunds when the user may view them. Transaction ids and other payment references are never included.',
    inputSchema: objectSchema(billRef),
    run: getPayments,
  }),
];
