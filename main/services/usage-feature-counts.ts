/**
 * The numbers the daily ping carries: what a store used in the last 24 hours, read from tables that
 * already exist. Nothing here names a customer, an order, a key, a URL, or any free text.
 *
 * Every read is a `COUNT(*)` on a table the feature already wrote, so a feature nobody uses costs
 * one empty scan. The two in-memory counters and the backup files on disk leave no row, so they are
 * read the same way the rest of the ping reads them: once per ping.
 */

import fs from 'node:fs';
import path from 'node:path';
import { getBackupDir, getDatabase, getSettingValue, isRestoreSafetyCopyName } from '../db';
import { AI_CONFIGURABLE_PROVIDERS, AI_REGISTRY_PROVIDER_KINDS } from '../../shared/ai';
import { isDemoMode } from '../demo/runtime';
import { AI_CREDENTIAL_ID_SETTING_KEY, readAiCredential } from './ai-credentials';
import { resolveAiCapability } from './ai/assignments';
import { aiRegistryActive } from './ai/chat-target';
import { readGatewaySettings } from './gateway/settings';
import { readConnectSettings } from './connect/settings';
import { getLocalBackupDir, listLocalBackups, parseLocalBackupTime } from './local-backup';
import { readUsageCounters } from './usage-counters';

const DAY_MS = 24 * 60 * 60_000;
/** SQLite's own clock, one day back. Every 24h count uses this same window. */
const DAY = "datetime('now', '-1 day')";

export type UsageFeatureCounts = Record<string, number | boolean | string>;

function count(sql: string): number | undefined {
  try {
    const row = getDatabase().prepare(sql).get() as { n?: number } | undefined;
    return typeof row?.n === 'number' ? row.n : undefined;
  } catch {
    // A table that this build does not have yet says nothing, rather than zero.
    return undefined;
  }
}

/** One scan of `orders` answers the five order counts, so the widest table is read once. */
function orderCounts(): Record<string, number | undefined> {
  try {
    const row = getDatabase()
      .prepare(
        `SELECT COUNT(*) AS total,
                COALESCE(SUM(type = 'dine_in'), 0) AS dine_in,
                COALESCE(SUM(type = 'takeaway'), 0) AS takeaway,
                COALESCE(SUM(type = 'delivery'), 0) AS delivery,
                COALESCE(SUM(type = 'online'), 0) AS online,
                COALESCE(SUM(status = 'cancelled'), 0) AS cancelled,
                COUNT(DISTINCT user_id) AS staff
           FROM orders WHERE created_at >= ${DAY}`,
      )
      .get() as Record<string, number | null> | undefined;
    const value = (key: string) => (typeof row?.[key] === 'number' ? row[key] : undefined);
    return {
      orders_24h: value('total'),
      orders_dine_in_24h: value('dine_in'),
      orders_takeaway_24h: value('takeaway'),
      orders_delivery_24h: value('delivery'),
      orders_online_24h: value('online'),
      orders_cancelled_24h: value('cancelled'),
      staff_with_orders_24h: value('staff'),
    };
  } catch {
    return {};
  }
}

/** Backups that worked are files this service wrote in the last 24 hours, not rows. */
function countRecentBackups(): number {
  const nowMs = Date.now();
  return listLocalBackups(getLocalBackupDir(), nowMs).filter((name) => {
    const writtenAt = parseLocalBackupTime(name);
    // A name dated ahead of the clock cannot be trusted either way.
    return writtenAt !== null && nowMs - writtenAt >= 0 && nowMs - writtenAt <= DAY_MS;
  }).length;
}

/**
 * A successful restore keeps a snapshot of what it replaced, so the newest snapshot's time is when
 * the store was restored. shortcut: a restore that failed before it copied the snapshot is missed.
 */
function countRecentRestores(): number {
  const dir = getBackupDir();
  const cutoff = Date.now() - DAY_MS;
  try {
    const recent = fs
      .readdirSync(dir)
      .some(
        (name) =>
          isRestoreSafetyCopyName(name) && fs.statSync(path.join(dir, name)).mtimeMs >= cutoff,
      );
    return recent ? 1 : 0;
  } catch {
    return 0;
  }
}

/**
 * The AI setup chat would use: the provider assigned to chat once saved providers exist, else the
 * single-provider settings, where only OpenRouter refuses to run without a readable key.
 * shortcut: mirrors `ai/chat-support` because importing it loads the KDS and auth routes.
 */
