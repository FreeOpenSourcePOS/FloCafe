import { formatMoney, getCurrencyMinorUnitFactor, resolveRegionalSnapshot } from '../countries';
import { getDatabase, getSettingValue, tenantBusinessDayStartTime } from '../db';
import { systemClosedSql } from './cash-variance';
import { buildStaffSales } from './staff-sales-report';

/** Plain-text staff block for the owner's daily summary: collected and refunds per person, plus cash variance flags. */
export function buildStaffSummarySection(businessDate: string): string {
  const db = getDatabase();
  const snapshot = resolveRegionalSnapshot({
    country: getSettingValue('country') || undefined,
    currency: getSettingValue('currency') || undefined,
    timezone: getSettingValue('timezone')?.trim() || undefined,
  });
  const factor = getCurrencyMinorUnitFactor(snapshot.currency);
  const money = (cents: number) =>
    formatMoney(cents / factor, snapshot.currency, snapshot.locale, snapshot.preferences);
  const sales = buildStaffSales(db, {
    from: businessDate,
    to: businessDate,
    timezone: snapshot.timezone,
    businessDayStart: tenantBusinessDayStartTime(db),
    minorFactor: factor,
  });
  const lines = sales.staff
    .filter((s) => s.collected_cents !== 0 || s.refunded_cents !== 0)
    .map(
      (s) =>
        `• ${s.name || '—'}: ${money(s.collected_cents)}` +
        (s.refunded_cents ? `, refunds ${money(s.refunded_cents)}` : ''),
    );
  const flags = db
    .prepare(
      `SELECT COUNT(*) AS flagged,
              SUM(CASE WHEN r.closure_id IS NULL THEN 1 ELSE 0 END) AS unreviewed
       FROM cash_closures c LEFT JOIN cash_closure_reviews r ON r.closure_id = c.id
       WHERE c.business_date = ? AND (c.variance_flag IS NOT NULL OR ${systemClosedSql('c')})`,
    )
    .get(businessDate) as { flagged: number; unreviewed: number | null };
  const out = ['Staff', ...(lines.length ? lines : ['• No staff sales'])];
  if (flags.flagged > 0) {
    out.push(`Cash variance: ${flags.flagged} flagged, ${flags.unreviewed ?? 0} unreviewed`);
  }
  return out.join('\n');
}
