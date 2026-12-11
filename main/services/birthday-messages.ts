import type Database from 'better-sqlite3';
import { getSettingValue } from '../db';
import { parsePhoneE164 } from '../lib/phone';
import {
  renderWhatsAppTemplate,
  type WhatsAppAutomationConfig,
  type WhatsAppTemplateContext,
} from '../../shared/whatsapp-automation';
import { upcomingBirthdays } from './customer-profile';

export const BIRTHDAY_RULE_USER = 'rule:birthday';
const REPEAT_GUARD_DAYS = 330;

export type BirthdayRecipient = { id: string; phone: string; country_code: string | null };

/**
 * Customers whose birthday is today, who opted in to WhatsApp (or any channel), have a phone, are
 * not blocked, and were not already greeted by this rule in the past year.
 */
export function dueBirthdayRecipients(
  db: Database.Database,
  nowMs: number = Date.now(),
): BirthdayRecipient[] {
  const todayIds = upcomingBirthdays(db, 0).map((row) => row.id);
  if (todayIds.length === 0) return [];
  const since = new Date(nowMs - REPEAT_GUARD_DAYS * 86_400_000)
    .toISOString()
    .replace('T', ' ')
    .replace(/\..*$/, '');
  const marks = todayIds.map(() => '?').join(',');
  return db
    .prepare(
      `SELECT c.id, c.phone, c.country_code FROM customers c
       WHERE c.id IN (${marks})
         AND c.marketing_consent = 1
         AND COALESCE(c.marketing_consent_channel, 'any') IN ('whatsapp', 'any')
         AND c.phone IS NOT NULL AND c.phone != ''
         AND NOT EXISTS (SELECT 1 FROM whatsapp_blocklist wb WHERE wb.phone_e164 = c.phone)
         AND NOT EXISTS (
           SELECT 1 FROM whatsapp_messages wm
           WHERE wm.customer_id = c.id AND wm.created_by_user_id = ?
             AND wm.queued_at >= ? AND wm.status != 'failed'
         )`,
    )
    .all(...todayIds, BIRTHDAY_RULE_USER, since) as BirthdayRecipient[];
}

type SendResultLike = { ok: boolean; messageId?: number; reason?: string };

export interface BirthdayDeps {
  db: Database.Database;
  nowMs: number;
  config: WhatsAppAutomationConfig;
  send: (req: {
    phoneE164: string;
    body: string;
    billId: null;
    customerId: string;
    kind: 'auto_followup';
    userId: string;
  }) => Promise<SendResultLike>;
  buildContext: (customerId: string) => WhatsAppTemplateContext;
  isTerminal: () => boolean;
}

const STOP_REASONS = new Set(['quiet_hours', 'cooldown', 'feature_off', 'not_connected']);

/** Send refusals that apply to every recipient, so a sweep stops instead of trying the rest. */
export const isSweepStopReason = (reason?: string) => !!reason && STOP_REASONS.has(reason);

/** Sends today's birthday greetings (at most 25 a sweep); returns how many were accepted. */
export async function sendBirthdayGreetings(deps: BirthdayDeps): Promise<number> {
  const rule = deps.config.rules.find((r) => r.trigger === 'birthday');
  const templates = new Map(deps.config.templates.map((t) => [t.id, t.body]));
  const template = templates.get(rule?.templateId ?? '') ?? templates.get('birthday');
  if (!rule?.enabled || !template) return 0;
  const country = getSettingValue('country') || '';
  let sent = 0;
  let handled = 0;
  for (const cust of dueBirthdayRecipients(deps.db, deps.nowMs)) {
    if (deps.isTerminal() || handled >= 25) break;
    const phone = parsePhoneE164(cust.phone, country || cust.country_code || '');
    if (!phone) continue;
    const body = renderWhatsAppTemplate(template, deps.buildContext(cust.id));
    if (!body) continue;
    const res = await deps.send({
      phoneE164: phone.e164,
      body,
      billId: null,
      customerId: cust.id,
      kind: 'auto_followup',
      userId: BIRTHDAY_RULE_USER,
    });
    if (res.ok) {
      sent++;
      handled++;
    } else if (res.messageId !== undefined) {
      handled++;
    } else if (isSweepStopReason(res.reason)) {
      break;
    }
  }
  return sent;
}
