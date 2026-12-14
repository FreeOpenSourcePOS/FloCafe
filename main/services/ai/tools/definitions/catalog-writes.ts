import { AI_PROPOSAL_MAX_RECORDS, AI_TOOL_MAX_ROWS } from '../../../../../shared/ai';
import { executeProductUpdate } from '../../../ai-tools-catalog';
import {
  executeCategoryCreate,
  executeCategoryUpdate,
  executeProductCreate,
} from '../../proposals/tools';
import type { AiTool } from '../types';

const KINDS = ['general', 'products'] as const;
const REVIEW = 'Never changes the menu directly: a person reviews and applies the proposal.';
const NO_CLAIMS = 'Must not add unverified allergen, dietary, nutrition, origin, or health claims.';

const editItem = (idKey: string, idText: string, fields: string[], valueText: string) => ({
  type: 'array',
  minItems: 1,
  maxItems: AI_TOOL_MAX_ROWS,
  items: {
    type: 'object',
    additionalProperties: false,
    required: [idKey, 'field', 'value'],
    properties: {
      [idKey]: { type: 'string', description: idText },
      field: { type: 'string', enum: fields, description: 'The field to change.' },
      value: { description: valueText },
    },
  },
});

export const CATALOG_WRITE_TOOLS: readonly AiTool[] = [
  {
    id: 'catalog.product.create',
    family: 'catalog.product.create',
    tier: 1,
    chatOnly: true,
    switchable: true,
    permissions: ['ai.use', 'catalog.manage'],
    contexts: KINDS,
    description: `Prepare new menu products for review. The price must be the amount the user stated: never invent, estimate or default a price, and ask the user when it is missing. Tax, cost and stock are not set here. ${NO_CLAIMS} ${REVIEW}`,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['products'],
      properties: {
        products: {
          type: 'array',
          minItems: 1,
          maxItems: AI_PROPOSAL_MAX_RECORDS,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['name', 'price'],
            properties: {
              name: { type: 'string', description: 'Product name (1-200 characters).' },
              price: {
                type: 'number',
                minimum: 0,
                description: 'Price in the store currency, exactly as the user stated it.',
              },
              description: {
                type: ['string', 'null'],
                description: 'Optional, up to 2000 characters.',
              },
              category_id: {
                type: ['string', 'null'],
                description: 'Optional existing category id (from catalog.categories.list).',
              },
              is_available: { type: 'boolean', description: 'Defaults to available.' },
            },
          },
        },
      },
    },
    run: executeProductCreate,
  },
  {
    id: 'catalog.product.update',
    family: 'catalog.product.update',
    tier: 1,
    chatOnly: true,
    switchable: true,
    permissions: ['ai.use', 'catalog.manage'],
    contexts: KINDS,
    description: `Prepare edits to existing products: name, description, category or availability. It cannot change a price, tax, cost, stock or discount. ${NO_CLAIMS} ${REVIEW}`,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['changes'],
      properties: {
        changes: editItem(
          'product_id',
          'Existing product id.',
          ['name', 'description', 'category_id', 'is_available'],
          'New value: a string for name and description, a category id or null for category_id, a boolean for is_available.',
        ),
      },
    },
    run: executeProductUpdate,
  },
  {
    id: 'catalog.category.create',
    family: 'catalog.category.create',
    tier: 1,
    chatOnly: true,
    switchable: true,
    permissions: ['ai.use', 'catalog.manage'],
    contexts: KINDS,
    description: `Prepare new menu categories for review. ${NO_CLAIMS} ${REVIEW}`,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['categories'],
      properties: {
        categories: {
          type: 'array',
          minItems: 1,
          maxItems: AI_PROPOSAL_MAX_RECORDS,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['name'],
            properties: {
              name: { type: 'string', description: 'Category name (1-200 characters).' },
              description: {
                type: ['string', 'null'],
                description: 'Optional, up to 2000 characters.',
              },
              parent_id: { type: ['string', 'null'], description: 'Optional parent category id.' },
            },
          },
        },
      },
    },
    run: executeCategoryCreate,
  },
  {
    id: 'catalog.category.update',
    family: 'catalog.category.update',
    tier: 1,
    chatOnly: true,
    switchable: true,
    permissions: ['ai.use', 'catalog.manage'],
    contexts: KINDS,
    description: `Prepare edits to existing categories: name, description or availability. It cannot delete or move a category. ${NO_CLAIMS} ${REVIEW}`,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['changes'],
      properties: {
        changes: editItem(
          'category_id',
          'Existing category id.',
          ['name', 'description', 'is_available'],
          'New value: a string for name and description, a boolean for is_available.',
        ),
      },
    },
    run: executeCategoryUpdate,
  },
];
