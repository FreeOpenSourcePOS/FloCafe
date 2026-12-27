/** Clears practice sales before opening day while keeping the store's setup. */
import * as path from 'node:path';
import type Database from 'better-sqlite3';
import {
  createBackupUnlocked,
  getDatabase,
  now,
  throwIfDatabaseMaintenanceAborted,
  withDatabaseMaintenanceLock,
} from '../db';
import type { TestDataPurgeImpact } from '../../shared/test-data-purge';
import { recordAudit, type AuditActor } from './audit-log';

/** Children come before their parents. A new table must be listed here or in the test's kept list. */
export const PURGED_TABLES = [
  'order_item_addons',
  'coupon_redemptions',
  'kot_print_failures',
  'order_drive_through',
  'order_audit_log',
  'bill_items',
  'refunds',
  'refund_idempotency',
  'payment_idempotency',
  'payment_transaction_refs',
  'payment_transaction_ref_conflicts',
  'print_logs',
  'whatsapp_message_attempts',
  'whatsapp_messages',
  'loyalty_ledger',
  'bills',
  'retired_bill_numbers',
  'order_items',
  'order_idempotency',
  'integration_order_origins',
  'integration_idempotency',
  'delivery_job_events',
  'delivery_jobs',
  'partner_rider_cash_movements',
  'partner_rider_cash',
  'orders',
  'held_orders',
  'partner_order_money',
  'partner_order_meta',
  'partner_pending_orders',
  'online_payment_attempts',
  'online_payment_events',
  'channel_orders',
  'expense_payments',
  'expense_mutations',
  'expenses',
  'cash_drawer_movements',
  'cash_closure_reviews',
  'cash_sessions',
  'cash_closures',
  'inventory_movements',
  'supply_movements',
  'table_assists',
  'cloud_sync_outbox',
  'sequences',
] as const;

/** Sales events by type prefix. Menu, customer and staff events stay, so integrations keep syncing. */
const PURGED_EVENT_PREFIXES = [
  'order.',
  'kitchen.',
  'bill.',
  'refund.',
  'channel_order.',
  'payment.',
  'shift.',
  'cash.',
  'inventory.',
  'table.assist',
  'table.bill_requested',
  'table.status_changed',
] as const;

/** A provider can still report on these, and that report needs the local payment row. */
export class OnlinePaymentsOpenError extends Error {
  readonly statusCode = 409;

  constructor() {
    super('An online payment or refund is still in progress. Try again when it has finished.');
  }
}

function assertNoOpenOnlinePayments(db: Database.Database): void {
  const open = db
    .prepare(
      `SELECT 1 FROM online_payment_attempts
       WHERE (status = 'pending' AND provider_id NOT LIKE 'manual:%')
          OR (status = 'needs_attention' AND last_error = 'refund_pending')
       LIMIT 1`,
    )
    .get();
  if (open) throw new OnlinePaymentsOpenError();
}

function deleteSalesEvents(db: Database.Database): void {
  for (const prefix of PURGED_EVENT_PREFIXES) {
    db.prepare('DELETE FROM webhook_deliveries WHERE substr(event_type, 1, ?) = ?').run(
      prefix.length,
      prefix,
    );
    db.prepare('DELETE FROM integration_events WHERE substr(type, 1, ?) = ?').run(
      prefix.length,
      prefix,
    );
  }
}

function count(db: Database.Database, table: string): number {
  return (db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
}

export function getTestDataPurgeImpact(db: Database.Database = getDatabase()): TestDataPurgeImpact {
  return {
    orders: count(db, 'orders'),
    bills: count(db, 'bills'),
    first_order_at: (
      db.prepare('SELECT MIN(created_at) AS at FROM orders').get() as {
        at: string | null;
      }
    ).at,
  };
}

/** Restores reject stock that no ledger row explains, so each kept count gets an opening balance. */
function writeOpeningBalances(db: Database.Database, actorUserId: string, stamp: string): void {
  const reason = 'Opening balance';
  db.prepare(
    `INSERT INTO inventory_movements (
       product_id, variant_id, addon_id, quantity_delta, movement_type, reference_type,
       reference_id, reason, actor_user_id, stock_after, created_at
     )
     SELECT product_id, variant_id, addon_id, stock, 'adjustment', 'opening_balance',
            COALESCE(variant_id, addon_id, product_id), ?, ?, stock, ?
     FROM (
       SELECT id AS product_id, NULL AS variant_id, NULL AS addon_id, stock_quantity AS stock
       FROM products
       UNION ALL
       SELECT product_id, id, NULL, stock_quantity FROM product_variants
       UNION ALL
       SELECT NULL, NULL, id, stock_quantity FROM addons
     )
     WHERE stock IS NOT NULL AND stock <> 0`,
  ).run(reason, actorUserId, stamp);
  db.prepare(
    `INSERT INTO supply_movements (
       supply_id, quantity_delta, movement_type, unit, stock_after, unit_cost_after,
       reason, actor_user_id, reference_type, reference_id, created_at
     )
     SELECT id, stock_quantity, 'adjustment', base_unit, stock_quantity, unit_cost,
            ?, ?, 'opening_balance', id, ?
     FROM supplies WHERE stock_quantity <> 0`,
  ).run(reason, actorUserId, stamp);
}

function purgeTransactions(db: Database.Database, actorUserId: string): void {
  const stamp = now();
  for (const table of PURGED_TABLES) db.prepare(`DELETE FROM ${table}`).run();
  // Menu and store-hours pushes in this queue are setup, not sales.
  db.prepare("DELETE FROM partner_push_queue WHERE kind IN ('status', 'webhook')").run();
  deleteSalesEvents(db);
  // QR and channel order numbers count in a setting, not in `sequences`.
  db.prepare("DELETE FROM settings WHERE key = 'channel_order_seq'").run();
  writeOpeningBalances(db, actorUserId, stamp);
  db.prepare('UPDATE customers SET tag_counts = NULL WHERE tag_counts IS NOT NULL').run();
  db.prepare(
    `UPDATE tables SET status = 'available', reservation_customer_id = NULL, updated_at = ?
     WHERE status <> 'available' OR reservation_customer_id IS NOT NULL`,
  ).run(stamp);
}

/** Takes a recovery backup, then clears every transaction in one database transaction. */
export async function purgeTestData(
  actor: AuditActor & { id: string },
  signal?: AbortSignal,
): Promise<{ backupPath: string; cleared: TestDataPurgeImpact }> {
  return withDatabaseMaintenanceLock(async (maintenanceSignal) => {
    assertNoOpenOnlinePayments(getDatabase());
    const { path: backupPath } = await createBackupUnlocked(undefined, maintenanceSignal);
    throwIfDatabaseMaintenanceAborted(maintenanceSignal);
    const db = getDatabase();
    const cleared = db.transaction(() => {
      assertNoOpenOnlinePayments(db);
      const impact = getTestDataPurgeImpact(db);
      purgeTransactions(db, actor.id);
      recordAudit({
        action: 'database.cleared',
        actor,
        details: { ...impact, backup: path.basename(backupPath) },
        db,
      });
      return impact;
    })();
    return { backupPath, cleared };
  }, signal);
}
