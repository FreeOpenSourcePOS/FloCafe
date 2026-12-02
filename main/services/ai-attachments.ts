import {
  AI_ATTACHMENT_MAX_BYTES,
  AI_ATTACHMENT_MAX_FILES,
  AI_ATTACHMENT_MAX_TEXT_CHARS,
  AI_ATTACHMENT_MAX_TOTAL_BYTES,
} from '../../shared/ai';
import { AiError } from './ai-error';

export type SanitizedAttachment = { name: string; mimeType: string; data: Buffer };

const BINARY_TYPES = new Map<string, string>([
  ['ffd8ff', 'image/jpeg'],
  ['89504e470d0a1a0a', 'image/png'],
  ['25504446', 'application/pdf'],
]);

const STRIPPED_JPEG_MARKERS = new Set([0xe1, 0xec, 0xed, 0xfe]);
const STRIPPED_PNG_CHUNKS = new Set(['eXIf', 'tEXt', 'iTXt', 'zTXt']);

function isValidXlsxZip(buffer: Buffer): boolean {
  if (buffer.length < 22) return false;
  const minOffset = Math.max(0, buffer.length - 65_557);
  let eocd = -1;
  for (let i = buffer.length - 22; i >= minOffset; i -= 1) {
    if (buffer.readUInt32LE(i) === 0x06054b50) {
      const commentLen = buffer.readUInt16LE(i + 20);
      if (i + 22 + commentLen === buffer.length) {
        eocd = i;
        break;
      }
    }
  }
  if (eocd < 0) return false;
  const entryCount = buffer.readUInt16LE(eocd + 10);
  const cdSize = buffer.readUInt32LE(eocd + 12);
  const cdOffset = buffer.readUInt32LE(eocd + 16);
  if (cdOffset + cdSize > eocd) return false;

  let pos = cdOffset;
  let hasContentTypes = false;
  let hasWorkbook = false;
  for (let i = 0; i < entryCount; i += 1) {
    if (pos + 46 > cdOffset + cdSize) return false;
    if (buffer.readUInt32LE(pos) !== 0x02014b50) return false;
    const nameLen = buffer.readUInt16LE(pos + 28);
    const extraLen = buffer.readUInt16LE(pos + 30);
    const commentLen = buffer.readUInt16LE(pos + 32);
    const nextPos = pos + 46 + nameLen + extraLen + commentLen;
    if (nextPos > cdOffset + cdSize) return false;
    const name = buffer.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');
    if (name === '[Content_Types].xml') hasContentTypes = true;
    if (name === 'xl/workbook.xml') hasWorkbook = true;
    pos = nextPos;
  }
  return hasContentTypes && hasWorkbook;
}

function sniff(buffer: Buffer): string | null {
  const hex = buffer.subarray(0, 12).toString('hex');
  for (const [signature, type] of BINARY_TYPES) {
    if (hex.startsWith(signature)) return type;
  }
  if (hex.startsWith('504b0304')) {
    return isValidXlsxZip(buffer)
      ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
      : null;
  }
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  if (!buffer.includes(0) && buffer.subarray(0, 4096).toString('utf8').includes(',')) {
    return 'text/csv';
  }
  if (!buffer.includes(0)) return 'text/plain';
  return null;
}

function stripJpegMetadata(input: Buffer): Buffer {
  if (input.length < 4 || input[0] !== 0xff || input[1] !== 0xd8) {
    throw new AiError(400, 'Malformed JPEG attachment');
  }
  const parts: Buffer[] = [Buffer.from([0xff, 0xd8])];
  let offset = 2;
  while (offset < input.length) {
    if (input[offset] !== 0xff) {
      throw new AiError(400, 'Malformed JPEG attachment');
    }
    while (offset < input.length && input[offset] === 0xff) offset += 1;
    if (offset >= input.length) {
      throw new AiError(400, 'Malformed JPEG attachment');
    }
    const marker = input[offset];
    offset += 1;
    if (marker === 0x00) {
      throw new AiError(400, 'Malformed JPEG attachment');
    }
    if (marker === 0xd9) {
      parts.push(Buffer.from([0xff, 0xd9]));
      return Buffer.concat(parts);
    }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      parts.push(Buffer.from([0xff, marker]));
      continue;
    }
    if (offset + 2 > input.length) {
      throw new AiError(400, 'Malformed JPEG attachment');
    }
    const length = input.readUInt16BE(offset);
    if (length < 2 || offset + length > input.length) {
      throw new AiError(400, 'Malformed JPEG attachment');
    }
    if (marker === 0xda) {
      parts.push(Buffer.from([0xff, 0xda]), input.subarray(offset, offset + length));
      offset += length;
      const scanStart = offset;
      let foundNextMarker = false;
      while (offset < input.length) {
        if (input[offset] === 0xff) {
          const ffStart = offset;
          let probe = offset;
          while (probe < input.length && input[probe] === 0xff) probe += 1;
          if (probe >= input.length) {
            throw new AiError(400, 'Malformed JPEG attachment');
          }
          const nextByte = input[probe];
          if (nextByte === 0x00 || (nextByte >= 0xd0 && nextByte <= 0xd7)) {
            offset = probe + 1;
            continue;
          }
          parts.push(input.subarray(scanStart, ffStart));
          offset = ffStart;
          foundNextMarker = true;
          break;
        }
        offset += 1;
      }
      if (!foundNextMarker) {
        throw new AiError(400, 'Malformed JPEG attachment');
      }
      continue;
    }
    if (!STRIPPED_JPEG_MARKERS.has(marker)) {
      parts.push(Buffer.from([0xff, marker]), input.subarray(offset, offset + length));
    }
    offset += length;
  }
  throw new AiError(400, 'Malformed JPEG attachment');
}

