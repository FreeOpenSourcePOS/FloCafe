/**
 * The integration API for outside systems. It has its own authentication: an API
 * key, which is not a staff token and reaches nothing but these routes.
 */
import { Router, type NextFunction, type Request, type Response } from 'express';
import expressRateLimit, { ipKeyGenerator } from 'express-rate-limit';
import {
  INTEGRATION_API_BASE,
  SCOPE_PERMISSIONS,
  type IntegrationScope,
} from '../../shared/integrations';
import { isDemoMode } from '../demo/runtime';
import { asyncHandler } from '../middleware/async-handler';
import { hasPermission } from '../services/authorization';
import { GATEWAY_RELAY_HEADER, verifyGatewayRelayKey } from '../services/gateway/api-forward';
import { IntegrationError } from '../services/integrations/errors';
import { readEvents } from '../services/integrations/events';
import {
  requestFingerprint,
  requireIdempotencyKey,
  runIdempotent,
} from '../services/integrations/idempotency';
import { accountableUserId, touchApiKey, verifyApiKey } from '../services/integrations/keys';
import {
  deleteMapping,
  listMappings,
  putMapping,
  setStock,
  updateProduct,
  updateVariant,
  upsertProduct,
} from '../services/integrations/menu-sync';
import {
  changeProductAddonGroups,
  deleteMenuRecord,
  readMenu,
  upsertAddonGroup,
  upsertCategory,
  upsertMenuProduct,
} from '../services/integrations/menu-catalog';
import {
  linkProductInventory,
  linkVariantInventory,
  listSupplies,
  readAddonStock,
  readAssociation,
  readRecipe,
  requireStaffPermission,
  updateAddonStock,
  upsertRecipe,
} from '../services/integrations/menu-inventory';
import { buildOpenApi } from '../services/integrations/openapi';
import {
  createOrder,
  payOrder,
  requestCancel,
  submitChannelOrder,
  type WriteContext,
} from '../services/integrations/orders';
import { readInboxOrder } from '../services/integrations/platform-orders';
import {
  filterReplyForScopes,
  getCustomer,
  listAddonGroups,
  listCategories,
  listOrders,
  listProducts,
  listStock,
  listTables,
  money,
  orderModel,
  orderRow,
  parsePage,
  productImage,
  productModel,
  productRow,
  storeInfo,
} from '../services/integrations/read';
import { pushCustomApiDeliveryUpdate, pushCustomApiOrder } from '../services/partners/custom-api';
import {
  flag,
  id,
  list,
  nullableText,
  number,
  text,
  type ApiRequest,
  type Route,
} from '../services/integrations/route';
import { isIntegrationApiEnabled } from '../services/integrations/settings';
import { CONNECTION_ROUTES } from './integration-connection-api';
import { STORE_ROUTES } from './integration-store-api';

const REQUESTS_PER_MINUTE = 300;
const WRITES_PER_MINUTE = 60;
const FAILED_SIGN_INS_PER_MINUTE = 20;

const productFields = {
  updated_at: { type: 'string', format: 'date-time' },
  name: text,
  description: text,
  price: number,
  available: flag,
  tags: list(text),
  dietary_tags: list(text),
  image: { type: 'string', description: 'A base64 data URI' },
};
const paymentSchema = {
  type: 'object',
  required: ['method_name', 'transaction_id', 'amount'],
  properties: { method_name: text, transaction_id: text, amount: number },
};
const pageQuery = ['limit', 'cursor', 'updated_since'];

const reference = (req: Request) => id(req, 'external_reference');

/** `?validate_only=true` runs the same checks and writes nothing. */
function validateOnly(req: Request): boolean {
  const value = req.query.validate_only;
  if (value === undefined || value === 'false') return false;
  if (value === 'true') return true;
  throw new IntegrationError(400, 'validation_failed', 'validate_only must be true or false', {
    field: 'validate_only',
  });
}

const linkBody = {
  inventory_product_external_reference: nullableText,
  inventory_product_id: nullableText,
  deduction_quantity: number,
  updated_at: { type: 'string', format: 'date-time' },
};

