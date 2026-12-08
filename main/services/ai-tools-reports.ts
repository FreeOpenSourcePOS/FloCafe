import { AI_TOOL_MAX_ROWS } from '../../shared/ai';
import { businessDateForInstant } from '../../shared/business-date';
import { getDatabase, now, parseDbTimestamp } from '../db';
import { sessionExpectedCash } from '../routes/cash-closures';
import { AiError } from './ai-error';
import { hasPermission } from './authorization';
import { paymentMethodBreakdown } from './payment-method-breakdown';
import {
  currencyMeta,
  parseBoundedLimit,
  parseOptionalBoolean,
  parseOptionalString,
  queryVoidedItemSummary,
  resolveBoundedDateRange,
  roundMoney,
  type AiToolExecutionContext,
} from './ai-tools-shared';

export function executeSalesSummary(_ctx: AiToolExecutionContext, args: Record<string, unknown>) {
  const db = getDatabase();
  const { timezone, startTime, startDate, endDate, windowStart, windowEnd } =
    resolveBoundedDateRange(db, args);
  const { currency, minorFactor, fractionDigits } = currencyMeta(db);

  const rawGroupBy = args.group_by === undefined ? 'day' : args.group_by;
  if (rawGroupBy !== 'none' && rawGroupBy !== 'day' && rawGroupBy !== 'hour') {
    throw new AiError(400, 'group_by must be one of: none, day, hour');
  }

  const orderTotals = db
    .prepare(
      `
      SELECT
        COUNT(*) AS order_count,
        COALESCE(SUM(subtotal), 0) AS subtotal,
        COALESCE(SUM(discount_amount), 0) AS discounts,
        COALESCE(SUM(tax_amount), 0) AS tax_amount,
        COALESCE(SUM(total), 0) AS gross_order_total
      FROM orders
      WHERE created_at >= ? AND created_at < ? AND status != 'cancelled'
      `,
    )
    .get(windowStart, windowEnd) as {
    order_count: number;
    subtotal: number;
    discounts: number;
    tax_amount: number;
    gross_order_total: number;
  };

  const cancelledOrders = db
    .prepare(
      `
      SELECT
        COUNT(*) AS cancelled_order_count,
        COALESCE(SUM(total), 0) AS cancelled_order_total
      FROM orders
      WHERE created_at >= ? AND created_at < ? AND status = 'cancelled'
      `,
    )
    .get(windowStart, windowEnd) as {
    cancelled_order_count: number;
    cancelled_order_total: number;
  };

  const voidedItems = queryVoidedItemSummary(db, windowStart, windowEnd);

  // Match financial-summary and day-close display totals: settled payments and refunds remain
  // counted even if the parent order was later cancelled with approval.
  const paidBills = db
    .prepare(
      `
      SELECT
        COUNT(*) AS paid_bill_count,
        COALESCE(SUM(paid_amount), 0) AS gross_collected
      FROM bills
      WHERE paid_at >= ? AND paid_at < ?
      `,
    )
    .get(windowStart, windowEnd) as {
    paid_bill_count: number;
    gross_collected: number;
  };

  const refunds = db
    .prepare(
      `
      SELECT
        COUNT(*) AS refund_count,
        COALESCE(SUM(CAST(amount_cents AS REAL)) / ?, 0) AS refunded_total
      FROM refunds
      WHERE created_at >= ? AND created_at < ?
      `,
    )
    .get(minorFactor, windowStart, windowEnd) as {
    refund_count: number;
    refunded_total: number;
  };

  // Key payment lines by bills.paid_at and refunds by refunds.created_at (matching
  // daily-sales-export.ts) so sum(byPaymentMethod) reconciles with grossCollected - refunded.
  const byPaymentMethod = paymentMethodBreakdown(db, {
    explicitWindow: [windowStart, windowEnd],
    paidOnly: true,
    excludeCancelledOrders: false,
    attributeRefundsToBillDate: false,
    keyByPaidAt: true,
  })
    .slice(0, AI_TOOL_MAX_ROWS)
    .map((entry) => ({
      method: entry.method,
      count: Number(entry.count || 0),
      total: roundMoney(Number(entry.total || 0), fractionDigits),
    }));

  const byChannel = (
    db
      .prepare(
        `
        SELECT
          COALESCE(NULLIF(trim(online_platform), ''), COALESCE(NULLIF(trim(type), ''), 'unknown')) AS channel,
          COALESCE(NULLIF(trim(type), ''), 'unknown') AS order_type,
          COUNT(*) AS order_count,
          COALESCE(SUM(total), 0) AS revenue
        FROM orders
        WHERE created_at >= ? AND created_at < ? AND status != 'cancelled'
        GROUP BY channel, order_type
        ORDER BY revenue DESC
        LIMIT ?
        `,
      )
      .all(windowStart, windowEnd, AI_TOOL_MAX_ROWS) as {
      channel: string;
      order_type: string;
      order_count: number;
      revenue: number;
    }[]
  ).map((row) => ({
    channel: row.channel,
    orderType: row.order_type,
    orderCount: Number(row.order_count || 0),
    revenue: roundMoney(Number(row.revenue || 0), fractionDigits),
  }));

  let byPeriod: Record<string, unknown>[] = [];
  let periodTruncated = false;

  if (rawGroupBy !== 'none') {
    const orderRows = db
      .prepare(
        `
        SELECT created_at, total
        FROM orders
        WHERE created_at >= ? AND created_at < ? AND status != 'cancelled'
        `,
      )
      .all(windowStart, windowEnd) as { created_at: string; total: number }[];

    if (rawGroupBy === 'day') {
      const buckets = new Map<string, { orderCount: number; revenue: number }>();
      for (const row of orderRows) {
        const instant = parseDbTimestamp(row.created_at);
        if (Number.isNaN(instant.getTime())) continue;
        const date = businessDateForInstant({ instant, timezone, startTime });
        const bucket = buckets.get(date) ?? { orderCount: 0, revenue: 0 };
        bucket.orderCount += 1;
        bucket.revenue += Number(row.total || 0);
        buckets.set(date, bucket);
      }
      const sorted = [...buckets.entries()].sort(([a], [b]) => a.localeCompare(b));
      periodTruncated = sorted.length > AI_TOOL_MAX_ROWS;
      byPeriod = sorted.slice(-AI_TOOL_MAX_ROWS).map(([date, bucket]) => ({
        date,
        orderCount: bucket.orderCount,
        revenue: roundMoney(bucket.revenue, fractionDigits),
      }));
    } else {
      const hourFmt = new Intl.DateTimeFormat('en-US', {
        timeZone: timezone,
        hour: 'numeric',
        hourCycle: 'h23',
      });
      const hours = Array.from({ length: 24 }, (_, hour) => ({ hour, orderCount: 0, revenue: 0 }));
      for (const row of orderRows) {
        const instant = parseDbTimestamp(row.created_at);
        if (Number.isNaN(instant.getTime())) continue;
        const hour = Number.parseInt(hourFmt.format(instant), 10);
        if (hour >= 0 && hour <= 23) {
          hours[hour].orderCount += 1;
          hours[hour].revenue += Number(row.total || 0);
        }
      }
      byPeriod = hours
        .filter((bucket) => bucket.orderCount > 0)
        .map((bucket) => ({
          hour: bucket.hour,
          orderCount: bucket.orderCount,
          revenue: roundMoney(bucket.revenue, fractionDigits),
        }));
    }
  }

  const orderCount = Number(orderTotals.order_count || 0);
  const grossOrderTotal = roundMoney(Number(orderTotals.gross_order_total || 0), fractionDigits);
  const grossCollected = roundMoney(Number(paidBills.gross_collected || 0), fractionDigits);
  const refundedTotal = roundMoney(Number(refunds.refunded_total || 0), fractionDigits);
  const netCollected = roundMoney(grossCollected - refundedTotal, fractionDigits);
  const paidBillCount = Number(paidBills.paid_bill_count || 0);

  return {
    data: {
      startDate,
      endDate,
      timezone,
      currency,
      totals: {
        orderCount,
        paidBillCount,
        grossOrderRevenue: grossOrderTotal,
        grossCollected,
        refunded: refundedTotal,
        refundCount: Number(refunds.refund_count || 0),
        netCollected,
        averageTicket:
          orderCount > 0 ? roundMoney(grossOrderTotal / orderCount, fractionDigits) : 0,
        averagePaidTicket:
          paidBillCount > 0 ? roundMoney(netCollected / paidBillCount, fractionDigits) : 0,
        subtotal: roundMoney(Number(orderTotals.subtotal || 0), fractionDigits),
        discounts: roundMoney(Number(orderTotals.discounts || 0), fractionDigits),
        taxes: roundMoney(Number(orderTotals.tax_amount || 0), fractionDigits),
        cancelledOrderCount: Number(cancelledOrders.cancelled_order_count || 0),
        cancelledOrderTotal: roundMoney(
          Number(cancelledOrders.cancelled_order_total || 0),
          fractionDigits,
        ),
        voidedItemCount: Number(voidedItems.voided_item_count || 0),
        voidedItemSubtotal: roundMoney(
          Number(voidedItems.voided_item_subtotal || 0),
          fractionDigits,
        ),
      },
      byPaymentMethod,
      byChannel,
      ...(rawGroupBy !== 'none'
        ? {
            groupBy: rawGroupBy,
            breakdown: byPeriod,
            ...(periodTruncated ? { breakdownTruncated: true } : {}),
          }
        : {}),
    },
  };
}

