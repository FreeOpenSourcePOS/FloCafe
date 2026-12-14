import type { AiProposalRecord, AiToolId } from '../../../../shared/ai';
import { getSettingValue } from '../../../db';
import { getDatabase } from '../../../db';
import { parsePhoneE164 } from '../../../lib/phone';
import { isValidEmail } from '../../../routes/auth';
import { validateCustomerAddress } from '../../../routes/orders-validation';
import { AiError } from '../../ai-error';
import { recordAudit } from '../../audit-log';
import {
  CustomerInputError,
  DUPLICATE_PHONE_MESSAGE,
  INVALID_PHONE_MESSAGE,
  createCustomerRecord,
  findCustomerByCanonicalOrLegacyPhone,
  updateCustomerRecord,
} from '../../customer-writes';
import {
  auditSource,
  isPrimitiveOrNull,
  matchesCreatedRecord,
  readRecordObject,
  readText,
} from './shared';
import type { ProposalAdapter, ProposalValue } from './types';

type CustomerRow = {
  id: string;
  name: string;
  phone: string | null;
  email: string | null;
  address: string | null;
  notes: string | null;
  is_active: number;
  anonymized_at: string | null;
  updated_at: string | null;
};

const EDIT_FIELDS = new Set(['name', 'phone', 'email', 'address', 'notes']);
const CREATE_KEYS = new Set(['name', 'phone', 'email', 'address', 'notes']);
const MAX_ADDRESS = 1000;
const MAX_NOTES = 1000;

/** Tables that keep a customer id; a customer used by any of them cannot be removed by undo. */
const CUSTOMER_REFERENCES = [
  'orders',
  'bills',
  'loyalty_ledger',
  'held_orders',
  'whatsapp_messages',
  'whatsapp_message_attempts',
] as const;

function loadCustomer(customerId: string): CustomerRow {
  const row = getDatabase()
    .prepare(
      'SELECT id, name, phone, email, address, notes, is_active, anonymized_at, updated_at FROM customers WHERE id = ?',
    )
    .get(customerId) as CustomerRow | undefined;
  if (!row) throw new AiError(409, `Customer ${customerId} no longer exists`);
  if (row.anonymized_at) throw new AiError(409, 'This customer was anonymized');
  return row;
}

function fromInput<T>(run: () => T): T {
  try {
    return run();
  } catch (error) {
    // Route messages never repeat stored contact data, so the status and text are safe to pass on.
    if (error instanceof CustomerInputError) throw new AiError(error.status, error.message);
    throw error;
  }
}

/** Canonical phone (E.164) or null; rejects an unparseable number or one another customer has. */
function normalizePhone(raw: unknown, ownId: string | null): string | null {
  const text = readText(raw, 'Customer phone', 40);
  if (!text) return null;
  const parsed = parsePhoneE164(text, getSettingValue('country') || '');
  if (!parsed) throw new AiError(400, INVALID_PHONE_MESSAGE);
  const found = findCustomerByCanonicalOrLegacyPhone(getDatabase(), parsed.e164, text);
  if (found && found.id !== ownId) throw new AiError(409, DUPLICATE_PHONE_MESSAGE);
  return parsed.e164;
}

function normalizeEmail(raw: unknown): string | null {
  const email = readText(raw, 'Customer email', 254);
  if (email && !isValidEmail(email)) throw new AiError(400, 'Customer email is not valid');
  return email;
}

/** Applies the same length limit the customers screen enforces for a new address. */
function normalizeAddress(raw: unknown): string | null {
  const address = readText(raw, 'Customer address', MAX_ADDRESS);
  try {
    validateCustomerAddress(getDatabase(), address);
  } catch (error: unknown) {
    throw new AiError(400, error instanceof Error ? error.message : 'Invalid address');
  }
  return address;
}

function normalizeValue(field: string, raw: unknown, ownId: string | null): ProposalValue {
  if (raw !== undefined && raw !== null && !isPrimitiveOrNull(raw)) {
    throw new AiError(400, `Invalid after value for ${field}`);
  }
  switch (field) {
    case 'name':
      return readText(raw, 'Customer name', 200, { required: true });
    case 'phone':
      return normalizePhone(raw, ownId);
    case 'email':
      return normalizeEmail(raw);
    case 'address':
      return normalizeAddress(raw);
    default:
      return readText(raw, 'Customer notes', MAX_NOTES);
  }
}

