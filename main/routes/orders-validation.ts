/** Order and item notes validation functions. */

/** The read-only handle these validators need: a settings lookup and nothing more. */
type SettingsLookup = { prepare(sql: string): { get(...params: unknown[]): unknown } };

const DEFAULT_MAX_ORDER_NOTES_LENGTH = 200;
const DEFAULT_MAX_ITEM_NOTES_LENGTH = 100;
const DEFAULT_MAX_CUSTOMER_ADDRESS_LENGTH = 300;
const DEFAULT_MAX_DELIVERY_ADDRESS_LENGTH = 300;
const DEFAULT_MAX_DELIVERY_NOTE_LENGTH = 200;
/** Built-in methods a courier can collect at the door; wallet and loyalty settle in-store. */
const COURIER_COLLECTIBLE_METHODS = ['cash', 'card'];

/** A refusal the create path reads by code instead of matching on the message. */
function diagnosticError(message: string, diagnosticCode: string, statusCode?: number): Error {
  return Object.assign(new Error(message), {
    ...(statusCode ? { statusCode } : {}),
    diagnosticCode,
  });
}

function validateNoteLength(
  db: SettingsLookup,
  settingKey: string,
  defaultLimit: number,
  notes: string | null | undefined,
  label: string,
  diagnosticCode: string,
): void {
  if (!notes) return;
  const rawValue = (
    db.prepare('SELECT value FROM settings WHERE key = ?').get(settingKey) as
      | { value?: string }
      | undefined
  )?.value;
  const parsed = parseInt(rawValue || '', 10);
  const maxLength = Number.isFinite(parsed) && parsed > 0 ? parsed : defaultLimit;
  if (notes.length > maxLength) {
    throw diagnosticError(
      `${label} exceed maximum length of ${maxLength} characters`,
      diagnosticCode,
    );
  }
}

export function validateOrderNotes(db: SettingsLookup, notes: string | null | undefined): void {
  validateNoteLength(
    db,
    'max_order_notes_length',
    DEFAULT_MAX_ORDER_NOTES_LENGTH,
    notes,
    'Order notes',
    'ORDER_NOTES_TOO_LONG',
  );
}

const MAX_ORDER_LABEL_LENGTH = 60;

/** Cleaned temporary order label; blank is null, non-text or over-long is refused with 400. */
export function normalizeOrderLabel(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') {
    throw diagnosticError('order_label must be a string', 'ORDER_LABEL_INVALID', 400);
  }
  const label = value.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ').trim();
  if (label.length > MAX_ORDER_LABEL_LENGTH) {
    throw diagnosticError(
      `order_label exceeds maximum length of ${MAX_ORDER_LABEL_LENGTH} characters`,
      'ORDER_LABEL_TOO_LONG',
      400,
    );
  }
  return label || null;
}

export function validateItemNotes(db: SettingsLookup, notes: string | null | undefined): void {
  validateNoteLength(
    db,
    'max_item_notes_length',
    DEFAULT_MAX_ITEM_NOTES_LENGTH,
    notes,
    'Item notes',
    'ITEM_NOTES_TOO_LONG',
  );
}

/** Refuses a too-long new value; never rewrites a legacy row that is too long. */
export function validateCustomerAddress(
  db: SettingsLookup,
  address: string | null | undefined,
): void {
  validateNoteLength(
    db,
    'max_customer_address_length',
    DEFAULT_MAX_CUSTOMER_ADDRESS_LENGTH,
    address,
    'Customer address',
    'CUSTOMER_ADDRESS_TOO_LONG',
  );
}

/** Free text bound for a printed document, so nothing unbounded is persisted. */
export function validateDeliveryAddress(
  db: SettingsLookup,
  address: string | null | undefined,
): void {
  validateNoteLength(
    db,
    'max_delivery_address_length',
    DEFAULT_MAX_DELIVERY_ADDRESS_LENGTH,
    address,
    'Delivery address',
    'DELIVERY_ADDRESS_TOO_LONG',
  );
}

/** Courier-only free text, bounded for the slip like the delivery address. */
export function validateDeliveryNote(db: SettingsLookup, note: string | null | undefined): void {
  validateNoteLength(
    db,
    'max_delivery_note_length',
    DEFAULT_MAX_DELIVERY_NOTE_LENGTH,
    note,
    'Delivery note',
    'DELIVERY_NOTE_TOO_LONG',
  );
}

