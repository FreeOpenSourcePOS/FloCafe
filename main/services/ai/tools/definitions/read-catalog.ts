import { catalogCategoriesList, catalogProductGet, catalogSearch } from '../../reads/catalog';
import { inventoryHistory, suppliesList } from '../../reads/inventory';
import { restockSuggestions } from '../../reads/restock';
import type { AiTool } from '../types';
import { MAJOR_UNITS, limitProperty, objectSchema, readTool } from './read-support';

export const READ_CATALOG_TOOLS: readonly AiTool[] = [
  readTool({
    id: 'catalog.search',
    permissions: ['ai.use', 'catalog.view'],
    contexts: ['general', 'products', 'inventory', 'sales'],
    description:
      'Search the menu by name, SKU or category and return id, price, category and availability. Contains no cost data. Use catalog.product.get for one product in detail.',
    inputSchema: objectSchema({
      query: { type: 'string', description: 'Name or SKU fragment.' },
      category_id: { type: 'string', description: 'Only products in this category id.' },
      include_unavailable: {
        type: 'boolean',
        description: 'Include unavailable products (default false).',
      },
      limit: limitProperty(20),
    }),
    run: catalogSearch,
  }),
  readTool({
    id: 'catalog.product.get',
    permissions: ['ai.use', 'catalog.view'],
    contexts: ['general', 'products', 'inventory', 'sales'],
    description:
      'Read one product: description, price, variants, tax setting, dietary tags and tracked stock. Contains no cost or margin data.',
    inputSchema: objectSchema({ product_id: { type: 'string', description: 'Product id.' } }, [
      'product_id',
    ]),
    run: catalogProductGet,
  }),
  readTool({
    id: 'catalog.categories.list',
    permissions: ['ai.use', 'catalog.view'],
    contexts: ['general', 'products'],
    description: 'List menu categories with their product counts.',
    inputSchema: objectSchema(),
    run: catalogCategoriesList,
  }),
  readTool({
    id: 'inventory.history',
    permissions: ['ai.use', 'inventory.view'],
    contexts: ['general', 'inventory'],
    description:
      'Read the stock ledger, newest first: sales, cancel restores and manual adjustments with the stock level after each. Staff names and reasons are not included.',
    inputSchema: objectSchema({
      product_id: { type: 'string', description: 'Only movements of this product id.' },
      movement_type: {
        type: 'string',
        enum: ['sale', 'cancel_restore', 'adjustment'],
        description: 'Only this kind of movement.',
      },
      limit: limitProperty(20),
    }),
    run: inventoryHistory,
  }),
  readTool({
    id: 'inventory.restock',
    permissions: ['ai.use', 'inventory.view'],
    optionalPermissions: ['supplies.manage'],
    contexts: ['general', 'inventory'],
    description:
      'What to restock: tracked products, and supplies for people who may manage them, that are out, at their low-stock threshold or about to run out at the recent usage rate, most urgent first, with days of cover and a suggested order quantity (an estimate from average daily use). Supply order cost is shown only where a unit cost is recorded.' +
      MAJOR_UNITS,
    inputSchema: objectSchema({
      lookback_days: {
        type: 'integer',
        minimum: 1,
        maximum: 90,
        description: 'Full business days before today to average usage over (default 14).',
      },
      cover_days: {
        type: 'integer',
        minimum: 1,
        maximum: 60,
        description: 'Days of stock to order up to (default 7).',
      },
      limit: limitProperty(20),
    }),
    run: restockSuggestions,
  }),
  readTool({
    id: 'supplies.list',
    permissions: ['ai.use', 'supplies.manage'],
    contexts: ['general', 'inventory'],
    description:
      'List kitchen supplies (ingredients) with unit, stock quantity, low-stock threshold and whether each is low. Contains no supplier or cost data.',
    inputSchema: objectSchema({
      query: { type: 'string', description: 'Name fragment.' },
      low_stock_only: {
        type: 'boolean',
        description: 'Only supplies at or below their threshold.',
      },
      include_inactive: {
        type: 'boolean',
        description: 'Include inactive supplies (default false).',
      },
      limit: limitProperty(30),
    }),
    run: suppliesList,
  }),
];
