import {
  AI_INVENTORY_PROPOSE_MAX,
  AI_ORDER_MAX_LINES,
  AI_ORDER_STATUS_TARGETS,
} from '../../../../../shared/ai-confirmations';
import { inventoryPropose } from '../../confirmations/inventory-propose';
import { invoicesExport } from '../../confirmations/invoices';
import {
  inventoryAdjust,
  ordersCreate,
  ordersSetStatus,
  receiptsPrint,
} from '../../confirmations/operations';
import { SUPPLY_UNITS } from '../../../units';
import { prepareConfirmation } from '../../confirmations/service';
import type { AiTool, JsonSchema, ToolContext } from '../types';

const KINDS = ['general', 'inventory', 'sales', 'products'] as const;
const PENDING_NOTE =
  'This only prepares the action: the server shows the person a confirmation card with the real figures, and nothing happens until they press Confirm. Tell the user what you prepared, never say it is done, and never repeat or invent figures.';

/** Free text the model typed is never kept in audit rows. */
const idsOnly = (keys: readonly string[]) => (args: Record<string, unknown>) =>
  Object.fromEntries(keys.filter((key) => args[key] !== undefined).map((key) => [key, args[key]]));

export function confirmedTool(
  base: Omit<AiTool, 'tier' | 'chatOnly' | 'switchable' | 'run' | 'contexts'> & {
    contexts?: AiTool['contexts'];
  },
): AiTool {
  const tool: AiTool = {
    ...base,
    tier: 2,
    chatOnly: true,
    switchable: true,
    contexts: base.contexts ?? KINDS,
    run(ctx: ToolContext, args: Record<string, unknown>) {
      const { confirmationId } = prepareConfirmation(ctx, tool, args);
      return {
        confirmationId,
        data: {
          status: 'awaiting_confirmation',
          confirmationId,
          note: 'A confirmation card is waiting for the user. Nothing has been done yet.',
        },
      };
    },
  };
  return tool;
}

const orderId: JsonSchema = {
  type: ['string', 'integer'],
  description: 'Order id (from orders.list or orders.get).',
};

