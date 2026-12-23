/** Integration API routes for tables, coupons, customers and reports. */
import type { Request } from 'express';
import { getDatabase } from '../db';
import {
  BulkTablesError,
  createBulkTables,
  previewBulkTables,
  updateBulkTables,
} from '../services/bulk-tables';
import {
  CouponInputError,
  createCoupon,
  issueCodes,
  listCodes,
  listCoupons,
  updateCoupon,
} from '../services/coupon-admin';
import {
  CustomerInputError,
  createCustomerRecord,
  findCustomerByCanonicalOrLegacyPhone,
  updateCustomerRecord,
} from '../services/customer-writes';
import { IntegrationError } from '../services/integrations/errors';
import { objectInput } from '../services/integrations/input';
import { expectSuccess, invokeRoute, routeHandler } from '../services/integrations/invoke';
import { requireStaffPermission } from '../services/integrations/menu-inventory';
import type { WriteContext } from '../services/integrations/orders';
import { isoTime, money, tableModel } from '../services/integrations/read';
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
import { reportRoutes } from './reports';
import { tableRoutes } from './tables';
import type { Coupon, IssuedCouponCode } from '../../shared/coupons';
import { TABLE_SHAPES } from '../../shared/table-layout';

/** The store's own refusals, in the integration API's error shape. */
function translated<T>(work: () => T): T {
  try {
    return work();
  } catch (error) {
    if (error instanceof CouponInputError) {
      throw new IntegrationError(
        error.statusCode,
        error.code,
        error.message,
        error.invalid ? { invalid: error.invalid } : undefined,
      );
    }
    if (error instanceof BulkTablesError) {
      throw new IntegrationError(
        error.statusCode,
        error.code.toLowerCase(),
        error.message,
        error.plan ? { plan: error.plan } : undefined,
      );
    }
    if (error instanceof CustomerInputError) {
      throw new IntegrationError(
        error.status,
        error.status === 404
          ? 'customer_not_found'
          : error.status === 409
            ? 'customer_conflict'
            : 'validation_failed',
        error.message,
      );
    }
    throw error;
  }
}

// ── Tables ──────────────────────────────────────────────────────────────────

const shape = { type: 'string', enum: TABLE_SHAPES, nullable: true };
const tableFields = {
  number: text,
  capacity: number,
  floor: nullableText,
  section: nullableText,
  shape,
};
const bulkFields = {
  prefix: text,
  separator: text,
  start: number,
  end: number,
  exclude: list(number),
  floor: nullableText,
  capacity: number,
  shape,
};

async function saveTable(
  context: WriteContext,
  method: 'post' | 'put',
  path: string,
  req: Request,
) {
  const body = objectInput(req.body, Object.keys(tableFields));
  const result = await invokeRoute(routeHandler(tableRoutes, method, path), context.req, {
    method,
    path: `/api/tables${path}`,
    params: req.params as Record<string, string>,
    body,
    userId: context.userId,
  });
  return { table: tableModel(expectSuccess(result, 'table_refused').table) };
}

async function switchTable(context: WriteContext, req: Request) {
  const { available } = objectInput(req.body, ['available']);
  if (typeof available !== 'boolean') {
    throw new IntegrationError(400, 'validation_failed', 'available must be true or false');
  }
  const row = getDatabase().prepare('SELECT * FROM tables WHERE id = ?').get(id(req)) as
    | Record<string, unknown>
    | undefined;
  if (!row) throw new IntegrationError(404, 'table_not_found', 'Table not found');
  if ((row.is_active === 1) === available) return { table: tableModel(row) };
  const path = available ? '/:id/reactivate' : '/:id/deactivate';
  const result = await invokeRoute(routeHandler(tableRoutes, 'post', path), context.req, {
    method: 'post',
    path: `/api/tables${path}`,
    params: { id: id(req) },
    body: {},
    userId: context.userId,
  });
  return { table: tableModel(expectSuccess(result, 'table_refused').table) };
}

// ── Coupons ─────────────────────────────────────────────────────────────────

