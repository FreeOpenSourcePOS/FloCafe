import { AI_ATTACHMENT_MAX_TEXT_CHARS } from '../../../shared/ai';
import { toCsvRow } from '../../lib/csv';
import { AiError } from '../ai-error';
import type { AiProviderAttachment } from '../ai-provider';

const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const MAX_UNCOMPRESSED_BYTES = 60 * 1024 * 1024;
const MAX_SHEETS = 8;
const MAX_ROWS_PER_SHEET = 2000;
const TRUNCATED = '\n[truncated: the rest of this document was not sent]';

/** Sum of the entries' uncompressed sizes from the central directory, before anything is inflated. */
function uncompressedSize(zip: Buffer): number {
  let eocd = zip.length - 22;
  while (eocd >= 0 && zip.readUInt32LE(eocd) !== 0x06054b50) eocd -= 1;
  if (eocd < 0) return Infinity;
  const entries = zip.readUInt16LE(eocd + 10);
  let pos = zip.readUInt32LE(eocd + 16);
  let total = 0;
  for (let i = 0; i < entries && pos + 46 <= zip.length; i += 1) {
    total += zip.readUInt32LE(pos + 24);
    pos +=
      46 + zip.readUInt16LE(pos + 28) + zip.readUInt16LE(pos + 30) + zip.readUInt16LE(pos + 32);
  }
  return total;
}

function cellText(value: unknown): string | number {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return value;
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === 'object') {
    const cell = value as Record<string, unknown>;
    if ('result' in cell) return cellText(cell.result);
    if (typeof cell.text === 'string') return cell.text;
    if (Array.isArray(cell.richText)) {
      return cell.richText.map((part: { text?: string }) => part.text ?? '').join('');
    }
    return '';
  }
  return String(value);
}

async function workbookText(data: Buffer, label: string): Promise<string> {
  if (uncompressedSize(data) > MAX_UNCOMPRESSED_BYTES) {
    throw new AiError(400, `${label} is too large to read as a spreadsheet`);
  }
  const { default: ExcelJS } = await import('exceljs');
  const book = new ExcelJS.Workbook();
  try {
    await book.xlsx.load(data as unknown as Parameters<typeof book.xlsx.load>[0]);
  } catch {
    throw new AiError(400, `${label} could not be read as a spreadsheet`);
  }
  const parts: string[] = [];
  for (const sheet of book.worksheets.slice(0, MAX_SHEETS)) {
    const rows: string[] = [`# sheet: ${sheet.name.replace(/[\r\n]+/g, ' ').slice(0, 80)}`];
    sheet.eachRow({ includeEmpty: false }, (row, index) => {
      if (index > MAX_ROWS_PER_SHEET) return;
      const values = (row.values as unknown[]).slice(1).map(cellText);
      if (values.some((value) => value !== '')) rows.push(toCsvRow(values));
    });
    parts.push(rows.join('\n'));
  }
  return parts.join('\n\n');
}

/**
 * Turns spreadsheets into CSV text attachments so they travel through the same untrusted,
 * nonce-delimited text framing as other text files, instead of an opaque binary the model
 * cannot read. Everything else is passed through unchanged.
 */
export async function extractDocumentText(
  attachments: readonly AiProviderAttachment[],
): Promise<AiProviderAttachment[]> {
  let budget =
    AI_ATTACHMENT_MAX_TEXT_CHARS -
    attachments
      .filter((item) => item.mimeType === 'text/plain' || item.mimeType === 'text/csv')
      .reduce((sum, item) => sum + item.data.toString('utf8').length, 0);
  const out: AiProviderAttachment[] = [];
  for (const item of attachments) {
    if (item.mimeType !== XLSX_TYPE) {
      out.push(item);
      continue;
    }
    let text = await workbookText(item.data, item.name);
    if (text.length > Math.max(0, budget)) {
      text = text.slice(0, Math.max(0, budget)) + TRUNCATED;
    }
    budget -= text.length;
    out.push({ name: item.name, mimeType: 'text/csv', data: Buffer.from(text, 'utf8') });
  }
  return out;
}
