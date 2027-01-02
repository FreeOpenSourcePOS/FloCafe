/** The "Served by" line: who took the order. */

import { resolveValueDirection } from './direction';
import type { DirectionalText, SemanticLabel } from './document';
import type { TextDirection } from './types';
import { wrapToDisplayCells } from './width';

export interface PrintedStaffName {
  readonly label: SemanticLabel;
  readonly name: DirectionalText;
}

/** Snapshot input; set only when the store prints the name and a staff member took the order. */
export interface StaffNameSnapshot {
  readonly staffName?: string;
}

/** Document block field, absent when no name prints. */
export interface ServedByFields {
  readonly servedBy?: PrintedStaffName;
}

/** One line of plain text: control characters and line breaks become spaces. */
export function cleanStaffName(value: unknown): string {
  return typeof value === 'string' ? value.replace(/[\p{Cc}\p{Zl}\p{Zp}\s]+/gu, ' ').trim() : '';
}

export function servedByField(
  staffName: unknown,
  label: SemanticLabel,
  base: TextDirection,
): ServedByFields {
  const text = cleanStaffName(staffName);
  if (!text) return {};
  const name = Object.freeze({ text, direction: resolveValueDirection(text, base) });
  return { servedBy: Object.freeze({ label, name }) };
}

/** Guard for a `{ label, name }` header field, from the document's own part guards. */
export function labelledNameGuard(
  isRecord: (value: unknown) => value is Record<string, unknown>,
  isLabel: (value: unknown) => boolean,
  isText: (value: unknown) => boolean,
): (value: unknown) => boolean {
  return (value) => isRecord(value) && isLabel(value.label) && isText(value.name);
}

export function servedByText(servedBy: PrintedStaffName): string {
  return `${servedBy.label.primary}: ${servedBy.name.text}`;
}

/** The line wrapped to the paper for the browser-side encoders; none without a name. */
export function servedByLines(label: string, staffName: unknown, columns: number): string[] {
  const name = cleanStaffName(staffName);
  return name ? wrapToDisplayCells(`${label}: ${name}`, Math.max(1, columns)) : [];
}