function aiChatSetup(): { configured: boolean; kind?: string } {
  try {
    if (isDemoMode()) return { configured: false };
    let kind: string;
    if (aiRegistryActive()) {
      kind = resolveAiCapability('chat').provider.kind;
    } else {
      const raw = getSettingValue('ai_provider');
      const stored = raw?.trim() ? raw : 'openrouter';
      kind = (AI_CONFIGURABLE_PROVIDERS as readonly string[]).includes(stored)
        ? stored
        : 'openrouter';
      const credential = readAiCredential({
        provider: kind,
        baseUrl: getSettingValue('ai_base_url') ?? '',
        credentialId: getSettingValue(AI_CREDENTIAL_ID_SETTING_KEY),
      });
      if (kind === 'openrouter' && !credential?.apiKey.trim()) return { configured: false };
    }
    // Only an id this build knows travels, never a key or a URL; the demo provider is not AI.
    return kind !== 'mock' && (AI_REGISTRY_PROVIDER_KINDS as readonly string[]).includes(kind)
      ? { configured: true, kind }
      : { configured: false };
  } catch {
    return { configured: false };
  }
}

/**
 * The counts the ping carries. Optional: a read that fails, or a table this build lacks, leaves its
 * key out instead of reporting a zero that was never measured.
 */
