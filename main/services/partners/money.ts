import type { getDatabase } from '../../db';
import { getCurrencyMinorUnitFactor } from '../../countries';
import { getTenantCurrency } from '../refund';
import { PartnerError } from './credentials';

type Db = ReturnType<typeof getDatabase>;

export interface PartnerOrderMoney {
  commission_minor: number;
  delivery_cost_minor: number;
  rider_cash_returned_minor: number;
  payout_expected_minor: number | null;
  source: 'owner' | 'partner';
}

export interface ChannelMoneyRow {
  channel: string;
  provider: string | null;
  orders: number;
  sales_minor: number;
  commission_minor: number;
  delivery_cost_minor: number;
  rider_cash_returned_minor: number;
  net_minor: number;
  payout_expected_minor: number;
}

const FIELDS = [
  'commission_minor',
  'delivery_cost_minor',
  'rider_cash_returned_minor',
  'payout_expected_minor',
] as const;

function partnerChannelOrderId(db: Db, orderId: number): string {
  const row = db
    .prepare(`SELECT id FROM channel_orders WHERE order_id = ? AND source LIKE 'partner:%' LIMIT 1`)
    .get(orderId) as { id: string } | undefined;
  if (!row) throw new PartnerError(404, 'Not a partner order', 'not_partner_order');
  return row.id;
}

export function partnerOrderMoneyFor(db: Db, orderId: number): PartnerOrderMoney | null {
  const row = db
    .prepare(
      `SELECT m.commission_minor, m.delivery_cost_minor, m.rider_cash_returned_minor,
              m.payout_expected_minor, m.source
       FROM partner_order_money m JOIN channel_orders c ON c.id = m.channel_order_id
       WHERE c.order_id = ?`,
    )
    .get(orderId) as PartnerOrderMoney | undefined;
  return row ?? null;
}

/** Saves the fees a partner reports or the owner enters; omitted fields keep their stored value. */
export function setPartnerOrderMoney(
  db: Db,
  orderId: number,
  input: Partial<Record<(typeof FIELDS)[number], unknown>>,
  source: 'owner' | 'partner' = 'owner',
): PartnerOrderMoney {
  const channelOrderId = partnerChannelOrderId(db, orderId);
  const next: Record<string, number | null> = {};
  for (const field of FIELDS) {
    const value = input[field];
    if (value === undefined) continue;
    const nullable = field === 'payout_expected_minor' && value === null;
    if (!nullable && (!Number.isSafeInteger(value) || (value as number) < 0)) {
      throw new PartnerError(400, `${field} must be a non-negative integer`, 'invalid_input');
    }
    next[field] = value as number | null;
  }
  const current = partnerOrderMoneyFor(db, orderId);
  const merged: Partial<PartnerOrderMoney> = { ...current, ...next };
  db.prepare(
    `INSERT INTO partner_order_money
       (channel_order_id, commission_minor, delivery_cost_minor, rider_cash_returned_minor,
        payout_expected_minor, source, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(channel_order_id) DO UPDATE SET
       commission_minor = excluded.commission_minor,
       delivery_cost_minor = excluded.delivery_cost_minor,
       rider_cash_returned_minor = excluded.rider_cash_returned_minor,
       payout_expected_minor = excluded.payout_expected_minor,
       source = excluded.source, updated_at = excluded.updated_at`,
  ).run(
    channelOrderId,
    merged.commission_minor ?? 0,
    merged.delivery_cost_minor ?? 0,
    merged.rider_cash_returned_minor ?? 0,
    merged.payout_expected_minor ?? null,
    source,
    new Date().toISOString(),
  );
  return partnerOrderMoneyFor(db, orderId) as PartnerOrderMoney;
}

/**
 * Sales, commission, delivery cost and net per channel for orders whose id is selected by
 * `orderIdsSql` (bound to `params`). Cancelled orders are excluded. Net is sales minus
 * commission minus delivery cost; an unset expected payout falls back to net.
 */
export function channelMoneyBreakdown(
  db: Db,
  orderIdsSql: string,
  params: unknown[],
  partnersOnly = false,
): ChannelMoneyRow[] {
  const factor = getCurrencyMinorUnitFactor(getTenantCurrency(db));
  const rows = db
    .prepare(
      `SELECT c.source AS source, o.total AS total, m.commission_minor AS commission,
              m.delivery_cost_minor AS delivery, m.rider_cash_returned_minor AS rider,
              m.payout_expected_minor AS payout
       FROM orders o
       JOIN channel_orders c ON c.order_id = o.id
       LEFT JOIN partner_order_money m ON m.channel_order_id = c.id
       WHERE o.id IN (${orderIdsSql}) AND o.status != 'cancelled'
         ${partnersOnly ? "AND c.source LIKE 'partner:%'" : ''}`,
    )
    .all(...params) as {
    source: string;
    total: number;
    commission: number | null;
    delivery: number | null;
    rider: number | null;
    payout: number | null;
  }[];
  const byChannel = new Map<string, ChannelMoneyRow>();
  for (const row of rows) {
    let entry = byChannel.get(row.source);
    if (!entry) {
      entry = {
        channel: row.source,
        provider: row.source.startsWith('partner:') ? row.source.slice('partner:'.length) : null,
        orders: 0,
        sales_minor: 0,
        commission_minor: 0,
        delivery_cost_minor: 0,
        rider_cash_returned_minor: 0,
        net_minor: 0,
        payout_expected_minor: 0,
      };
      byChannel.set(row.source, entry);
    }
    const sales = Math.round(Number(row.total || 0) * factor);
    const commission = row.commission ?? 0;
    const delivery = row.delivery ?? 0;
    const net = sales - commission - delivery;
    entry.orders += 1;
    entry.sales_minor += sales;
    entry.commission_minor += commission;
    entry.delivery_cost_minor += delivery;
    entry.rider_cash_returned_minor += row.rider ?? 0;
    entry.net_minor += net;
    entry.payout_expected_minor += row.payout ?? net;
  }
  return [...byChannel.values()].sort(
    (a, b) => b.sales_minor - a.sales_minor || a.channel.localeCompare(b.channel),
  );
}
