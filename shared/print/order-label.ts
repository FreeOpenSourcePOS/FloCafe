/** The optional temporary order label (plate, buzzer, tent or caller name) as printed truth. */
import { resolveValueDirection } from './direction';
import type { DirectionalText, SemanticLabel } from './document';
import type { TextDirection } from './types';

export interface PrintedOrderLabel {
  readonly label: SemanticLabel;
  readonly value: DirectionalText;
}

/** One-line label text, or '' when the order carries none. */
export function orderLabelText(value: unknown): string {
  return typeof value === 'string' ? value.replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ').trim() : '';
}

/** `{ orderLabel }` for a document block, or nothing so unlabelled documents stay unchanged. */
export function orderLabelField(
  value: unknown,
  label: SemanticLabel,
  base: TextDirection,
): { orderLabel?: PrintedOrderLabel } {
  const text = orderLabelText(value);
  if (!text) return {};
  const directional = Object.freeze({ text, direction: resolveValueDirection(text, base) });
  return { orderLabel: Object.freeze({ label, value: directional }) };
}

/** The captioned receipt line, as a list so it can be spread; empty without a label. */
export function orderLabelLines(value: unknown, label: SemanticLabel): string[] {
  const text = orderLabelText(value);
  return text ? [`${label.primary}: ${text}`] : [];
}
