import { AI_ATTACHMENT_MAX_BYTES, AI_ATTACHMENT_MAX_FILES } from '../../shared/ai';

export type SanitizedAttachment = { name: string; mimeType: string; data: Buffer };

const TYPES = new Map<string, string>([
  ['ffd8ff', 'image/jpeg'],
  ['89504e470d0a1a0a', 'image/png'],
  ['25504446', 'application/pdf'],
  ['504b0304', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
]);

function sniff(buffer: Buffer): string | null {
  const hex = buffer.subarray(0, 12).toString('hex');
  for (const [signature, type] of TYPES) if (hex.startsWith(signature)) return type;
  if (
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  )
    return 'image/webp';
  if (!buffer.includes(0) && buffer.subarray(0, 4096).toString('utf8').includes(','))
    return 'text/csv';
  if (!buffer.includes(0)) return 'text/plain';
  return null;
}

function stripJpegMetadata(input: Buffer): Buffer {
  if (input.length < 4) return input;
  const parts = [input.subarray(0, 2)];
  let offset = 2;
  while (offset + 4 <= input.length && input[offset] === 0xff) {
    const marker = input[offset + 1];
    if (marker === 0xda || marker === 0xd9) {
      parts.push(input.subarray(offset));
      return Buffer.concat(parts);
    }
    const length = input.readUInt16BE(offset + 2);
    if (length < 2 || offset + 2 + length > input.length) break;
    if (marker !== 0xe1 && marker !== 0xed && marker !== 0xfe)
      parts.push(input.subarray(offset, offset + 2 + length));
    offset += 2 + length;
  }
  parts.push(input.subarray(offset));
  return Buffer.concat(parts);
}

function stripPngMetadata(input: Buffer): Buffer {
  const parts = [input.subarray(0, 8)];
  let offset = 8;
  while (offset + 12 <= input.length) {
    const length = input.readUInt32BE(offset);
    const end = offset + 12 + length;
    if (end > input.length) break;
    const type = input.subarray(offset + 4, offset + 8).toString('ascii');
    if (!['eXIf', 'tEXt', 'iTXt', 'zTXt'].includes(type)) parts.push(input.subarray(offset, end));
    offset = end;
    if (type === 'IEND') break;
  }
  return Buffer.concat(parts);
}

export function sanitizeAttachments(raw: unknown): SanitizedAttachment[] {
  if (!Array.isArray(raw)) throw new Error('attachments must be an array');
  if (raw.length > AI_ATTACHMENT_MAX_FILES)
    throw new Error(`At most ${AI_ATTACHMENT_MAX_FILES} attachments are allowed`);
  return raw.map((entry: any, index) => {
    if (!entry || typeof entry.dataBase64 !== 'string')
      throw new Error(`Attachment ${index + 1} has no data`);
    const data = Buffer.from(entry.dataBase64, 'base64');
    if (!data.length || data.length > AI_ATTACHMENT_MAX_BYTES)
      throw new Error(`Attachment ${index + 1} exceeds the size limit`);
    const mimeType = sniff(data);
    if (!mimeType) throw new Error(`Attachment ${index + 1} has an unsupported content type`);
    const sanitized =
      mimeType === 'image/jpeg'
        ? stripJpegMetadata(data)
        : mimeType === 'image/png'
          ? stripPngMetadata(data)
          : data;
    return {
      name: String(entry.name || `attachment-${index + 1}`).slice(0, 120),
      mimeType,
      data: sanitized,
    };
  });
}