const couponFields = {
  name: text,
  discount_type: { type: 'string', enum: ['percentage', 'amount'] },
  value: number,
  max_discount: { type: 'number', nullable: true },
  min_subtotal: number,
  starts_on: { type: 'string', format: 'date', nullable: true },
  ends_on: { type: 'string', format: 'date', nullable: true },
  total_limit: { type: 'integer', nullable: true },
  per_customer_limit: { type: 'integer', nullable: true },
  is_active: flag,
};

const couponModel = (coupon: Coupon) => ({
  id: coupon.id,
  name: coupon.name,
  discount_type: coupon.discount_type,
  value: coupon.value,
  max_discount: coupon.max_discount,
  min_subtotal: coupon.min_subtotal,
  starts_on: coupon.starts_on,
  ends_on: coupon.ends_on,
  total_limit: coupon.total_limit,
  per_customer_limit: coupon.per_customer_limit,
  is_active: Boolean(coupon.is_active),
  shared_code: coupon.shared_code,
  issued: coupon.issued,
  uses: coupon.uses,
});

/** Phone numbers and names leave only with customers:read. */
const codeModel = (personal: boolean) => (code: IssuedCouponCode) => ({
  id: code.id,
  code: code.code,
  status: code.status,
  created_at: isoTime(code.created_at),
  ...(personal ? { phone: code.phone, customer_name: code.customer_name } : {}),
});

// ── Customers ───────────────────────────────────────────────────────────────

const customerFields = {
  name: text,
  phone: nullableText,
  email: nullableText,
  address: nullableText,
  notes: nullableText,
  country_code: nullableText,
};

/** Replies hold the id only: reading the details back needs customers:read. */
function saveNewCustomer(context: WriteContext, body: unknown) {
  requireStaffPermission(context.userId, 'customers.create');
  const input = objectInput(body, Object.keys(customerFields));
  const db = getDatabase();
  try {
    const { id: customerId } = createCustomerRecord(db, input, { reactivateInactive: false });
    return { customer: { id: customerId } };
  } catch (error) {
    if (!(error instanceof CustomerInputError) || error.status !== 409) {
      return translated(() => {
        throw error;
      });
    }
    const phone = String(input.phone ?? '');
    const existing = findCustomerByCanonicalOrLegacyPhone(db, phone, phone);
    throw new IntegrationError(
      409,
      'customer_exists',
      error.message,
      existing && context.key.scopes.has('customers:read')
        ? { customer_id: existing.id }
        : undefined,
    );
  }
}

// ── Reports ─────────────────────────────────────────────────────────────────

async function report(req: ApiRequest, path: string): Promise<any> {
  const result = await invokeRoute(routeHandler(reportRoutes, 'get', path), req, {
    method: 'get',
    path: `/api/reports${path}`,
    query: req.query as Record<string, string>,
    body: {},
    userId: req.apiUserId!,
  });
  return expectSuccess(result, 'report_refused');
}

