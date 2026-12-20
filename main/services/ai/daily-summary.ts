import {
  getDatabase,
  getSettingValue,
  isDatabaseMaintenanceActive,
  now,
  tenantBusinessDayStartTime,
  upsertSettings,
} from '../../db';
import { AI_TOOL_MAX_RANGE_DAYS } from '../../../shared/ai';
import { parsePhoneE164 } from '../../lib/phone';
import {
  buildDailySalesExportDataset,
  formatDailySalesWhatsAppMessage,
} from '../daily-sales-export';
import { AiError } from '../ai-error';
import { currencyMeta, resolveBoundedDateRange, roundMoney } from '../ai-tools-shared';
import { isOfflineMode } from '../offline-mode';
import { buildStaffSummarySection } from '../staff-summary-section';
import { resolveStoreTimezone } from '../scheduled-orders';
import { shiftDate, storeTime } from './reads/common';

export const DAILY_SUMMARY_CONFIG_KEY = 'ai_daily_summary_config';
export const DAILY_SUMMARY_STATE_KEY = 'ai_daily_summary_state';

/** Everything is off until the owner turns it on; delivery is a second, separate opt-in. */
export type DailySummaryConfig = {
  enabled: boolean;
  /** Store-local time of day, HH:MM, after which the summary is generated. */
  time: string;
  deliver: boolean;
  /** Owner-entered E.164 number the summary is sent to. */
  recipientPhone: string;
  /** Opt-in per-staff section: collected and refunds per person, plus cash variance flags. */
  includeStaff: boolean;
};

export type DailySummaryState = {
  generatedFor: string | null;
  generatedAt: string | null;
  body: string | null;
  deliveredFor: string | null;
  attempts: number;
  /** Set durably just before a send and cleared once its outcome is known; left behind by a crash. */
  sendingAt: string | null;
};

export const DEFAULT_DAILY_SUMMARY_CONFIG: DailySummaryConfig = {
  enabled: false,
  time: '21:00',
  deliver: false,
  recipientPhone: '',
  includeStaff: false,
};

const MAX_DELIVERY_ATTEMPTS = 3;
const PENDING_DELIVERY_WINDOW_MS = 24 * 60 * 60 * 1000;
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

