import { getDatabase, getSettingValue } from '../db';
import { parsePhoneE164, stripPhoneDigits } from '../lib/phone';

export const CUSTOMER_LIST_SORT_FIELDS: Record<string, string> = {
  name: 'c.name COLLATE NOCASE',
  phone: 'c.phone_digits',
  visits: 'visits_count',
  spent: 'total_spent',
  loyalty: 'wallet_balance',
  last_visit: 'last_visit_at',
};

export type CustomerListOptions = {
  search?: string;
  /** Match names only, never phone or email (callers that must not probe contact data). */
  nameOnly?: boolean;
  /** SQL predicate on the `c` alias, for the invalid-phone maintenance view. */
  extraPredicate?: string;
  /** Only customers whose last order is before this timestamp (never-ordered customers excluded). */
  lastVisitBefore?: string;
  minVisits?: number;
  sort?: string;
  order?: 'asc' | 'desc';
  limit: number;
};

/** Active customers with visit, spend and wallet aggregates; shared by the customers route and AI tools. */
export function listCustomersWithStats(
  db: ReturnType<typeof getDatabase>,
  options: CustomerListOptions,
): Record<string, unknown>[] {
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
  const params: unknown[] = [];
  const phoneDigitsSearch = `REPLACE(c.phone_digits, '/', '')`;

  if (options.search) {
    const rawSearch = options.search.trim();
    const digitsSearch = stripPhoneDigits(rawSearch);
    const isPhoneLikeSearch =
      !options.nameOnly && digitsSearch.length > 0 && !/\p{L}/u.test(rawSearch);
    const search = `%${rawSearch}%`;

    if (options.nameOnly) {
      query += ' AND c.name LIKE ?';
      params.push(search);
    } else if (isPhoneLikeSearch) {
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

  if (options.extraPredicate) query += ` AND (${options.extraPredicate})`;
  if (options.lastVisitBefore) {
    query += ' AND os.last_visit_at IS NOT NULL AND os.last_visit_at < ?';
    params.push(options.lastVisitBefore);
  }
  if (options.minVisits !== undefined) {
    query += ' AND COALESCE(os.visits_count, 0) >= ?';
    params.push(options.minVisits);
  }

  const orderBy =
    CUSTOMER_LIST_SORT_FIELDS[options.sort || 'name'] || CUSTOMER_LIST_SORT_FIELDS.name;
  query += ` ORDER BY ${orderBy} ${options.order === 'desc' ? 'DESC' : 'ASC'}`;
  query += ` LIMIT ${Math.max(1, Math.floor(options.limit))}`;

  return db.prepare(query).all(...params) as Record<string, unknown>[];
}
