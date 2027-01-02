/** Column budgets for the 4-column item table: name, qty, rate, amount. */

import { displayCellWidth, graphemeSegments } from '@print/width';

export type Col4Widths = [number, number, number, number];

export function col4Widths(cols: number): Col4Widths {
  if (cols >= 48) return [20, 4, 11, 13];
  if (cols < 32) {
    const qtyWidth = 3;
    const rateWidth = Math.max(4, Math.floor((cols - qtyWidth - 4) / 2));
    const amountWidth = Math.max(4, cols - qtyWidth - 4 - rateWidth);
    return [
      Math.max(4, cols - qtyWidth - rateWidth - amountWidth),
      qtyWidth,
      rateWidth,
      amountWidth,
    ];
  }
  return [14, 3, 7, 8];
}

export function colsForCol4(widths: Col4Widths): number {
  return widths.reduce((total, width) => total + width, 0);
}

export function fitLabeledValue(label: string, value: string, cols: number): string[] {
  const prefix = `${label}: `;
  const valueWidth = Math.max(1, cols - displayCellWidth(prefix));
  const lines: string[] = [];
  let current = '';
  let currentWidth = 0;
  for (const grapheme of graphemeSegments(value)) {
    const graphemeWidth = displayCellWidth(grapheme);
    if (current && currentWidth + graphemeWidth > valueWidth) {
      lines.push((lines.length === 0 ? prefix : '') + current);
      current = '';
      currentWidth = 0;
    }
    current += grapheme;
    currentWidth += graphemeWidth;
  }
  if (current || lines.length === 0) lines.push((lines.length === 0 ? prefix : '') + current);
  return lines;
}
