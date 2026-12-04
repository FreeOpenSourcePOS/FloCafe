import type { FelPrintSnapshot } from './document';
import {
  GENERIC_THERMAL_CAPABILITIES,
  isThermalTextRepresentable,
  normalizeThermalText,
  type ThermalPrinterCapabilities,
} from './thermal-capabilities';
import { neutralizeLineTokens } from './text-size';
import { displayCellWidth, wrapToDisplayCells } from './width';

export type FelParagraphStyle = 'title' | 'center' | 'left';

/** One logical FEL paragraph already wrapped to the receipt width. */
export interface FelParagraph {
  readonly style: FelParagraphStyle;
  /** Unwrapped text, for renderers that re-lay out (raster). */
  readonly source: string;
  readonly lines: readonly string[];
}

function paragraph(style: FelParagraphStyle, source: string, columns: number): FelParagraph {
  return { style, source, lines: wrapToDisplayCells(source, columns) };
}

function labeledRow(label: string, value: string, columns: number): FelParagraph {
  const prefix = `${label}: `;
  const indent = ' '.repeat(displayCellWidth(prefix));
  const valueColumns = Math.max(1, columns - displayCellWidth(prefix));
  const lines = wrapToDisplayCells(value, valueColumns).map(
    (line, index) => (index === 0 ? prefix : indent) + line,
  );
  return { style: 'left', source: `${prefix}${value}`, lines };
}

/**
 * Lay out the legal FEL receipt block: title, emitter, rows, phrases, legend
 * and tip note. A non-fiscal external receipt prints only the title and tip note. Pure and width-exact so every renderer prints the same lines.
 */
export function layoutFelBlock(snapshot: FelPrintSnapshot, columns: number): FelParagraph[] {
  const out: FelParagraph[] = [paragraph('title', snapshot.title, columns)];
  if (snapshot.mode === 'external') {
    if (snapshot.tipNote?.trim()) out.push(paragraph('left', snapshot.tipNote, columns));
    return out;
  }
  const { emitter } = snapshot;
  for (const text of [emitter.nombreComercial, emitter.razonSocial]) {
    if (text.trim()) out.push(paragraph('center', text, columns));
  }
  if (emitter.nit.trim()) out.push(paragraph('center', `NIT: ${emitter.nit}`, columns));
  if (emitter.direccion.trim()) out.push(paragraph('center', emitter.direccion, columns));
  for (const row of snapshot.rows) out.push(labeledRow(row.label, row.value, columns));
  for (const phrase of snapshot.phrases) {
    if (phrase.trim()) out.push(paragraph('center', phrase, columns));
  }
  if (snapshot.legend?.trim()) out.push(paragraph('center', snapshot.legend, columns));
  if (snapshot.tipNote?.trim()) out.push(paragraph('left', snapshot.tipNote, columns));
  return out;
}

/**
 * Legal FEL lines must never be dropped for an accent the printer cannot
 * encode, so text the printer cannot represent is folded to unaccented letters.
 * Raster-capable printers keep the original and draw it as an image.
 */
export function felThermalText(text: string, capabilities?: ThermalPrinterCapabilities): string {
  const caps = capabilities ?? GENERIC_THERMAL_CAPABILITIES;
  const normalized = normalizeThermalText(neutralizeLineTokens(text), caps);
  if (caps.raster.enabled === true || isThermalTextRepresentable(normalized, caps)) {
    return normalized;
  }
  return normalized
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .normalize('NFC');
}
