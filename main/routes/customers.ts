import { Router, Request, Response } from 'express';
import { applyImportedProfile, parseImportedProfile } from '../services/customer-profile';
import expressRateLimit from 'express-rate-limit';
import { isAllowedPrivateIp } from '../middleware/security';
import { randomUUID } from 'crypto';
import { getDatabase, now, getSettingValue, withTxn } from '../db';
import { requirePermission } from '../services/authorization';
import { cloudSync } from '../services/cloud-sync';
import { serializeOperationFailure } from '../lib/operation-failure';
import { parsePhoneE164, stripPhoneDigits } from '../lib/phone';
import { listCustomersWithStats } from '../services/customer-list';
import { CsvImportError } from '../lib/csv';
import { parseCustomerCsv } from '../lib/customer-csv';
import type { CustomerCsvImportResult } from '../../shared/customer-csv';
import { isValidEmail } from './auth';
import { validateCustomerAddress } from './orders-validation';
import { TERMINAL_ITEM_STATUSES } from '../../shared/order-item-status';
import { ACTIVE_CATEGORIES_CTE_CLAUSES } from './categories';
import { recordAudit } from '../services/audit-log';
import { emitDomainEvent } from '../services/domain-events';
import {
  CustomerInputError,
  INSERT_CUSTOMER_SQL,
  createCustomerRecord,
  findCustomerByCanonicalOrLegacyPhone,
  updateCustomerRecord,
} from '../services/customer-writes';

export function parseCustomer(c: any): any {
  if (!c) return c;
  return {
    ...c,
    tag_counts: c.tag_counts
      ? (() => {
          try {
            return JSON.parse(c.tag_counts);
          } catch {
            return null;
          }
        })()
      : null,
  };
}

const router = Router();
const customerReadRateLimit = expressRateLimit({
  windowMs: 60 * 1000,
  limit: 120,
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req: Request) => isAllowedPrivateIp(req.ip || req.socket.remoteAddress || ''),
});
const configuredCustomerWriteLimit = Number.parseInt(
  process.env.FLO_CUSTOMER_WRITE_RATE_LIMIT_MAX || '',
  10,
);
const customerWriteRateLimit = expressRateLimit({
  windowMs: 60 * 1000,
  limit:
    Number.isFinite(configuredCustomerWriteLimit) && configuredCustomerWriteLimit > 0
      ? configuredCustomerWriteLimit
      : 60,
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req: Request) => isAllowedPrivateIp(req.ip || req.socket.remoteAddress || ''),
});

function captureCustomerPaginationRejection(): void {
  const failure = serializeOperationFailure({
    capture_point: 'fc.backend.customer.list.pagination_invalid',
    outcome: 'not_applied',
  });
  try {
    if (failure) cloudSync.captureOperationFailure(failure);
  } catch {
    // Diagnostics cannot change customer query validation.
  }
}

function invalidPhonePredicate(alias = ''): string {
  const prefix = alias ? `${alias}.` : '';
  return `${prefix}is_active = 1 AND ${prefix}phone IS NOT NULL AND ${prefix}phone != '' AND ${prefix}phone != '+' || ${prefix}phone_digits`;
}

export function getWalletBalance(customerId: string | number | null): number {
  if (!customerId) return 0;
  const db = getDatabase();
  const credits = db
    .prepare(`
    SELECT COALESCE(SUM(amount), 0) as total FROM loyalty_ledger
    WHERE customer_id = ? AND type = 'credit'
  `)
    .get(customerId) as { total: number };

  const debits = db
    .prepare(`
    SELECT COALESCE(SUM(amount), 0) as total FROM loyalty_ledger
    WHERE customer_id = ? AND type = 'debit'
  `)
    .get(customerId) as { total: number };

  return Math.max(0, credits.total - debits.total);
}

export const CUSTOMER_TOP_ITEMS_LIMIT = 5;

export interface CustomerTopItem {
  product_id: string;
  product_name: string;
  total_quantity: number;
  order_count: number;
  available: boolean;
}

