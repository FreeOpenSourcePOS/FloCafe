/** A printable table card as SVG, built from the owner's design. */
import QRCode from 'qrcode';
import {
  effectiveErrorLevel,
  fillTableQrText,
  resolveDirection,
  type TableQrDesign,
  type TableQrErrorLevel,
  type TableQrSize,
} from '../../shared/table-qr';

export const CARD_WIDTH_MM = 105;
export const CARD_HEIGHT_MM = 148;

const QR_MM: Record<TableQrSize, number> = { small: 50, medium: 62, large: 74 };

export type CardInput = {
  design: TableQrDesign;
  storeName: string;
  tableName: string;
  url: string;
  /** Used when the design names no language. */
  language: string;
  /** Text for an empty header. */
  defaultHeader: string;
};

export type QrMatrix = { size: number; dark: (x: number, y: number) => boolean };

export function qrMatrix(text: string, level: TableQrErrorLevel): QrMatrix {
  const code = QRCode.create(text, { errorCorrectionLevel: level });
  const { size, data } = code.modules;
  return { size, dark: (x, y) => data[y * size + x] === 1 };
}

const escapeXml = (text: string) => text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);

function luminance(hex: string): number {
  const channel = (offset: number) => {
    const value = parseInt(hex.slice(offset, offset + 2), 16) / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

/** A colour too light to scan falls back to black for the code itself. */
export function codeColor(accent: string): string {
  return accent && luminance(accent) < 0.2 ? accent : '#000000';
}

const wide = (char: string) => /[ᄀ-ᅟ⺀-꓏가-힣豈-﫿︰-﹏＀-｠]/.test(char);

/** Wraps on spaces by an estimate of the text's width, breaking long words. */
export function wrapLines(text: string, maxUnits: number, maxLines: number): string[] {
  const units = (value: string) => [...value].reduce((sum, char) => sum + (wide(char) ? 2 : 1), 0);
  const lines: string[] = [];
  let current = '';
  const push = () => {
    if (current) lines.push(current);
    current = '';
  };
  for (const word of text.split(/\s+/).filter(Boolean)) {
    let rest = word;
    while (units(rest) > maxUnits) {
      let cut = '';
      for (const char of rest) {
        if (units(cut + char) > maxUnits) break;
        cut += char;
      }
      push();
      lines.push(cut);
      rest = rest.slice(cut.length);
    }
    const joined = current ? `${current} ${rest}` : rest;
    if (units(joined) > maxUnits) {
      push();
      current = rest;
    } else {
      current = joined;
    }
  }
  push();
  return lines.slice(0, maxLines);
}

function modulePath(matrix: QrMatrix, originX: number, originY: number, cell: number): string {
  const parts: string[] = [];
  const round = (value: number) => Math.round(value * 1000) / 1000;
  for (let y = 0; y < matrix.size; y++) {
    let x = 0;
    while (x < matrix.size) {
      if (!matrix.dark(x, y)) {
        x++;
        continue;
      }
      let end = x;
      while (end < matrix.size && matrix.dark(end, y)) end++;
      parts.push(
        `M${round(originX + x * cell)} ${round(originY + y * cell)}h${round((end - x) * cell)}v${round(cell)}h${round(-(end - x) * cell)}z`,
      );
      x = end;
    }
  }
  return parts.join('');
}

export function renderCardSvg(input: CardInput): string {
  const { design } = input;
  const level = effectiveErrorLevel(design);
  const matrix = qrMatrix(input.url, level);
  const quiet = 4;
  const side = QR_MM[design.size];
  const cell = side / (matrix.size + quiet * 2);
  const direction = resolveDirection(design, input.language);
  const values = { table_name: input.tableName, store_name: input.storeName, url: input.url };
  const accent = design.accent || '#000000';
  const ink = codeColor(design.accent);
  const anchorX = CARD_WIDTH_MM / 2;
  const parts: string[] = [];

  const text = (lines: string[], y: number, size: number, weight: number, fill: string): number => {
    let at = y;
    for (const line of lines) {
      parts.push(
        `<text x="${anchorX}" y="${at}" text-anchor="middle" font-size="${size}" font-weight="${weight}" fill="${fill}">${escapeXml(line)}</text>`,
      );
      at += size * 1.25;
    }
    return at;
  };

  parts.push(
    `<rect x="0.5" y="0.5" width="${CARD_WIDTH_MM - 1}" height="${CARD_HEIGHT_MM - 1}" rx="4" fill="#ffffff" stroke="${accent}" stroke-width="0.5"/>`,
  );
  if (design.accent) {
    parts.push(
      `<rect x="0.5" y="0.5" width="${CARD_WIDTH_MM - 1}" height="7" rx="3.5" fill="${accent}"/>`,
    );
  }

  const header = fillTableQrText(design.header || input.defaultHeader, values).trim();
  let y = 20;
  if (header) y = text(wrapLines(header, 26, 3), y, 8, 700, ink);

  const top = Math.max(y, 34);
  const left = (CARD_WIDTH_MM - side) / 2;
  parts.push(
    `<path d="${modulePath(matrix, left + quiet * cell, top + quiet * cell, cell)}" fill="${ink}"/>`,
  );
  if (design.logo) {
    const hole = side * 0.2;
    const at = left + (side - hole) / 2;
    parts.push(
      `<rect x="${at - 1}" y="${top + (side - hole) / 2 - 1}" width="${hole + 2}" height="${hole + 2}" fill="#ffffff"/>`,
      `<image x="${at}" y="${top + (side - hole) / 2}" width="${hole}" height="${hole}" href="${design.logo}" preserveAspectRatio="xMidYMid meet"/>`,
    );
  }

  y = top + side + 8;
  const footer = fillTableQrText(design.footer, values).trim();
  if (footer) y = text(wrapLines(footer, 24, 3), y, 7, 600, '#000000');
  const wifi = fillTableQrText(design.wifi, values).trim();
  if (wifi) y = text(wrapLines(wifi, 34, 2), y + 1.5, 4.2, 400, '#333333');

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${CARD_WIDTH_MM} ${CARD_HEIGHT_MM}" ` +
    `width="${CARD_WIDTH_MM}mm" height="${CARD_HEIGHT_MM}mm" direction="${direction}" ` +
    `font-family="system-ui, -apple-system, 'Segoe UI', Roboto, 'Noto Sans', Arial, sans-serif">` +
    parts.join('') +
    `</svg>`
  );
}
