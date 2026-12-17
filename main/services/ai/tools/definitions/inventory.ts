import { AI_TOOL_MAX_ROWS } from '../../../../../shared/ai';
import { executeInventoryStatus } from '../../../ai-tools-inventory';
import { withContract } from '../../reads/common';
import type { AiTool, ToolContext } from '../types';

export const INVENTORY_TOOLS: readonly AiTool[] = [
  {
    id: 'inventory.status',
    family: 'inventory.propose',
    tier: 0,
    permissions: ['ai.use', 'inventory.manage'],
    optionalPermissions: ['supplies.manage'],
    contexts: ['general', 'inventory'],
    description:
      'Read tracked inventory stock levels for products, supplies, and add-ons, including low-stock and out-of-stock status.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        filter: {
          type: 'string',
          enum: ['all', 'low_stock', 'out_of_stock'],
          description: 'Filter tracked items by stock health (default: all).',
        },
        search: {
          type: 'string',
          description: 'Optional item name filter.',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: AI_TOOL_MAX_ROWS,
          description: 'Maximum combined items to return (1-50, default 30).',
        },
      },
    },
    run: (ctx: ToolContext, args) => {
      const out = executeInventoryStatus(ctx, args) as { data: Record<string, unknown> };
      return { ...out, data: withContract(out.data) };
    },
  },
];
