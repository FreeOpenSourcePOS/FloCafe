import {
  getBill,
  getOrder,
  getPayments,
  getSalesTransaction,
  listOrders,
} from '../../reads/orders';
import { productMargins } from '../../reads/margins';
import { performanceSummary, salesUnusualDays } from '../../reads/performance';
import {
  salesBusiestPeriods,
  salesComparePeriods,
  salesRecords,
  salesTrend,
} from '../../reads/sales';
import type { AiTool } from '../types';
import {
  MAJOR_UNITS,
  dateRangeProperties,
  limitProperty,
  objectSchema,
  periodProperty,
  readTool,
} from './read-support';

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
      'List paid bills in a business-date range, newest first, with totals and payment methods. Contains no customer or staff details and no payment references. Counts and sums are computed by the store, not estimated.' +
      MAJOR_UNITS,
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
      'Compare two store-local periods (each up to 90 days): orders, paid bills, net collected and average paid ticket, with the change and percent change computed by the store. Name each side with a_period / b_period (for example a_period last_month_to_date against b_period this_month) or with dates.' +
      MAJOR_UNITS,
    inputSchema: objectSchema({
      a_period: { ...periodProperty, description: 'Period A as a named period.' },
      b_period: { ...periodProperty, description: 'Period B as a named period.' },
      a_start_date: { type: 'string', description: 'Period A start, YYYY-MM-DD.' },
      a_end_date: { type: 'string', description: 'Period A end, YYYY-MM-DD.' },
      b_start_date: { type: 'string', description: 'Period B start, YYYY-MM-DD.' },
      b_end_date: { type: 'string', description: 'Period B end, YYYY-MM-DD.' },
    }),
    run: salesComparePeriods,
  }),
  readTool({
    id: 'sales.trend',
    permissions: ['ai.use', 'reports.view'],
    contexts: SALES_KINDS,
    description:
      'Net collected and order counts per business day or week over a range of up to 90 days (default last 30 days), with best and worst period and the change between the first and second half of the days.' +
      MAJOR_UNITS,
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
    id: 'sales.unusual_days',
    permissions: ['ai.use', 'reports.view'],
    contexts: SALES_KINDS,
    description:
      'Days in a range (default last 28 days, up to 90) whose net collected is far above or below what the same weekday usually brings, with the usual level and change percent. The usual level is an estimate (a median). Use reports.anomalies for voids, refunds and discounts by staff.' +
      MAJOR_UNITS,
    inputSchema: objectSchema({ ...dateRangeProperties }),
    run: salesUnusualDays,
  }),
  readTool({
    id: 'reports.performance_summary',
    permissions: ['ai.use', 'reports.view'],
    contexts: SALES_KINDS,
    description:
      'A performance summary of one period in one call (default last 30 days, up to 90): orders, paid bills, net collected and average ticket, the change against the previous period of equal length, refunds and discounts, best day, busiest hour and top five sellers. Every figure is computed by the store.' +
      MAJOR_UNITS,
    inputSchema: objectSchema({ ...dateRangeProperties }),
    run: performanceSummary,
  }),
  readTool({
    id: 'products.margins',
    permissions: ['ai.use', 'reports.financial.view'],
    contexts: [...SALES_KINDS, 'products'],
    description:
      'Highest-margin products for a period (default last 30 days) from recorded costs only: the ingredient cost stored on each sold line against net revenue excluding tax, plus current price against current recipe cost for items with a costed recipe. It is an estimate. Products without recipe or supply costs are listed under missingCost and have no margin; when no costs exist at all, costDataMissing is true. Needs the permission to view financial reports.' +
      MAJOR_UNITS,
    inputSchema: objectSchema({
      ...dateRangeProperties,
      sort: {
        type: 'string',
        enum: ['margin_percent', 'profit'],
        description: 'Rank by margin percent (default) or total profit.',
      },
      limit: limitProperty(10),
    }),
    run: productMargins,
  }),
  readTool({
    id: 'sales.busiest_periods',
    permissions: ['ai.use', 'reports.view'],
    contexts: SALES_KINDS,
    description:
      'Busiest hours of the day or weekdays over a range of up to 90 days, ranked by the store from its own records.' +
      MAJOR_UNITS,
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
