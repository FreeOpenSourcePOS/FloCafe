/** Customers (delete or anonymize) and staff (delete or archive). */
import { anonymizeCustomerProfileData } from '../customer-profile';
import { eraseCouponPhone } from '../coupons';
import { eraseCustomerFromProposals } from '../ai/proposals/erase';
import { eraseCustomerFromConfirmations } from '../ai/confirmations/erase';
import type Database from 'better-sqlite3';
import {
  ANONYMIZED_CUSTOMER_NAME,
  type RemovalAction,
  type RemovalBlocker,
} from '../../../shared/removal';
import { nextTokensValidAfterTimestamp, now } from '../../db';
import { invalidateUserAuthCache } from '../../middleware/security';
import { getWalletBalance } from '../../routes/customers';
import { canModifyTargetStaff, syncRegisteredOwnerEmail } from '../../routes/staff';
import { assertAdministrationReachable } from '../authorization';
import { cloudSync } from '../cloud-sync';
import { revokeApiKeysByCreator } from '../integrations/keys';
import { revokeMcpTokensOfUser } from '../mcp/tokens';
import { RemovalError, countRows, dependencies, registerRemovalAdapter } from './engine';

const OPEN_ORDER = "status NOT IN ('completed', 'cancelled')";
const BALANCE_EPSILON = 0.005;

function blocker(
  key: RemovalBlocker['key'],
  count: number,
  actions: RemovalAction[],
  resolutions: RemovalBlocker['resolutions'] = [],
): RemovalBlocker {
  return { key, count, actions, resolutions };
}

// ── Customers ───────────────────────────────────────────────────────────────

type CustomerRow = {
  id: string;
  name: string;
  phone: string | null;
  anonymized_at: string | null;
};

function customerRow(db: Database.Database, id: string): CustomerRow | undefined {
  return db.prepare('SELECT * FROM customers WHERE id = ?').get(id) as CustomerRow | undefined;
}

registerRemovalAdapter('customer', {
  assess: ({ db }, id) => {
    const customer = customerRow(db, id);
    if (!customer) return null;
    if (customer.anonymized_at) {
      return {
        name: customer.name,
        state: 'anonymized',
        history: [],
        linked: [],
        blockers: [],
        actions: [],
      };
    }
    const history = {
      orders: countRows(db, 'SELECT COUNT(*) AS n FROM orders WHERE customer_id = ?', id),
      bills: countRows(db, 'SELECT COUNT(*) AS n FROM bills WHERE customer_id = ?', id),
      wallet_entries: countRows(
        db,
        'SELECT COUNT(*) AS n FROM loyalty_ledger WHERE customer_id = ?',
        id,
      ),
      messages: countRows(
        db,
        'SELECT COUNT(*) AS n FROM whatsapp_messages WHERE customer_id = ?',
        id,
      ),
    };
    const used = Object.values(history).some((count) => count > 0);
    const actions: RemovalAction[] = [used ? 'anonymize' : 'delete'];
    const balance = getWalletBalance(id);
    return {
      name: customer.name,
      state: 'active',
      history: dependencies(history),
      linked: [],
      blockers: [
        blocker(
          'open_orders',
          countRows(
            db,
            `SELECT COUNT(*) AS n FROM orders WHERE customer_id = ? AND ${OPEN_ORDER}`,
            id,
          ),
          ['delete', 'anonymize'],
        ),
        blocker(
          'held_orders',
          countRows(db, 'SELECT COUNT(*) AS n FROM held_orders WHERE customer_id = ?', id),
          ['delete', 'anonymize'],
          ['unlink'],
        ),
        blocker(
          'reservation',
          countRows(db, 'SELECT COUNT(*) AS n FROM tables WHERE reservation_customer_id = ?', id),
          ['delete', 'anonymize'],
          ['clear_reservation'],
        ),
        blocker(
          'wallet_balance',
          balance > BALANCE_EPSILON ? 1 : 0,
          ['delete', 'anonymize'],
          ['forfeit_balance'],
        ),
      ],
      actions,
      balance,
    };
  },
  resolve: {
    unlink: ({ db }, id) => {
      db.prepare(
        'UPDATE held_orders SET customer_id = NULL, updated_at = ? WHERE customer_id = ?',
      ).run(now(), id);
    },
    clear_reservation: ({ db }, id) => {
      db.prepare(
        `UPDATE tables SET status = 'available', reservation_customer_id = NULL, updated_at = ?
         WHERE reservation_customer_id = ?`,
      ).run(now(), id);
    },
    forfeit_balance: ({ db }, id) => {
      const balance = getWalletBalance(id);
      if (balance <= BALANCE_EPSILON) return;
      const timestamp = now();
      db.prepare(
        `INSERT INTO loyalty_ledger (customer_id, type, amount, description, created_at, updated_at)
         VALUES (?, 'debit', ?, 'Balance forfeited before customer erasure', ?, ?)`,
      ).run(id, balance, timestamp, timestamp);
    },
  },
  apply: ({ db }, id, action) => {
    const customer = customerRow(db, id)!;
    eraseCustomerFromProposals(db, id);
    eraseCustomerFromConfirmations(db, id);
    eraseCouponPhone(db, customer.phone);
    if (action === 'delete') {
      db.prepare('DELETE FROM customers WHERE id = ?').run(id);
      return { snapshot: { had_phone: Boolean(customer.phone) } };
    }
    const timestamp = now();
    db.prepare(
      `UPDATE customers SET name = ?, phone = NULL, email = NULL, country_code = NULL,
         address = NULL, notes = NULL, tag_counts = NULL, is_active = 0,
         import_batch_id = NULL, anonymized_at = ?, updated_at = ?
       WHERE id = ?`,
    ).run(ANONYMIZED_CUSTOMER_NAME, timestamp, timestamp, id);
    anonymizeCustomerProfileData(db, id);
    const deliveries = db
      .prepare(
        `UPDATE orders SET delivery_address = NULL, delivery_note = NULL, order_label = NULL, updated_at = ?
         WHERE customer_id = ?
           AND (delivery_address IS NOT NULL OR delivery_note IS NOT NULL OR order_label IS NOT NULL)`,
      )
      .run(timestamp, id).changes;
    // Message text and numbers are erased, including unlinked messages to the same phone.
    // The opt-out list keeps the number: it is what stops the store messaging it again.
    const messages = db
      .prepare(
        `UPDATE whatsapp_messages SET
           status = CASE WHEN status IN ('queued', 'seen', 'typing') THEN 'failed' ELSE status END,
           phone_e164 = '', body = '', error = NULL
         WHERE customer_id = ? OR (? IS NOT NULL AND phone_e164 = ?)`,
      )
      .run(id, customer.phone, customer.phone).changes;
    const optedOut = customer.phone
      ? db
          .prepare('UPDATE whatsapp_blocklist SET reason = NULL WHERE phone_e164 = ?')
          .run(customer.phone).changes
      : 0;
    return {
      snapshot: {
        deliveries_cleared: deliveries,
        messages_erased: messages,
        opt_out_kept: optedOut > 0,
      },
    };
  },
});

