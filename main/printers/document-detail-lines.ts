import type { ThermalPrinterCapabilities } from '../../shared/print/thermal-capabilities';
import { servedByText, type PrintedStaffName } from '../../shared/print/staff-name';
import { pushWrapped, pushWrappedShapedLine } from './formatting-helpers';

interface DetailSegment {
  readonly main: string[];
  readonly sourceLines: { readonly main: string[] };
  readonly sourceControlLines: { readonly main: string[] };
}

/** Wraps each text onto the segment's main lines, keeping source and control lines in step. */
export function pushWrappedDetails(
  segment: DetailSegment,
  texts: readonly string[],
  cols: number,
  language: string,
  capabilities?: ThermalPrinterCapabilities,
): void {
  for (const text of texts) {
    const start = segment.main.length;
    pushWrapped(segment.main, text, cols, language, capabilities);
    segment.sourceLines.main.push(text);
    segment.sourceControlLines.main.push(segment.main[start] ?? '');
  }
}

/** Partner-order fact lines from an order row, cleaned with the caller's line sanitizer. */
export function partnerLinesOf(order: unknown, clean: (value: unknown) => string): string[] {
  const raw = (order as { partner_lines?: unknown } | null)?.partner_lines;
  return (Array.isArray(raw) ? raw : []).map(clean).filter((line) => line.length > 0);
}

/** The "Served by" receipt line, wrapped; none when the document carries no name. */
export function servedByReceiptLines(
  servedBy: PrintedStaffName | undefined,
  cols: number,
  options: {
    readonly arabicShaping: boolean;
    readonly language: string;
    readonly capabilities?: ThermalPrinterCapabilities;
  },
): string[] {
  const lines: string[] = [];
  if (!servedBy) return lines;
  const { arabicShaping, language, capabilities } = options;
  const text = servedByText(servedBy);
  pushWrappedShapedLine(lines, text, cols, arabicShaping, language, capabilities);
  return lines;
}
