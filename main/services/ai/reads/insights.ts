import { getDatabase, now } from '../../../db';
import { businessDateForInstant } from '../../../../shared/business-date';
import { computeSessionAggregates, sessionExpectedCash } from '../../../routes/cash-closures';
import { AiError } from '../../ai-error';
import {
  currencyMeta,
  hasToolPermission,
  resolveBoundedDateRange,
  roundMoney,
} from '../../ai-tools-shared';
import { driveThroughStats } from '../../drive-through';
import { channelMoneyBreakdown } from '../../partners/money';
import { safeText } from './privacy';
import type { ToolArgs } from './common';
import type { ToolContext } from '../tools/types';

/** Open shifts with the expected-cash breakdown, from the same functions the X report uses. */
export function cashStatus(ctx: ToolContext) {
  const db = getDatabase();
  const { currency, minorFactor, fractionDigits } = currencyMeta(db);
  const major = (cents: number) => roundMoney(Number(cents || 0) / minorFactor, fractionDigits);
  const caller = db.prepare('SELECT role FROM users WHERE id = ?').get(ctx.userId) as
    | { role?: string }
    | undefined;
  const sees = caller?.role === 'owner' || caller?.role === 'manager';
  const sessions = db
    .prepare(
      `SELECT id, opened_at, opening_float_cents FROM cash_sessions
       WHERE status = 'open'${sees ? '' : ' AND opened_by = ?'} ORDER BY opened_at DESC, id DESC LIMIT 10`,
    )
    .all(...(sees ? [] : [ctx.userId])) as {
    id: number;
    opened_at: string;
    opening_float_cents: number;
  }[];
  const end = now();
  const shifts = sessions.map((session) => {
    const totals = computeSessionAggregates(db, session, end);
    const expected = sessionExpectedCash(db, session, end, totals.cashMovements);
    const parts = {
      openingFloat: totals.openingFloatCents,
      cashSales: totals.cashSalesCents,
      payIn: totals.payInCents,
      payOut: -totals.payOutCents,
      safeDrop: -totals.safeDropCents,
      cashRefunds: -totals.cashRefundsByCreatedAtCents,
    };
    const listed = Object.values(parts).reduce((sum, cents) => sum + cents, 0);
    return {
      openedAt: session.opened_at,
      expectedCash: major(expected),
      breakdown: {
        ...Object.fromEntries(Object.entries(parts).map(([key, cents]) => [key, major(cents)])),
        otherAdjustments: major(expected - listed),
      },
      grossCollected: major(totals.grossCollectedCents),
      refunded: major(totals.refundedCents),
      netCollected: major(totals.netCollectedCents),
      billCount: totals.billCount,
    };
  });
  return {
    data: {
      currency,
      openShiftCount: shifts.length,
      shifts,
      howToRead:
        'expectedCash is the drawer total the X report shows for the shift (opening float plus cash sales and pay-ins, minus pay-outs, safe drops and cash refunds). payOut, safeDrop and cashRefunds are negative in the breakdown.',
    },
  };
}

const CATEGORY_ACTIONS: Record<string, readonly string[]> = {
  voidedItems: ['item_voided'],
  cancellations: ['item_cancelled', 'order_cancelled'],
  discounts: ['order_discount_applied', 'item_discount_applied'],
  priceOverrides: ['item_price_overridden'],
};
const MIN_COUNT = 3;
const RATIO = 2;

const toInstant = (stamp: string) =>
  new Date(stamp.includes('T') ? stamp : `${stamp.replace(' ', 'T')}Z`);

