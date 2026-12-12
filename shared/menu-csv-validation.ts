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

interface TypeRules {
  columns: readonly string[];
  /** Must exist in the header and be filled on every row. */
  required: readonly string[];
  /** May be empty, but must look like a number when filled. */
  numeric: readonly string[];
  /** May be empty, but must be yes/no/true/false/1/0 when filled. */
  boolean: readonly string[];
}

const RULES: Record<MenuCsvType, TypeRules> = {
  categories: {
    columns: ['name', 'parent', 'description', 'color', 'icon', 'sort_order'],
    required: ['name'],
    numeric: ['sort_order'],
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
    numeric: ['price', 'cost', 'cashback_percent'],
    boolean: ['is_active'],
  },
  addons: {
    columns: [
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
    numeric: [
      'price',
      'group_min_select',
      'group_max_select',
      'stock_quantity',
      'low_stock_threshold',
    ],
    boolean: ['group_required', 'track_inventory'],
  },
};

interface ParsedCsv {
  rows: string[][];
  issues: MenuCsvIssue[];
}

/** Tolerant twin of `parseCSV`: reports what the server would throw and stops at the first break. */
function parseRows(source: string): ParsedCsv {
  const rows: string[][] = [];
  const issues: MenuCsvIssue[] = [];
  let fields: string[] = [];
  let field = '';
  let inQuotes = false;
  let afterClosingQuote = false;
  let line = 1;
  let stopped = false;

  const fail = (issue: Omit<MenuCsvIssue, 'severity'>) => {
    issues.push({ severity: 'error', ...issue });
    stopped = true;
  };
  const pushField = () => {
    if (fields.length >= MENU_CSV_LIMITS.maxColumns) {
      fail({ code: 'too_many_columns', row: line, limit: MENU_CSV_LIMITS.maxColumns });
      return;
    }
    fields.push(field);
    field = '';
  };
  const pushRow = () => {
    pushField();
    if (stopped) return;
    if (fields.some((value) => value.trim())) rows.push(fields);
    fields = [];
    field = '';
  };
  const append = (value: string) => {
    field += value;
    if (field.length > MENU_CSV_LIMITS.maxCellLength) {
      fail({ code: 'cell_too_long', row: line, limit: MENU_CSV_LIMITS.maxCellLength });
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
        if (char === '\n') line++;
        else if (char === '\r') {
          if (source[i + 1] === '\n') {
            append('\n');
            i++;
          }
          line++;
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
        line++;
        afterClosingQuote = false;
      } else {
        fail({ code: 'malformed_quote', row: line });
      }
      continue;
    }
    if (char === '"') {
      if (field.length !== 0) fail({ code: 'malformed_quote', row: line });
      else inQuotes = true;
    } else if (char === ',') {
      pushField();
    } else if (char === '\n' || char === '\r') {
      pushRow();
      if (char === '\r' && source[i + 1] === '\n') i++;
      line++;
    } else {
      append(char);
    }
  }
  if (!stopped && inQuotes) fail({ code: 'malformed_quote', row: line });
  if (!stopped && (field.length > 0 || fields.length > 0 || afterClosingQuote)) pushRow();
  return { rows, issues };
}

function byteLength(text: string): number {
  return new TextEncoder().encode(text).length;
}

/** A cell with no digit can never be an amount, however the store formats numbers. */
function looksNumeric(value: string): boolean {
  return /\d/.test(value);
}

/** Returns every problem found, errors first within each pass. An empty list means the file looks importable. */
export function validateMenuCsv(type: MenuCsvType, text: string): MenuCsvIssue[] {
  const rules = RULES[type];
  const issues: MenuCsvIssue[] = [];
  const add = (issue: MenuCsvIssue) => {
    if (issues.length < MAX_ISSUES) issues.push(issue);
  };

  if (!text.trim()) return [{ severity: 'error', code: 'empty_file' }];
  if (byteLength(text) > MENU_CSV_LIMITS.maxBytes) {
    return [{ severity: 'error', code: 'too_large', limit: MENU_CSV_LIMITS.maxBytes }];
  }

  const parsed = parseRows(text.startsWith('﻿') ? text.slice(1) : text);
  parsed.issues.forEach(add);
  const [headerRow, ...dataRows] = parsed.rows;
  if (!headerRow) return issues;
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
    const row = i + 2;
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
    const cell = (column: string) => (cells[indexOf(column)] ?? '').trim();
    for (const column of rules.required) {
      if (!cell(column)) add({ severity: 'error', code: 'empty_required', row, column });
    }
    for (const column of rules.numeric) {
      const value = cell(column);
      if (value && !looksNumeric(value)) {
        add({ severity: 'error', code: 'not_a_number', row, column, value });
      }
    }
    for (const column of rules.boolean) {
      const value = cell(column);
      if (value && !TRUE_FALSE.has(value.toLowerCase())) {
        add({ severity: 'error', code: 'not_a_boolean', row, column, value });
      }
    }
  });
  return issues;
}