export function executeMenuPerformance(
  _ctx: AiToolExecutionContext,
  args: Record<string, unknown>,
) {
  const db = getDatabase();
  const { timezone, startDate, endDate, windowStart, windowEnd } = resolveBoundedDateRange(
    db,
    args,
  );
  const { currency, fractionDigits } = currencyMeta(db);
  const limit = parseBoundedLimit(args.limit, 10);
  const categoryId = parseOptionalString(args.category_id, 'category_id', 128);
  const includeZeroSales = parseOptionalBoolean(
    args.include_zero_sales,
    'include_zero_sales',
    true,
  );

  const baseSelect = `
    SELECT
      oi.product_id AS product_id,
      COALESCE(p.name, oi.product_name) AS product_name,
      p.category_id AS category_id,
      COALESCE(c.name, 'Uncategorized') AS category_name,
      COALESCE(SUM(oi.quantity), 0) AS quantity_sold,
      COALESCE(SUM(oi.subtotal), 0) AS revenue,
      COUNT(DISTINCT oi.order_id) AS order_count
    FROM order_items oi
    JOIN orders o ON o.id = oi.order_id
    LEFT JOIN products p ON p.id = oi.product_id
    LEFT JOIN categories c ON c.id = p.category_id
    WHERE o.created_at >= ? AND o.created_at < ?
      AND o.status != 'cancelled'
      AND COALESCE(oi.status, 'active') NOT IN ('cancelled', 'voided', 'void_adjustment', 'refunded')
      AND (? IS NULL OR p.category_id = ?)
    GROUP BY oi.product_id
  `;

  type ItemPerfRow = {
    product_id: string;
    product_name: string;
    category_id: string | null;
    category_name: string;
    quantity_sold: number;
    revenue: number;
    order_count: number;
  };

  const mapItem = (row: ItemPerfRow) => ({
    productId: row.product_id,
    productName: row.product_name,
    categoryId: row.category_id,
    categoryName: row.category_name,
    quantitySold: Number(row.quantity_sold || 0),
    revenue: roundMoney(Number(row.revenue || 0), fractionDigits),
    orderCount: Number(row.order_count || 0),
  });

  const topSellers = (
    db
      .prepare(`${baseSelect} ORDER BY quantity_sold DESC, revenue DESC LIMIT ?`)
      .all(windowStart, windowEnd, categoryId ?? null, categoryId ?? null, limit) as ItemPerfRow[]
  ).map(mapItem);

  const slowMovers = (
    db
      .prepare(
        `${baseSelect} HAVING quantity_sold > 0 ORDER BY quantity_sold ASC, revenue ASC LIMIT ?`,
      )
      .all(windowStart, windowEnd, categoryId ?? null, categoryId ?? null, limit) as ItemPerfRow[]
  ).map(mapItem);

  const categoryTotals = (
    db
      .prepare(
        `
        SELECT
          p.category_id AS category_id,
          COALESCE(c.name, 'Uncategorized') AS category_name,
          COUNT(DISTINCT oi.product_id) AS sold_product_count,
          COALESCE(SUM(oi.quantity), 0) AS quantity_sold,
          COALESCE(SUM(oi.subtotal), 0) AS revenue
        FROM order_items oi
        JOIN orders o ON o.id = oi.order_id
        LEFT JOIN products p ON p.id = oi.product_id
        LEFT JOIN categories c ON c.id = p.category_id
        WHERE o.created_at >= ? AND o.created_at < ?
          AND o.status != 'cancelled'
          AND COALESCE(oi.status, 'active') NOT IN ('cancelled', 'voided', 'void_adjustment', 'refunded')
          AND (? IS NULL OR p.category_id = ?)
        GROUP BY p.category_id, c.name
        ORDER BY revenue DESC
        LIMIT ?
        `,
      )
      .all(windowStart, windowEnd, categoryId ?? null, categoryId ?? null, AI_TOOL_MAX_ROWS) as {
      category_id: string | null;
      category_name: string;
      sold_product_count: number;
      quantity_sold: number;
      revenue: number;
    }[]
  ).map((row) => ({
    categoryId: row.category_id,
    categoryName: row.category_name,
    soldProductCount: Number(row.sold_product_count || 0),
    quantitySold: Number(row.quantity_sold || 0),
    revenue: roundMoney(Number(row.revenue || 0), fractionDigits),
  }));

  let zeroSaleItems: {
    productId: string;
    productName: string;
    categoryId: string | null;
    categoryName: string;
    price: number;
  }[] = [];

  if (includeZeroSales) {
    zeroSaleItems = (
      db
        .prepare(
          `
          SELECT
            p.id AS product_id,
            p.name AS product_name,
            p.category_id AS category_id,
            COALESCE(c.name, 'Uncategorized') AS category_name,
            p.price AS price
          FROM products p
          LEFT JOIN categories c ON c.id = p.category_id
          WHERE p.deleted_at IS NULL
            AND p.is_active = 1
            AND (? IS NULL OR p.category_id = ?)
            AND NOT EXISTS (
              SELECT 1
              FROM order_items oi
              JOIN orders o ON o.id = oi.order_id
              WHERE oi.product_id = p.id
                AND o.created_at >= ? AND o.created_at < ?
                AND o.status != 'cancelled'
                AND COALESCE(oi.status, 'active') NOT IN ('cancelled', 'voided', 'void_adjustment', 'refunded')
            )
          ORDER BY p.name ASC
          LIMIT ?
          `,
        )
        .all(categoryId ?? null, categoryId ?? null, windowStart, windowEnd, limit) as {
        product_id: string;
        product_name: string;
        category_id: string | null;
        category_name: string;
        price: number;
      }[]
    ).map((row) => ({
      productId: row.product_id,
      productName: row.product_name,
      categoryId: row.category_id,
      categoryName: row.category_name,
      price: roundMoney(Number(row.price || 0), fractionDigits),
    }));
  }

  return {
    data: {
      startDate,
      endDate,
      timezone,
      currency,
      topSellers,
      slowMovers,
      zeroSaleItems,
      categoryTotals,
    },
  };
}