export const INTEGRATION_ROUTES: readonly Route[] = [
  {
    method: 'get',
    path: '/openapi.json',
    scope: null,
    summary: 'This document',
    read: () => buildOpenApi(INTEGRATION_ROUTES),
  },
  {
    method: 'get',
    path: '/store',
    scope: null,
    summary:
      'Store name, currency, time settings, menu write and platform order versions, and the scopes of this key',
    read: (_req, key) => ({
      ...storeInfo(),
      menu_write_version: 1,
      platform_orders_version: 1,
      scopes: [...key.scopes],
    }),
  },
  {
    method: 'get',
    path: '/categories',
    scope: 'menu:read',
    summary: 'Menu categories',
    query: pageQuery,
    read: (req) => listCategories(parsePage(req.query)),
  },
  {
    method: 'get',
    path: '/products',
    scope: 'menu:read',
    summary: 'Products with variants; stock needs inventory:read',
    query: pageQuery,
    read: (req, key) => listProducts(parsePage(req.query), key.scopes),
  },
  {
    method: 'get',
    path: '/products/:id',
    scope: 'menu:read',
    summary: 'One product',
    read: (req, key) => ({ product: productModel(productRow(id(req)), key.scopes), ...money() }),
  },
  {
    method: 'get',
    path: '/products/:id/image',
    scope: 'menu:read',
    summary: 'The product image',
    read: (req, _key, res) => {
      const image = productImage(id(req));
      res.setHeader('Content-Type', image.type);
      res.send(image.data);
    },
  },
  {
    method: 'get',
    path: '/addon-groups',
    scope: 'menu:read',
    summary: 'Add-on groups with their selection rules',
    query: pageQuery,
    read: (req) => listAddonGroups(parsePage(req.query)),
  },
  {
    method: 'get',
    path: '/inventory',
    scope: 'inventory:read',
    summary: 'Stock levels',
    query: pageQuery,
    read: (req) => listStock(parsePage(req.query)),
  },
  {
    method: 'get',
    path: '/tables',
    scope: 'tables:read',
    summary: 'Dining tables',
    query: pageQuery,
    read: (req) => listTables(parsePage(req.query)),
  },
  {
    method: 'get',
    path: '/orders',
    scope: 'orders:read',
    summary: 'Orders; customer details need customers:read',
    query: [...pageQuery, 'status', 'external_order_id'],
    read: (req, key) => listOrders(parsePage(req.query), req.query, key.scopes),
  },
  {
    method: 'get',
    path: '/orders/:id',
    scope: 'orders:read',
    summary: 'One order',
    read: (req, key) => ({ order: orderModel(orderRow(id(req)), key.scopes), ...money() }),
  },
  {
    method: 'get',
    path: '/customers/:id',
    scope: 'customers:read',
    summary: 'One customer',
    read: (req) => ({ customer: getCustomer(id(req)) }),
  },
  {
    method: 'get',
    path: '/events',
    scope: 'events:read',
    summary: 'Changes since a sequence number',
    query: ['after', 'limit'],
    read: (req, key) => readEvents(req.query, key.scopes),
  },
  {
    method: 'get',
    path: '/mappings',
    scope: 'menu:read',
    summary: "This system's identifier mappings",
    read: (_req, key) => listMappings(key.externalSystem),
  },
  {
    method: 'post',
    path: '/orders',
    scope: 'orders:write',
    summary: 'Create an order; a payment also needs payments:record',
    created: true,
    body: {
      type: {
        type: 'string',
        enum: ['takeaway', 'dine_in', 'delivery', 'online', 'drive_through'],
      },
      items: list({
        type: 'object',
        required: ['product_id', 'quantity'],
        properties: {
          product_id: text,
          variant_id: text,
          quantity: number,
          special_instructions: text,
          addons: list({ type: 'object', properties: { addon_id: text, quantity: number } }),
        },
      }),
      table_id: text,
      customer_id: text,
      guest_count: number,
      special_instructions: text,
      external_order_id: text,
      delivery_address: text,
      delivery_note: text,
      scheduled_for: { type: 'string', format: 'date-time' },
      drive_through: {
        type: 'object',
        description:
          'Optional lane, call_out_name and vehicle_* fields for drive_through orders; needs customers:read',
        properties: {
          lane: text,
          call_out_name: text,
          vehicle_colour: text,
          vehicle_make: text,
          vehicle_model: text,
          vehicle_plate: text,
        },
      },
      payment: paymentSchema,
    },
    required: ['type', 'items'],
    write: (context, req) => createOrder(context, req.body),
  },
  {
    method: 'post',
    path: '/orders/:id/payment',
    scope: 'payments:record',
    summary: 'Record the payment of an order created as paid',
    body: { payment: paymentSchema },
    required: ['payment'],
    write: (context, req) => payOrder(context, id(req), req.body),
  },
  {
    method: 'get',
    path: '/channel-orders',
    scope: 'orders:read',
    summary:
      "Inbox orders by the sender's id, with how far each has got, as {data, next_cursor}; data is empty for an unknown id",
    query: ['gateway_order_id'],
    read: (req, key) => readInboxOrder(key, req.query.gateway_order_id),
  },
  {
    method: 'post',
    path: '/channel-orders',
    scope: 'orders:write',
    summary:
      'Submit an order to the channel inbox for staff review or auto-accept; a delivery platform connector uses this route with platform',
    created: true,
    body: {
      gateway_order_id: text,
      source: {
        type: 'string',
        description:
          'Optional; bound server-side to api:<external_system> for the authenticated API key',
      },
      order_type: { type: 'string', enum: ['dine_in', 'takeaway', 'delivery'] },
      table_id: text,
      customer: { type: 'object', properties: { name: text, phone: text } },
      note: text,
      platform: {
        type: 'object',
        description:
          "Marks a delivery platform's order: every item then takes the sender's external_id and name (not product_id) and the source is partner:<external_system>, which cannot be a built-in partner id. A delivery order takes fulfilled_by platform or own; a takeaway order takes customer_pickup",
        required: ['payment', 'fulfilled_by'],
        properties: {
          payment: { type: 'string', enum: ['prepaid', 'cod'] },
          fulfilled_by: { type: 'string', enum: ['platform', 'own', 'customer_pickup'] },
          pickup_code: text,
        },
      },
      items: list({
        oneOf: [
          {
            type: 'object',
            description: "Without platform: the store's product ids",
            required: ['product_id', 'quantity'],
            properties: {
              product_id: text,
              variant_id: text,
              quantity: number,
              special_instructions: text,
              addons: list({ type: 'object', properties: { id: text, quantity: number } }),
            },
          },
          {
            type: 'object',
            description: "With platform: the sender's own ids",
            required: ['external_id', 'name'],
            properties: {
              external_id: text,
              name: text,
              quantity: number,
              special_instructions: text,
              addons: list({
                type: 'object',
                required: ['external_id', 'name'],
                properties: { external_id: text, name: text, quantity: number },
              }),
            },
          },
        ],
      }),
    },
    required: ['gateway_order_id', 'order_type', 'items'],
    write: (context, req) => submitChannelOrder(context, req.body),
  },
  {
    method: 'post',
    path: '/partners/custom-api/orders',
    scope: 'orders:write',
    summary:
      'Push an order from your own system into the partner hub (Custom API partner). A delivery platform connector uses POST /channel-orders with platform instead',
    created: true,
    body: {
      external_order_id: text,
      order_type: { type: 'string', enum: ['delivery', 'takeaway'] },
      customer: { type: 'object', properties: { name: text, phone: text } },
      note: text,
      payment: { type: 'string', enum: ['prepaid', 'cod'] },
      fulfilled_by: { type: 'string', enum: ['platform', 'own', 'customer_pickup'] },
      pickup_code: text,
      items: list({
        type: 'object',
        required: ['external_id', 'name', 'quantity'],
        properties: {
          external_id: text,
          name: text,
          quantity: number,
          special_instructions: text,
          modifiers: list({
            type: 'object',
            properties: { external_id: text, name: text, quantity: number },
          }),
        },
      }),
    },
    required: ['external_order_id', 'order_type', 'payment', 'items'],
    write: (_context, req) => pushCustomApiOrder(req.body),
  },
  {
    method: 'post',
    path: '/partners/custom-api/deliveries/:id/updates',
    scope: 'orders:write',
    summary: 'Push a delivery status or rider update for a delivery job',
    body: {
      event_id: text,
      status: {
        type: 'string',
        enum: ['assigned', 'picked_up', 'delivered', 'cancelled', 'failed'],
      },
      rider_name: text,
      rider_phone: text,
      rider_vehicle: text,
      tracking_url: text,
      eta_minutes: number,
      proof_code: text,
      failure_reason: text,
    },
    required: ['event_id', 'status'],
    write: (_context, req) => pushCustomApiDeliveryUpdate(id(req), req.body),
  },
  {
    method: 'post',
    path: '/orders/:id/cancel-request',
    scope: 'orders:write',
    summary:
      'Cancel an order this system created (needs orders.status.update and no manager approval)',
    body: { reason: text },
    write: (context, req) => requestCancel(context, id(req), req.body),
  },
  {
    method: 'post',
    path: '/products',
    scope: 'menu:write',
    summary: 'Create a product, or update the one mapped to external_id',
    created: true,
    body: { external_id: text, category_id: text, sku: text, ...productFields },
    required: ['external_id'],
    write: (context, req) => upsertProduct(context, req.body),
  },
  {
    method: 'patch',
    path: '/products/:id',
    scope: 'menu:write',
    summary: 'Change allowed product fields',
    body: productFields,
    write: (context, req) => updateProduct(context, id(req), req.body),
  },
  {
    method: 'patch',
    path: '/products/:id/variants/:variantId',
    scope: 'menu:write',
    summary: 'Change the price or availability of a variant',
    body: { updated_at: productFields.updated_at, price: number, available: flag },
    write: (context, req) => updateVariant(context, id(req), id(req, 'variantId'), req.body),
  },
  {
    method: 'post',
    path: '/products/:id/stock',
    scope: 'inventory:write',
    summary: 'Set or adjust stock',
    body: {
      variant_id: text,
      action: { type: 'string', enum: ['set', 'increase', 'decrease'] },
      quantity: number,
      reason: text,
    },
    required: ['action', 'quantity'],
    write: (context, req) => setStock(context, id(req), req.body),
  },
  {
    method: 'put',
    path: '/mappings',
    scope: 'menu:write',
    summary: 'Link a POS record to an external identifier',
    body: { entity_type: text, entity_id: text, external_id: text },
    required: ['entity_type', 'entity_id', 'external_id'],
    write: (context, req) => putMapping(context.key.externalSystem, req.body),
  },
  {
    method: 'delete',
    path: '/mappings',
    scope: 'menu:write',
    summary: 'Remove a mapping',
    body: { entity_type: text, external_id: text },
    required: ['entity_type', 'external_id'],
    write: (context, req) => deleteMapping(context.key.externalSystem, req.body),
  },
  {
    method: 'get',
    path: '/menu',
    scope: 'menu:read',
    summary: 'The whole menu with ids, external references and product links',
    read: (_req, key) => readMenu(key.externalSystem),
  },
  {
    method: 'put',
    path: '/menu/categories/:external_reference',
    scope: 'menu:write',
    summary: 'Create or update a category',
    previewable: true,
    body: {
      name: text,
      description: nullableText,
      parent_external_reference: nullableText,
      sort_order: number,
      available: flag,
      updated_at: productFields.updated_at,
    },
    write: (context, req) => upsertCategory(context, reference(req), req.body, validateOnly(req)),
  },
  {
    method: 'delete',
    path: '/menu/categories/:external_reference',
    scope: 'menu:write',
    summary: 'Delete a category this system mapped (409 while it has subcategories or products)',
    previewable: true,
    write: (context, req) =>
      deleteMenuRecord(context, 'category', reference(req), validateOnly(req)),
  },
  {
    method: 'put',
    path: '/menu/addon-groups/:external_reference',
    scope: 'menu:write',
    summary: 'Create or update an add-on group and its options',
    previewable: true,
    body: {
      name: text,
      description: nullableText,
      required: flag,
      min_selection: number,
      max_selection: number,
      allow_multiple_quantities: flag,
      sort_order: number,
      available: flag,
      updated_at: productFields.updated_at,
      options: list({
        type: 'object',
        required: ['external_reference'],
        properties: {
          external_reference: text,
          name: text,
          price: number,
          max_quantity: { type: 'integer', nullable: true },
          tax_category_id: nullableText,
          tax_behavior: text,
          inherit_parent_tax_category: flag,
          sort_order: number,
          available: flag,
        },
      }),
    },
    write: (context, req) => upsertAddonGroup(context, reference(req), req.body, validateOnly(req)),
  },
  {
    method: 'delete',
    path: '/menu/addon-groups/:external_reference',
    scope: 'menu:write',
    summary: 'Delete an add-on group this system mapped',
    previewable: true,
    write: (context, req) =>
      deleteMenuRecord(context, 'addon_group', reference(req), validateOnly(req)),
  },
  {
    method: 'put',
    path: '/menu/products/:external_reference',
    scope: 'menu:write',
    summary: 'Create or update a product',
    previewable: true,
    body: {
      ...productFields,
      description: nullableText,
      image: { ...productFields.image, nullable: true },
      category_external_reference: nullableText,
      sku: nullableText,
      tax_category_id: nullableText,
      tax_behavior: text,
      sort_order: number,
    },
    write: (context, req) =>
      upsertMenuProduct(context, reference(req), req.body, validateOnly(req)),
  },
  {
    method: 'delete',
    path: '/menu/products/:external_reference',
    scope: 'menu:write',
    summary: 'Delete a product this system mapped',
    previewable: true,
    write: (context, req) =>
      deleteMenuRecord(context, 'product', reference(req), validateOnly(req)),
  },
  {
    method: 'post',
    path: '/menu/products/:external_reference/addon-groups',
    scope: 'menu:write',
    summary: 'Add or remove add-on group links without touching unnamed links',
    previewable: true,
    body: {
      add_external_references: list(text),
      remove_external_references: list(text),
      remove_ids: list(text),
    },
    write: (context, req) =>
      changeProductAddonGroups(context, reference(req), req.body, validateOnly(req)),
  },
  {
    method: 'get',
    path: '/inventory/supplies',
    scope: 'inventory:read',
    summary: 'Supplies (needs supplies.manage)',
    read: (req: ApiRequest) => {
      requireStaffPermission(req.apiUserId!, 'supplies.manage');
      return listSupplies();
    },
  },
  {
    method: 'get',
    path: '/inventory/products/:external_reference/association',
    scope: 'inventory:read',
    summary: 'Inventory links of a product and its variants',
    read: (req, key) => readAssociation(key.externalSystem, reference(req)),
  },
  {
    method: 'get',
    path: '/inventory/products/:external_reference/recipe',
    scope: 'inventory:read',
    summary: 'Recipe of a product (needs supplies.manage)',
    read: (req: ApiRequest, key) => {
      requireStaffPermission(req.apiUserId!, 'supplies.manage');
      return readRecipe(key.externalSystem, reference(req));
    },
  },
  {
    method: 'get',
    path: '/inventory/addon-options/:external_reference/stock',
    scope: 'inventory:read',
    summary: 'Stock settings of an add-on option',
    read: (req, key) => readAddonStock(key.externalSystem, reference(req)),
  },
  {
    method: 'put',
    path: '/inventory/products/:external_reference/link',
    scope: 'inventory:write',
    summary: 'Link a product to its inventory product (needs catalog.manage)',
    previewable: true,
    body: linkBody,
    write: (context, req) =>
      linkProductInventory(context, reference(req), req.body, validateOnly(req)),
  },
  {
    method: 'put',
    path: '/inventory/products/:external_reference/variants/:variant_reference/link',
    scope: 'inventory:write',
    summary: 'Link a variant and set its recipe multiplier (needs catalog.manage)',
    previewable: true,
    body: { ...linkBody, recipe_multiplier: number },
    write: (context, req) =>
      linkVariantInventory(
        context,
        reference(req),
        id(req, 'variant_reference'),
        req.body,
        validateOnly(req),
      ),
  },
  {
    method: 'put',
    path: '/inventory/products/:external_reference/recipe',
    scope: 'inventory:write',
    summary: 'Create or update a recipe (needs supplies.manage)',
    previewable: true,
    body: {
      yield_quantity: number,
      active: flag,
      updated_at: productFields.updated_at,
      items: list({
        type: 'object',
        required: ['supply_id', 'quantity', 'unit'],
        properties: { supply_id: text, quantity: number, unit: text },
      }),
    },
    write: (context, req) => upsertRecipe(context, reference(req), req.body, validateOnly(req)),
  },
  {
    method: 'put',
    path: '/inventory/addon-options/:external_reference/stock',
    scope: 'inventory:write',
    summary: 'Change the stock settings of an add-on option',
    previewable: true,
    body: {
      track_inventory: flag,
      stock_quantity: number,
      low_stock_threshold: number,
      updated_at: productFields.updated_at,
    },
    write: (context, req) => updateAddonStock(context, reference(req), req.body, validateOnly(req)),
  },
  ...STORE_ROUTES,
  ...CONNECTION_ROUTES,
];

