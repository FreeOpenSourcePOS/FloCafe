/**
 * Pre-upload checks for the menu CSV files (categories, products, add-ons). The server stays
 * authoritative; these rules mirror what its importer rejects so the problem can be shown
 * before upload, with the row and column, instead of a generic failure.
 */
export type MenuCsvType = 'categories' | 'products' | 'addons';

export type MenuCsvIssueCode =
  | 'empty_file'
  | 'no_data_rows'
  | 'too_large'
  | 'too_many_rows'
  | 'too_many_columns'
  | 'cell_too_long'
  | 'malformed_quote'
  | 'missing_column'
  | 'duplicate_column'
  | 'unknown_column'
  | 'row_too_many_cells'
  | 'empty_required'
  | 'not_a_number'
  | 'not_a_boolean';

export interface MenuCsvIssue {
  severity: 'error' | 'warning';
  code: MenuCsvIssueCode;
  /** Spreadsheet row number: the header is row 1, the first item is row 2. */
  row?: number;
  column?: string;
  value?: string;
  limit?: number;
  found?: number;
  expected?: number;
}

import { listSupportedCurrencyCodes } from './currencies';

/** Same bounds as `parseCSV` in main/lib/csv.ts. */
export const MENU_CSV_LIMITS = Object.freeze({
  maxBytes: 100_000,
  maxRows: 10_000,
  maxColumns: 64,
  maxCellLength: 10_000,
});

const MAX_ISSUES = 200;
const ENCODING_COLUMN = 'flo_csv_encoding';
const TRUE_FALSE = new Set(['true', 'yes', '1', 'false', 'no', '0']);

interface NumericRule {
  /** Amounts follow the store's number format, so only the obvious mistakes are caught. */
  localized?: boolean;
  integer?: boolean;
  min?: number;
  max?: number;
}

interface TypeRules {
  columns: readonly string[];
  /** Must exist in the header and be filled on every row. */
  required: readonly string[];
  /** May be empty (price excepted, it is required), but must be a valid number when filled. */
  numeric: Readonly<Record<string, NumericRule>>;
  /** May be empty, but must be yes/no/true/false/1/0 when filled. */
  boolean: readonly string[];
}

const RULES: Record<MenuCsvType, TypeRules> = {
  categories: {
    columns: ['name', 'parent', 'description', 'color', 'icon', 'sort_order'],
    required: ['name'],
    numeric: { sort_order: { integer: true } },
    boolean: [],
  },
  products: {
    columns: [
      'id',
      'sku',
      'name',
      'category',
      'category_parent',
      'price',
      'description',
      'cost',
      'tax_category',
      'tax_behavior',
      'cashback_percent',
      'tags',
      'is_active',
    ],
    required: ['name', 'price'],
    numeric: {
      price: { localized: true, min: 0 },
      cost: { localized: true, min: 0 },
      cashback_percent: { min: 0, max: 100 },
    },
    boolean: ['is_active'],
  },
  addons: {
    columns: [
      'id',
      'addon_id',
      'group_id',
      'addon_group_id',
      'group_name',
      'addon_name',
      'price',
      'group_required',
      'group_min_select',
      'group_max_select',
      'track_inventory',
      'stock_quantity',
      'low_stock_threshold',
    ],
    required: ['group_name', 'addon_name', 'price'],
    numeric: {
      price: { localized: true, min: 0 },
      group_min_select: { integer: true, min: 0 },
      group_max_select: { integer: true, min: 0 },
      stock_quantity: { min: 0 },
      low_stock_threshold: { min: 0 },
    },
    boolean: ['group_required', 'track_inventory'],
  },
};

interface ParsedCsv {
  rows: string[][];
  /** Spreadsheet row of each entry in `rows`; blank rows are skipped but still counted. */
  rowNumbers: number[];
  issues: MenuCsvIssue[];
}

