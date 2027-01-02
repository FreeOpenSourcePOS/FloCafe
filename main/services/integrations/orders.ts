/**
 * Orders from outside systems. Creation, payment and cancellation run the same
 * handlers as the POS, so prices, tax, stock and the prepayment rules apply.
 */
import { ON_PAYMENT_ORDER_TYPES, type OrderTypeId } from '../../../shared/order-types';
import { autoPrintReleasedOrderKot } from '../../routes/printers';
import { createHash } from 'node:crypto';
import type { Request } from 'express';
import { getCurrencyMinorUnitFactor } from '../../countries';
import { getDatabase, getSettingValue, now } from '../../db';
import { billRoutes, getTenantCurrency } from '../../routes/bills';
import { orderRoutes } from '../../routes/orders';
import { hasPermission } from '../authorization';
import { uncreditLines } from '../order-item-credit';
import { ChannelOrderError, receiveChannelOrder } from '../channel-orders';
import { IntegrationError } from './errors';
import { objectInput, optionalText, textInput, type Input } from './input';
import { expectSuccess, invokeRoute, routeHandler } from './invoke';
import type { VerifiedKey } from './keys';
import { earlierPlatformOrder, isPlatformBody, submitPlatformOrder } from './platform-orders';
import { filterReplyForScopes, orderModel, orderRow } from './read';

export type WriteContext = {
  req: Request;
  key: VerifiedKey;
  userId: string;
  idempotencyKey: string;
};

const ORDER_FIELDS = [
  'type',
  'items',
  'table_id',
  'customer_id',
  'guest_count',
  'special_instructions',
  'external_order_id',
  'delivery_address',
  'delivery_note',
  'scheduled_for',
  'payment',
  'drive_through',
] as const;
const MAX_ITEMS = 100;

type Payment = {
  line: { method: string; payment_method_id?: number };
  transactionId: string;
  amount: number;
};

/** The POS keeps its own idempotency keys, so API keys get a namespace of their own. */
function internalKey(context: WriteContext, step: 'order' | 'payment'): string {
  const digest = createHash('sha256').update(context.idempotencyKey).digest('hex').slice(0, 40);
  return `api-${context.key.id}-${step}-${digest}`;
}

function requirePaymentScope(context: WriteContext): void {
  if (!context.key.scopes.has('payments:record')) {
    throw new IntegrationError(403, 'missing_scope', 'Recording a payment needs payments:record', {
      scope: 'payments:record',
    });
  }
  if (!hasPermission(context.userId, 'payments.take')) {
    throw new IntegrationError(403, 'scope_not_permitted', 'This key may no longer take payments');
  }
}

/** Only money already taken elsewhere: never cash in the drawer or a customer's wallet. */
function parsePayment(context: WriteContext, value: unknown): Payment {
  requirePaymentScope(context);
  const input = objectInput(value, ['method_name', 'transaction_id', 'amount'], 'payment');
  const name = textInput(input.method_name, 'payment.method_name', 60);
  const transactionId = textInput(input.transaction_id, 'payment.transaction_id', 100);
  const amount = input.amount;
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) {
    throw new IntegrationError(400, 'invalid_request', 'payment.amount must be a positive number');
  }
  if (name.toLowerCase() === 'card') return { line: { method: 'card' }, transactionId, amount };
  const method = getDatabase()
    .prepare(
      `SELECT id FROM payment_methods
       WHERE lower(name) = lower(?) AND is_active = 1
         AND lower(name) NOT IN ('cash', 'wallet')`,
    )
    .get(name) as { id: number } | undefined;
  if (!method) {
    throw new IntegrationError(
      400,
      'unknown_payment_method',
      'method_name must be "card" or an active payment method configured in the POS',
    );
  }
  return {
    line: { method: 'custom', payment_method_id: Number(method.id) },
    transactionId,
    amount,
  };
}

function orderItems(value: unknown): Input[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_ITEMS) {
    throw new IntegrationError(400, 'invalid_request', `items must hold 1 to ${MAX_ITEMS} lines`);
  }
  const product = getDatabase().prepare(
    'SELECT 1 FROM products WHERE id = ? AND deleted_at IS NULL AND is_active = 1',
  );
  return value.map((entry, index) => {
    const field = `items[${index}]`;
    const item = objectInput(
      entry,
      ['product_id', 'variant_id', 'quantity', 'special_instructions', 'addons'],
      field,
    );
    const productId = textInput(item.product_id, `${field}.product_id`, 100);
    if (!product.get(productId)) {
      throw new IntegrationError(409, 'product_unavailable', 'A product is not available', {
        product_id: productId,
      });
    }
    if (typeof item.quantity !== 'number') {
      throw new IntegrationError(400, 'invalid_request', `${field}.quantity must be a number`);
    }
    if (item.addons !== undefined && !Array.isArray(item.addons)) {
      throw new IntegrationError(400, 'invalid_request', `${field}.addons must be an array`);
    }
    return {
      product_id: productId,
      variant_id: optionalText(item.variant_id, `${field}.variant_id`, 100),
      quantity: item.quantity,
      special_instructions: optionalText(
        item.special_instructions,
        `${field}.special_instructions`,
        500,
      ),
      addons: ((item.addons as unknown[] | undefined) ?? []).map((raw) => {
        const addon = objectInput(raw, ['addon_id', 'quantity'], `${field}.addons[]`);
        return {
          id: textInput(addon.addon_id, `${field}.addons[].addon_id`, 100),
          quantity: addon.quantity,
        };
      }),
    };
  });
}