/**
 * Customer's top bought products on completed orders (grouped by product, terminal items excluded).
 * Excludes orders whose bills were all refunded; `available` mirrors the POS catalog filter.
 */
export function getCustomerTopItems(
  db: ReturnType<typeof getDatabase>,
  customerId: string,
  limit: number = CUSTOMER_TOP_ITEMS_LIMIT,
): CustomerTopItem[] {
  const terminalPlaceholders = TERMINAL_ITEM_STATUSES.map(() => '?').join(', ');
  const rows = db
    .prepare(`
    WITH RECURSIVE ${ACTIVE_CATEGORIES_CTE_CLAUSES},
    sale_lines AS (
      SELECT oi.id, oi.order_id, oi.product_id, oi.quantity
      FROM order_items oi
      JOIN orders o ON o.id = oi.order_id
      WHERE o.customer_id = ?
        AND o.status = 'completed'
        AND (oi.status IS NULL OR oi.status NOT IN (${terminalPlaceholders}))
        AND oi.quantity > 0
        AND NOT (
          EXISTS (SELECT 1 FROM bills b WHERE b.order_id = o.id)
          AND NOT EXISTS (SELECT 1 FROM bills b WHERE b.order_id = o.id AND COALESCE(b.payment_status, '') != 'refunded')
        )
    ),
    product_totals AS (
      SELECT product_id,
        SUM(quantity) AS total_quantity,
        COUNT(DISTINCT order_id) AS order_count,
        MAX(id) AS latest_line_id
      FROM sale_lines
      GROUP BY product_id
    )
    SELECT t.product_id,
      COALESCE(p.name, latest.product_name) AS product_name,
      t.total_quantity,
      t.order_count,
      CASE WHEN p.id IS NOT NULL AND p.deleted_at IS NULL AND p.is_active = 1
        AND (NULLIF(TRIM(p.category_id), '') IS NULL OR c.id IN (SELECT id FROM active_categories)) THEN 1 ELSE 0 END AS available
    FROM product_totals t
    JOIN order_items latest ON latest.id = t.latest_line_id
    LEFT JOIN products p ON p.id = t.product_id
    LEFT JOIN categories c ON c.id = p.category_id AND c.deleted_at IS NULL
    ORDER BY t.total_quantity DESC,
      t.order_count DESC,
      COALESCE(p.name, latest.product_name) COLLATE NOCASE ASC,
      t.product_id ASC
    LIMIT ?
  `)
    .all(String(customerId), ...TERMINAL_ITEM_STATUSES, limit) as Array<
    Omit<CustomerTopItem, 'available'> & { available: number }
  >;

  return rows.map((row) => ({
    product_id: String(row.product_id),
    product_name: row.product_name,
    total_quantity: Number(row.total_quantity),
    order_count: Number(row.order_count),
    available: row.available === 1,
  }));
}