/**
 * The method the courier expects to collect, never a record of payment. Null is
 * unknown; `pending` means the customer has not decided yet.
 */
export function resolveExpectedPaymentMethod(db: SettingsLookup, value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') {
    throw diagnosticError(
      'expected_payment_method must be a string',
      'EXPECTED_PAYMENT_METHOD_INVALID',
    );
  }
  const method = value.trim();
  const normalized = method.toLowerCase();
  if (normalized === '' || normalized === 'unknown') return null;
  if (normalized === 'pending' || COURIER_COLLECTIBLE_METHODS.includes(normalized))
    return normalized;
  const custom = db
    .prepare('SELECT name FROM payment_methods WHERE name = ? COLLATE NOCASE AND is_active = 1')
    .get(method) as { name?: string } | undefined;
  if (!custom?.name) {
    throw diagnosticError(
      'expected_payment_method must be unknown, pending, cash, card, or an active payment method',
      'EXPECTED_PAYMENT_METHOD_INVALID',
    );
  }
  return custom.name;
}

/**
 * Resolves the explicit custom-method identity a caller sends alongside the name
 * snapshot. The ID is the durable marker, so it is resolved against the active
 * configuration here and the canonical name is stored with it; the optional name
 * is only checked for agreement and never invented. Null keeps the legacy
 * string/sentinel contract untouched.
 */
export function resolveExpectedPaymentMethodIdentity(
  db: SettingsLookup,
  methodId: unknown,
  methodName: unknown,
): { id: number; name: string } | null {
  if (methodId === undefined || methodId === null) return null;
  if (typeof methodId !== 'number' || !Number.isSafeInteger(methodId) || methodId <= 0) {
    throw diagnosticError(
      'expected_payment_method_id must be a positive integer',
      'EXPECTED_PAYMENT_METHOD_INVALID',
    );
  }
  const method = db
    .prepare('SELECT id, name FROM payment_methods WHERE id = ? AND is_active = 1')
    .get(methodId) as { id: number; name: string } | undefined;
  if (!method) {
    throw diagnosticError(
      'expected_payment_method_id must reference an active payment method',
      'EXPECTED_PAYMENT_METHOD_INVALID',
    );
  }
  if (methodName !== undefined && methodName !== null && typeof methodName !== 'string') {
    throw diagnosticError(
      'expected_payment_method must be a string',
      'EXPECTED_PAYMENT_METHOD_INVALID',
    );
  }
  const suppliedName = typeof methodName === 'string' ? methodName.trim() : '';
  if (suppliedName && suppliedName.toLowerCase() !== method.name.toLowerCase()) {
    throw diagnosticError(
      'expected_payment_method does not match expected_payment_method_id',
      'EXPECTED_PAYMENT_METHOD_INVALID',
    );
  }
  return { id: method.id, name: method.name };
}

export function validateProductQuantity(
  product: {
    name?: string;
    sale_unit?: string;
    allow_fractional_quantity?: boolean | number;
    weight_precision?: number;
  },
  quantity: unknown,
): asserts quantity is number {
  const productName = product.name || 'product';
  if (typeof quantity !== 'number' || !Number.isFinite(quantity) || quantity <= 0) {
    throw diagnosticError(
      `Invalid quantity for ${productName}: must be a positive number`,
      'quantity_invalid',
      400,
    );
  }
  if (Number.isInteger(quantity)) return;
  if (
    !['kg', 'g', 'lb', 'ml', 'cl', 'l', 'fl oz', 'oz'].includes(product.sale_unit || 'each') ||
    Number(product.allow_fractional_quantity) !== 1
  ) {
    throw diagnosticError(
      `Invalid quantity for ${productName}: fractional quantities are not allowed`,
      'quantity_invalid',
      400,
    );
  }

  const precision = Number.isInteger(product.weight_precision)
    ? Math.min(Math.max(Number(product.weight_precision), 0), 4)
    : 3;
  const scale = 10 ** precision;
  if (Math.abs(quantity * scale - Math.round(quantity * scale)) > 1e-8) {
    throw diagnosticError(
      `Invalid quantity for ${productName}: use at most ${precision} decimal places`,
      'quantity_invalid',
      400,
    );
  }
}