const ROUTE_PATTERNS = INTEGRATION_ROUTES.map((route) => ({
  method: route.method.toUpperCase(),
  pattern: new RegExp(
    `^${INTEGRATION_API_BASE}${route.path
      .toLowerCase()
      .replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
      .replace(/:[a-z_]+/g, '[^/]+')}/?$`,
  ),
}));

/** The exact routes `requireAuth` leaves to this router. `path` must be lowercase. */
export function isIntegrationApiRoute(method: string, path: string): boolean {
  return ROUTE_PATTERNS.some((route) => route.method === method && route.pattern.test(path));
}

function gate(_req: Request, res: Response, next: NextFunction): void {
  res.setHeader('Cache-Control', 'no-store');
  if (isDemoMode()) {
    next(new IntegrationError(403, 'demo_mode', 'The integration API is off in Demo mode'));
  } else if (!isIntegrationApiEnabled()) {
    next(new IntegrationError(403, 'integrations_disabled', 'The integration API is turned off'));
  } else {
    next();
  }
}

function limiter(options: Parameters<typeof expressRateLimit>[0]) {
  return expressRateLimit({
    windowMs: 60 * 1000,
    standardHeaders: true,
    legacyHeaders: false,
    handler: (_req, _res, next) =>
      next(new IntegrationError(429, 'rate_limited', 'Too many requests')),
    ...options,
  });
}

