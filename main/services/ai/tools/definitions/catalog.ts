import { AI_TOOL_MAX_ROWS } from '../../../../../shared/ai';
import {
  executeCatalogDescribe,
  executeCatalogInspect,
  executeCatalogPropose,
} from '../../../ai-tools-catalog';
import type { AiTool } from '../types';

export const CATALOG_TOOLS: readonly AiTool[] = [
  {
    id: 'catalog.inspect',
    family: 'catalog.propose',
    tier: 0,
    permissions: ['ai.use', 'catalog.manage'],
    contexts: ['general', 'products'],
    description:
      'Inspect menu products and categories (read-only): search products, check availability, prices, descriptions, image presence, dietary tags, and catalog gaps.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        search: {
          type: 'string',
          description: 'Optional substring search across product name, SKU, or description.',
        },
        category_id: {
          type: 'string',
          description: 'Optional category ID filter.',
        },
        gap: {
          type: 'string',
          enum: [
            'all',
            'missing_description',
            'missing_image',
            'missing_dietary_tags',
            'unavailable',
          ],
          description: 'Optional catalog gap filter (default: all).',
        },
        include_inactive: {
          type: 'boolean',
          description: 'Whether to include unavailable products (default true).',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: AI_TOOL_MAX_ROWS,
          description: 'Maximum products to return (1-50, default 25).',
        },
      },
    },
    run: executeCatalogInspect,
  },
  {
    id: 'catalog.describe',
    family: 'catalog.describe',
    tier: 1,
    superseded: true,
    permissions: ['ai.use', 'catalog.manage'],
    contexts: ['general', 'products'],
    description:
      'Create a pending human-reviewed proposal to update one or more product descriptions. Never mutates the catalog directly; staff must review and apply the proposal.',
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
            required: ['product_id', 'description'],
            properties: {
              product_id: { type: 'string', description: 'Existing product ID.' },
              description: {
                type: ['string', 'null'],
                description:
                  'Proposed product description (max 2000 chars). Must not add unverified allergen, dietary, nutrition, origin, or health claims.',
              },
            },
          },
        },
      },
    },
    run: executeCatalogDescribe,
  },
  {
    id: 'catalog.propose',
    family: 'catalog.propose',
    tier: 1,
    superseded: true,
    permissions: ['ai.use', 'catalog.manage'],
    contexts: ['general', 'products'],
    description:
      'Create a pending human-reviewed proposal to update product name, description, or availability (is_available). Never mutates the catalog directly.',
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
            required: ['product_id', 'field', 'value'],
            properties: {
              product_id: { type: 'string', description: 'Existing product ID.' },
              field: {
                type: 'string',
                enum: ['name', 'description', 'is_available'],
                description: 'Allowed product field to propose changing.',
              },
              value: {
                description:
                  'Proposed value (string for name/description, boolean for is_available).',
              },
            },
          },
        },
      },
    },
    run: executeCatalogPropose,
  },
];
