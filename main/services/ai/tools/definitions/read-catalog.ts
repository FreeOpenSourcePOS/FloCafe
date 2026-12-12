import { catalogCategoriesList, catalogProductGet, catalogSearch } from '../../reads/catalog';
import { inventoryHistory, suppliesList } from '../../reads/inventory';
import type { AiTool } from '../types';
import { limitProperty, objectSchema, readTool } from './read-support';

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