async function recordPayment(context: WriteContext, orderId: number, payment: Payment) {
  const bill = getDatabase()
    .prepare('SELECT id, total FROM bills WHERE order_id = ? ORDER BY id LIMIT 1')
    .get(orderId) as { id: number; total: number } | undefined;
  if (!bill) {
    return { recorded: false as const, code: 'bill_missing', message: 'The order has no bill' };
  }
  const factor = getCurrencyMinorUnitFactor(getTenantCurrency());
  if (Math.round(payment.amount * factor) !== Math.round(bill.total * factor)) {
    return {
      recorded: false as const,
      code: 'amount_mismatch',
      message: 'The amount paid differs from the total the POS calculated',
      expected_amount: bill.total,
    };
  }
  const result = await invokeRoute(routeHandler(billRoutes, 'post', '/:id/payment'), context.req, {
    method: 'post',
    path: `/${bill.id}/payment`,
    params: { id: String(bill.id) },
    body: { ...payment.line, amount: bill.total, transaction_id: payment.transactionId },
    headers: { 'Idempotency-Key': internalKey(context, 'payment') },
    userId: context.userId,
  });
  if (result.status >= 500) {
    return {
      recorded: false as const,
      code: 'internal_error',
      message: 'The POS could not record the payment',
    };
  }
  if (result.status >= 400) {
    return {
      recorded: false as const,
      code: 'payment_refused',
      message: String(result.body?.error ?? 'The POS refused the payment'),
    };
  }
  return { recorded: true as const, bill_id: bill.id, amount: bill.total };
}

export async function createOrder(context: WriteContext, body: unknown) {
  const input = objectInput(body, ORDER_FIELDS);
  const db = getDatabase();
  const type = textInput(input.type, 'type', 20);
  const payment = input.payment === undefined ? null : parsePayment(context, input.payment);
  if (payment) {
    if (!ON_PAYMENT_ORDER_TYPES.includes(type as OrderTypeId)) {
      throw new IntegrationError(
        409,
        'payment_not_supported',
        'A paid order must be takeaway, dine_in or drive_through',
      );
    }
    if (getSettingValue('multi_counter_enabled') !== 'true') {
      throw new IntegrationError(
        409,
        'prepayment_disabled',
        'Turn on multi-counter ordering in the POS to accept paid orders',
      );
    }
  }
  if (input.drive_through !== undefined && !context.key.scopes.has('customers:read')) {
    throw new IntegrationError(403, 'missing_scope', 'drive_through needs customers:read', {
      scope: 'customers:read',
    });
  }
  const tableId = optionalText(input.table_id, 'table_id', 100);
  if (tableId && !db.prepare('SELECT 1 FROM tables WHERE id = ? AND is_active = 1').get(tableId)) {
    throw new IntegrationError(409, 'table_unavailable', 'The table is not available');
  }
  const customerId = optionalText(input.customer_id, 'customer_id', 100);
  if (customerId) {
    if (!context.key.scopes.has('customers:read')) {
      throw new IntegrationError(403, 'missing_scope', 'customer_id needs customers:read', {
        scope: 'customers:read',
      });
    }
    if (!db.prepare('SELECT 1 FROM customers WHERE id = ? AND is_active = 1').get(customerId)) {
      throw new IntegrationError(404, 'customer_not_found', 'Customer not found');
    }
  }
  const externalId = optionalText(input.external_order_id, 'external_order_id', 100);
  if (externalId) {
    // Guards against a resent order after the idempotency record has expired.
    const existing = db
      .prepare(
        `SELECT id FROM orders
         WHERE online_platform = ? AND external_order_id = ? AND status != 'cancelled'`,
      )
      .get(context.key.externalSystem, externalId) as { id: number } | undefined;
    if (existing) {
      throw new IntegrationError(
        409,
        'duplicate_external_order',
        'An order with this external_order_id already exists',
        { order_id: existing.id },
      );
    }
  }
  const result = await invokeRoute(routeHandler(orderRoutes, 'post', '/'), context.req, {
    method: 'post',
    path: '/',
    body: {
      type,
      items: orderItems(input.items),
      table_id: tableId,
      customer_id: customerId,
      guest_count: input.guest_count,
      special_instructions: optionalText(input.special_instructions, 'special_instructions', 500),
      external_order_id: externalId,
      delivery_address: optionalText(input.delivery_address, 'delivery_address', 500),
      delivery_note: optionalText(input.delivery_note, 'delivery_note', 500),
      scheduled_for: input.scheduled_for,
      drive_through: input.drive_through,
      online_platform: context.key.externalSystem,
      ...(payment ? { dispatch_policy: 'on_payment' } : {}),
    },
    headers: { 'Idempotency-Key': internalKey(context, 'order') },
    userId: context.userId,
  });
  const orderId = Number(expectSuccess(result, 'order_refused').order.id);
  // No staff member took this order; the audit log names the key that did.
  db.prepare('UPDATE orders SET user_id = NULL WHERE id = ?').run(orderId);
  uncreditLines(orderId);
  db.prepare(
    `INSERT OR REPLACE INTO integration_order_origins
       (order_id, external_system, api_key_id, created_at)
     VALUES (?, ?, ?, ?)`,
  ).run(orderId, context.key.externalSystem, context.key.id, now());
  if (!payment) await autoPrintReleasedOrderKot(db, orderId);
  const outcome = payment ? await recordPayment(context, orderId, payment) : undefined;
  return {
    order: orderModel(orderRow(String(orderId)), context.key.scopes),
    ...(outcome ? { payment: outcome } : {}),
  };
}