/** Tolerant twin of `parseCSV`: reports what the server would throw and stops at the first break. */
function parseRows(source: string): ParsedCsv {
  const rows: string[][] = [];
  const rowNumbers: number[] = [];
  const issues: MenuCsvIssue[] = [];
  let fields: string[] = [];
  let field = '';
  let inQuotes = false;
  let afterClosingQuote = false;
  let record = 1;
  let stopped = false;

  const fail = (issue: Omit<MenuCsvIssue, 'severity' | 'row' | 'column'>) => {
    // The header names the field that was being read when the record broke.
    const column = rows[0]?.[fields.length]?.trim().toLowerCase();
    issues.push({ severity: 'error', row: record, ...(column && { column }), ...issue });
    stopped = true;
  };
  const pushField = () => {
    if (fields.length >= MENU_CSV_LIMITS.maxColumns) {
      fail({ code: 'too_many_columns', limit: MENU_CSV_LIMITS.maxColumns });
      return;
    }
    fields.push(field);
    field = '';
  };
  const pushRow = () => {
    pushField();
    if (stopped) return;
    if (fields.some((value) => value.trim())) {
      rows.push(fields);
      rowNumbers.push(record);
    }
    record++;
    fields = [];
    field = '';
  };
  const append = (value: string) => {
    field += value;
    if (field.length > MENU_CSV_LIMITS.maxCellLength) {
      fail({ code: 'cell_too_long', limit: MENU_CSV_LIMITS.maxCellLength });
    }
  };

  for (let i = 0; i < source.length && !stopped; i++) {
    const char = source[i];
    if (inQuotes) {
      if (char === '"' && source[i + 1] === '"') {
        append('"');
        i++;
      } else if (char === '"') {
        inQuotes = false;
        afterClosingQuote = true;
      } else {
        append(char);
        if (char === '\r' && source[i + 1] === '\n') {
          append('\n');
          i++;
        }
      }
      continue;
    }
    if (afterClosingQuote) {
      if (char === ',') {
        pushField();
        afterClosingQuote = false;
      } else if (char === '\n' || char === '\r') {
        pushRow();
        if (char === '\r' && source[i + 1] === '\n') i++;
        afterClosingQuote = false;
      } else {
        fail({ code: 'malformed_quote' });
      }
      continue;
    }
    if (char === '"') {
      if (field.length !== 0) fail({ code: 'malformed_quote' });
      else inQuotes = true;
    } else if (char === ',') {
      pushField();
    } else if (char === '\n' || char === '\r') {
      pushRow();
      if (char === '\r' && source[i + 1] === '\n') i++;
    } else {
      append(char);
    }
  }
  if (!stopped && inQuotes) fail({ code: 'malformed_quote' });
  if (!stopped && (field.length > 0 || fields.length > 0 || afterClosingQuote)) pushRow();
  return { rows, rowNumbers, issues };
}

function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

/** The importer strips spreadsheet padding (spaces, no-break spaces, direction and zero-width marks). */
function trimCell(value: string): string {
  return value.replace(
    /^[\s\u00A0\u202F\u200E\u200F\u200B]+|[\s\u00A0\u202F\u200E\u200F\u200B]+$/g,
    '',
  );
}

const NUMBER_TOKEN = /^[+-]?(?:(?:\d+(?:\.\d*)?)|(?:\.\d+))(?:[eE][+-]?\d+)?$/;