export const OPERATION_TOOLS: readonly AiTool[] = [
  confirmedTool({
    id: 'inventory.adjust',
    family: 'inventory.adjust',
    permissions: ['ai.use', 'inventory.manage'],
    confirm: inventoryAdjust,
    description: `Prepare a stock change for one product, product variant or supply: set the counted quantity, increase it or decrease it. A reason is required. ${PENDING_NOTE}`,
    argsSummary: idsOnly(['item_type', 'item_id', 'variant_id', 'mode', 'quantity']),
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['item_type', 'item_id', 'mode', 'quantity', 'reason'],
      properties: {
        item_type: { type: 'string', enum: ['product', 'supply'] },
        item_id: { type: 'string', description: 'Product or supply id.' },
        variant_id: { type: 'string', description: 'Variant id, for a product with variants.' },
        mode: {
          type: 'string',
          enum: ['set', 'increase', 'decrease'],
          description: 'set = the new counted total; increase or decrease = the amount to move by.',
        },
        quantity: { type: 'number', minimum: 0, description: 'Quantity as the user stated it.' },
        reason: { type: 'string', description: 'Short reason, as the user stated it.' },
      },
    },
  }),
  confirmedTool({
    id: 'inventory.propose',
    family: 'inventory.propose',
    permissions: ['ai.use', 'catalog.import-export'],
    contexts: ['general', 'inventory', 'products'],
    confirm: inventoryPropose,
    description: `Prepare new supplies and recipes (what each menu product uses) for review. Look up existing products and supplies first (catalog.search, supplies.list): products are matched by exact name, existing supplies and recipes are never changed, and stock is never set. Quantities are the assistant's suggestions unless the user gave them: set quantity_source to "suggested" for any figure you estimated, and omit the quantity (leave it unknown) when you cannot reasonably estimate it. Never invent costs, prices or stock counts. The person sees the suggestions marked as such and the real import preview, and nothing is saved until they press Confirm. ${PENDING_NOTE}`,
    argsSummary: (args) => ({
      supplies: Array.isArray(args.supplies) ? args.supplies.length : 0,
      recipes: Array.isArray(args.recipes) ? args.recipes.length : 0,
    }),
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        supplies: {
          type: 'array',
          maxItems: AI_INVENTORY_PROPOSE_MAX,
          description:
            'New supplies to create on their own; a supply used by a recipe is created with it.',
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['name', 'base_unit'],
            properties: {
              name: { type: 'string' },
              base_unit: { type: 'string', enum: [...SUPPLY_UNITS] },
              low_stock_threshold: {
                type: 'number',
                minimum: 0,
                description:
                  'Optional reorder level in base_unit; shown as a suggestion. Omit if unknown.',
              },
            },
          },
        },
        recipes: {
          type: 'array',
          maxItems: AI_INVENTORY_PROPOSE_MAX,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['product', 'lines'],
            properties: {
              product: { type: 'string', description: 'Exact name of an existing menu product.' },
              category: {
                type: 'string',
                description: 'Category name, only to tell apart products with the same name.',
              },
              yield: {
                type: 'number',
                minimum: 0,
                description: 'Portions the lines make; defaults to 1.',
              },
              lines: {
                type: 'array',
                minItems: 1,
                maxItems: AI_INVENTORY_PROPOSE_MAX,
                items: {
                  type: 'object',
                  additionalProperties: false,
                  required: ['supply', 'unit'],
                  properties: {
                    supply: {
                      type: 'string',
                      description: 'Existing supply name, or a new one to create.',
                    },
                    unit: { type: 'string', enum: [...SUPPLY_UNITS] },
                    quantity: {
                      type: 'number',
                      minimum: 0,
                      description: 'Amount per yield. Omit when unknown.',
                    },
                    quantity_source: {
                      type: 'string',
                      enum: ['user', 'suggested'],
                      description:
                        'user: the user stated the quantity. suggested: you estimated it.',
                    },
                  },
                },
              },
            },
          },
        },
      },
    },
  }),
  confirmedTool({
    id: 'orders.create',
    family: 'orders.create',
    permissions: ['ai.use', 'orders.create'],
    contexts: ['general', 'sales'],
    confirm: ordersCreate,
    description: `Prepare a new dine-in or takeaway order from menu items and quantities. Never give prices, totals, discounts or tax: the server prices the order from the menu. Use the product and table ids returned by lookups. ${PENDING_NOTE}`,
    argsSummary: (args) => ({
      type: args.type,
      table_id: args.table_id,
      customer: args.customer_id ? true : undefined,
      lines: Array.isArray(args.items) ? args.items.length : 0,
    }),
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['type', 'items'],
      properties: {
        type: { type: 'string', enum: ['dine_in', 'takeaway'] },
        table_id: { type: 'string', description: 'Table id; required for dine_in.' },
        customer_id: { type: 'string', description: 'Customer id, only if the user named one.' },
        guest_count: { type: 'integer', minimum: 1, maximum: 99 },
        special_instructions: { type: 'string', description: 'Order note, as the user stated it.' },
        items: {
          type: 'array',
          minItems: 1,
          maxItems: AI_ORDER_MAX_LINES,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['product_id', 'quantity'],
            properties: {
              product_id: { type: 'string' },
              variant_id: { type: 'string' },
              quantity: { type: 'number', minimum: 0 },
            },
          },
        },
      },
    },
  }),
  confirmedTool({
    id: 'orders.set_status',
    family: 'orders.set_status',
    permissions: ['ai.use', 'orders.status.update'],
    contexts: ['general', 'sales'],
    confirm: ordersSetStatus,
    description: `Prepare moving an open order to preparing, ready, served or completed. It uses the same rules as the Orders and kitchen screens, including who may move kitchen stages. Cancelling, voiding and refunding are not available. ${PENDING_NOTE}`,
    argsSummary: idsOnly(['order_id', 'status']),
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['order_id', 'status'],
      properties: {
        order_id: orderId,
        status: { type: 'string', enum: [...AI_ORDER_STATUS_TARGETS] },
      },
    },
  }),
  confirmedTool({
    id: 'receipts.print',
    family: 'receipts.print',
    permissions: ['ai.use', 'printing.execute'],
    contexts: ['general', 'sales'],
    confirm: receiptsPrint,
    description: `Prepare printing the receipt of an order on the default receipt printer. ${PENDING_NOTE}`,
    argsSummary: idsOnly(['order_id']),
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['order_id'],
      properties: { order_id: orderId },
    },
  }),
  confirmedTool({
    id: 'invoices.export',
    family: 'invoices.export',
    permissions: ['ai.use', 'reports.daily-sales.export'],
    contexts: ['general', 'sales'],
    confirm: invoicesExport,
    rateLimitPerMinute: 3,
    description: `Prepare the compiled invoices export (the Reports screen's daily invoices file) for a business-date range of at most 366 days. After the person confirms, the file downloads in the panel. The assistant never receives the file or any invoice contents. ${PENDING_NOTE}`,
    argsSummary: idsOnly(['start_date', 'end_date']),
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['start_date'],
      properties: {
        start_date: { type: 'string', description: 'First business date, YYYY-MM-DD.' },
        end_date: {
          type: 'string',
          description: 'Last business date, YYYY-MM-DD (default start_date).',
        },
      },
    },
  }),
];
