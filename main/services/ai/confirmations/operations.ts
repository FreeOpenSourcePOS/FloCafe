import {
  AI_ORDER_STATUS_TARGETS,
  type AiConfirmationPreview,
  type AiOrderStatusTarget,
} from '../../../../shared/ai-confirmations';
import { getDatabase } from '../../../db';
import { AiError } from '../../ai-error';
import { getSupply, SupplyServiceError } from '../../supplies';
import { getTenantCurrency } from '../../refund';
import type { ConfirmedOperation } from '../tools/types';
import { callStaffRoute } from './dispatch';
import { quoteOrder } from './order-quote';

type Args = Record<string, any>;

/** The route modules are loaded when an operation runs, so listing tools stays light. */
const routes = async () => ({
  orders: (await import('../../../routes/orders')).orderRoutes,
  products: (await import('../../../routes/products')).productRoutes,
  supplies: (await import('../../../routes/supplies')).supplyRoutes,
  printers: (await import('../../../routes/printers')).printerRoutes,
});

const round = (value: number) => Number(value.toFixed(8));

export function orderRow(orderId: unknown) {
  const id = typeof orderId === 'string' ? Number(orderId) : orderId;
  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id <= 0) {
    throw new AiError(400, 'order_id must be an order id from orders.list');
  }
  const order = getDatabase()
    .prepare(
      'SELECT id, order_number, status, total, customer_id, scheduled_for, release_status FROM orders WHERE id = ?',
    )
    .get(id) as
    | {
        id: number;
        order_number: string;
        status: string;
        total: number | null;
        customer_id: string | null;
        scheduled_for: string | null;
        release_status: string | null;
      }
    | undefined;
  if (!order) throw new AiError(404, 'Order not found');
  return order;
}

export const inventoryAdjust: ConfirmedOperation<Args> = {
  extraPermissions: (args) => (args.item_type === 'supply' ? ['supplies.manage'] : []),
  prepare(args) {
    const db = getDatabase();
    let before: number;
    let itemName: string;
    let variantName: string | null = null;
    let unit: string | null = null;
    if (args.item_type === 'supply') {
      let supply;
      try {
        supply = getSupply(db, String(args.item_id));
      } catch (err) {
        if (err instanceof SupplyServiceError) throw new AiError(404, 'Supply not found');
        throw err;
      }
      before = Number(supply.stock_quantity);
      itemName = supply.name;
      unit = supply.base_unit;
    } else {
      const product = db
        .prepare('SELECT name, stock_quantity FROM products WHERE id = ? AND deleted_at IS NULL')
        .get(String(args.item_id)) as { name: string; stock_quantity: number | null } | undefined;
      if (!product) throw new AiError(404, 'Product not found');
      before = Number(product.stock_quantity ?? 0);
      itemName = product.name;
      if (args.variant_id) {
        const variant = db
          .prepare(
            'SELECT name, stock_quantity FROM product_variants WHERE id = ? AND product_id = ? AND archived_at IS NULL',
          )
          .get(String(args.variant_id), String(args.item_id)) as
          | { name: string; stock_quantity: number | null }
          | undefined;
        if (!variant) throw new AiError(404, 'Variant not found');
        variantName = variant.name;
        before = Number(variant.stock_quantity ?? 0);
      }
    }
    const quantity = Number(args.quantity);
    const after = round(
      args.mode === 'set'
        ? quantity
        : args.mode === 'increase'
          ? before + quantity
          : before - quantity,
    );
    if (after < 0) throw new AiError(400, 'That would take stock below zero');
    const delta = round(after - before);
    if (delta === 0) throw new AiError(400, 'Stock already has that quantity');
    return {
      preview: {
        kind: 'inventory.adjust',
        itemType: args.item_type,
        itemName,
        variantName,
        mode: args.mode,
        before: round(before),
        after,
        delta,
        unit,
        reason: String(args.reason).trim(),
      },
    };
  },
  async execute({ userId, confirmationId }, args, preview) {
    const r = await routes();
    const p = preview as Extract<AiConfirmationPreview, { kind: 'inventory.adjust' }>;
    const reason = `${p.reason} (AI assistant, confirmed ${confirmationId.slice(0, 8)})`.slice(
      0,
      500,
    );
    if (args.item_type === 'supply') {
      const type = { set: 'count', increase: 'receive', decrease: 'adjustment' }[p.mode as string];
      const body = await callStaffRoute({
        userId,
        router: r.supplies,
        method: 'post',
        path: '/:id/movements',
        params: { id: String(args.item_id) },
        body: {
          movement_type: type,
          quantity: p.mode === 'decrease' ? -Number(args.quantity) : Number(args.quantity),
          reason,
        },
      });
      return { stockAfter: Number(body.movement?.stock_after ?? p.after), unit: p.unit };
    }
    const body = await callStaffRoute({
      userId,
      router: r.products,
      method: 'post',
      path: '/:id/stock',
      params: { id: String(args.item_id) },
      body: {
        action: args.mode,
        quantity: Number(args.quantity),
        reason,
        ...(args.variant_id ? { variant_id: String(args.variant_id) } : {}),
      },
    });
    const stock = args.variant_id ? p.after : Number(body.product?.stock_quantity ?? p.after);
    return { stockAfter: stock, unit: null };
  },
};

