import {
  type AiConfirmationPreview,
  type AiPreparedAction,
} from '../../../../shared/ai-confirmations';
import type { PermissionId } from '../../../../shared/permissions';
import { REMOVAL_PERMISSIONS } from '../../../../shared/removal';
import { getDatabase } from '../../../db';
import { AiError } from '../../ai-error';
import { getTenantCurrency } from '../../refund';
import type { ConfirmedOperation } from '../tools/types';
import { orderRow } from './operations';

type Args = Record<string, any>;
type Prepared = Extract<AiConfirmationPreview, { kind: 'action.prepared' }>;

/** The permission the normal screen needs for each action; the person needs it to see the card. */
export function preparedPermissions(action: unknown): readonly PermissionId[] {
  switch (action as AiPreparedAction) {
    case 'refund':
      return ['refunds.initiate'];
    case 'cancel_order':
      return ['orders.status.update'];
    case 'cancel_item':
      return ['orders.item.cancel'];
    case 'void_item':
      return ['orders.item.void'];
    case 'discount':
      return ['orders.discount.apply'];
    case 'price_change':
      return ['catalog.manage'];
    case 'delete_product':
      return REMOVAL_PERMISSIONS.product;
    case 'delete_category':
      return REMOVAL_PERMISSIONS.category;
    case 'delete_customer':
      return REMOVAL_PERMISSIONS.customer;
    default:
      throw new AiError(400, 'Unknown action');
  }
}

function idArg(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new AiError(400, `${field} is required`);
  return value.trim();
}

function positiveValue(value: unknown): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) throw new AiError(400, 'value must be above zero');
  return n;
}

const CLOSED = ['completed', 'cancelled'];

/**
 * Builds the card for a financial or destructive action from live records. Nothing is written
 * and no approval PIN is ever requested: the card only opens the normal screen.
 */
export const preparedAction: ConfirmedOperation<Args> = {
  extraPermissions: (args) => preparedPermissions(args.action),
  prepare(args) {
    const db = getDatabase();
    const action = args.action as AiPreparedAction;
    const reason =
      typeof args.reason === 'string' && args.reason.trim() ? args.reason.trim() : null;
    const card = (extra: Pick<Prepared, 'subject' | 'screen' | 'search'> & Partial<Prepared>) =>
      ({
        kind: 'action.prepared',
        action,
        item: null,
        amount: null,
        requested: null,
        requestedUnit: null,
        currency: getTenantCurrency(),
        reason: reason ? reason.slice(0, 200) : null,
        ...extra,
      }) as Prepared;

    switch (action) {
      case 'refund':
      case 'cancel_order':
      case 'discount': {
        const order = orderRow(args.order_id);
        if (action !== 'refund' && CLOSED.includes(order.status)) {
          throw new AiError(409, `Order ${order.order_number} is already ${order.status}`);
        }
        return {
          customerId: order.customer_id,
          preview: card({
            subject: order.order_number,
            screen: 'orders',
            search: order.order_number,
            amount: Number(order.total ?? 0),
            ...(action === 'discount'
              ? {
                  requested: positiveValue(args.value),
                  requestedUnit: args.discount_type === 'amount' ? 'amount' : 'percent',
                }
              : {}),
          }),
        };
      }
      case 'cancel_item':
      case 'void_item': {
        const order = orderRow(args.order_id);
        const item = db
          .prepare('SELECT product_name, total FROM order_items WHERE id = ? AND order_id = ?')
          .get(Number(args.item_id), order.id) as
          | { product_name: string; total: number }
          | undefined;
        if (!item) throw new AiError(404, 'That item is not on this order');
        return {
          customerId: order.customer_id,
          preview: card({
            subject: order.order_number,
            screen: 'orders',
            search: order.order_number,
            item: item.product_name,
            amount: Number(item.total ?? 0),
          }),
        };
      }
      case 'price_change': {
        const product = db
          .prepare('SELECT name, price FROM products WHERE id = ? AND deleted_at IS NULL')
          .get(idArg(args.product_id, 'product_id')) as { name: string; price: string } | undefined;
        if (!product) throw new AiError(404, 'Product not found');
        return {
          preview: card({
            subject: product.name,
            screen: 'products',
            search: product.name,
            amount: Number(product.price),
            requested: positiveValue(args.value),
            requestedUnit: 'amount',
          }),
        };
      }
      case 'delete_product': {
        const product = db
          .prepare('SELECT name FROM products WHERE id = ? AND deleted_at IS NULL')
          .get(idArg(args.product_id, 'product_id')) as { name: string } | undefined;
        if (!product) throw new AiError(404, 'Product not found');
        return {
          preview: card({ subject: product.name, screen: 'products', search: product.name }),
        };
      }
      case 'delete_category': {
        const category = db
          .prepare('SELECT name FROM categories WHERE id = ? AND deleted_at IS NULL')
          .get(idArg(args.category_id, 'category_id')) as { name: string } | undefined;
        if (!category) throw new AiError(404, 'Category not found');
        return {
          preview: card({ subject: category.name, screen: 'categories', search: category.name }),
        };
      }
      case 'delete_customer': {
        const id = idArg(args.customer_id, 'customer_id');
        const customer = db
          .prepare('SELECT name FROM customers WHERE id = ? AND anonymized_at IS NULL')
          .get(id) as { name: string } | undefined;
        if (!customer) throw new AiError(404, 'Customer not found');
        return {
          customerId: id,
          preview: card({ subject: customer.name, screen: 'customers', search: customer.name }),
        };
      }
      default:
        throw new AiError(400, 'Unknown action');
    }
  },
  async execute() {
    // A prepared card has no execute step; the confirm path refuses it before this is reached.
    throw new AiError(403, 'The assistant can only prepare this; finish it on the screen');
  },
};
