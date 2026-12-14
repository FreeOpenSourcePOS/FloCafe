import { randomUUID } from 'crypto';
import { getSettingValue, now, withTxn, type getDatabase } from '../db';
import { serializeOperationFailure } from '../lib/operation-failure';
import { parsePhoneE164, stripPhoneDigits } from '../lib/phone';
import { validateCustomerAddress } from '../routes/orders-validation';
import { recordAudit } from './audit-log';
import { cloudSync } from './cloud-sync';

type Db = ReturnType<typeof getDatabase>;

export const INSERT_CUSTOMER_SQL = `
  INSERT INTO customers (id, phone, name, email, country_code, address, notes, created_at, updated_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
`;

export const INVALID_PHONE_MESSAGE =
  'Phone number is not valid. Use international format (e.g. +919876543210).';
export const DUPLICATE_PHONE_MESSAGE = 'Customer with this phone already exists';

/** A rejected customer write; `status` is the HTTP status the route answers with. */
export class CustomerInputError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export type CustomerWriteOptions = {
  audit?: Pick<Parameters<typeof recordAudit>[0], 'actor' | 'source'>;
  auditDetails?: Record<string, unknown>;
  /** Put a previously stored phone/address back verbatim, without the new-value checks (AI undo). */
  restore?: boolean;
};

function captureDiagnostic(failure: ReturnType<typeof serializeOperationFailure>): void {
  try {
    if (failure) cloudSync.captureOperationFailure(failure);
  } catch {
    // Diagnostics cannot change customer validation responses.
  }
}

function captureCustomerValidation(
  capturePoint: 'fc.backend.customer.create.validation' | 'fc.backend.customer.update.validation',
  validationCode: 'name_required' | 'phone_invalid' | 'address_invalid',
): void {
  captureDiagnostic(
    serializeOperationFailure({
      capture_point: capturePoint,
      outcome: 'not_applied',
      facts: { validation_code: validationCode },
    }),
  );
}

function captureDuplicatePhone(): void {
  captureDiagnostic(
    serializeOperationFailure({
      capture_point: 'fc.backend.customer.duplicate_phone',
      outcome: 'not_applied',
    }),
  );
}

export function findCustomerByCanonicalOrLegacyPhone(
  db: Db,
  finalPhone: string,
  originalPhone: string,
): { id: string; is_active: number } | null {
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
    .get(...candidates) as { id: string; is_active: number } | null;
}

const optionalText = (value: unknown): string | null => (value ? String(value).trim() : null);

/**
 * Validates and inserts one customer, or reactivates an inactive customer with the same phone when
 * `reactivateInactive` is set. Shared by the customers route and AI proposals.
 */
export function createCustomerRecord(
  db: Db,
  body: Record<string, unknown>,
  options: CustomerWriteOptions & { reactivateInactive: boolean },
): { id: string; reactivated: boolean } {
  const { phone, name, email, address, notes, country_code } = body;

  if (typeof name !== 'string' || !name.trim()) {
    captureCustomerValidation('fc.backend.customer.create.validation', 'name_required');
    throw new CustomerInputError(400, 'Name is required');
  }

  // The delivery slip prints the address in full, so an over-long address is
  // refused on the way in rather than on a courier's paper.
  try {
    validateCustomerAddress(db, address === undefined || address === null ? null : String(address));
  } catch (err: unknown) {
    captureCustomerValidation('fc.backend.customer.create.validation', 'address_invalid');
    throw new CustomerInputError(400, err instanceof Error ? err.message : 'Invalid address');
  }

  const originalPhone = phone ? String(phone).trim() : '';
  let finalPhone = originalPhone || null;
  let finalCountryCode = country_code ? String(country_code).trim() : null;

  if (finalPhone) {
    const tenantCountry = getSettingValue('country') || '';
    const parsed = parsePhoneE164(finalPhone, tenantCountry);
    if (!parsed) {
      captureCustomerValidation('fc.backend.customer.create.validation', 'phone_invalid');
      throw new CustomerInputError(400, INVALID_PHONE_MESSAGE);
    }
    finalPhone = parsed.e164;
    finalCountryCode = parsed.countryCode;

    const existing = findCustomerByCanonicalOrLegacyPhone(db, finalPhone, originalPhone);
    if (existing) {
      if (existing.is_active !== 0 || !options.reactivateInactive) {
        captureDuplicatePhone();
        throw new CustomerInputError(409, DUPLICATE_PHONE_MESSAGE);
      }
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
          name.trim(),
          optionalText(email),
          finalCountryCode,
          optionalText(address),
          optionalText(notes),
          now(),
          existing.id,
        );
        recordAudit({
          action: 'customer.created',
          entityId: String(existing.id),
          details: { reactivated: true, ...options.auditDetails },
          ...options.audit,
        });
      });
      return { id: String(existing.id), reactivated: true };
    }
  }

  const id = `cust-${randomUUID()}`;
  const timestamp = now();
  withTxn(() => {
    db.prepare(INSERT_CUSTOMER_SQL).run(
      id,
      finalPhone,
      name.trim(),
      optionalText(email),
      finalCountryCode,
      optionalText(address),
      optionalText(notes),
      timestamp,
      timestamp,
    );
    recordAudit({
      action: 'customer.created',
      entityId: id,
      details: options.auditDetails,
      ...options.audit,
    });
  });
  return { id, reactivated: false };
}