export function executeShiftsSummary(ctx: AiToolExecutionContext, args: Record<string, unknown>) {
  const db = getDatabase();
  const { timezone, startDate, endDate, windowStart, windowEnd } = resolveBoundedDateRange(
    db,
    args,
    { defaultLookbackDays: 6, defaultEndToToday: true },
  );
  const { currency, minorFactor, fractionDigits } = currencyMeta(db);
  const limit = parseBoundedLimit(args.limit, 20);
  const toMajor = (cents: number) => roundMoney(Number(cents || 0) / minorFactor, fractionDigits);

  const callerRow = db.prepare('SELECT role FROM users WHERE id = ?').get(ctx.userId) as
    | { role?: string | null }
    | undefined;
  const callerRole = String(callerRow?.role || '');
  const isOwnerOrManager = callerRole === 'owner' || callerRole === 'manager';
  const canViewShifts = hasPermission(ctx.userId, 'cash.shifts.view');

  type ClosureRow = {
    id: number;
    scope: string;
    business_date: string;
    period_start: string;
    period_end: string;
    z_number: number;
    opening_float_cents: number;
    expected_cash_cents: number;
    counted_cash_cents: number;
    variance_cents: number;
    gross_collected_cents: number;
    refunded_cents: number;
    net_collected_cents: number;
    bill_count: number;
    refund_count: number;
    pay_in_cents: number;
    pay_out_cents: number;
    safe_drop_cents: number;
  };

  // Gate session closures on cash.shifts.view uniformly across all roles, then scope
  // non-owner/manager callers to their own shifts matching cash-sessions/reports policy.
  const closureVisibilitySql = !canViewShifts
    ? ` AND scope = 'day'`
    : isOwnerOrManager
      ? ''
      : ` AND (scope = 'day' OR (scope = 'session' AND (closed_by = ? OR EXISTS (SELECT 1 FROM cash_sessions cs WHERE cs.closure_id = cash_closures.id AND cs.opened_by = ?))))`;
  const closureVisibilityParams: unknown[] =
    canViewShifts && !isOwnerOrManager ? [ctx.userId, ctx.userId] : [];

  // Strict non-PII projection: never select closed_by, notes, or staff_sales_json.
  const closureRows = db
    .prepare(
      `
      SELECT
        id, scope, business_date, period_start, period_end, z_number,
        opening_float_cents, expected_cash_cents, counted_cash_cents, variance_cents,
        gross_collected_cents, refunded_cents, net_collected_cents,
        bill_count, refund_count, pay_in_cents, pay_out_cents, safe_drop_cents
      FROM cash_closures
      WHERE business_date >= ? AND business_date <= ?${closureVisibilitySql}
      ORDER BY business_date DESC, id DESC
      LIMIT ?
      `,
    )
    .all(startDate, endDate, ...closureVisibilityParams, limit) as ClosureRow[];

  const closures = closureRows.map((row) => ({
    closureId: row.id,
    scope: row.scope,
    businessDate: row.business_date,
    periodStart: row.period_start,
    periodEnd: row.period_end,
    zNumber: row.z_number,
    openingFloat: toMajor(row.opening_float_cents),
    expectedCash: toMajor(row.expected_cash_cents),
    countedCash: toMajor(row.counted_cash_cents),
    variance: toMajor(row.variance_cents),
    grossCollected: toMajor(row.gross_collected_cents),
    refunded: toMajor(row.refunded_cents),
    netCollected: toMajor(row.net_collected_cents),
    billCount: Number(row.bill_count || 0),
    refundCount: Number(row.refund_count || 0),
    payIn: toMajor(row.pay_in_cents),
    payOut: toMajor(row.pay_out_cents),
    safeDrop: toMajor(row.safe_drop_cents),
  }));

  const currentTs = now();
  const openSessions = canViewShifts
    ? (
        (isOwnerOrManager
          ? db
              .prepare(
                `
                SELECT id, opened_at, opening_float_cents
                FROM cash_sessions
                WHERE status = 'open'
                ORDER BY opened_at DESC, id DESC
                LIMIT ?
                `,
              )
              .all(AI_TOOL_MAX_ROWS)
          : db
              .prepare(
                `
                SELECT id, opened_at, opening_float_cents
                FROM cash_sessions
                WHERE status = 'open' AND opened_by = ?
                ORDER BY opened_at DESC, id DESC
                LIMIT ?
                `,
              )
              .all(ctx.userId, AI_TOOL_MAX_ROWS)) as {
          id: number;
          opened_at: string;
          opening_float_cents: number;
        }[]
      ).map((session) => ({
        sessionId: session.id,
        status: 'open' as const,
        openedAt: session.opened_at,
        openingFloat: toMajor(session.opening_float_cents),
        expectedCash: toMajor(sessionExpectedCash(db, session, currentTs)),
      }))
    : [];

  const refundSummary = db
    .prepare(
      `
      SELECT
        COUNT(*) AS refund_count,
        COALESCE(SUM(amount_cents), 0) AS refund_cents
      FROM refunds
      WHERE created_at >= ? AND created_at < ?
      `,
    )
    .get(windowStart, windowEnd) as { refund_count: number; refund_cents: number };

  type ScopeTotalsRow = {
    scope: string;
    closure_count: number;
    expected_cash_cents: number;
    counted_cash_cents: number;
    variance_cents: number;
    gross_collected_cents: number;
    refunded_cents: number;
    net_collected_cents: number;
    bill_count: number;
    refund_count: number;
  };

  const scopeTotalsRows = db
    .prepare(
      `
      SELECT
        scope,
        COUNT(*) AS closure_count,
        COALESCE(SUM(expected_cash_cents), 0) AS expected_cash_cents,
        COALESCE(SUM(counted_cash_cents), 0) AS counted_cash_cents,
        COALESCE(SUM(variance_cents), 0) AS variance_cents,
        COALESCE(SUM(gross_collected_cents), 0) AS gross_collected_cents,
        COALESCE(SUM(refunded_cents), 0) AS refunded_cents,
        COALESCE(SUM(net_collected_cents), 0) AS net_collected_cents,
        COALESCE(SUM(bill_count), 0) AS bill_count,
        COALESCE(SUM(refund_count), 0) AS refund_count
      FROM cash_closures
      WHERE business_date >= ? AND business_date <= ?${closureVisibilitySql}
      GROUP BY scope
      `,
    )
    .all(startDate, endDate, ...closureVisibilityParams) as ScopeTotalsRow[];

  const scopeMap = new Map<string, ScopeTotalsRow>(scopeTotalsRows.map((row) => [row.scope, row]));
  const totalClosureCount = scopeTotalsRows.reduce(
    (sum, row) => sum + Number(row.closure_count || 0),
    0,
  );
  const formatScopeTotals = (row?: ScopeTotalsRow) => ({
    closureCount: Number(row?.closure_count || 0),
    expectedCash: toMajor(row?.expected_cash_cents ?? 0),
    countedCash: toMajor(row?.counted_cash_cents ?? 0),
    variance: toMajor(row?.variance_cents ?? 0),
    grossCollected: toMajor(row?.gross_collected_cents ?? 0),
    refunded: toMajor(row?.refunded_cents ?? 0),
    netCollected: toMajor(row?.net_collected_cents ?? 0),
    billCount: Number(row?.bill_count || 0),
    closureRefundCount: Number(row?.refund_count || 0),
  });

  const voidSummary = queryVoidedItemSummary(db, windowStart, windowEnd);

  const cancelledSummary = db
    .prepare(
      `
      SELECT
        COUNT(*) AS cancelled_order_count,
        COALESCE(SUM(total), 0) AS cancelled_order_total
      FROM orders
      WHERE created_at >= ? AND created_at < ? AND status = 'cancelled'
      `,
    )
    .get(windowStart, windowEnd) as {
    cancelled_order_count: number;
    cancelled_order_total: number;
  };

  return {
    data: {
      startDate,
      endDate,
      timezone,
      currency,
      totals: {
        totalClosureCount,
        openSessionCount: openSessions.length,
        dayClosures: formatScopeTotals(scopeMap.get('day')),
        sessionClosures: formatScopeTotals(scopeMap.get('session')),
      },
      windowExceptions: {
        refundCount: Number(refundSummary.refund_count || 0),
        refundTotal: toMajor(refundSummary.refund_cents),
        voidedItemCount: Number(voidSummary.voided_item_count || 0),
        voidedItemSubtotal: roundMoney(
          Number(voidSummary.voided_item_subtotal || 0),
          fractionDigits,
        ),
        cancelledOrderCount: Number(cancelledSummary.cancelled_order_count || 0),
        cancelledOrderTotal: roundMoney(
          Number(cancelledSummary.cancelled_order_total || 0),
          fractionDigits,
        ),
      },
      openSessions,
      closures,
      ...(totalClosureCount > closures.length ? { closuresTruncated: true } : {}),
    },
  };
}