function normalizeRecord(tool: AiToolId, raw: unknown): AiProposalRecord {
  if (tool !== 'customers.create') {
    throw new AiError(403, `Prohibited AI tool target: ${tool} cannot create customer records`);
  }
  const item = readRecordObject(raw, CREATE_KEYS, 'Customer');
  return {
    name: normalizeValue('name', item.name, null),
    phone: normalizeValue('phone', item.phone, null),
    email: normalizeValue('email', item.email, null),
    address: normalizeValue('address', item.address, null),
    notes: normalizeValue('notes', item.notes, null),
  };
}

export const customerAdapter: ProposalAdapter = {
  entityType: 'customer',
  private: true,
  allowsTarget: (tool, field) =>
    (tool === 'customers.update' && EDIT_FIELDS.has(field)) ||
    (tool === 'customers.create' && field === 'record'),
  isKnownField: (field) => EDIT_FIELDS.has(field) || field === 'record',
  requiredPermissions: (change) =>
    change.tool === 'customers.create'
      ? ['customers.create']
      : ['customers.edit', 'customers.view'],
  normalizeRecord,
  normalizeEdit(item, field) {
    const entityId =
      typeof item.entityId === 'string' && item.entityId.trim() && item.entityId.length <= 128
        ? item.entityId.trim()
        : null;
    if (!entityId) throw new AiError(400, 'Customer entityId is required');
    if (item.before !== undefined && item.before !== null && typeof item.before !== 'string') {
      throw new AiError(400, `Invalid before value for ${field}`);
    }
    return {
      entityId,
      before: (item.before as string | null | undefined) ?? null,
      after: normalizeValue(field, item.after, entityId),
    };
  },
  current(change) {
    const row = loadCustomer(change.entityId);
    const value = row[change.field as 'name' | 'phone' | 'email' | 'address' | 'notes'];
    return { value: value ?? null, updatedAt: row.updated_at ?? null, entityName: row.name };
  },
  versionKey: (change) => `customer:${change.entityId}`,
  entityName: (entityId) =>
    (
      getDatabase().prepare('SELECT name FROM customers WHERE id = ?').get(entityId) as
        | { name?: string }
        | undefined
    )?.name,
  write(change, value, ctx) {
    const db = getDatabase();
    fromInput(() =>
      updateCustomerRecord(
        db,
        change.entityId,
        { [change.field]: value },
        {
          ...auditSource(ctx),
          restore: ctx.operation === 'undo',
        },
      ),
    );
    // Every edit of one batch shares a version stamp, so the batch can be undone as a whole.
    db.prepare('UPDATE customers SET updated_at = ? WHERE id = ?').run(
      ctx.timestamp,
      change.entityId,
    );
    return { updatedAt: ctx.timestamp };
  },
  create(change, ctx) {
    const record = change.record ?? {};
    const db = getDatabase();
    const { id } = fromInput(() =>
      createCustomerRecord(
        db,
        {
          name: record.name,
          phone: record.phone ?? undefined,
          email: record.email ?? undefined,
          address: record.address ?? undefined,
          notes: record.notes ?? undefined,
        },
        { reactivateInactive: false, ...auditSource(ctx) },
      ),
    );
    const row = db.prepare('SELECT name, updated_at FROM customers WHERE id = ?').get(id) as {
      name: string;
      updated_at: string;
    };
    return { entityId: id, updatedAt: row.updated_at, entityName: row.name };
  },
  assertArchivable(change) {
    const db = getDatabase();
    const row = db
      .prepare(
        'SELECT name, phone, email, address, notes, updated_at FROM customers WHERE id = ? AND is_active = 1',
      )
      .get(change.entityId) as Record<string, unknown> | undefined;
    if (
      !row ||
      row.updated_at !== change.expectedUpdatedAt ||
      !matchesCreatedRecord(row, change.record, {
        name: 'name',
        phone: 'phone',
        email: 'email',
        address: 'address',
        notes: 'notes',
      })
    ) {
      throw new AiError(409, 'Cannot undo: this customer changed afterwards');
    }
    for (const table of CUSTOMER_REFERENCES) {
      const columns = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
      if (!columns.some((column) => column.name === 'customer_id')) continue;
      if (db.prepare(`SELECT 1 FROM ${table} WHERE customer_id = ? LIMIT 1`).get(change.entityId)) {
        throw new AiError(409, 'Cannot undo: this customer is now used by orders or messages');
      }
    }
  },
  archive(change, ctx) {
    const db = getDatabase();
    loadCustomer(change.entityId);
    db.prepare('UPDATE customers SET is_active = 0, updated_at = ? WHERE id = ?').run(
      ctx.timestamp,
      change.entityId,
    );
    recordAudit({
      db,
      action: 'customer.updated',
      entityId: change.entityId,
      details: { archived: true, ...auditSource(ctx).auditDetails },
      actor: { type: 'staff', id: ctx.userId },
      source: 'ai',
    });
  },
};