// Counts only refused credentials; relayed gateway callers are bucketed per remote client.
const guessLimit = limiter({
  limit: FAILED_SIGN_INS_PER_MINUTE,
  skipSuccessfulRequests: true,
  requestWasSuccessful: (_req, res) => res.statusCode !== 401,
  keyGenerator: (req) => {
    const relayed = verifyGatewayRelayKey(req.get(GATEWAY_RELAY_HEADER));
    return relayed ? `relay:${relayed}` : ipKeyGenerator(req.ip ?? 'unknown');
  },
});
const keyOf = (req: Request) => (req as ApiRequest).apiKey!.id;
const requestLimit = limiter({ limit: REQUESTS_PER_MINUTE, keyGenerator: keyOf });
const writeLimit = limiter({
  limit: WRITES_PER_MINUTE,
  keyGenerator: keyOf,
  skip: (req) => req.method === 'GET' || req.method === 'HEAD',
});

/** A key keeps only the scopes its accountable staff member may still exercise. */
function refreshAccess(req: ApiRequest): void {
  const header = req.headers.authorization ?? '';
  const key = header.startsWith('Bearer ') ? verifyApiKey(header.slice(7).trim()) : null;
  const userId = key?.createdBy ? accountableUserId(key.createdBy) : null;
  if (!key || !userId) {
    throw new IntegrationError(401, 'invalid_key', 'A valid API key is required');
  }
  const scopes = new Set<IntegrationScope>(
    [...key.scopes].filter((scope) => {
      const permission = SCOPE_PERMISSIONS[scope];
      return !permission || hasPermission(userId, permission);
    }),
  );
  req.apiKey = { ...key, scopes };
  req.apiUserId = userId;
  req.integration = { keyId: key.id, label: key.label, externalSystem: key.externalSystem };
  touchApiKey(key.id);
}

