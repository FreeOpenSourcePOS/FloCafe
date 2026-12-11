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
import { CsvImportError } from '../lib/csv';
import { parseCustomerCsv } from '../lib/customer-csv';
import type { CustomerCsvImportResult } from '../../shared/customer-csv';
import { isValidEmail } from './auth';
import { validateCustomerAddress } from './orders-validation';
import { TERMINAL_ITEM_STATUSES } from '../../shared/order-item-status';
import { ACTIVE_CATEGORIES_CTE_CLAUSES } from './categories';
import { recordAudit } from '../services/audit-log';
import { emitDomainEvent } from '../services/domain-events';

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
const INSERT_CUSTOMER_SQL = `
  INSERT INTO customers (id, phone, name, email, country_code, address, notes, created_at, updated_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
`;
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

function captureCustomerValidation(
  capturePoint: 'fc.backend.customer.create.validation' | 'fc.backend.customer.update.validation',
  validationCode: 'name_required' | 'phone_invalid' | 'address_invalid',
): void {
  const failure = serializeOperationFailure({
    capture_point: capturePoint,
    outcome: 'not_applied',
    facts: { validation_code: validationCode },
  });
  try {
    if (failure) cloudSync.captureOperationFailure(failure);
  } catch {
    // Diagnostics cannot change customer validation responses.
  }
}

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

