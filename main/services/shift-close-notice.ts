import { getDatabase, getSettingValue, now } from '../db';
import { formatMoney, getCurrencyMinorUnitFactor, resolveRegionalSnapshot } from '../countries';
import { parsePhoneE164 } from '../lib/phone';
import { getShiftNoticeConfig, isSystemClosedClosure } from './cash-variance';
import { isOfflineMode } from './offline-mode';

const RULE_USER = 'rule:shift_close_notice';

type ClosureRow = {
  id: number;
  scope: string;
  closed_by: string;
  notes: string | null;
  system_closed: number | null;
  expected_cash_cents: number;
  counted_cash_cents: number;
  variance_cents: number;
  variance_flag: 'over' | 'short' | null;
  z_number: number | null;
};

export type ShiftNoticeResult =
  | { sent: true; messageId: number }
  | {
      sent: false;
      reason:
        | 'not_shift'
        | 'system_closed'
        | 'rule_disabled'
        | 'not_flagged'
        | 'offline_mode'
        | 'feature_off'
        | 'quiet_hours'
        | 'invalid_phone'
        | 'duplicate_closure'
        | 'send_failed';
    };

/** Short owner message: who closed, expected versus counted, variance and flag. No other data. */
export function buildShiftCloseNoticeText(closure: ClosureRow, closerName: string): string {
  const snapshot = resolveRegionalSnapshot({
    country: getSettingValue('country') || undefined,
    currency: getSettingValue('currency') || undefined,
    timezone: getSettingValue('timezone')?.trim() || undefined,
  });
  const factor = getCurrencyMinorUnitFactor(snapshot.currency);
  const money = (cents: number) =>
    formatMoney(cents / factor, snapshot.currency, snapshot.locale, snapshot.preferences);
  const sign = closure.variance_cents > 0 ? '+' : '';
  const flag = closure.variance_flag ? ` (${closure.variance_flag.toUpperCase()})` : '';
  return [
    `Shift closed by ${closerName}${closure.z_number ? ` · Z${closure.z_number}` : ''}`,
    `Expected ${money(closure.expected_cash_cents)}, counted ${money(closure.counted_cash_cents)}`,
    `Variance ${sign}${money(closure.variance_cents)}${flag}`,
  ].join('\n');
}

/** Sends the owner a notice for one closed shift, at most once per closure. Never throws. */
export async function dispatchShiftCloseNotice(
  closureId: number,
  deps: {
    send?: (req: { phoneE164: string; body: string; preclaimedMessageId: number }) => Promise<{
      ok: boolean;
    }>;
    isQuiet?: () => boolean | Promise<boolean>;
    featureOn?: () => boolean | Promise<boolean>;
  } = {},
): Promise<ShiftNoticeResult> {
  let claimedId: number | null = null;
  try {
    const config = getShiftNoticeConfig();
    if (!config.enabled) return { sent: false, reason: 'rule_disabled' };
    if (isOfflineMode()) return { sent: false, reason: 'offline_mode' };
    const db = getDatabase();
    const closure = db.prepare('SELECT * FROM cash_closures WHERE id = ?').get(closureId) as
      | ClosureRow
      | undefined;
    if (!closure || closure.scope !== 'session') return { sent: false, reason: 'not_shift' };
    if (isSystemClosedClosure(closure)) return { sent: false, reason: 'system_closed' };
    if (config.onlyFlagged && !closure.variance_flag) return { sent: false, reason: 'not_flagged' };
    const whatsapp = await import('./whatsapp');
    if (!(await (deps.featureOn ?? (() => whatsapp.getStatus().enabled))())) {
      return { sent: false, reason: 'feature_off' };
    }
    if (await (deps.isQuiet ?? (() => whatsapp.isCurrentlyQuietHours()))()) {
      return { sent: false, reason: 'quiet_hours' };
    }
    const phone = parsePhoneE164(config.recipientPhone, getSettingValue('country') || '');
    if (!phone) return { sent: false, reason: 'invalid_phone' };
    const closer = db.prepare('SELECT name FROM users WHERE id = ?').get(closure.closed_by) as
      | { name?: string }
      | undefined;
    const body = buildShiftCloseNoticeText(closure, closer?.name || closure.closed_by);
    const claim = db
      .prepare(
        `INSERT OR IGNORE INTO whatsapp_messages (
           phone_e164, direction, kind, status, body, queued_at, created_by_user_id, cash_closure_id
         ) VALUES (?, 'outbound', 'z_report', 'queued', ?, ?, ?, ?)`,
      )
      .run(phone.e164, body, now(), RULE_USER, closureId);
    if (claim.changes === 0) return { sent: false, reason: 'duplicate_closure' };
    const messageId = Number(claim.lastInsertRowid);
    claimedId = messageId;
    const send =
      deps.send ??
      ((req) =>
        whatsapp.sendMessage({
          ...req,
          billId: null,
          customerId: null,
          kind: 'z_report',
          userId: RULE_USER,
        }));
    const result = await send({ phoneE164: phone.e164, body, preclaimedMessageId: messageId });
    if (!result.ok) {
      db.prepare(
        `UPDATE whatsapp_messages SET status = 'failed', failed_at = ?, error = COALESCE(error, 'Send failed')
         WHERE id = ? AND status = 'queued'`,
      ).run(now(), messageId);
      return { sent: false, reason: 'send_failed' };
    }
    return { sent: true, messageId };
  } catch {
    if (claimedId !== null) {
      try {
        getDatabase()
          .prepare(
            `UPDATE whatsapp_messages SET status = 'failed', failed_at = ?, error = COALESCE(error, 'Send failed')
             WHERE id = ? AND status = 'queued'`,
          )
          .run(now(), claimedId);
      } catch {
        // best effort; the notice must never break the close
      }
    }
    return { sent: false, reason: 'send_failed' };
  }
}

/** Fire-and-forget hook for the close route: closing a shift never waits on or fails with this. */
export function notifyShiftClosed(closureId: number): void {
  void dispatchShiftCloseNotice(closureId);
}