function stripPngMetadata(input: Buffer): Buffer {
  if (input.length < 8) throw new AiError(400, 'Malformed PNG attachment');
  const parts: Buffer[] = [input.subarray(0, 8)];
  let offset = 8;
  while (offset < input.length) {
    if (offset + 12 > input.length) {
      throw new AiError(400, 'Malformed PNG attachment');
    }
    const length = input.readUInt32BE(offset);
    const end = offset + 12 + length;
    if (length > 0x7fffffff || end > input.length) {
      throw new AiError(400, 'Malformed PNG attachment');
    }
    const type = input.subarray(offset + 4, offset + 8).toString('ascii');
    if (!STRIPPED_PNG_CHUNKS.has(type)) {
      parts.push(input.subarray(offset, end));
    }
    offset = end;
    if (type === 'IEND') {
      return Buffer.concat(parts);
    }
  }
  throw new AiError(400, 'Malformed PNG attachment');
}

function stripWebpMetadata(input: Buffer): Buffer {
  if (input.length < 12) throw new AiError(400, 'Malformed WebP attachment');
  const riffSize = input.readUInt32LE(4);
  const riffEnd = 8 + riffSize;
  if (riffSize < 4 || riffEnd > input.length) {
    throw new AiError(400, 'Malformed WebP attachment');
  }
  const chunks: Buffer[] = [];
  let payloadLength = 4; // 'WEBP'
  let hasImageChunk = false;
  let offset = 12;
  while (offset < riffEnd) {
    if (offset + 8 > riffEnd) {
      throw new AiError(400, 'Malformed WebP attachment');
    }
    const fourCc = input.subarray(offset, offset + 4).toString('ascii');
    const chunkSize = input.readUInt32LE(offset + 4);
    const dataEnd = offset + 8 + chunkSize;
    const paddedEnd = dataEnd + (chunkSize % 2);
    if (dataEnd > riffEnd || paddedEnd > riffEnd) {
      throw new AiError(400, 'Malformed WebP attachment');
    }
    if (fourCc === 'EXIF' || fourCc === 'XMP ') {
      offset = paddedEnd;
      continue;
    }
    if (fourCc === 'VP8X') {
      if (chunkSize < 10) throw new AiError(400, 'Malformed WebP attachment');
      const copy = Buffer.from(input.subarray(offset, paddedEnd));
      // Clear EXIF (bit 3, 0x08) and XMP (bit 2, 0x04) flags in VP8X header.
      copy[8] &= ~(0x08 | 0x04);
      chunks.push(copy);
      payloadLength += copy.length;
      hasImageChunk = true;
    } else {
      if (fourCc === 'VP8 ' || fourCc === 'VP8L') hasImageChunk = true;
      const slice = input.subarray(offset, paddedEnd);
      chunks.push(slice);
      payloadLength += slice.length;
    }
    offset = paddedEnd;
  }
  if (!hasImageChunk) throw new AiError(400, 'Malformed WebP attachment');
  const header = Buffer.alloc(12);
  header.write('RIFF', 0, 'ascii');
  header.writeUInt32LE(payloadLength, 4);
  header.write('WEBP', 8, 'ascii');
  return Buffer.concat([header, ...chunks]);
}

function sanitizeAttachmentName(raw: unknown, fallback: string): string {
  const value = typeof raw === 'string' ? raw : fallback;
  const cleaned = value
    .replace(/[\x00-\x1f\x7f<>'"]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
  return cleaned || fallback;
}

export function sanitizeAttachments(raw: unknown): SanitizedAttachment[] {
  if (!Array.isArray(raw)) throw new AiError(400, 'attachments must be an array');
  if (raw.length > AI_ATTACHMENT_MAX_FILES) {
    throw new AiError(400, `At most ${AI_ATTACHMENT_MAX_FILES} attachments are allowed`);
  }
  let totalBytes = 0;
  let totalTextChars = 0;
  return raw.map((entry: unknown, index) => {
    const item = entry && typeof entry === 'object' ? (entry as Record<string, unknown>) : null;
    if (!item || typeof item.dataBase64 !== 'string') {
      throw new AiError(400, `Attachment ${index + 1} has no data`);
    }
    const data = Buffer.from(item.dataBase64, 'base64');
    if (!data.length || data.length > AI_ATTACHMENT_MAX_BYTES) {
      throw new AiError(400, `Attachment ${index + 1} exceeds the size limit`);
    }
    totalBytes += data.length;
    if (totalBytes > AI_ATTACHMENT_MAX_TOTAL_BYTES) {
      throw new AiError(400, 'Total attachment size exceeds the 25 MB limit');
    }
    const mimeType = sniff(data);
    if (!mimeType) {
      throw new AiError(400, `Attachment ${index + 1} has an unsupported content type`);
    }
    if (mimeType === 'text/plain' || mimeType === 'text/csv') {
      const charLength = data.toString('utf8').length;
      totalTextChars += charLength;
      if (totalTextChars > AI_ATTACHMENT_MAX_TEXT_CHARS) {
        throw new AiError(400, 'Text attachments exceed the character limit');
      }
    }
    const sanitized =
      mimeType === 'image/jpeg'
        ? stripJpegMetadata(data)
        : mimeType === 'image/png'
          ? stripPngMetadata(data)
          : mimeType === 'image/webp'
            ? stripWebpMetadata(data)
            : data;
    return {
      name: sanitizeAttachmentName(item.name, `attachment-${index + 1}`),
      mimeType,
      data: sanitized,
    };
  });
}
