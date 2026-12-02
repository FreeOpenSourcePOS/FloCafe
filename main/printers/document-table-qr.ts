/** A table QR slip for a receipt printer: centered text around a raster QR code. */
import { printLabel } from '../print/print-labels.generated';
import {
  effectiveErrorLevel,
  fillTableQrText,
  type TableQrDesign,
  type TableQrSize,
} from '../../shared/table-qr';
import { encodeGsV0Band, DEFAULT_RASTER_MAX_BAND_HEIGHT } from '../../shared/print/raster';
import type { ThermalPrinterCapabilities } from '../../shared/print/thermal-capabilities';
import { qrMatrix } from '../services/table-qr-render';
import { normalizeThermalText, safePrinterText, wrapText } from './formatting-helpers';

export type TableQrSlip = {
  design: TableQrDesign;
  storeName: string;
  tableName: string;
  url: string;
  language: string;
};

const WIDTH_SHARE: Record<TableQrSize, number> = { small: 0.6, medium: 0.8, large: 1 };
const CODE_QUIET_MODULES = 4;

/** The code as GS v 0 bands, padded to the full paper width so it prints centered. */
export function qrRasterBytes(
  slip: TableQrSlip,
  printableDots: number,
): { bytes: Uint8Array; modules: number } {
  const matrix = qrMatrix(slip.url, effectiveErrorLevel(slip.design));
  const total = matrix.size + CODE_QUIET_MODULES * 2;
  const pixel = Math.max(2, Math.floor((printableDots * WIDTH_SHARE[slip.design.size]) / total));
  const side = total * pixel;
  if (side > printableDots) throw new Error('The code does not fit the paper width');
  const left = Math.floor((printableDots - side) / 2);
  const pixels = new Uint8Array(printableDots * side);
  for (let y = 0; y < matrix.size; y++) {
    for (let x = 0; x < matrix.size; x++) {
      if (!matrix.dark(x, y)) continue;
      for (let dy = 0; dy < pixel; dy++) {
        const row = (y + CODE_QUIET_MODULES) * pixel + dy;
        const start = row * printableDots + left + (x + CODE_QUIET_MODULES) * pixel;
        pixels.fill(1, start, start + pixel);
      }
    }
  }
  const parts: Uint8Array[] = [];
  for (let top = 0; top < side; top += DEFAULT_RASTER_MAX_BAND_HEIGHT) {
    const height = Math.min(DEFAULT_RASTER_MAX_BAND_HEIGHT, side - top);
    parts.push(
      encodeGsV0Band({
        widthDots: printableDots,
        heightDots: height,
        pixels: pixels.subarray(top * printableDots, (top + height) * printableDots),
      }),
    );
  }
  const bytes = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.length;
  }
  return { bytes, modules: matrix.size };
}

/** The text above and below the code, as lines the ESC/POS writer understands. */
export function slipTextLines(
  slip: TableQrSlip,
  columns: number,
  capabilities: ThermalPrinterCapabilities,
): { before: string[]; after: string[] } {
  const values = { table_name: slip.tableName, store_name: slip.storeName, url: slip.url };
  const centered = (text: string, style = '') =>
    wrapText(normalizeThermalText(safePrinterText(text), capabilities), columns).map((line) =>
      style ? `{CENTER}${style}${line}{/${style.slice(1)}{/CENTER}` : `{CENTER}${line}{/CENTER}`,
    );
  const header = fillTableQrText(
    slip.design.header || printLabel(slip.language, 'print.tableQr.scanToOrder'),
    values,
  ).trim();
  const footer = fillTableQrText(slip.design.footer, values).trim();
  const wifi = fillTableQrText(slip.design.wifi, values).trim();
  const before = ['{INIT}', ...(header ? centered(header, '{BOLD}') : []), ''];
  const after = [
    '',
    ...(footer ? centered(footer, '{DOUBLE_HEIGHT}') : []),
    ...(wifi ? ['', ...centered(wifi)] : []),
    '{FEED}',
    '{CUT}',
  ];
  return { before, after };
}
