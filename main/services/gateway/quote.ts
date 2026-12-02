/**
 * Prices a basket the way the POS will price the order, so a customer sees the
 * real total before sending it. The tax and charge rules are the ones the till
 * uses; the prices come from the catalog, never from the request.
 */
import type { Response } from 'express';
import { getCurrencyFractionDigits } from '../../countries';
import { getDatabase } from '../../db';
import { CHANNEL_LIMITS, type ChannelOrderItem } from '../../../shared/channel-orders';
import type { QuoteReply, QuoteRequest } from '../../../shared/gateway-protocol';
import { ChannelOrderError, parseOrderItems } from '../channel-orders';
import { getTenantCurrency } from '../refund';
import { calculateTaxPreview } from '../tax';

type Preview = {
  items: { unit_price: number; subtotal: number }[];
  summary: { subtotal: number; tax_amount: number; total: number };
};

function previewBody(items: ChannelOrderItem[]) {
  const addon = getDatabase().prepare('SELECT price FROM addons WHERE id = ? AND is_active = 1');
  return items.map((item) => ({
    product_id: item.product_id,
    variant_id: item.variant_id ?? undefined,
    quantity: item.quantity,
    addons: (item.addons ?? []).map((entry) => {
      const row = addon.get(entry.id) as { price: number } | undefined;
      if (!row)
        throw new ChannelOrderError(409, 'product_unavailable', 'An add-on is not available');
      return { price: Number(row.price), quantity: entry.quantity ?? 1 };
    }),
  }));
}

function runPreview(body: Record<string, unknown>): Promise<Preview> {
  return new Promise((resolve, reject) => {
    let status = 200;
    const response = {
      status(code: number) {
        status = code;
        return response;
      },
      json(value: Preview & { error?: string }) {
        if (status >= 400) {
          reject(
            new ChannelOrderError(status, 'quote_failed', String(value?.error ?? 'Quote failed')),
          );
        } else {
          resolve(value);
        }
        return response;
      },
    } as unknown as Response;
    calculateTaxPreview({ body }, response).catch(reject);
  });
}

export async function quoteChannelOrder(input: QuoteRequest): Promise<QuoteReply> {
  if (!(['dine_in', 'takeaway', 'delivery'] as const).includes(input?.order_type)) {
    throw new ChannelOrderError(400, 'invalid_order_type', 'order_type is not valid');
  }
  const items = parseOrderItems(input.items);
  if (items.length > CHANNEL_LIMITS.items) {
    throw new ChannelOrderError(400, 'invalid_items', 'There are too many lines');
  }
  const result = await runPreview({ items: previewBody(items), order_type: input.order_type });
  const currency = getTenantCurrency();
  const lines = result.items;
  if (lines.length !== items.length) {
    throw new ChannelOrderError(409, 'product_unavailable', 'A product is not available');
  }
  return {
    currency,
    fraction_digits: getCurrencyFractionDigits(currency),
    subtotal: Number(result.summary.subtotal),
    tax: Number(result.summary.tax_amount),
    total: Number(result.summary.total),
    lines: lines.map((line) => ({
      unit_price: Number(line.unit_price),
      line_total: Number(line.subtotal),
    })),
  };
}