// Cleanup endpoint: delete all customers with null IDs - must be before /:id
router.delete(
  '/admin/cleanup',
  customerWriteRateLimit,
  requirePermission('customers.cleanup'),
  (req: Request, res: Response) => {
    try {
      const db = getDatabase();
      const result = withTxn(() => {
        const outcome = db.prepare('DELETE FROM customers WHERE id IS NULL').run();
        if (outcome.changes > 0) {
          recordAudit({
            action: 'customer.repaired',
            details: { operation: 'remove_null_ids', customer_count: outcome.changes },
            events: null,
          });
        }
        return outcome;
      });
      res.json({ message: `Deleted ${result.changes} customers with null IDs` });
    } catch (error: any) {
      res.locals.postHogError = error;
      console.error('[API] Internal error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },
);

router.post(
  '/admin/repair-phones',
  customerWriteRateLimit,
  requirePermission('customers.maintenance'),
  (req: Request, res: Response) => {
    try {
      const db = getDatabase();
      const tenantCountry = getSettingValue('country') || '';
      const customers = db
        .prepare(`
      SELECT id, phone, country_code
      FROM customers
      WHERE ${invalidPhonePredicate()}
    `)
        .all() as Array<{ id: string; phone: string; country_code: string | null }>;

      let normalizedCount = 0;
      let unparseableCount = 0;
      let conflictedCount = 0;

      withTxn(() => {
        for (const c of customers) {
          const parsed = parsePhoneE164(c.phone, tenantCountry);
          if (parsed) {
            const phoneDigits = stripPhoneDigits(parsed.e164);
            const conflict = db
              .prepare('SELECT id FROM customers WHERE phone_digits = ? AND id != ?')
              .get(phoneDigits, c.id) as any;
            if (conflict) {
              conflictedCount++;
            } else {
              db.prepare(
                'UPDATE customers SET phone = ?, country_code = ?, updated_at = ? WHERE id = ?',
              ).run(parsed.e164, parsed.countryCode, now(), c.id);
              emitDomainEvent('customer.updated', {
                entity_type: 'customer',
                entity_id: String(c.id),
              });
              normalizedCount++;
            }
          } else {
            unparseableCount++;
          }
        }
        if (normalizedCount > 0) {
          recordAudit({
            action: 'customer.repaired',
            details: { operation: 'normalize_phones', customer_count: normalizedCount },
            events: null,
          });
        }
      });

      res.json({
        totalScanned: customers.length,
        normalizedCount,
        unparseableCount,
        conflictedCount,
      });
    } catch (error: any) {
      res.locals.postHogError = error;
      console.error('[API] Internal error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },
);

router.get(
  '/alerts',
  customerReadRateLimit,
  requirePermission('customers.view'),
  (req: Request, res: Response) => {
    try {
      const db = getDatabase();
      const result = db
        .prepare(`
      SELECT COUNT(*) as count 
      FROM customers 
      WHERE ${invalidPhonePredicate()}
    `)
        .get() as { count: number };

      res.json({ invalidPhonesCount: result.count });
    } catch (error: any) {
      res.locals.postHogError = error;
      console.error('[API] Internal error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },
);

router.get(
  '/',
  customerReadRateLimit,
  requirePermission('customers.view'),
  (req: Request, res: Response) => {
    try {
      const db = getDatabase();
      const search = req.query.search ? String(req.query.search || '').trim() : '';
      const sortField = (req.query.sort as string) || 'name';
      const sortOrder = (req.query.order as string) === 'desc' ? 'desc' : 'asc';
      let limit = 200; // Default to 200 customers when per_page is omitted.
      if (req.query.per_page !== undefined) {
        const rawPerPage = String(req.query.per_page).trim();
        if (!/^\d+$/.test(rawPerPage)) {
          captureCustomerPaginationRejection();
          return res
            .status(400)
            .json({ error: 'Invalid per_page parameter. Must be a positive integer.' });
        }
        const parsed = parseInt(rawPerPage, 10);
        if (!Number.isFinite(parsed) || parsed <= 0) {
          captureCustomerPaginationRejection();
          return res
            .status(400)
            .json({ error: 'Invalid per_page parameter. Must be a positive integer.' });
        }
        limit = Math.min(parsed, 500);
      }

      const customers = listCustomersWithStats(db, {
        search,
        extraPredicate:
          req.query.filter === 'invalid_phones' ? invalidPhonePredicate('c') : undefined,
        sort: sortField,
        order: sortOrder,
        limit,
      });
      res.json({ data: customers });
    } catch (error: any) {
      res.locals.postHogError = error;
      console.error('[API] Internal error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },
);

router.get(
  '/:id',
  customerReadRateLimit,
  requirePermission('customers.view'),
  (req: Request, res: Response) => {
    try {
      const db = getDatabase();
      const customerRaw = db.prepare('SELECT * FROM customers WHERE id = ?').get(req.params.id);
      if (!customerRaw) {
        return res.status(404).json({ error: 'Customer not found' });
      }
      const customer = parseCustomer(customerRaw);

      const walletBalance = getWalletBalance(req.params.id as string);
      const loyaltyHistory = db
        .prepare(`
      SELECT * FROM loyalty_ledger WHERE customer_id = ? ORDER BY created_at DESC LIMIT 50
    `)
        .all(req.params.id);

      const recentOrders = db
        .prepare(`
      SELECT * FROM orders WHERE customer_id = ? ORDER BY created_at DESC LIMIT 10
    `)
        .all(req.params.id);

      res.json({ customer: { ...customer, walletBalance, loyaltyHistory, recentOrders } });
    } catch (error: any) {
      res.locals.postHogError = error;
      console.error('[API] Internal error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },
);

router.get(
  '/:id/wallet',
  customerReadRateLimit,
  requirePermission('customers.view'),
  (req: Request, res: Response) => {
    try {
      const db = getDatabase();
      const customerId = req.params.id as string;
      const customer = db.prepare('SELECT * FROM customers WHERE id = ?').get(customerId);
      if (!customer) {
        return res.status(404).json({ error: 'Customer not found' });
      }

      const balance = getWalletBalance(customerId);
      const transactions = db
        .prepare(`
      SELECT * FROM loyalty_ledger WHERE customer_id = ? ORDER BY created_at DESC LIMIT 100
    `)
        .all(customerId);

      const bills = db
        .prepare(`
      SELECT
        b.id, b.bill_number, b.total, b.payment_status, b.paid_at, b.created_at,
        COALESCE((SELECT SUM(amount) FROM loyalty_ledger WHERE bill_id = b.id AND type = 'credit'), 0) as points_earned,
        COALESCE((SELECT SUM(amount) FROM loyalty_ledger WHERE bill_id = b.id AND type = 'debit'), 0) as points_redeemed
      FROM bills b
      WHERE b.customer_id = ? AND b.payment_status = 'paid'
      ORDER BY COALESCE(b.paid_at, b.created_at) DESC
      LIMIT 100
    `)
        .all(customerId);

      const totals = db
        .prepare(`
      SELECT
        COALESCE((SELECT SUM(total) FROM bills WHERE customer_id = ? AND payment_status = 'paid'), 0) as total_spent,
        COALESCE((SELECT SUM(amount) FROM loyalty_ledger WHERE customer_id = ? AND type = 'credit'), 0) as total_points_earned,
        COALESCE((SELECT SUM(amount) FROM loyalty_ledger WHERE customer_id = ? AND type = 'debit'
          AND NOT (bill_id IS NULL AND COALESCE(description, '') LIKE 'Cashback reversal on bill %')), 0) as total_points_redeemed
    `)
        .get(customerId, customerId, customerId) as {
        total_spent: number;
        total_points_earned: number;
        total_points_redeemed: number;
      };

      res.json({
        balance,
        transactions,
        bills,
        summary: {
          totalSpent: totals.total_spent,
          totalPointsEarned: totals.total_points_earned,
          totalPointsRedeemed: totals.total_points_redeemed,
        },
      });
    } catch (error: any) {
      res.locals.postHogError = error;
      console.error('[API] Internal error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },
);

router.get(
  '/:id/top-items',
  customerReadRateLimit,
  requirePermission('customers.view'),
  (req: Request, res: Response) => {
    try {
      const db = getDatabase();
      const customerId = req.params.id as string;
      const customer = db.prepare('SELECT id FROM customers WHERE id = ?').get(customerId);
      if (!customer) {
        return res.status(404).json({ error: 'Customer not found' });
      }
      res.json({ items: getCustomerTopItems(db, customerId) });
    } catch (error) {
      res.locals.postHogError = error;
      console.error('[API] Internal error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },
);

router.post(
  '/import-csv',
  customerWriteRateLimit,
  requirePermission('customers.create'),
  (req: Request, res: Response) => {
    try {
      const records = parseCustomerCsv(req.body?.csv);
      const db = getDatabase();
      const tenantCountry = getSettingValue('country') || '';
      const insert = db.prepare(INSERT_CUSTOMER_SQL);
      const markBatch = db.prepare('UPDATE customers SET import_batch_id = ? WHERE id = ?');
      const batchId = `import-${randomUUID()}`;
      const result = db
        .transaction(() => {
          const counts: CustomerCsvImportResult = { created: 0, skipped: 0, invalid: 0 };
          const knownEmails = new Set<string>();
          for (const row of db
            .prepare("SELECT email FROM customers WHERE email IS NOT NULL AND email != ''")
            .iterate() as Iterable<{ email: string }>) {
            const emailKey = row.email.trim().toLowerCase();
            if (emailKey) knownEmails.add(emailKey);
          }
          const timestamp = now();
          for (const { name, phone, email, address, notes, profile } of records) {
            const importedProfile = parseImportedProfile(profile);
            const parsedPhone = phone ? parsePhoneE164(phone, tenantCountry) : null;
            if (
              !name ||
              (!phone && !email) ||
              (phone && !parsedPhone) ||
              (email && !isValidEmail(email)) ||
              !importedProfile
            ) {
              counts.invalid++;
              continue;
            }
            try {
              validateCustomerAddress(db, address);
            } catch (error: unknown) {
              if (
                (error as { diagnosticCode?: string }).diagnosticCode !==
                'CUSTOMER_ADDRESS_TOO_LONG'
              ) {
                throw error;
              }
              counts.invalid++;
              continue;
            }
            const emailKey = email.toLowerCase();
            if (
              knownEmails.has(emailKey) ||
              (parsedPhone && findCustomerByCanonicalOrLegacyPhone(db, parsedPhone.e164, phone))
            ) {
              counts.skipped++;
              continue;
            }
            const importedId = `cust-${randomUUID()}`;
            insert.run(
              importedId,
              parsedPhone?.e164 ?? null,
              name,
              email || null,
              parsedPhone?.countryCode ?? null,
              address,
              notes,
              timestamp,
              timestamp,
            );
            markBatch.run(batchId, importedId);
            applyImportedProfile(db, importedId, importedProfile);
            if (emailKey) knownEmails.add(emailKey);
            emitDomainEvent('customer.created', {
              entity_type: 'customer',
              entity_id: importedId,
            });
            counts.created++;
          }
          recordAudit({
            action: 'customer.imported',
            details: { ...counts, import_batch_id: counts.created ? batchId : null },
            events: null,
          });
          return counts;
        })
        .immediate();
      return res.json(result);
    } catch (error: unknown) {
      if (error instanceof CsvImportError) return res.status(400).json({ error: error.message });
      return res.status(500).json({ error: 'Failed to import customers' });
    }
  },
);

router.post(
  '/',
  customerWriteRateLimit,
  requirePermission('customers.create'),
  (req: Request, res: Response) => {
    try {
      const db = getDatabase();
      const { id } = createCustomerRecord(db, req.body, { reactivateInactive: true });
      const customer = db.prepare('SELECT * FROM customers WHERE id = ?').get(id);
      res.status(201).json({ customer });
    } catch (error: any) {
      if (error instanceof CustomerInputError) {
        return res.status(error.status).json({ error: error.message, message: error.message });
      }
      res.locals.postHogError = error;
      console.error('[Customer POST error]', error);
      res
        .status(500)
        .json({ error: 'Failed to create customer', message: 'Failed to create customer' });
    }
  },
);

router.put(
  '/:id',
  customerWriteRateLimit,
  requirePermission('customers.edit'),
  (req: Request, res: Response) => {
    try {
      const customer = updateCustomerRecord(getDatabase(), String(req.params.id), req.body);
      res.json({ customer });
    } catch (error: any) {
      if (error instanceof CustomerInputError) {
        return res.status(error.status).json({ error: error.message });
      }
      res.locals.postHogError = error;
      console.error('[API] Internal error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },
);

export const customerRoutes = router;