export const ordersCreate: ConfirmedOperation<Args> = {
  prepare(args) {
    const db = getDatabase();
    let tableName: string | null = null;
    if (args.table_id) {
      const table = db
        .prepare('SELECT number, is_active FROM tables WHERE id = ?')
        .get(String(args.table_id)) as { number: string; is_active: number } | undefined;
      if (!table || Number(table.is_active) !== 1) throw new AiError(404, 'Table not found');
      tableName = table.number;
    } else if (args.type === 'dine_in') {
      throw new AiError(400, 'A dine-in order needs a table_id');
    }
    let customerName: string | null = null;
    if (args.customer_id) {
      const customer = db
        .prepare(
          'SELECT name FROM customers WHERE id = ? AND is_active = 1 AND anonymized_at IS NULL',
        )
        .get(String(args.customer_id)) as { name: string } | undefined;
      if (!customer) throw new AiError(404, 'Customer not found');
      customerName = customer.name;
    }
    const quote = quoteOrder({
      type: args.type,
      customerId: args.customer_id ?? null,
      items: args.items,
    });
    return {
      customerId: args.customer_id ?? null,
      preview: {
        kind: 'orders.create',
        orderType: args.type,
        tableName,
        customerName,
        lines: quote.lines,
        subtotal: quote.subtotal,
        tax: quote.tax,
        charges: quote.charges,
        total: quote.total,
        currency: quote.currency,
        taxesIncludedInPrices: quote.taxesIncludedInPrices,
        notes: args.special_instructions ? String(args.special_instructions).trim() : null,
      },
    };
  },
  async execute({ userId, confirmationId }, args, preview) {
    const r = await routes();
    const p = preview as Extract<AiConfirmationPreview, { kind: 'orders.create' }>;
    const body = await callStaffRoute({
      userId,
      router: r.orders,
      method: 'post',
      path: '/',
      // The route's own idempotency makes a second run of this confirmation return the same order.
      headers: { 'Idempotency-Key': `ai-${confirmationId}` },
      body: {
        type: args.type,
        ...(args.table_id ? { table_id: String(args.table_id) } : {}),
        ...(args.customer_id ? { customer_id: String(args.customer_id) } : {}),
        ...(args.guest_count ? { guest_count: args.guest_count } : {}),
        ...(args.special_instructions ? { special_instructions: args.special_instructions } : {}),
        items: (args.items as Args[]).map((item) => ({
          product_id: item.product_id,
          ...(item.variant_id ? { variant_id: item.variant_id } : {}),
          quantity: item.quantity,
        })),
      },
    });
    const total = Number(body.order?.total);
    return {
      orderId: Number(body.order?.id),
      orderNumber: String(body.order?.order_number ?? ''),
      total,
      currency: p.currency,
      matchedQuote: Number.isFinite(total) && Math.abs(total - p.total) < 0.005,
    };
  },
};

export const ordersSetStatus: ConfirmedOperation<Args> = {
  prepare(args) {
    const order = orderRow(args.order_id);
    const to = args.status as AiOrderStatusTarget;
    if (!AI_ORDER_STATUS_TARGETS.includes(to)) {
      throw new AiError(400, 'Cancelling or voiding is not available to the assistant');
    }
    if (order.status === 'completed' || order.status === 'cancelled') {
      throw new AiError(409, `Order ${order.order_number} is already ${order.status}`);
    }
    if (order.status === to) throw new AiError(409, `Order ${order.order_number} is already ${to}`);
    if (order.scheduled_for && order.release_status === 'scheduled') {
      throw new AiError(409, 'A scheduled order must be released to the kitchen first');
    }
    return {
      customerId: order.customer_id,
      preview: {
        kind: 'orders.set_status',
        orderNumber: order.order_number,
        from: order.status,
        to,
      },
    };
  },
  async execute({ userId }, args, preview) {
    const r = await routes();
    const p = preview as Extract<AiConfirmationPreview, { kind: 'orders.set_status' }>;
    // No approval PIN is ever sent: a transition that needs one is refused and done on the Orders screen.
    await callStaffRoute({
      userId,
      router: r.orders,
      method: 'patch',
      path: '/:id/status',
      params: { id: String(Number(args.order_id)) },
      body: { status: p.to },
    });
    return { orderNumber: p.orderNumber, status: p.to };
  },
};

export const receiptsPrint: ConfirmedOperation<Args> = {
  prepare(args) {
    const db = getDatabase();
    const order = orderRow(args.order_id);
    const printer = db
      .prepare(
        "SELECT name FROM printers WHERE connection_type != 'webusb' ORDER BY is_default DESC, name LIMIT 1",
      )
      .get() as { name: string } | undefined;
    if (!printer) throw new AiError(409, 'No receipt printer is set up. Add one in Settings.');
    const bill = db
      .prepare('SELECT bill_number FROM bills WHERE order_id = ? ORDER BY id DESC LIMIT 1')
      .get(order.id) as { bill_number: string } | undefined;
    return {
      customerId: order.customer_id,
      preview: {
        kind: 'receipts.print',
        orderNumber: order.order_number,
        billNumber: bill?.bill_number ?? null,
        total: Number(order.total ?? 0),
        currency: getTenantCurrency(),
        printerName: printer.name,
      },
    };
  },
  async execute({ userId }, args, preview) {
    const r = await routes();
    const p = preview as Extract<AiConfirmationPreview, { kind: 'receipts.print' }>;
    await callStaffRoute({
      userId,
      router: r.printers,
      method: 'post',
      path: '/print-bill',
      body: { orderId: Number(args.order_id) },
      exposeServerErrors: true,
    });
    return { orderNumber: p.orderNumber, printer: p.printerName };
  },
};
