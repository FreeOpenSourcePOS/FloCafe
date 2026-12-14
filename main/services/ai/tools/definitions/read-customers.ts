import {
  customersActivity,
  customersGet,
  customersLapsed,
  customersPurchaseHistory,
  customersSearch,
} from '../../reads/customers';
import type { AiTool } from '../types';
import {
  MAJOR_UNITS,
  dateRangeProperties,
  limitProperty,
  objectSchema,
  readTool,
} from './read-support';

const KINDS = ['general', 'customers'] as const;
const customerId = { type: 'string', description: 'Customer id (from customers.search).' } as const;
const NO_CONTACT = 'Phone, e-mail, address and notes are never included.';

export const READ_CUSTOMER_TOOLS: readonly AiTool[] = [
  readTool({
    id: 'customers.search',
    permissions: ['ai.use', 'customers.view'],
    contexts: KINDS,
    description: `Find customers by name. Returns id, name, visits, total spent, loyalty balance and last visit. ${NO_CONTACT}`,
    inputSchema: objectSchema({
      query: { type: 'string', description: 'Part of the customer name.' },
      sort: {
        type: 'string',
        enum: ['name', 'visits', 'spent', 'last_visit'],
        description: 'Sort order (default name).',
      },
      limit: limitProperty(20),
    }),
    run: customersSearch,
  }),
  readTool({
    id: 'customers.get',
    permissions: ['ai.use', 'customers.view'],
    contexts: KINDS,
    description: `Read one customer profile: visits, spend, average order, loyalty balance and favourite items. ${NO_CONTACT}`,
    inputSchema: objectSchema({ customer_id: customerId }, ['customer_id']),
    run: customersGet,
  }),
  readTool({
    id: 'customers.purchase_history',
    permissions: ['ai.use', 'customers.view'],
    contexts: KINDS,
    description: `List one customer's orders, newest first, with the items bought. ${NO_CONTACT}`,
    inputSchema: objectSchema(
      { customer_id: customerId, ...dateRangeProperties, limit: limitProperty(10) },
      ['customer_id'],
    ),
    run: customersPurchaseHistory,
  }),
  readTool({
    id: 'customers.activity',
    permissions: ['ai.use', 'customers.view'],
    contexts: KINDS,
    description: `One customer's activity in a business-date range (default last 30 days): orders, spend, first and last order, and loyalty earned and redeemed. ${NO_CONTACT}`,
    inputSchema: objectSchema({ customer_id: customerId, ...dateRangeProperties }, ['customer_id']),
    run: customersActivity,
  }),
  readTool({
    id: 'customers.lapsed',
    permissions: ['ai.use', 'customers.view'],
    contexts: KINDS,
    description: `Customers who used to order but have not for a number of days (default 30), biggest spenders first. By default only customers with at least 2 lifetime orders; pass min_visits 1 to include one-time customers. ${NO_CONTACT}${MAJOR_UNITS}`,
    inputSchema: objectSchema({
      days_inactive: {
        type: 'integer',
        minimum: 1,
        maximum: 365,
        description: 'Days without an order (default 30).',
      },
      min_visits: {
        type: 'integer',
        minimum: 1,
        maximum: 1000,
        description: 'Minimum lifetime orders (default 2).',
      },
      limit: limitProperty(20),
    }),
    run: customersLapsed,
  }),
];