// ── Staff ───────────────────────────────────────────────────────────────────

/** Every column that attributes a record to a staff account. */
export const STAFF_ACTIVITY_COLUMNS: readonly (readonly [table: string, column: string])[] = [
  ['coupons', 'created_by'],
  ['coupon_codes', 'created_by'],
  ['coupon_redemptions', 'applied_by'],
  ['orders', 'user_id'],
  ['order_audit_log', 'actor_user_id'],
  ['order_items', 'price_overridden_by'],
  ['order_items', 'added_by'],
  ['print_logs', 'user_id'],
  ['refunds', 'created_by'],
  ['refunds', 'approved_by'],
  ['cash_sessions', 'opened_by'],
  ['cash_sessions', 'closed_by'],
  ['cash_closures', 'closed_by'],
  ['cash_drawer_movements', 'created_by'],
  ['cash_drawer_movements', 'voided_by'],
  ['expenses', 'created_by'],
  ['expenses', 'voided_by'],
  ['expense_payments', 'created_by'],
  ['expense_categories', 'created_by'],
  ['expense_categories', 'updated_by'],
  ['expense_mutations', 'actor_user_id'],
  ['inventory_movements', 'actor_user_id'],
  ['inventory_movements', 'imported_by_user_id'],
  ['inventory_movements', 'source_actor_user_id'],
  ['supply_movements', 'actor_user_id'],
  ['order_idempotency', 'user_id'],
  ['payment_idempotency', 'user_id'],
  ['refund_idempotency', 'user_id'],
  ['whatsapp_messages', 'created_by_user_id'],
  ['whatsapp_blocklist', 'blocked_by_user_id'],
  ['merchant_print_templates', 'created_by'],
  ['merchant_print_templates', 'updated_by'],
  ['notification_sounds', 'created_by'],
  ['customer_display_tokens', 'created_by'],
  ['api_keys', 'created_by'],
  ['channel_orders', 'decided_by'],
  ['table_assists', 'resolved_by'],
  ['webhook_endpoints', 'created_by'],
  ['country_packs', 'disclaimer_acknowledged_by'],
  ['tax_overrides', 'created_by_user_id'],
  ['tax_config_audit', 'actor_user_id'],
  ['audit_log', 'actor_id'],
  ['auth_audit_log', 'user_id'],
  ['authorization_audit_log', 'actor_user_id'],
  ['role_permission_overrides', 'updated_by'],
  ['user_permission_overrides', 'updated_by'],
  ['ai_conversations', 'user_id'],
  ['ai_proposals', 'user_id'],
  ['ai_batches', 'user_id'],
  ['ai_usage', 'user_id'],
  ['ai_tool_calls', 'user_id'],
  ['ai_confirmations', 'user_id'],
  ['ai_mcp_tokens', 'user_id'],
];