function findCustomerByCanonicalOrLegacyPhone(
  db: ReturnType<typeof getDatabase>,
  finalPhone: string,
  originalPhone: string,
): any {
  const canonicalDigits = stripPhoneDigits(finalPhone);
  const legacyDigits = stripPhoneDigits(originalPhone);
  const candidates = Array.from(new Set([canonicalDigits, legacyDigits].filter(Boolean)));

  if (candidates.length === 0) return null;
  return db
    .prepare(`
    SELECT *
    FROM customers
    WHERE phone_digits IN (${candidates.map(() => '?').join(',')})
    ORDER BY is_active DESC, created_at ASC, id ASC
    LIMIT 1
  `)
    .get(...candidates);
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
      // Aggregate customer order and wallet stats using CTEs and indexes.
      let query = `
      WITH order_stats AS (
        SELECT customer_id,
          COUNT(*) AS visits_count,
          COALESCE(SUM(total), 0) AS total_spent,
          MAX(created_at) AS last_visit_at
        FROM orders
        WHERE customer_id IS NOT NULL
        GROUP BY customer_id
      ),
      ledger_credits AS (
        SELECT customer_id, COALESCE(SUM(amount), 0) AS credits
        FROM loyalty_ledger
        WHERE type = 'credit'
        GROUP BY customer_id
      ),
      ledger_debits AS (
        SELECT customer_id, COALESCE(SUM(amount), 0) AS debits
        FROM loyalty_ledger
        WHERE type = 'debit'
        GROUP BY customer_id
      )
      SELECT c.*,
        COALESCE(os.visits_count, 0) as visits_count,
        COALESCE(os.total_spent, 0) as total_spent,
        MAX(0, COALESCE(lc.credits, 0) - COALESCE(ld.debits, 0)) as wallet_balance,
        os.last_visit_at
      FROM customers c
      LEFT JOIN order_stats os ON os.customer_id = c.id
      LEFT JOIN ledger_credits lc ON lc.customer_id = c.id
      LEFT JOIN ledger_debits ld ON ld.customer_id = c.id
      WHERE c.is_active = 1
    `;
      const params: any[] = [];
      const phoneDigitsSearch = `REPLACE(c.phone_digits, '/', '')`;

      if (req.query.search) {
        const rawSearch = String(req.query.search || '').trim();
        const digitsSearch = stripPhoneDigits(rawSearch);
        const isPhoneLikeSearch = digitsSearch.length > 0 && !/\p{L}/u.test(rawSearch);
        const search = `%${rawSearch}%`;

        if (isPhoneLikeSearch) {
          const tenantCountry = getSettingValue('country') || '';
          const parsedPhone = parsePhoneE164(rawSearch, tenantCountry);
          const e164Digits = parsedPhone ? stripPhoneDigits(parsedPhone.e164) : '';
          if (e164Digits && e164Digits !== digitsSearch) {
            query += ` AND (c.name LIKE ? OR ${phoneDigitsSearch} LIKE ? OR ${phoneDigitsSearch} LIKE ? OR c.email LIKE ?)`;
            params.push(search, `%${digitsSearch}%`, `%${e164Digits}%`, search);
          } else {
            query += ` AND (c.name LIKE ? OR ${phoneDigitsSearch} LIKE ? OR c.email LIKE ?)`;
            params.push(search, `%${digitsSearch}%`, search);
          }
        } else {
          query += ' AND (c.name LIKE ? OR c.email LIKE ?)';
          params.push(search, search);
        }
      }

      if (req.query.filter === 'invalid_phones') {
        query += ` AND (${invalidPhonePredicate('c')})`;
      }

      const sortField = (req.query.sort as string) || 'name';
      const sortOrder = (req.query.order as string) === 'desc' ? 'DESC' : 'ASC';

      const allowedSortFields: Record<string, string> = {
        name: 'c.name COLLATE NOCASE',
        phone: 'c.phone_digits',
        visits: 'visits_count',
        spent: 'total_spent',
        loyalty: 'wallet_balance',
        last_visit: 'last_visit_at',
      };

      const orderBy = allowedSortFields[sortField] || 'c.name COLLATE NOCASE';
      query += ` ORDER BY ${orderBy} ${sortOrder}`;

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
        const limit = Math.min(parsed, 500);
        query += ` LIMIT ${limit}`;
      } else {
        // Default to 200 customers when per_page is omitted.
        query += ` LIMIT 200`;
      }

      const customers = db.prepare(query).all(...params);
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
      const { phone, name, email, address, notes, country_code } = req.body;

      if (!name || !name.trim()) {
        captureCustomerValidation('fc.backend.customer.create.validation', 'name_required');
        return res.status(400).json({ error: 'Name is required', message: 'Name is required' });
      }

      const db = getDatabase();

      // The delivery slip prints the address in full, so an over-long address is
      // refused on the way in rather than on a courier's paper.
      try {
        validateCustomerAddress(
          db,
          address === undefined || address === null ? null : String(address),
        );
      } catch (err: unknown) {
        captureCustomerValidation('fc.backend.customer.create.validation', 'address_invalid');
        return res
          .status(400)
          .json({ error: err instanceof Error ? err.message : 'Invalid address' });
      }

      const originalPhone = phone ? String(phone).trim() : '';
      let finalPhone = originalPhone || null;
      let finalCountryCode = country_code ? String(country_code).trim() : null;

      if (finalPhone) {
        const tenantCountry = getSettingValue('country') || '';
        const parsed = parsePhoneE164(finalPhone, tenantCountry);
        if (!parsed) {
          captureCustomerValidation('fc.backend.customer.create.validation', 'phone_invalid');
          const invalidPhoneMsg =
            'Phone number is not valid. Use international format (e.g. +919876543210).';
          return res.status(400).json({
            error: invalidPhoneMsg,
            message: invalidPhoneMsg,
          });
        }
        finalPhone = parsed.e164;
        finalCountryCode = parsed.countryCode;

        const existing = findCustomerByCanonicalOrLegacyPhone(db, finalPhone, originalPhone);
        if (existing) {
          if (existing.is_active === 0) {
            withTxn(() => {
              db.prepare(`
              UPDATE customers SET
                phone = ?,
                name = ?,
                email = ?,
                country_code = ?,
                address = ?,
                notes = ?,
                is_active = 1,
                updated_at = ?
              WHERE id = ?
            `).run(
                finalPhone,
                String(name).trim(),
                email ? String(email).trim() : null,
                finalCountryCode,
                address ? String(address).trim() : null,
                notes ? String(notes).trim() : null,
                now(),
                existing.id,
              );
              recordAudit({
                action: 'customer.created',
                entityId: String(existing.id),
                details: { reactivated: true },
              });
            });
            const customer = db.prepare('SELECT * FROM customers WHERE id = ?').get(existing.id);
            return res.status(201).json({ customer });
          } else {
            const failure = serializeOperationFailure({
              capture_point: 'fc.backend.customer.duplicate_phone',
              outcome: 'not_applied',
            });
            try {
              if (failure) cloudSync.captureOperationFailure(failure);
            } catch {
              // Diagnostics cannot change the duplicate-customer response.
            }
            const duplicatePhoneMsg = 'Customer with this phone already exists';
            return res.status(409).json({
              error: duplicatePhoneMsg,
              message: duplicatePhoneMsg,
            });
          }
        }
      }

      const id = `cust-${randomUUID()}`;
      const timestamp = now();
      withTxn(() => {
        db.prepare(INSERT_CUSTOMER_SQL).run(
          id,
          finalPhone,
          String(name).trim(),
          email ? String(email).trim() : null,
          finalCountryCode,
          address ? String(address).trim() : null,
          notes ? String(notes).trim() : null,
          timestamp,
          timestamp,
        );
        recordAudit({ action: 'customer.created', entityId: id });
      });

      const customer = db.prepare('SELECT * FROM customers WHERE id = ?').get(id);
      res.status(201).json({ customer });
    } catch (error: any) {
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
      const { phone, name, email, address, notes, country_code } = req.body;
      const db = getDatabase();

      const customer = db.prepare('SELECT * FROM customers WHERE id = ?').get(req.params.id) as any;
      if (!customer) {
        return res.status(404).json({ error: 'Customer not found' });
      }
      if (customer.anonymized_at) {
        return res
          .status(409)
          .json({ error: 'This customer was anonymized and can no longer be edited' });
      }

      let finalPhone: string | null = customer.phone;
      let finalCountryCode: string | null = customer.country_code;

      if (phone !== undefined) {
        if (phone === null || String(phone).trim() === '') {
          finalPhone = null;
          finalCountryCode = null;
        } else {
          const tenantCountry = getSettingValue('country') || '';
          const parsed = parsePhoneE164(String(phone).trim(), tenantCountry);
          if (!parsed) {
            captureCustomerValidation('fc.backend.customer.update.validation', 'phone_invalid');
            return res.status(400).json({
              error: 'Phone number is not valid. Use international format (e.g. +919876543210).',
            });
          }
          finalPhone = parsed.e164;
          finalCountryCode = parsed.countryCode;

          const phoneDigits = stripPhoneDigits(finalPhone);
          const existing = db
            .prepare('SELECT id FROM customers WHERE phone_digits = ? AND id != ?')
            .get(phoneDigits, req.params.id) as any;
          if (existing) {
            const failure = serializeOperationFailure({
              capture_point: 'fc.backend.customer.duplicate_phone',
              outcome: 'not_applied',
            });
            try {
              if (failure) cloudSync.captureOperationFailure(failure);
            } catch {
              // Diagnostics cannot change the duplicate-customer response.
            }
            return res.status(409).json({ error: 'Customer with this phone already exists' });
          }
        }
      } else if (country_code !== undefined) {
        finalCountryCode = country_code ? String(country_code).trim() : null;
      }

      let finalName = customer.name;
      if (name !== undefined) {
        const trimmedName = String(name).trim();
        if (!trimmedName) {
          captureCustomerValidation('fc.backend.customer.update.validation', 'name_required');
          return res.status(400).json({ error: 'Name is required' });
        }
        finalName = trimmedName;
      }

      const finalEmail =
        email !== undefined ? (email ? String(email).trim() : null) : customer.email;
      const finalAddress =
        address !== undefined ? (address ? String(address).trim() : null) : customer.address;
      const finalNotes =
        notes !== undefined ? (notes ? String(notes).trim() : null) : customer.notes;

      // Only a newly supplied address is checked, so a legacy long row stays
      // editable and printable.
      if (address !== undefined) {
        try {
          validateCustomerAddress(db, finalAddress);
        } catch (err: any) {
          captureCustomerValidation('fc.backend.customer.update.validation', 'address_invalid');
          return res.status(400).json({ error: err.message });
        }
      }

      const updated = withTxn(() => {
        db.prepare(`
        UPDATE customers SET
          phone = ?,
          name = ?,
          email = ?,
          country_code = ?,
          address = ?,
          notes = ?,
          updated_at = ?
        WHERE id = ?
      `).run(
          finalPhone,
          finalName,
          finalEmail,
          finalCountryCode,
          finalAddress,
          finalNotes,
          now(),
          req.params.id,
        );
        const saved = db
          .prepare('SELECT * FROM customers WHERE id = ?')
          .get(req.params.id) as Record<string, unknown>;
        recordAudit({
          action: 'customer.updated',
          entityId: String(req.params.id),
          before: customer,
          after: saved,
        });
        return saved;
      });
      res.json({ customer: updated });
    } catch (error: any) {
      res.locals.postHogError = error;
      console.error('[API] Internal error:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  },
);

export const customerRoutes = router;