export function readUsageFeatureCounts(): UsageFeatureCounts {
  const counters = readUsageCounters();
  const ai = aiChatSetup();
  const counts: Record<string, number | boolean | string | undefined> = {
    // Orders, bills, and setup.
    ...orderCounts(),
    bills_paid_24h: count(`SELECT COUNT(*) AS n FROM bills WHERE paid_at >= ${DAY}`),
    active_staff_count: count('SELECT COUNT(*) AS n FROM users WHERE is_active = 1'),
    products_count: count('SELECT COUNT(*) AS n FROM products'),
    tables_count: count('SELECT COUNT(*) AS n FROM tables'),
    customers_count: count('SELECT COUNT(*) AS n FROM customers'),
    printers_count: count('SELECT COUNT(*) AS n FROM printers'),
    kitchen_stations_count: count('SELECT COUNT(*) AS n FROM kitchen_stations'),
    // The till's own work.
    // Two numbers: the backend print route keeps no row, and a print can write both.
    bill_prints_24h: counters.bill_prints,
    print_logs_24h: count(`SELECT COUNT(*) AS n FROM print_logs WHERE printed_at >= ${DAY}`),
    // shortcut: only orders created in the same window; an order held overnight is missed.
    // Reading ready_at and served_at directly costs 29 ms at 150k orders.
    kds_orders_moved_24h: count(
      `SELECT COUNT(*) AS n FROM orders WHERE created_at >= ${DAY} AND (ready_at >= ${DAY} OR served_at >= ${DAY})`,
    ),
    // shortcut: queued_at is the indexed column, so delivery inside the window is not seen.
    whatsapp_sent_24h: count(
      `SELECT COUNT(*) AS n FROM whatsapp_messages WHERE direction = 'outbound' AND status IN ('sent', 'delivered', 'read') AND queued_at >= ${DAY}`,
    ),
    expenses_written_24h: count(`SELECT COUNT(*) AS n FROM expenses WHERE created_at >= ${DAY}`),
    inventory_adjustments_24h: count(
      `SELECT COUNT(*) AS n FROM inventory_movements WHERE created_at >= ${DAY} AND movement_type = 'adjustment'`,
    ),
    // The AI assistant.
    ai_configured: ai.configured,
    ai_provider_kind: ai.kind,
    ai_messages_24h: count(`SELECT COUNT(*) AS n FROM ai_messages WHERE created_at >= ${DAY}`),
    ai_conversations_count: count('SELECT COUNT(*) AS n FROM ai_conversations'),
    ai_image_messages_24h: counters.ai_image_messages,
    ai_file_messages_24h: counters.ai_file_messages,
    ai_tool_calls_24h: count(`SELECT COUNT(*) AS n FROM ai_tool_calls WHERE created_at >= ${DAY}`),
    ai_tool_calls_failed_24h: count(
      `SELECT COUNT(*) AS n FROM ai_tool_calls WHERE created_at >= ${DAY} AND status IN ('error', 'timeout', 'invalid')`,
    ),
    // The only local trace of a paired device: the audit row the approval writes.
    connect_pairings_count: count(
      `SELECT COUNT(*) AS n FROM audit_log WHERE action = 'connect.device_paired'`,
    ),
    connect_pairings_24h: count(
      `SELECT COUNT(*) AS n FROM audit_log WHERE action = 'connect.device_paired' AND datetime(occurred_at) >= ${DAY}`,
    ),
    ai_proposals_applied_24h: count(
      `SELECT COUNT(*) AS n FROM ai_proposals WHERE status = 'applied' AND applied_at >= ${DAY}`,
    ),
    // The database word for a rejected proposal is `discarded`; it has no timestamp of its own.
    ai_proposals_rejected_24h: count(
      `SELECT COUNT(*) AS n FROM ai_proposals WHERE status = 'discarded' AND created_at >= ${DAY}`,
    ),
    // The online ordering gateway, and the orders that arrive through it.
    gateway_enabled: readGatewaySettings().url !== null,
    qr_codes_count: count('SELECT COUNT(*) AS n FROM table_qr_codes WHERE enabled = 1'),
    channel_orders_24h: count(
      `SELECT COUNT(*) AS n FROM channel_orders WHERE received_at >= ${DAY}`,
    ),
    // Online payments: a hosted checkout that settled, and one that did not.
    online_payments_ok_24h: count(
      `SELECT COUNT(*) AS n FROM online_payment_attempts WHERE status = 'succeeded' AND created_at >= ${DAY}`,
    ),
    online_payments_failed_24h: count(
      `SELECT COUNT(*) AS n FROM online_payment_attempts WHERE status = 'failed' AND created_at >= ${DAY}`,
    ),
    // The partner hub.
    partner_connections_count: count(
      'SELECT COUNT(*) AS n FROM partner_connections WHERE enabled = 1',
    ),
    partner_orders_24h: count(
      `SELECT COUNT(*) AS n FROM partner_order_meta WHERE created_at >= ${DAY}`,
    ),
    // Every row here is a push that failed and waits for a retry.
    partner_push_failed_24h: count(
      `SELECT COUNT(*) AS n FROM partner_push_queue WHERE datetime(created_at) >= ${DAY}`,
    ),
    // FloConnect: the owner's switch, from a settings row.
    connect_enabled: readConnectSettings().enabled,
    // Delivery and webhooks, the lowest priority numbers.
    delivery_jobs_24h: count(`SELECT COUNT(*) AS n FROM delivery_jobs WHERE created_at >= ${DAY}`),
    webhook_endpoints_count: count('SELECT COUNT(*) AS n FROM webhook_endpoints WHERE enabled = 1'),
    // Counters: these leave no row, so the value is the delta since the last ping.
    server_app_orders_24h: counters.server_app_orders,
    exports_24h: counters.exports,
    menu_imports_24h: counters.menu_imports,
    backups_ok_24h: countRecentBackups(),
    restores_24h: countRecentRestores(),
  };
  for (const [key, value] of Object.entries(counts)) {
    if (value === undefined) delete counts[key];
  }
  return counts as UsageFeatureCounts;
}

/**
 * The feature each activation answer comes from, as a number above zero. A feature whose source
 * this build does not have is absent, so it never reports a first use that did not happen.
 */
const FIRST_USE_COUNTS: Record<string, string[]> = {
  ai_assistant: ['ai_conversations_count'],
  ai_image: ['ai_image_messages_24h'],
  flo_connect_paired: ['connect_pairings_count'],
  ai_proposal_applied: ['ai_proposals_applied_24h'],
  gateway: ['qr_codes_count', 'channel_orders_24h'],
  online_payment: ['online_payments_ok_24h'],
  partner_hub: ['partner_connections_count', 'partner_orders_24h'],
  menu_import: ['menu_imports_24h'],
};

/** The features the given counts show in use. Presence is what counts, not the size of the number. */
export function featuresInUse(counts: UsageFeatureCounts): string[] {
  const used: string[] = [];
  for (const [feature, keys] of Object.entries(FIRST_USE_COUNTS)) {
    if (keys.some((key) => Number(counts[key]) > 0)) used.push(feature);
  }
  if (counts.connect_enabled === true) used.push('flo_connect');
  return used;
}