function isOrderCreatedBySystem(orderId: number, externalSystem: string): boolean {
  return Boolean(
    getDatabase()
      .prepare('SELECT 1 FROM integration_order_origins WHERE order_id = ? AND external_system = ?')
      .get(orderId, externalSystem),
  );
}

/** Retries the payment of an order that was created as paid but not yet recorded. */
export async function payOrder(context: WriteContext, orderId: string, body: unknown) {
  const input = objectInput(body, ['payment']);
  const payment = parsePayment(context, input.payment);
  const order = orderRow(orderId);
  if (
    !isOrderCreatedBySystem(order.id, context.key.externalSystem) ||
    order.dispatch_policy !== 'on_payment' ||
    order.checkout_stage !== 'awaiting_payment' ||
    order.status === 'cancelled'
  ) {
    throw new IntegrationError(
      409,
      'payment_not_supported',
      'Only an order this system created as paid, still awaiting its payment, can be paid here',
    );
  }
  const outcome = await recordPayment(context, order.id, payment);
  if (!outcome.recorded) {
    throw new IntegrationError(409, outcome.code, outcome.message);
  }
  return { order: orderModel(orderRow(orderId), context.key.scopes), payment: outcome };
}

/**
 * Cancels an order this system created, and only where the POS would allow it
 * without a manager's approval.
 */
export async function requestCancel(context: WriteContext, orderId: string, body: unknown) {
  const input = objectInput(body, ['reason']);
  const reason = optionalText(input.reason, 'reason', 200);
  if (!hasPermission(context.userId, 'orders.status.update')) {
    throw new IntegrationError(
      403,
      'scope_not_permitted',
      'This key requires the orders.status.update permission to cancel orders',
    );
  }
  const order = orderRow(orderId);
  if (!isOrderCreatedBySystem(order.id, context.key.externalSystem)) {
    throw new IntegrationError(409, 'cancel_refused', 'This system did not create the order');
  }
  const result = await invokeRoute(routeHandler(orderRoutes, 'patch', '/:id/status'), context.req, {
    method: 'patch',
    path: `/${order.id}/status`,
    params: { id: String(order.id) },
    body: { status: 'cancelled', reason },
    userId: context.userId,
  });
  if (result.status >= 400 && result.status < 500) {
    throw new IntegrationError(
      409,
      'cancel_refused',
      String(result.body?.error ?? 'The order cannot be cancelled from here'),
    );
  }
  expectSuccess(result, 'cancel_refused');
  return { order: orderModel(orderRow(orderId), context.key.scopes) };
}

/** Submits an external order into the channel inbox for staff review or auto-accept. */
export async function submitChannelOrder(context: WriteContext, body: unknown) {
  if (isPlatformBody(body)) return submitPlatformOrder(context, body);
  const boundSource = context.key.externalSystem ? `api:${context.key.externalSystem}` : 'api';
  let payload: unknown = body;
  if (body && typeof body === 'object' && !Array.isArray(body)) {
    const raw: Record<string, unknown> = { ...(body as Record<string, unknown>) };
    if (raw.source !== undefined && raw.source !== boundSource) {
      throw new IntegrationError(
        400,
        'invalid_source',
        `source must be omitted or "${boundSource}"`,
      );
    }
    if (raw.payment_intent === 'pay_now' || raw.manual_method_id !== undefined) {
      throw new IntegrationError(
        400,
        'invalid_payment_intent',
        'Online payment is available only on the ordering page',
      );
    }
    raw.source = boundSource;
    payload = raw;
  }
  try {
    const { order, duplicate } = await receiveChannelOrder(payload, {
      checkNewOrder: ({ gateway_order_id }) =>
        earlierPlatformOrder(context.key.externalSystem, gateway_order_id),
    });
    return filterReplyForScopes({ channel_order: order, duplicate }, context.key.scopes);
  } catch (error) {
    if (error instanceof ChannelOrderError) {
      throw new IntegrationError(error.statusCode, error.code, error.message);
    }
    throw error;
  }
}