function authenticate(req: ApiRequest, _res: Response, next: NextFunction): void {
  refreshAccess(req);
  next();
}

const queues = new Map<string, Promise<unknown>>();

/** One write at a time per outside system, so checks cannot race each other. */
function inTurn<T>(system: string, work: () => Promise<T>): Promise<T> {
  const turn = (queues.get(system) ?? Promise.resolve()).then(work, work);
  const settled = turn.catch(() => undefined);
  queues.set(system, settled);
  void settled.then(() => {
    if (queues.get(system) === settled) queues.delete(system);
  });
  return turn;
}

function serve(route: Route) {
  return asyncHandler(async (req: Request, res: Response) => {
    const request = req as ApiRequest;
    const key = request.apiKey!;
    if (route.scope && !key.scopes.has(route.scope)) {
      throw new IntegrationError(403, 'missing_scope', `This key lacks ${route.scope}`, {
        scope: route.scope,
      });
    }
    if ('read' in route) {
      const body = await route.read(request, key, res);
      if (!res.headersSent) res.json(body);
      return;
    }
    // A preview writes nothing, so it claims no Idempotency-Key.
    const preview = validateOnly(req);
    if (preview && !route.previewable) {
      throw new IntegrationError(400, 'validation_failed', 'This route has no preview', {
        field: 'validate_only',
      });
    }
    const idempotencyKey = preview ? '' : requireIdempotencyKey(req.get('Idempotency-Key'));
    const reply = await inTurn(key.externalSystem, () => {
      refreshAccess(request);
      const current = request.apiKey!;
      if (route.scope && !current.scopes.has(route.scope)) {
        throw new IntegrationError(403, 'missing_scope', `This key lacks ${route.scope}`, {
          scope: route.scope,
        });
      }
      const context: WriteContext = {
        req,
        key: current,
        userId: request.apiUserId!,
        idempotencyKey,
      };
      if (preview) {
        return Promise.resolve(route.write(context, request)).then((body) => ({
          status: 200,
          body,
          replayed: false,
        }));
      }
      return runIdempotent(
        key.id,
        idempotencyKey,
        requestFingerprint(req.method, req.path, req.body),
        async () => ({
          status: route.created ? 201 : 200,
          body: await route.write(context, request),
        }),
      );
    });
    if (reply.replayed) res.setHeader('Idempotent-Replayed', 'true');
    const responseBody = reply.replayed
      ? filterReplyForScopes(reply.body, request.apiKey!.scopes)
      : reply.body;
    res.status(reply.status).json(responseBody);
  });
}

/** Every failure under the integration API uses one error shape. */
export function integrationErrorHandler(
  error: unknown,
  _req: Request,
  res: Response,
  _next: NextFunction,
): void {
  const parse = error as { type?: string };
  const known =
    error instanceof IntegrationError
      ? error
      : parse?.type === 'entity.too.large'
        ? new IntegrationError(413, 'request_too_large', 'The request body is too large')
        : parse?.type === 'entity.parse.failed'
          ? new IntegrationError(400, 'invalid_json', 'The request body is not valid JSON')
          : null;
  if (!known) {
    res.locals.postHogError = error;
    console.error('[Integrations] Request failed:', error);
  }
  res.status(known?.statusCode ?? 500).json({
    error: {
      code: known?.code ?? 'internal_error',
      message: known?.message ?? 'Internal server error',
      ...(known?.details ? { details: known.details } : {}),
    },
  });
}

const router = Router();
for (const route of INTEGRATION_ROUTES) {
  router[route.method](
    route.path,
    gate,
    guessLimit,
    authenticate,
    requestLimit,
    writeLimit,
    serve(route),
  );
}
router.use(integrationErrorHandler);

export const integrationApiRoutes = router;