function readJson(key: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(getSettingValue(key) || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

export function getDailySummaryConfig(): DailySummaryConfig {
  const raw = readJson(DAILY_SUMMARY_CONFIG_KEY);
  return {
    enabled: raw.enabled === true,
    time: typeof raw.time === 'string' && HHMM.test(raw.time) ? raw.time : '21:00',
    deliver: raw.deliver === true,
    recipientPhone: typeof raw.recipientPhone === 'string' ? raw.recipientPhone : '',
    includeStaff: raw.includeStaff === true,
  };
}

export function getDailySummaryState(): DailySummaryState {
  const raw = readJson(DAILY_SUMMARY_STATE_KEY);
  const text = (value: unknown) => (typeof value === 'string' ? value : null);
  return {
    generatedFor: text(raw.generatedFor),
    generatedAt: text(raw.generatedAt),
    body: text(raw.body),
    deliveredFor: text(raw.deliveredFor),
    attempts: Number.isInteger(raw.attempts) ? Number(raw.attempts) : 0,
    sendingAt: text(raw.sendingAt),
  };
}

function saveState(state: DailySummaryState): void {
  upsertSettings({ [DAILY_SUMMARY_STATE_KEY]: JSON.stringify(state) });
}

/** Strictly validates the owner's choices; delivery needs a valid recipient number. */
export function saveDailySummaryConfig(input: unknown): DailySummaryConfig {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new AiError(400, 'Invalid daily summary settings');
  }
  const body = input as Record<string, unknown>;
  for (const key of Object.keys(body)) {
    if (!(key in DEFAULT_DAILY_SUMMARY_CONFIG)) {
      throw new AiError(400, `Unknown daily summary setting: ${key}`);
    }
  }
  const next = { ...getDailySummaryConfig() };
  if (body.enabled !== undefined) {
    if (typeof body.enabled !== 'boolean') throw new AiError(400, 'enabled must be true or false');
    next.enabled = body.enabled;
  }
  if (body.deliver !== undefined) {
    if (typeof body.deliver !== 'boolean') throw new AiError(400, 'deliver must be true or false');
    next.deliver = body.deliver;
  }
  if (body.includeStaff !== undefined) {
    if (typeof body.includeStaff !== 'boolean') {
      throw new AiError(400, 'includeStaff must be true or false');
    }
    next.includeStaff = body.includeStaff;
  }
  if (body.time !== undefined) {
    if (typeof body.time !== 'string' || !HHMM.test(body.time)) {
      throw new AiError(400, 'time must be HH:MM');
    }
    next.time = body.time;
  }
  if (body.recipientPhone !== undefined) {
    if (typeof body.recipientPhone !== 'string') throw new AiError(400, 'recipientPhone invalid');
    const raw = body.recipientPhone.trim();
    if (raw) {
      const parsed = parsePhoneE164(raw, getSettingValue('country') || '');
      if (!parsed) throw new AiError(400, 'recipientPhone must be a valid phone number');
      next.recipientPhone = parsed.e164;
    } else {
      next.recipientPhone = '';
    }
  }
  if (next.deliver && !next.recipientPhone) {
    throw new AiError(400, 'A recipient phone number is needed to deliver the summary');
  }
  upsertSettings({ [DAILY_SUMMARY_CONFIG_KEY]: JSON.stringify(next) });
  return next;
}

function percentChange(from: number, to: number): number | null {
  if (!Number.isFinite(from) || from === 0) return null;
  return Math.round(((to - from) / Math.abs(from)) * 10000) / 100;
}

/**
 * Figures for one store business day, computed from the daily sales dataset the exports use.
 * No customer, staff or payment-reference data is included.
 */
export function buildDailySummaryData(args: { date?: unknown } = {}) {
  const db = getDatabase();
  const range = resolveBoundedDateRange(db, { start_date: args.date });
  const date = range.startDate;
  const { currency, fractionDigits } = currencyMeta(db);
  const round = (value: number) => roundMoney(Number(value || 0), fractionDigits);
  const dataset = buildDailySalesExportDataset({ from: date, to: date }, db, {
    maxRangeDays: AI_TOOL_MAX_RANGE_DAYS,
  });
  const previous = buildDailySalesExportDataset(
    { from: shiftDate(date, -1), to: shiftDate(date, -1) },
    db,
    { maxRangeDays: AI_TOOL_MAX_RANGE_DAYS },
  ).summary;
  const s = dataset.summary;
  const topItems = [...dataset.items]
    .sort((a, b) => b.net_item_sales - a.net_item_sales || b.quantity - a.quantity)
    .slice(0, 5)
    .map((item) => ({
      name: item.product_name,
      quantity: item.quantity,
      netSales: round(item.net_item_sales),
    }));
  return {
    data: {
      businessDate: date,
      timezone: range.timezone,
      currency,
      orderCount: s.order_count,
      paidBillCount: s.paid_bill_count,
      grossCollected: round(s.gross_collected),
      refundsIssued: round(s.refunds_issued),
      netCollected: round(s.net_collected),
      taxTotal: round(s.tax_total),
      discountTotal: round(s.discount_total),
      averagePaidTicket: s.paid_bill_count > 0 ? round(s.net_collected / s.paid_bill_count) : 0,
      paymentMethods: s.payment_methods.map((row) => ({
        method: row.method,
        count: row.count,
        total: round(row.total),
      })),
      topItems,
      previousDay: {
        businessDate: shiftDate(date, -1),
        netCollected: round(previous.net_collected),
        orderCount: previous.order_count,
        netCollectedChangePercent: percentChange(previous.net_collected, s.net_collected),
      },
      note: 'All figures are computed by the store from its own records for this business day.',
    },
    dataset,
  };
}

/** The message body the scheduler stores and sends: the same text the daily sales report sends. */
export function buildDailySummaryText(date?: string): { businessDate: string; body: string } {
  const { data, dataset } = buildDailySummaryData({ date });
  const base = formatDailySalesWhatsAppMessage(dataset);
  const staff = getDailySummaryConfig().includeStaff
    ? `\n\n${buildStaffSummarySection(data.businessDate)}`
    : '';
  return { businessDate: data.businessDate, body: base + staff };
}

function minutes(hhmm: string): number {
  return Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
}

function localHhMm(instant: Date, timezone: string): string {
  const text = new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(instant);
  return text.replace(/^24:/, '00:');
}

type Send = (req: { phoneE164: string; body: string }) => Promise<{ ok: boolean; reason?: string }>;
type QuietCheck = (instant: Date) => boolean | Promise<boolean>;

export type DailySummaryTickResult =
  | 'disabled'
  | 'maintenance'
  | 'generated'
  | 'idle'
  | 'busy'
  | 'delivered'
  | 'offline_mode'
  | 'quiet_hours'
  | 'send_failed'
  | 'gave_up'
  | 'error';

/** The store's own WhatsApp quiet hours; the summary honours them like every automated message. */
async function defaultQuietCheck(instant: Date): Promise<boolean> {
  const whatsapp = await import('../whatsapp');
  return whatsapp.isCurrentlyQuietHours(undefined, instant);
}

async function defaultSend(req: { phoneE164: string; body: string }) {
  const whatsapp = await import('../whatsapp');
  return whatsapp.sendMessage({
    ...req,
    billId: null,
    customerId: null,
    kind: 'daily_sales_report',
    userId: 'rule:ai_daily_summary',
  });
}

/**
 * One scheduler pass. Generation needs no model and no network; delivery to the owner is a
 * separate opt-in that skips offline mode and quiet hours, sends at most once per business day
 * and gives up after a few failed attempts. Never throws.
 */
async function tick(
  instant: Date = new Date(),
  deps: { send?: Send; isQuiet?: QuietCheck } = {},
): Promise<DailySummaryTickResult> {
  try {
    const config = getDailySummaryConfig();
    if (!config.enabled) return 'disabled';
    if (isDatabaseMaintenanceActive()) return 'maintenance';
    const db = getDatabase();
    const { today } = storeTime(db);
    const startTime = tenantBusinessDayStartTime(db) || '00:00';
    const timezone = resolveStoreTimezone(db);
    // Position in the business day, so a day that starts at 04:00 treats 01:00 as its late hours.
    const offset = (hhmm: string) => (minutes(hhmm) - minutes(startTime) + 1440) % 1440;
    let state = getDailySummaryState();
    let result: DailySummaryTickResult = 'idle';

    if (
      offset(localHhMm(instant, timezone)) >= offset(config.time) &&
      state.generatedFor !== today
    ) {
      const generated = buildDailySummaryText(today);
      state = {
        ...state,
        generatedFor: generated.businessDate,
        generatedAt: now(),
        body: generated.body,
        attempts: 0,
        sendingAt: null,
      };
      saveState(state);
      result = 'generated';
    }

    const pending =
      config.deliver &&
      state.body &&
      state.generatedFor &&
      state.deliveredFor !== state.generatedFor &&
      Date.now() - Date.parse(state.generatedAt ?? '') < PENDING_DELIVERY_WINDOW_MS;
    if (!pending || !state.body) return result;
    // A send that started but never recorded its outcome may have gone out: never send it twice.
    if (state.sendingAt || state.attempts >= MAX_DELIVERY_ATTEMPTS) return 'gave_up';
    if (isOfflineMode()) return 'offline_mode';
    if (await (deps.isQuiet ?? defaultQuietCheck)(instant)) return 'quiet_hours';
    const phone = parsePhoneE164(config.recipientPhone, getSettingValue('country') || '');
    if (!phone) return 'gave_up';
    // The attempt is recorded before sending, so neither a crash nor an overlap can resend.
    const body = state.body;
    state = { ...state, attempts: state.attempts + 1, sendingAt: now() };
    saveState(state);
    let sent: { ok: boolean; reason?: string };
    try {
      sent = await (deps.send ?? defaultSend)({ phoneE164: phone.e164, body });
    } catch (error) {
      saveState({ ...state, sendingAt: null });
      throw error;
    }
    if (sent.ok) {
      saveState({ ...state, deliveredFor: state.generatedFor, sendingAt: null });
      return 'delivered';
    }
    // A closed connection is the usual reason; do not count it against the attempts.
    const uncounted = sent.reason === 'not_connected' || sent.reason === 'feature_off';
    saveState({
      ...state,
      attempts: uncounted ? state.attempts - 1 : state.attempts,
      sendingAt: null,
    });
    return 'send_failed';
  } catch {
    return 'error';
  }
}

let tickInFlight = false;

/** Overlapping passes are skipped: a slow send must not let the next tick send again. */
export async function runDailySummaryTick(
  instant: Date = new Date(),
  deps: { send?: Send; isQuiet?: QuietCheck } = {},
): Promise<DailySummaryTickResult> {
  if (tickInFlight) return 'busy';
  tickInFlight = true;
  try {
    return await tick(instant, deps);
  } finally {
    tickInFlight = false;
  }
}

const TICK_INTERVAL_MS = 5 * 60 * 1000;
const FIRST_TICK_DELAY_MS = 60 * 1000;
let tickTimer: ReturnType<typeof setInterval> | null = null;
let firstTick: ReturnType<typeof setTimeout> | null = null;

/** Starts the low-frequency check; the first pass waits so startup never depends on it. */
export function startDailySummaryScheduler(): void {
  stopDailySummaryScheduler();
  firstTick = setTimeout(() => void runDailySummaryTick(), FIRST_TICK_DELAY_MS);
  firstTick.unref?.();
  tickTimer = setInterval(() => void runDailySummaryTick(), TICK_INTERVAL_MS);
  tickTimer.unref?.();
}

export function stopDailySummaryScheduler(): void {
  if (firstTick) clearTimeout(firstTick);
  if (tickTimer) clearInterval(tickTimer);
  firstTick = null;
  tickTimer = null;
}