/** Counts voids, cancellations, discounts, price overrides and refunds per person and day, and flags outliers by a fixed rule. */
export function reportAnomalies(_ctx: unknown, args: ToolArgs) {
  const db = getDatabase();
  const range = resolveBoundedDateRange(db, args, { defaultLookbackDays: 6 });
  const { currency, minorFactor, fractionDigits } = currencyMeta(db);
  const days =
    Math.round(
      (Date.parse(`${range.endDate}T00:00:00Z`) - Date.parse(`${range.startDate}T00:00:00Z`)) /
        86_400_000,
    ) + 1;
  type Event = { category: string; actor: string; date: string; cents: number };
  const events: Event[] = [];
  const dateOf = (stamp: string) =>
    businessDateForInstant({
      instant: toInstant(stamp),
      timezone: range.timezone,
      startTime: range.startTime,
    });
  const actionToCategory = new Map(
    Object.entries(CATEGORY_ACTIONS).flatMap(([cat, actions]) => actions.map((a) => [a, cat])),
  );
  const marks = [...actionToCategory.keys()];
  const auditRows = db
    .prepare(
      `SELECT actor_user_id, action, created_at FROM order_audit_log
       WHERE created_at >= ? AND created_at < ? AND action IN (${marks.map(() => '?').join(',')})`,
    )
    .all(range.windowStart, range.windowEnd, ...marks) as {
    actor_user_id: string;
    action: string;
    created_at: string;
  }[];
  for (const row of auditRows) {
    events.push({
      category: actionToCategory.get(row.action)!,
      actor: row.actor_user_id,
      date: dateOf(row.created_at),
      cents: 0,
    });
  }
  const refundRows = db
    .prepare(
      'SELECT created_by, amount_cents, created_at FROM refunds WHERE created_at >= ? AND created_at < ?',
    )
    .all(range.windowStart, range.windowEnd) as {
    created_by: string;
    amount_cents: number;
    created_at: string;
  }[];
  for (const row of refundRows) {
    events.push({
      category: 'refunds',
      actor: row.created_by,
      date: dateOf(row.created_at),
      cents: Number(row.amount_cents || 0),
    });
  }
  const users = new Map(
    (
      db.prepare('SELECT id, name, role FROM users').all() as {
        id: string;
        name: string;
        role: string;
      }[]
    ).map((u) => [u.id, u]),
  );
  const categories = [...Object.keys(CATEGORY_ACTIONS), 'refunds'];
  const flags: Record<string, unknown>[] = [];
  const summary = categories.map((category) => {
    const rows = events.filter((e) => e.category === category);
    const byActor = new Map<string, { count: number; cents: number }>();
    const byDay = new Map<string, number>();
    for (const e of rows) {
      const a = byActor.get(e.actor) ?? { count: 0, cents: 0 };
      a.count += 1;
      a.cents += e.cents;
      byActor.set(e.actor, a);
      byDay.set(e.date, (byDay.get(e.date) ?? 0) + 1);
    }
    const total = rows.length;
    const outlier = (count: number, slots: number) => {
      if (slots < 2 || count < MIN_COUNT) return null;
      const othersAverage = (total - count) / (slots - 1);
      return count >= RATIO * othersAverage ? Math.round(othersAverage * 100) / 100 : null;
    };
    const people = [...byActor.entries()]
      .sort((a, b) => b[1].count - a[1].count)
      .slice(0, 10)
      .map(([id, v]) => {
        const user = users.get(id);
        const othersAverage = outlier(v.count, byActor.size);
        const entry = {
          staffName: safeText(user?.name ?? 'Unknown', 60),
          role: user?.role ?? 'unknown',
          count: v.count,
          ...(category === 'refunds'
            ? { amount: roundMoney(v.cents / minorFactor, fractionDigits) }
            : {}),
        };
        if (othersAverage !== null) {
          flags.push({ category, kind: 'staff', ...entry, othersAverage });
        }
        return entry;
      });
    const perDay = [...byDay.entries()]
      .sort((a, b) => (a[0] < b[0] ? -1 : 1))
      .map(([date, count]) => {
        const othersAverage = outlier(count, days);
        if (othersAverage !== null)
          flags.push({ category, kind: 'day', date, count, othersAverage });
        return { date, count };
      });
    return {
      category,
      total,
      ...(category === 'refunds'
        ? {
            amount: roundMoney(rows.reduce((s, e) => s + e.cents, 0) / minorFactor, fractionDigits),
          }
        : {}),
      people,
      perDay,
    };
  });
  return {
    data: {
      currency,
      timezone: range.timezone,
      startDate: range.startDate,
      endDate: range.endDate,
      dayCount: days,
      categories: summary,
      flags,
      rule: `A person or day is flagged when it has at least ${MIN_COUNT} cases and at least ${RATIO} times the average of the others. A flag is a prompt to look, not a finding of wrongdoing.`,
    },
  };
}

/** Drive-through speed of service by lane for orders created in the range. */
export function speedOfService(ctx: ToolContext, args: ToolArgs) {
  if (!hasToolPermission(ctx, 'orders.create') && !hasToolPermission(ctx, 'orders.status.update')) {
    throw new AiError(403, 'You do not have permission for drive-through figures');
  }
  const db = getDatabase();
  const range = resolveBoundedDateRange(db, args, { defaultLookbackDays: 6 });
  const stats = driveThroughStats(db, range.windowStart, range.windowEnd);
  return {
    data: {
      timezone: range.timezone,
      startDate: range.startDate,
      endDate: range.endDate,
      lanes: stats.lanes.map((lane) => ({
        lane: safeText(lane.lane || 'default', 40),
        orders: Number(lane.orders),
        handedOff: Number(lane.handed_off),
        averageSecondsToHandoff:
          lane.avg_seconds_to_handoff === null ? null : Math.round(lane.avg_seconds_to_handoff),
      })),
      carsWaitingNow: stats.waiting.length,
      howToRead:
        'Average seconds run from order creation to hand-off, over handed-off orders only. Null means no order was handed off.',
    },
  };
}

/** Sales, commission, delivery cost and net by order channel, from the partner money records. */
export function partnerCosts(_ctx: unknown, args: ToolArgs) {
  const db = getDatabase();
  const range = resolveBoundedDateRange(db, args, { defaultLookbackDays: 6 });
  const { currency, minorFactor, fractionDigits } = currencyMeta(db);
  const major = (minor: number) => roundMoney(Number(minor || 0) / minorFactor, fractionDigits);
  const channels = channelMoneyBreakdown(
    db,
    'SELECT id FROM orders WHERE created_at >= ? AND created_at < ?',
    [range.windowStart, range.windowEnd],
  );
  return {
    data: {
      currency,
      timezone: range.timezone,
      startDate: range.startDate,
      endDate: range.endDate,
      channels: channels.map((row) => ({
        channel: safeText(row.channel, 60),
        orders: row.orders,
        sales: major(row.sales_minor),
        commission: major(row.commission_minor),
        deliveryCost: major(row.delivery_cost_minor),
        riderCashReturned: major(row.rider_cash_returned_minor),
        net: major(row.net_minor),
        expectedPayout: major(row.payout_expected_minor),
      })),
      howToRead:
        'Commission and delivery cost are the amounts recorded on each partner order. Orders without recorded fees count as zero, so a channel with no fees recorded understates its cost.',
    },
  };
}
