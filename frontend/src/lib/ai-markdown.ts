/**
 * Safe markdown subset for assistant replies. Produces a plain AST: raw HTML is never
 * interpreted (it stays literal text) and links are kept only for http and https URLs.
 */

export type MdInline =
  | { t: 'text'; v: string }
  | { t: 'br' }
  | { t: 'code'; v: string }
  | { t: 'strong'; c: MdInline[] }
  | { t: 'em'; c: MdInline[] }
  | { t: 'link'; href: string; c: MdInline[] };

export type MdAlign = 'start' | 'center' | 'end' | null;

export type MdBlock =
  | { t: 'p'; c: MdInline[] }
  | { t: 'h'; level: number; c: MdInline[] }
  | { t: 'ul'; items: MdInline[][] }
  | { t: 'ol'; start: number; items: MdInline[][] }
  | { t: 'code'; lang: string; v: string }
  | { t: 'quote'; c: MdBlock[] }
  | { t: 'hr' }
  | { t: 'table'; align: MdAlign[]; head: MdInline[][]; rows: MdInline[][][] };

const MAX_DEPTH = 6;
const MAX_TABLE_COLUMNS = 24;

export function safeHttpUrl(raw: string): string | null {
  const value = raw.trim();
  if (!/^https?:\/\//i.test(value)) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

/** Index of the `)` that closes a link destination, skipping balanced pairs such as `alert(1)`. */
function closingParen(src: string, from: number): number {
  let depth = 1;
  for (let i = from; i < src.length; i += 1) {
    if (src[i] === '\\') i += 1;
    else if (src[i] === '(') depth += 1;
    else if (src[i] === ')' && --depth === 0) return i;
  }
  return -1;
}

const ESCAPABLE = '\\`*_[]()#+-.!|>~{}<';

export function parseInline(src: string, depth = 0): MdInline[] {
  const out: MdInline[] = [];
  let text = '';
  const flush = () => {
    if (text) out.push({ t: 'text', v: text });
    text = '';
  };
  const inner = (s: string) =>
    depth >= MAX_DEPTH ? [{ t: 'text', v: s } as MdInline] : parseInline(s, depth + 1);
  let i = 0;
  while (i < src.length) {
    const ch = src[i];
    if (ch === '\\' && i + 1 < src.length && ESCAPABLE.includes(src[i + 1])) {
      text += src[i + 1];
      i += 2;
      continue;
    }
    if (ch === '\n') {
      flush();
      out.push({ t: 'br' });
      i += 1;
      continue;
    }
    if (ch === '`') {
      const end = src.indexOf('`', i + 1);
      if (end > i + 1) {
        flush();
        out.push({ t: 'code', v: src.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
    }
    if (ch === '*' && src[i + 1] === '*') {
      const end = src.indexOf('**', i + 2);
      if (end > i + 2) {
        flush();
        out.push({ t: 'strong', c: inner(src.slice(i + 2, end)) });
        i = end + 2;
        continue;
      }
    }
    if (ch === '*' || ch === '_') {
      const prev = i > 0 ? src[i - 1] : ' ';
      const next = src[i + 1];
      const boundaryOk = ch === '*' || !/[\p{L}\p{N}]/u.test(prev);
      if (boundaryOk && next && !/\s/.test(next) && next !== ch) {
        let end = src.indexOf(ch, i + 1);
        while (end !== -1 && (/\s/.test(src[end - 1]) || src[end + 1] === ch)) {
          end = src.indexOf(ch, end + 1);
        }
        if (end > i + 1) {
          flush();
          out.push({ t: 'em', c: inner(src.slice(i + 1, end)) });
          i = end + 1;
          continue;
        }
      }
    }
    if (ch === '[') {
      const close = src.indexOf('](', i + 1);
      const end = close === -1 ? -1 : closingParen(src, close + 2);
      if (close > i && end > close) {
        const label = src.slice(i + 1, close);
        const target =
          src
            .slice(close + 2, end)
            .trim()
            .split(/\s+/)[0] ?? '';
        const href = safeHttpUrl(target);
        flush();
        out.push(href ? { t: 'link', href, c: inner(label) } : { t: 'text', v: label });
        i = end + 1;
        continue;
      }
    }
    text += ch;
    i += 1;
  }
  flush();
  return out;
}

const FENCE = /^\s{0,3}(`{3,}|~{3,})\s*([\w+-]*)/;
const HEADING = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const HR = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
const UL = /^\s{0,3}[-*+]\s+(.*)$/;
const OL = /^\s{0,3}(\d{1,9})[.)]\s+(.*)$/;
const QUOTE = /^\s{0,3}>\s?(.*)$/;
const TABLE_SEP = /^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/;

function splitRow(line: string): string[] {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  const cells: string[] = [];
  let cell = '';
  for (let i = 0; i < s.length; i += 1) {
    if (s[i] === '\\' && s[i + 1] === '|') {
      cell += '|';
      i += 1;
    } else if (s[i] === '|') {
      cells.push(cell.trim());
      cell = '';
    } else {
      cell += s[i];
    }
  }
  cells.push(cell.trim());
  return cells;
}

const startsBlock = (line: string) =>
  FENCE.test(line) ||
  HEADING.test(line) ||
  HR.test(line) ||
  UL.test(line) ||
  OL.test(line) ||
  QUOTE.test(line);

export function parseMarkdown(src: string, depth = 0): MdBlock[] {
  const lines = src.replace(/\r\n?/g, '\n').split('\n');
  const blocks: MdBlock[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i += 1;
      continue;
    }
    const fence = FENCE.exec(line);
    if (fence) {
      const marker = fence[1];
      const body: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].trim().startsWith(marker)) {
        body.push(lines[i]);
        i += 1;
      }
      i += 1;
      blocks.push({ t: 'code', lang: fence[2] || '', v: body.join('\n') });
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      blocks.push({ t: 'h', level: heading[1].length, c: parseInline(heading[2]) });
      i += 1;
      continue;
    }
    if (HR.test(line)) {
      blocks.push({ t: 'hr' });
      i += 1;
      continue;
    }
    if (
      line.includes('|') &&
      i + 1 < lines.length &&
      TABLE_SEP.test(lines[i + 1]) &&
      lines[i + 1].includes('-')
    ) {
      const head = splitRow(line).slice(0, MAX_TABLE_COLUMNS);
      const align = splitRow(lines[i + 1])
        .slice(0, head.length)
        .map((cell): MdAlign => {
          const left = cell.startsWith(':');
          const right = cell.endsWith(':');
          return left && right ? 'center' : right ? 'end' : left ? 'start' : null;
        });
      i += 2;
      const rows: MdInline[][][] = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        const cells = splitRow(lines[i]).slice(0, head.length);
        while (cells.length < head.length) cells.push('');
        rows.push(cells.map((cell) => parseInline(cell)));
        i += 1;
      }
      while (align.length < head.length) align.push(null);
      blocks.push({ t: 'table', align, head: head.map((cell) => parseInline(cell)), rows });
      continue;
    }
    if (QUOTE.test(line) && depth < 3) {
      const body: string[] = [];
      while (i < lines.length && QUOTE.test(lines[i])) {
        body.push(QUOTE.exec(lines[i])![1]);
        i += 1;
      }
      blocks.push({ t: 'quote', c: parseMarkdown(body.join('\n'), depth + 1) });
      continue;
    }
    const ordered = OL.exec(line);
    if (UL.test(line) || ordered) {
      const isOrdered = Boolean(ordered);
      const start = ordered ? Number(ordered[1]) : 1;
      const items: string[] = [];
      while (i < lines.length) {
        const item = isOrdered ? OL.exec(lines[i]) : UL.exec(lines[i]);
        if (item) {
          items.push(isOrdered ? item[2] : item[1]);
          i += 1;
        } else if (/^\s{2,}\S/.test(lines[i]) && items.length > 0) {
          items[items.length - 1] += `\n${lines[i].trim()}`;
          i += 1;
        } else {
          break;
        }
      }
      const parsed = items.map((item) => parseInline(item));
      blocks.push(isOrdered ? { t: 'ol', start, items: parsed } : { t: 'ul', items: parsed });
      continue;
    }
    const para: string[] = [line.trim()];
    i += 1;
    while (i < lines.length && lines[i].trim() && !startsBlock(lines[i])) {
      para.push(lines[i].trim());
      i += 1;
    }
    blocks.push({ t: 'p', c: parseInline(para.join('\n')) });
  }
  return blocks;
}