type StaffRow = { id: string; name: string; role: string; is_active: number };

function staffRow(db: Database.Database, id: string): StaffRow | undefined {
  return db.prepare('SELECT * FROM users WHERE id = ?').get(id) as StaffRow | undefined;
}

function authoredRecords(db: Database.Database, id: string): number {
  return STAFF_ACTIVITY_COLUMNS.reduce(
    (total, [table, column]) =>
      total +
      countRows(
        db,
        // Overrides about this account that they saved themselves do not count twice.
        table === 'user_permission_overrides'
          ? `SELECT COUNT(*) AS n FROM ${table} WHERE ${column} = ? AND user_id != ${column}`
          : `SELECT COUNT(*) AS n FROM ${table} WHERE ${column} = ?`,
        id,
      ),
    0,
  );
}

registerRemovalAdapter('staff', {
  authorize: ({ db, actorId }, id) => {
    const member = staffRow(db, id);
    if (member && !canModifyTargetStaff(actorId, member.role)) {
      throw new RemovalError(
        'removal_forbidden',
        'This account cannot change privileged staff accounts',
        403,
      );
    }
  },
  assess: ({ db, actorId }, id) => {
    const member = staffRow(db, id);
    if (!member) return null;
    const activity = authoredRecords(db, id);
    const archived = member.is_active === 0;
    const actions: RemovalAction[] = [archived ? 'restore' : 'archive'];
    if (activity === 0) actions.push('delete');
    const lastOwner =
      member.role === 'owner' &&
      !archived &&
      countRows(db, `SELECT COUNT(*) AS n FROM users WHERE role = 'owner' AND is_active = 1`) <= 1;
    return {
      name: member.name,
      state: archived ? 'archived' : 'active',
      history: dependencies({ activity }),
      linked: dependencies({
        stations: countRows(db, 'SELECT COUNT(*) AS n FROM station_users WHERE user_id = ?', id),
      }),
      blockers: [
        blocker('own_account', actorId === id ? 1 : 0, ['archive', 'delete']),
        blocker('last_owner', lastOwner ? 1 : 0, ['archive', 'delete']),
        blocker(
          'open_shift',
          countRows(
            db,
            `SELECT COUNT(*) AS n FROM cash_sessions WHERE opened_by = ? AND status = 'open'`,
            id,
          ),
          ['archive', 'delete'],
        ),
      ],
      actions,
    };
  },
  apply: ({ db }, id, action) => {
    const member = staffRow(db, id)!;
    if (action !== 'restore') {
      assertAdministrationReachable(db, {
        kind: 'user_state',
        userId: id,
        role: member.role as never,
        isActive: false,
      });
    }
    if (action === 'delete') {
      db.prepare('DELETE FROM station_users WHERE user_id = ?').run(id);
      db.prepare('DELETE FROM user_permission_overrides WHERE user_id = ?').run(id);
      db.prepare('DELETE FROM user_menu_access WHERE user_id = ?').run(id);
      db.prepare('DELETE FROM users WHERE id = ?').run(id);
    } else if (action === 'archive') {
      db.prepare(
        'UPDATE users SET is_active = 0, tokens_valid_after = ?, updated_at = ? WHERE id = ?',
      ).run(nextTokensValidAfterTimestamp(), now(), id);
      revokeApiKeysByCreator(id, db);
      revokeMcpTokensOfUser(id);
    } else {
      db.prepare('UPDATE users SET is_active = 1, updated_at = ? WHERE id = ?').run(now(), id);
    }
    const ownerEmailSynced = member.role === 'owner' && syncRegisteredOwnerEmail(db);
    return {
      snapshot: { role: member.role },
      afterCommit: () => {
        invalidateUserAuthCache(id);
        if (!ownerEmailSynced) return;
        try {
          cloudSync.refreshRegistrationProfile();
        } catch {
          // The cloud profile refresh is best-effort.
        }
      },
    };
  },
  listArchived: (db) =>
    db
      .prepare(
        `SELECT id, name, role AS detail FROM users WHERE is_active = 0
         ORDER BY updated_at DESC, name`,
      )
      .all() as { id: string; name: string; detail: string | null }[],
});