const ISO_CURRENCY_CODES: ReadonlySet<string> = new Set(listSupportedCurrencyCodes());
const AMOUNT_CORE = /^([^\d]*)(\d(?:[\d.,\s'’\u00A0\u202F\u066B\u066C]*\d)?)([^\d]*)$/;

/** A currency marker around an amount is a short symbol or an ISO code, never arbitrary text. */
function isCurrencyAffix(affix: string): boolean {
  const marker = affix.replace(/[+\-\s]/g, '');
  if (marker.length > 6) return false;
  const letters = marker.replace(/[^A-Za-z]/g, '');
  return letters.length < 3 || ISO_CURRENCY_CODES.has(letters.toUpperCase());
}

/** True when the importer would reject the value. Localized amounts are only checked for the obvious. */
function isBadNumber(value: string, rule: NumericRule): boolean {
  if (rule.localized) {
    const match = AMOUNT_CORE.exec(value);
    if (!match || !isCurrencyAffix(match[1]) || !isCurrencyAffix(match[3])) return true;
    return rule.min !== undefined && rule.min >= 0 && match[1].includes('-');
  }
  if (!NUMBER_TOKEN.test(value)) return true;
  const parsed = Number(value);
  return (
    !Number.isFinite(parsed) ||
    (rule.integer === true && !Number.isInteger(parsed)) ||
    (rule.min !== undefined && parsed < rule.min) ||
    (rule.max !== undefined && parsed > rule.max)
  );
}

/**
 * Returns every problem found. Errors stop the whole import (the importer rejects the file); warnings
 * are row-level problems, where the importer skips that row and imports the rest.
 */
export function validateMenuCsv(type: MenuCsvType, text: string): MenuCsvIssue[] {
  const rules = RULES[type];
  const issues: MenuCsvIssue[] = [];
  const add = (issue: MenuCsvIssue) => {
    if (issues.length < MAX_ISSUES) issues.push(issue);
  };

  if (!text.trim()) return [{ severity: 'error', code: 'empty_file' }];
  // A string longer than the byte limit is over it whatever the encoding, so skip the encode.
  if (text.length > MENU_CSV_LIMITS.maxBytes || byteLength(text) > MENU_CSV_LIMITS.maxBytes) {
    return [{ severity: 'error', code: 'too_large', limit: MENU_CSV_LIMITS.maxBytes }];
  }

  const parsed = parseRows(text.startsWith('\uFEFF') ? text.slice(1) : text);
  parsed.issues.forEach(add);
  const [headerRow, ...dataRows] = parsed.rows;
  if (!headerRow) {
    if (parsed.issues.length === 0) add({ severity: 'error', code: 'no_data_rows' });
    return issues;
  }
  if (parsed.rows.length > MENU_CSV_LIMITS.maxRows) {
    add({ severity: 'error', code: 'too_many_rows', limit: MENU_CSV_LIMITS.maxRows });
  }

  const headers = headerRow.map((h) => h.trim().toLowerCase());
  const seen = new Set<string>();
  headers.forEach((header) => {
    if (!header) return;
    if (seen.has(header)) {
      add({ severity: 'warning', code: 'duplicate_column', column: header });
    }
    seen.add(header);
    if (header !== ENCODING_COLUMN && !rules.columns.includes(header)) {
      add({ severity: 'warning', code: 'unknown_column', column: header });
    }
  });
  const missing = rules.required.filter((column) => !seen.has(column));
  missing.forEach((column) => add({ severity: 'error', code: 'missing_column', column }));
  if (parsed.issues.length === 0 && dataRows.length === 0) {
    add({ severity: 'error', code: 'no_data_rows' });
  }
  if (missing.length > 0 || parsed.issues.length > 0) return issues;

  const indexOf = (column: string) => headers.lastIndexOf(column);
  dataRows.forEach((cells, i) => {
    const row = parsed.rowNumbers[i + 1];
    if (cells.length > headers.length) {
      add({
        severity: 'error',
        code: 'row_too_many_cells',
        row,
        found: cells.length,
        expected: headers.length,
      });
      return;
    }
    const cell = (column: string) => trimCell(cells[indexOf(column)] ?? '');
    const skipped = (code: MenuCsvIssueCode, column: string, value?: string) =>
      add({ severity: 'warning', code, row, column, ...(value !== undefined && { value }) });
    for (const column of rules.required) {
      if (!cell(column)) skipped('empty_required', column);
    }
    for (const [column, rule] of Object.entries(rules.numeric)) {
      const value = cell(column);
      if (value && isBadNumber(value, rule)) skipped('not_a_number', column, value);
    }
    for (const column of rules.boolean) {
      const value = cell(column);
      if (value && !TRUE_FALSE.has(value.toLowerCase())) skipped('not_a_boolean', column, value);
    }
  });
  return issues;
}
