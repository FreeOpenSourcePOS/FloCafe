import { VALID_CHARGE_ORDER_TYPES } from '../../../../../shared/charges';
import { executeSetupPropose } from '../../proposals/setup';
import type { AiTool } from '../types';

export const SETUP_TOOLS: readonly AiTool[] = [
  {
    id: 'setup.propose',
    family: 'setup.propose',
    tier: 1,
    chatOnly: true,
    switchable: true,
    permissions: ['ai.use', 'settings.manage'],
    contexts: ['general'],
    description:
      'Prepare setup changes for the owner to review: new service, packaging or other charges, edits to an existing charge (name, amount or rate, on or off), and the receipt footer text. The owner sees a before and after and presses Apply; nothing changes until then, and Undo restores it. Use setup_checklist first. Give amounts and rates exactly as the user stated them and never invent them. Tax settings and printers cannot be proposed: tell the user where to open them instead. A charge changes what customers pay, so state the rate and the order types before staging it.',
    argsSummary: (args) => ({
      new_charges: Array.isArray(args.new_charges) ? args.new_charges.length : 0,
      charge_changes: Array.isArray(args.charge_changes) ? args.charge_changes.length : 0,
      receipt_footer: typeof args.receipt_footer === 'string',
    }),
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        new_charges: {
          type: 'array',
          minItems: 1,
          maxItems: 10,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['name', 'type', 'value', 'order_types'],
            properties: {
              name: {
                type: 'string',
                description: 'Name shown on the bill, such as Service charge.',
              },
              type: { type: 'string', enum: ['percentage', 'fixed'] },
              value: {
                type: 'number',
                minimum: 0,
                description: 'Percent from 0 to 100, or a fixed amount in the store currency.',
              },
              order_types: {
                type: 'array',
                minItems: 1,
                items: { type: 'string', enum: [...VALID_CHARGE_ORDER_TYPES] },
              },
            },
          },
        },
        charge_changes: {
          type: 'array',
          minItems: 1,
          maxItems: 10,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['charge_id', 'field', 'value'],
            properties: {
              charge_id: {
                type: 'string',
                description: 'Id from setup_checklist or settings_get.',
              },
              field: { type: 'string', enum: ['name', 'value', 'is_active'] },
              value: {
                type: ['string', 'number'],
                description: 'New name, rate or amount, or 1 to turn on and 0 to turn off.',
              },
            },
          },
        },
        receipt_footer: {
          type: 'string',
          description: 'Receipt footer text, at most 1000 characters.',
        },
      },
    },
    run: executeSetupPropose,
  },
];
