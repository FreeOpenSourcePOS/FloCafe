/**
 * Table QR codes and the customer ordering page they open. A code carries an
 * unguessable token; the gateway sees only its SHA-256 and the POS keeps the
 * token so the owner can print and copy it again.
 */

export const TABLE_QR_LIMITS = {
  /** 128 bits of entropy, above the 80 the product requires. */
  tokenBytes: 16,
  tokenLength: 22,
  text: 160,
  payNote: 300,
  logoBytes: 200 * 1024,
  /** Printed codes in one request. */
  batch: 200,
} as const;

export const TABLE_QR_KINDS = ['table', 'counter'] as const;
export type TableQrKind = (typeof TABLE_QR_KINDS)[number];

/** The characters a token may hold, so a path can be checked before any lookup. */
export const TABLE_QR_TOKEN_PATTERN = /^[A-Za-z0-9_-]{22}$/;

export type TableQrCode = {
  id: string;
  kind: TableQrKind;
  table_id: string | null;
  label: string;
  enabled: boolean;
  token: string;
  /** The address the code opens, or null until a domain is connected. */
  link: string | null;
  created_at: string;
  rotated_at: string | null;
};

export const ORDERING_MODES = ['order', 'menu_only'] as const;
export type OrderingMode = (typeof ORDERING_MODES)[number];

/** How the public page behaves. Sent to the gateway with the menu. */
export type OrderingSiteSettings = {
  mode: OrderingMode;
  /** Shown at checkout. Empty uses the page's built-in wording. */
  pay_note: string;
  call_waiter: boolean;
  request_bill: boolean;
  /** A counter or takeaway code that asks for a name and phone number. */
  counter_ordering: boolean;
  ask_name: boolean;
  ask_phone: boolean;
};

export const DEFAULT_ORDERING_SITE: OrderingSiteSettings = {
  mode: 'order',
  pay_note: '',
  call_waiter: false,
  request_bill: false,
  counter_ordering: false,
  ask_name: false,
  ask_phone: false,
};

export const TABLE_QR_ERROR_LEVELS = ['L', 'M', 'Q', 'H'] as const;
export type TableQrErrorLevel = (typeof TABLE_QR_ERROR_LEVELS)[number];

export const TABLE_QR_SIZES = ['small', 'medium', 'large'] as const;
export type TableQrSize = (typeof TABLE_QR_SIZES)[number];

export const TABLE_QR_DIRECTIONS = ['auto', 'ltr', 'rtl'] as const;
export type TableQrDirection = (typeof TABLE_QR_DIRECTIONS)[number];

export const TABLE_QR_FORMATS = [
  'thermal_58',
  'thermal_80',
  'card_a6',
  'sheet_a4',
  'sheet_letter',
] as const;
export type TableQrFormat = (typeof TABLE_QR_FORMATS)[number];

/** How a printed code looks. Text may use {table_name}, {store_name} and {url}. */
export type TableQrDesign = {
  header: string;
  footer: string;
  /** A Wi-Fi line such as the network name and password. Optional. */
  wifi: string;
  /** A small image as a data URI, or empty for none. */
  logo: string;
  /** A hex colour, or empty for black and white. */
  accent: string;
  size: TableQrSize;
  error_level: TableQrErrorLevel;
  language: string;
  direction: TableQrDirection;
};

export const DEFAULT_TABLE_QR_DESIGN: TableQrDesign = {
  header: '',
  footer: '{table_name}',
  wifi: '',
  logo: '',
  accent: '',
  size: 'medium',
  error_level: 'M',
  language: '',
  direction: 'auto',
};

export const TABLE_QR_VARIABLES = ['table_name', 'store_name', 'url'] as const;

/** Fills the variables. An unknown variable is left as written. */
export function fillTableQrText(
  text: string,
  values: Record<(typeof TABLE_QR_VARIABLES)[number], string>,
): string {
  return text.replace(/\{(table_name|store_name|url)\}/g, (_, name: keyof typeof values) =>
    String(values[name] ?? ''),
  );
}

/** A logo overlaid on the code needs the highest error correction. */
export function effectiveErrorLevel(design: TableQrDesign): TableQrErrorLevel {
  return design.logo ? 'H' : design.error_level;
}

export function isRtlLanguage(code: string): boolean {
  return /^(ar|ur|fa|he|ps|sd|ug|yi)(-|$)/i.test(code);
}

export function resolveDirection(design: TableQrDesign, fallbackLanguage: string): 'ltr' | 'rtl' {
  if (design.direction !== 'auto') return design.direction;
  return isRtlLanguage(design.language || fallbackLanguage) ? 'rtl' : 'ltr';
}

const TEXT_FIELDS = ['header', 'footer', 'wifi'] as const;

/** Returns a clean design from stored or submitted input. Unknown or invalid fields fall back. */
export function normalizeTableQrDesign(input: unknown): TableQrDesign {
  const source = (input && typeof input === 'object' ? input : {}) as Record<string, unknown>;
  const design: TableQrDesign = { ...DEFAULT_TABLE_QR_DESIGN };
  for (const field of TEXT_FIELDS) {
    const value = source[field];
    if (typeof value === 'string') design[field] = value.slice(0, TABLE_QR_LIMITS.text);
  }
  if (
    typeof source.logo === 'string' &&
    /^data:image\/(png|jpeg|webp|gif);base64,[A-Za-z0-9+/=]+$/.test(source.logo) &&
    source.logo.length <= TABLE_QR_LIMITS.logoBytes * 1.4
  ) {
    design.logo = source.logo;
  }
  if (typeof source.accent === 'string' && /^#[0-9a-fA-F]{6}$/.test(source.accent)) {
    design.accent = source.accent.toLowerCase();
  }
  if ((TABLE_QR_SIZES as readonly unknown[]).includes(source.size)) {
    design.size = source.size as TableQrSize;
  }
  if ((TABLE_QR_ERROR_LEVELS as readonly unknown[]).includes(source.error_level)) {
    design.error_level = source.error_level as TableQrErrorLevel;
  }
  if (
    typeof source.language === 'string' &&
    /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})?$/.test(source.language)
  ) {
    design.language = source.language;
  }
  if ((TABLE_QR_DIRECTIONS as readonly unknown[]).includes(source.direction)) {
    design.direction = source.direction as TableQrDirection;
  }
  return design;
}

export type AssistKind = 'call_waiter' | 'request_bill';
export const ASSIST_KINDS = ['call_waiter', 'request_bill'] as const;

export type TableAssist = {
  id: string;
  kind: AssistKind;
  table_id: string | null;
  table_label: string | null;
  requested_at: string;
  resolved_at: string | null;
};
