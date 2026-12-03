export const FLO_CSV_ENCODING_COLUMN = 'flo_csv_encoding';
export const FLO_CSV_ENCODING_QUOTE_V1 = 'quote-v1';

const FORMULA_TRIGGER_PREFIX = /^\s*[=+\-@]/;
const QUOTE_V1_ADDED_APOSTROPHE = /^'(?:'|\s*[=+\-@])/;

/** CSV field serializer with spreadsheet formula neutralization (CWE-1236). */
export function toCsvRow(fields: (string | number | null | undefined)[]): string {
  return fields
    .map((f) => {
      let s = String(f ?? '');
      // Escape spreadsheet formula triggers (=, +, -, @) on non-numeric strings
      // with a leading quote. Leading whitespace counts as part of the prefix:
      // importers strip it before deciding the cell is a formula, so "\t=1+1"
      // evaluates just like "=1+1" (CWE-1236).
      if (typeof f !== 'number' && FORMULA_TRIGGER_PREFIX.test(s)) {
        s = "'" + s;
      }
      return s.includes(',') || s.includes('"') || s.includes('\n') || s.includes('\r')
        ? '"' + s.replace(/"/g, '""') + '"'
        : s;
    })
    .join(',');
}

/** Doubles an original leading apostrophe before `toCsvRow` formula neutralization. */
export function encodeQuoteV1Field(
  field: string | number | null | undefined,
): string | number | null | undefined {
  if (typeof field === 'number' || field === null || field === undefined) {
    return field;
  }
  const s = String(field);
  return s.startsWith("'") ? `'${s}` : s;
}

/** Serializes a CSV row using reversible `quote-v1` escaping plus spreadsheet formula neutralization. */
export function toQuoteV1CsvRow(fields: (string | number | null | undefined)[]): string {
  return toCsvRow(fields.map(encodeQuoteV1Field));
}

/** Removes the single apostrophe added by `quote-v1` encoding. */
export function decodeQuoteV1Field(value: string): string {
  return QUOTE_V1_ADDED_APOSTROPHE.test(value) ? value.slice(1) : value;
}

/**
 * Decodes an unmarked legacy CSV field only when comparison with an existing
 * record's stored value proves the leading apostrophe was added by formula neutralization.
 */
export function decodeLegacyProvenField(
  csvValue: string,
  storedValue: string | null | undefined,
): string {
  if (!csvValue || typeof storedValue !== 'string' || !storedValue) {
    return csvValue;
  }
  if (FORMULA_TRIGGER_PREFIX.test(storedValue) && csvValue === `'${storedValue}`.trim()) {
    return storedValue;
  }
  return csvValue;
}

export class CsvImportError extends Error {
  readonly statusCode = 400;

  constructor(message: string) {
    super(message);
    this.name = 'CsvImportError';
  }
}

export function parseCSV(
  text: string,
  { maxBytes = 100_000, maxRows = 10_000, maxColumns = 64, maxCellLength = 10_000 } = {},
): string[][] {
  if (typeof text !== 'string') throw new CsvImportError('CSV data must be a string');
  if (Buffer.byteLength(text, 'utf8') > maxBytes) {
    throw new CsvImportError(`CSV exceeds the ${maxBytes}-byte size limit`);
  }
  // Strip a single leading UTF-8 BOM from Excel/Sheets exports after byte bounds check.
  const source = text.startsWith('\uFEFF') ? text.slice(1) : text;

  const rows: string[][] = [];
  let fields: string[] = [];
  let field = '';
  let inQuotes = false;
  let afterClosingQuote = false;
  let lineNumber = 1;

  const append = (value: string) => {
    field += value;
    if (field.length > maxCellLength) {
      throw new CsvImportError(
        `CSV cell on row ${lineNumber} exceeds the ${maxCellLength}-character length limit`,
      );
    }
  };

  const pushField = () => {
    if (fields.length >= maxColumns) {
      throw new CsvImportError(`CSV row ${lineNumber} exceeds the ${maxColumns}-cell limit`);
    }
    fields.push(field);
    field = '';
  };

  const pushRow = () => {
    pushField();
    if (fields.some((value) => value.trim())) {
      rows.push(fields);
      if (rows.length > maxRows) {
        throw new CsvImportError(`CSV exceeds the ${maxRows}-row limit`);
      }
    }
    fields = [];
    field = '';
  };

  for (let i = 0; i < source.length; i++) {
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
        if (char === '\n') lineNumber++;
        else if (char === '\r') {
          if (source[i + 1] === '\n') {
            append('\n');
            i++;
          }
          lineNumber++;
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
        lineNumber++;
        afterClosingQuote = false;
      } else {
        throw new CsvImportError(
          `Malformed CSV: unexpected character after closing quote on row ${lineNumber}`,
        );
      }
      continue;
    }

    if (char === '"') {
      if (field.length !== 0) {
        throw new CsvImportError(`Malformed CSV: unexpected quote on row ${lineNumber}`);
      }
      inQuotes = true;
    } else if (char === ',') {
      pushField();
    } else if (char === '\n' || char === '\r') {
      pushRow();
      if (char === '\r' && source[i + 1] === '\n') i++;
      lineNumber++;
    } else {
      append(char);
    }
  }

  if (inQuotes) {
    throw new CsvImportError(`Malformed CSV: unterminated quoted field on row ${lineNumber}`);
  }
  if (field.length > 0 || fields.length > 0 || afterClosingQuote) pushRow();

  return rows;
}