export const STORE_ROUTES: readonly Route[] = [
  {
    method: 'post',
    path: '/tables',
    scope: 'tables:write',
    summary: 'Create a table',
    created: true,
    body: tableFields,
    required: ['number'],
    write: (context, req) => saveTable(context, 'post', '/', req),
  },
  {
    method: 'patch',
    path: '/tables/:id',
    scope: 'tables:write',
    summary: 'Change the fields you send of a table',
    body: tableFields,
    write: (context, req) => saveTable(context, 'put', '/:id', req),
  },
  {
    method: 'put',
    path: '/tables/:id/availability',
    scope: 'tables:write',
    summary: 'Take a table out of use or bring it back (400 while it has an open order)',
    body: { available: flag },
    required: ['available'],
    write: switchTable,
  },
  {
    method: 'post',
    path: '/tables/bulk',
    scope: 'tables:write',
    summary: 'Create a numbered range of tables; validate_only=true shows the plan',
    created: true,
    previewable: true,
    body: bulkFields,
    required: ['start', 'end'],
    write: (_context, req) =>
      translated(() => {
        const body = objectInput(req.body, Object.keys(bulkFields));
        return req.query.validate_only === 'true'
          ? previewBulkTables(body)
          : createBulkTables(body);
      }),
  },
  {
    method: 'patch',
    path: '/tables',
    scope: 'tables:write',
    summary: 'Change the floor, seats or shape of many tables',
    body: { ids: list(text), floor: nullableText, capacity: number, shape },
    required: ['ids'],
    write: (_context, req) =>
      translated(() =>
        updateBulkTables(objectInput(req.body, ['ids', 'floor', 'capacity', 'shape'])),
      ),
  },
  {
    method: 'get',
    path: '/coupons',
    scope: 'coupons:read',
    summary: 'Coupons with their use',
    read: () => ({ data: listCoupons().map(couponModel), ...money() }),
  },
  {
    method: 'get',
    path: '/coupons/:id/codes',
    scope: 'coupons:read',
    summary: 'Issued codes; phone numbers need customers:read',
    query: ['limit', 'offset'],
    read: (req, key) =>
      translated(() => {
        const { codes, total } = listCodes(id(req), {
          limit: req.query.limit,
          offset: req.query.offset,
        });
        return { data: codes.map(codeModel(key.scopes.has('customers:read'))), total };
      }),
  },
  {
    method: 'post',
    path: '/coupons',
    scope: 'coupons:write',
    summary: 'Create a coupon; shared=true also makes one code everyone can use',
    created: true,
    body: { ...couponFields, shared: flag, code: text },
    required: ['name', 'discount_type', 'value'],
    write: (context, req) =>
      translated(() => ({
        coupon: couponModel(
          createCoupon(
            objectInput(req.body, [...Object.keys(couponFields), 'shared', 'code']),
            context.userId,
          ),
        ),
      })),
  },
  {
    method: 'patch',
    path: '/coupons/:id',
    scope: 'coupons:write',
    summary: 'Change a coupon, or switch it off with is_active=false',
    body: couponFields,
    write: (_context, req) =>
      translated(() => ({
        coupon: couponModel(
          updateCoupon(id(req), objectInput(req.body, Object.keys(couponFields))),
        ),
      })),
  },
  {
    method: 'post',
    path: '/coupons/:id/codes',
    scope: 'coupons:write',
    summary: 'Issue single-use codes to phone numbers or customers, or a number of open codes',
    created: true,
    body: { phones: list(text), customer_ids: list(text), count: number },
    write: (context, req) =>
      translated(() => {
        const { codes, skipped } = issueCodes(
          id(req),
          objectInput(req.body, ['phones', 'customer_ids', 'count']),
          context.userId,
        );
        return { codes: codes.map(codeModel(context.key.scopes.has('customers:read'))), skipped };
      }),
  },
  {
    method: 'post',
    path: '/customers',
    scope: 'customers:write',
    summary: 'Add a customer (409 customer_exists when the phone number is taken)',
    created: true,
    body: customerFields,
    required: ['name'],
    write: (context, req) => saveNewCustomer(context, req.body),
  },
  {
    method: 'patch',
    path: '/customers/:id',
    scope: 'customers:write',
    summary: 'Change the contact details you send of a customer',
    body: customerFields,
    write: (_context, req) =>
      translated(() => {
        const input = objectInput(req.body, Object.keys(customerFields));
        updateCustomerRecord(getDatabase(), id(req), input);
        return { customer: { id: id(req) } };
      }),
  },
  {
    method: 'get',
    path: '/reports/summary',
    scope: 'reports:read',
    summary: 'Orders, sales and payment methods of one business day (date=YYYY-MM-DD)',
    query: ['date'],
    read: async (req) => {
      const { summary } = await report(req, '/summary');
      return { summary, ...money() };
    },
  },
  {
    method: 'get',
    path: '/reports/sales',
    scope: 'reports:read',
    summary: 'Sales by day, payment method and order type',
    query: ['start_date', 'end_date'],
    read: async (req) => {
      const { sales } = await report(req, '/sales');
      return { sales, ...money() };
    },
  },
  {
    method: 'get',
    path: '/reports/top-products',
    scope: 'reports:read',
    summary: 'Best-selling products, without costs',
    query: ['start_date', 'end_date', 'limit', 'offset'],
    read: async (req) => {
      const { topProducts, total_count: total } = await report(req, '/topProducts');
      return {
        data: topProducts.map((row: Record<string, unknown>) => ({
          product_id: row.product_id,
          product_name: row.product_name,
          total_quantity: row.total_quantity,
          total_revenue: row.total_revenue,
          order_count: row.order_count,
        })),
        total,
        ...money(),
      };
    },
  },
];
