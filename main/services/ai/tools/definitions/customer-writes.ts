import { AI_PROPOSAL_MAX_RECORDS, AI_TOOL_MAX_ROWS } from '../../../../../shared/ai';
import { executeCustomerCreate, executeCustomerUpdate } from '../../proposals/tools';
import type { AiTool } from '../types';

const KINDS = ['general', 'customers'] as const;
/** Customer details the model typed are never kept in audit rows or echoed back in results. */
const countOnly = (key: string) => (args: Record<string, unknown>) => ({
  [key]: Array.isArray(args[key]) ? args[key].length : 0,
});
const updateSummary = (args: Record<string, unknown>) => ({
  changes: Array.isArray(args.changes)
    ? args.changes.map((entry) => {
        const item = (entry ?? {}) as Record<string, unknown>;
        return { customer_id: item.customer_id, field: item.field };
      })
    : [],
});

const PRIVACY =
  'Never repeat a stored phone, e-mail or address back, and never ask for one that is not needed: only pass on details the user just gave you. It cannot touch loyalty points, balances or credit.';

export const CUSTOMER_WRITE_TOOLS: readonly AiTool[] = [
  {
    id: 'customers.create',
    family: 'customers.create',
    tier: 1,
    chatOnly: true,
    switchable: true,
    permissions: ['ai.use', 'customers.create'],
    contexts: KINDS,
    description: `Prepare new customer records for review, using only details the user stated. ${PRIVACY} A person reviews and applies the proposal.`,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['customers'],
      properties: {
        customers: {
          type: 'array',
          minItems: 1,
          maxItems: AI_PROPOSAL_MAX_RECORDS,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['name'],
            properties: {
              name: { type: 'string', description: 'Customer name.' },
              phone: { type: ['string', 'null'], description: 'Phone in international format.' },
              email: { type: ['string', 'null'], description: 'E-mail address.' },
              address: { type: ['string', 'null'], description: 'Delivery address.' },
              notes: { type: ['string', 'null'], description: 'Short note.' },
            },
          },
        },
      },
    },
    argsSummary: countOnly('customers'),
    run: executeCustomerCreate,
  },
  {
    id: 'customers.update',
    family: 'customers.update',
    tier: 1,
    chatOnly: true,
    switchable: true,
    permissions: ['ai.use', 'customers.edit', 'customers.view'],
    contexts: KINDS,
    description: `Prepare edits to an existing customer's name, phone, e-mail, address or notes for review, using only details the user stated. ${PRIVACY} A person reviews and applies the proposal.`,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['changes'],
      properties: {
        changes: {
          type: 'array',
          minItems: 1,
          maxItems: AI_TOOL_MAX_ROWS,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['customer_id', 'field', 'value'],
            properties: {
              customer_id: { type: 'string', description: 'Customer id (from customers.search).' },
              field: {
                type: 'string',
                enum: ['name', 'phone', 'email', 'address', 'notes'],
                description: 'The field to change.',
              },
              value: {
                type: ['string', 'null'],
                description: 'The new value, as the user stated it.',
              },
            },
          },
        },
      },
    },
    argsSummary: updateSummary,
    run: executeCustomerUpdate,
  },
];
