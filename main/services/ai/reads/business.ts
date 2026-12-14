import { getDatabase, getSettingValue } from '../../../db';
import { executeSalesSummary } from '../../ai-tools-reports';
import { AiError } from '../../ai-error';
import { currencyMeta, roundMoney, type AiToolExecutionContext } from '../../ai-tools-shared';
import { ROLE_KEYS } from '../../../../shared/role-permissions';
import { businessDayStart, parseBoundedLimit, shiftDate, storeTime, type ToolArgs } from './common';
import { safeText } from './privacy';

/** Non-secret, non-contact settings the model may read. Anything else is refused by name. */
export const AI_READABLE_SETTING_KEYS = [
  'business_name',
  'business_type',
  'timezone',
  'business_day_start_time',
  'currency',
  'country',
  'language',
  'billing_type',
  'service_model',
  'tables_required',
  'tax_registered',
  'taxes_enabled',
  'tax_scheme',
  'order_number_prefix',
  'invoice_number_prefix',
  'kds_enabled',
  'kot_printing_enabled',
  'loyalty_enabled',
  'require_open_shift',
  'one_shift_per_staff',
  'refund_manager_enabled',
  'refund_manager_window',
  'currency_display',
  'number_digits',
  'calendar',
  'pos_home_view',
] as const;

export function businessInfo(_ctx: unknown, _args: ToolArgs) {
  const db = getDatabase();
  const { currency } = currencyMeta(db);
  const { timezone, startTime, today } = storeTime(db);
  const text = (key: string) => safeText(getSettingValue(key) || '', 80);
  return {
    data: {
      name: text('business_name'),
      type: text('business_type'),
      country: text('country'),
      language: text('language'),
      currency,
      timezone,
      businessDayStartTime: startTime,
      businessDateToday: today,
      serviceModel: text('service_model'),
      billingType: text('billing_type'),
      tablesRequired: getSettingValue('tables_required') !== 'false',
      taxRegistered: ['true', '1'].includes(getSettingValue('tax_registered') || ''),
    },
  };
}

export function settingsGet(_ctx: unknown, args: ToolArgs) {
  const requested =
    args.keys === undefined ? [...AI_READABLE_SETTING_KEYS] : (args.keys as string[]);
  const allowed = new Set<string>(AI_READABLE_SETTING_KEYS);
  const settings: Record<string, string> = {};
  for (const name of requested) {
    if (!allowed.has(name))
      throw new AiError(400, `Setting is not readable: ${safeText(name, 40)}`);
    settings[name] = safeText(getSettingValue(name) || '', 80);
  }
  return { data: { settings } };
}

/** Names, roles and active flags only; ids, contact data, PINs and hashes are never selected. */
export function staffDirectory(_ctx: unknown, args: ToolArgs) {
  const limit = parseBoundedLimit(args.limit, 50);
  const clauses: string[] = [];
  const params: unknown[] = [];
  if (args.role !== undefined) {
    if (!(ROLE_KEYS as readonly string[]).includes(String(args.role))) {
      throw new AiError(400, 'Unknown role');
    }
    clauses.push('role = ?');
    params.push(args.role);
  }
  if (args.active_only !== false) clauses.push('is_active = 1');
  const rows = getDatabase()
    .prepare(
      `SELECT name, role, is_active FROM users ${clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''}
       ORDER BY role, name LIMIT ?`,
    )
    .all(...params, limit + 1) as { name: string; role: string; is_active: number }[];
  return {
    truncated: rows.length > limit,
    data: {
      staff: rows.slice(0, limit).map((row) => ({
        name: safeText(row.name, 60),
        role: row.role,
        isActive: Boolean(row.is_active),
      })),
    },
  };
}

/** Today's operating picture: orders by status, open balances, tables, shift, low stock and sales. */
export function opsSummary(ctx: AiToolExecutionContext, _args: ToolArgs) {
  const db = getDatabase();
  const { currency, fractionDigits } = currencyMeta(db);
  const { timezone, today } = storeTime(db);
  const summary = executeSalesSummary(ctx, { start_date: today, end_date: today, group_by: 'none' })
    .data as { totals: Record<string, number> };
  const [windowStart, windowEnd] = [
    businessDayStart(db, today),
    businessDayStart(db, shiftDate(today, 1)),
  ];
  const byStatus = db
    .prepare(
      `SELECT status, COUNT(*) AS n FROM orders WHERE created_at >= ? AND created_at < ? GROUP BY status`,
    )
    .all(windowStart, windowEnd) as { status: string; n: number }[];
  const open = db
    .prepare(
      `SELECT COUNT(*) AS n, COALESCE(SUM(balance), 0) AS balance FROM bills
       WHERE payment_status IN ('unpaid', 'partial')`,
    )
    .get() as { n: number; balance: number };
  const tables = db
    .prepare(
      `SELECT COUNT(*) AS total, SUM(CASE WHEN status != 'available' THEN 1 ELSE 0 END) AS busy
       FROM tables WHERE COALESCE(is_active, 1) = 1`,
    )
    .get() as { total: number; busy: number | null };
  const shift = db
    .prepare("SELECT opened_at FROM cash_sessions WHERE status = 'open' LIMIT 1")
    .get() as { opened_at: string } | undefined;
  const lowProducts = db
    .prepare(
      `SELECT COUNT(*) AS n FROM products WHERE deleted_at IS NULL AND track_inventory = 1
       AND low_stock_threshold IS NOT NULL AND stock_quantity <= low_stock_threshold`,
    )
    .get() as { n: number };
  const lowSupplies = db
    .prepare(
      `SELECT COUNT(*) AS n FROM supplies WHERE deleted_at IS NULL AND is_active = 1
       AND low_stock_threshold IS NOT NULL AND stock_quantity <= low_stock_threshold`,
    )
    .get() as { n: number };
  const totals = summary.totals;
  return {
    data: {
      currency,
      timezone,
      businessDate: today,
      salesToday: {
        orderCount: totals.orderCount,
        grossCollected: totals.grossCollected,
        refunded: totals.refunded,
        netCollected: totals.netCollected,
        averageTicket: totals.averageTicket,
      },
      ordersByStatus: Object.fromEntries(byStatus.map((row) => [row.status, Number(row.n)])),
      openBills: {
        count: Number(open.n),
        balanceDue: roundMoney(Number(open.balance), fractionDigits),
      },
      tables: { total: Number(tables.total), occupied: Number(tables.busy || 0) },
      cashShiftOpen: Boolean(shift),
      lowStock: { products: Number(lowProducts.n), supplies: Number(lowSupplies.n) },
    },
  };
}