/** Validates and saves customer edits; shared by the customers route and AI proposals. */
export function updateCustomerRecord(
  db: Db,
  customerId: string,
  body: Record<string, unknown>,
  options: CustomerWriteOptions = {},
): Record<string, unknown> {
  const { phone, name, email, address, notes, country_code } = body;

  const customer = db.prepare('SELECT * FROM customers WHERE id = ?').get(customerId) as
    | Record<string, string | null>
    | undefined;
  if (!customer) throw new CustomerInputError(404, 'Customer not found');
  if (customer.anonymized_at) {
    throw new CustomerInputError(409, 'This customer was anonymized and can no longer be edited');
  }

  let finalPhone: string | null = customer.phone;
  let finalCountryCode: string | null = customer.country_code;

  if (phone !== undefined) {
    if (phone === null || String(phone).trim() === '') {
      finalPhone = null;
      finalCountryCode = null;
    } else if (options.restore) {
      finalPhone = String(phone);
      const parsed = parsePhoneE164(finalPhone.trim(), getSettingValue('country') || '');
      if (parsed) finalCountryCode = parsed.countryCode;
    } else {
      const tenantCountry = getSettingValue('country') || '';
      const parsed = parsePhoneE164(String(phone).trim(), tenantCountry);
      if (!parsed) {
        captureCustomerValidation('fc.backend.customer.update.validation', 'phone_invalid');
        throw new CustomerInputError(400, INVALID_PHONE_MESSAGE);
      }
      finalPhone = parsed.e164;
      finalCountryCode = parsed.countryCode;

      const existing = db
        .prepare('SELECT id FROM customers WHERE phone_digits = ? AND id != ?')
        .get(stripPhoneDigits(finalPhone), customerId);
      if (existing) {
        captureDuplicatePhone();
        throw new CustomerInputError(409, DUPLICATE_PHONE_MESSAGE);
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
      throw new CustomerInputError(400, 'Name is required');
    }
    finalName = trimmedName;
  }

  const finalEmail = email !== undefined ? optionalText(email) : customer.email;
  const finalAddress = address !== undefined ? optionalText(address) : customer.address;
  const finalNotes = notes !== undefined ? optionalText(notes) : customer.notes;

  // Only a newly supplied address is checked, so a legacy long row stays
  // editable and printable.
  if (address !== undefined && !options.restore) {
    try {
      validateCustomerAddress(db, finalAddress);
    } catch (err: unknown) {
      captureCustomerValidation('fc.backend.customer.update.validation', 'address_invalid');
      throw new CustomerInputError(400, err instanceof Error ? err.message : 'Invalid address');
    }
  }

  return withTxn(() => {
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
      customerId,
    );
    const saved = db.prepare('SELECT * FROM customers WHERE id = ?').get(customerId) as Record<
      string,
      unknown
    >;
    recordAudit({
      action: 'customer.updated',
      entityId: customerId,
      before: customer,
      after: saved,
      details: options.auditDetails,
      ...options.audit,
    });
    return saved;
  });
}
