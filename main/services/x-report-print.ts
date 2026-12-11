import type { getDatabase } from '../db';
import { getSettingValue, now } from '../db';
import {
  computeDayAggregates,
  computeSessionAggregates,
  expectedCashFromAggregates,
  sessionExpectedCash,
} from '../routes/cash-closures';
import {
  Z_REPORT_LANGUAGE_POLICY_KEY,
  parseStoredLanguagePolicy,
} from '../lib/print-language-settings';
import { resolveReceiptLanguages, type ReceiptLanguagePolicy } from '../../shared/print';
import { computeCashReportExtras, computeOpenOrderExposure } from './cash-report-extras';
import type { CashSessionRow } from './shift-session-gate';

type Db = ReturnType<typeof getDatabase>;

interface XPrintInput {
  session: CashSessionRow | null;
  date: string;
  bounds: [string, string];
  signal?: AbortSignal;
}

/** Prints the live interim X report on the default thermal printer; never opens the drawer. */
export async function printXReport(
  db: Db,
  { session, date, bounds, signal }: XPrintInput,
): Promise<{ status: number; body: Record<string, unknown> }> {
  const printer = db.prepare(`SELECT * FROM printers WHERE is_default = 1`).get() as any;
  if (!printer) return { status: 409, body: { error: 'No default printer configured' } };

  const end = session ? session.closed_at || now() : bounds[1];
  const start = session ? session.opened_at : bounds[0];
  const aggregates = session
    ? computeSessionAggregates(db, session, end)
    : computeDayAggregates(db, date);
  const expectedCents = session
    ? sessionExpectedCash(db, session, end, aggregates.cashMovements)
    : expectedCashFromAggregates({ ...aggregates, openingFloatCents: 0 });
  const exposure = computeOpenOrderExposure(db);
  const policy = parseStoredLanguagePolicy(
    Z_REPORT_LANGUAGE_POLICY_KEY,
    getSettingValue(Z_REPORT_LANGUAGE_POLICY_KEY) ?? undefined,
  ) as ReceiptLanguagePolicy;
  const languages = resolveReceiptLanguages(policy, getSettingValue('language') || 'en');
  const snapshot = {
    __kind: 'x',
    __language: languages[0],
    ...(languages[1] ? { __additionalLanguage: languages[1] } : {}),
    business_date: date,
    period_start: start,
    period_end: end,
    opening_float_cents: Number(session?.opening_float_cents ?? aggregates.openingFloatCents ?? 0),
    pay_in_cents: aggregates.payInCents,
    pay_out_cents: aggregates.payOutCents,
    safe_drop_cents: aggregates.safeDropCents,
    payment_methods: aggregates.paymentMethods,
    refund_count: aggregates.refundCount,
    refunded_cents: aggregates.refundedCents,
    tax_components: aggregates.taxComponents,
    staff_sales: aggregates.staffSales,
    expected_cash_cents: expectedCents,
    extras: computeCashReportExtras(db, start, end),
    open_exposure: { orderCount: exposure.orderCount, amountCents: exposure.amountCents },
  };
  const { printZReport } = require('../printers/thermal');
  const result = await printZReport(snapshot, signal, printer);
  if (printer.connection_type === 'webusb' && result?.bytes) {
    return {
      status: 200,
      body: {
        success: true,
        webusb: true,
        bytes: Array.from(result.bytes),
        warnings: result.warnings || [],
      },
    };
  }
  if (!result.ok) {
    return {
      status: 502,
      body: {
        error: result.detail || 'Printer did not respond or print failed',
        warnings: result.warnings || [],
      },
    };
  }
  return { status: 200, body: { success: true, warnings: result.warnings || [] } };
}
