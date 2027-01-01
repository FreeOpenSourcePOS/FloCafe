import { orderLabelText } from '@print/order-label';
import { driveThroughLabelledLines } from '@/lib/drive-through';
import { wrapPrinterText, type PrintWarning } from './warnings';

type LinePrinter<T> = (
  enc: T,
  value: string,
  warnings: PrintWarning[] | undefined,
  isStoreName: boolean,
  arabicShaping: boolean,
  centerCols: undefined,
  maxCols: number,
) => T;

/** The order label and drive-through facts, for layouts built from the order itself. */
export function orderFactLines(
  order: Parameters<typeof driveThroughLabelledLines>[0] & { order_label?: string | null },
  label: (key: string) => string,
): string[] {
  const value = orderLabelText(order?.order_label);
  return [
    ...(value ? [`${label('pos.orderLabel')}: ${value}`] : []),
    ...driveThroughLabelledLines(order, label),
  ];
}

/** Prints the order-type facts under the customer block, one per line. */
export function printExtraLines<T extends { newline(): unknown }>(
  enc: T,
  lines: readonly (string | { text: string })[] | undefined,
  print: LinePrinter<T>,
  warnings: PrintWarning[] | undefined,
  arabicShaping: boolean,
  cols: number,
): void {
  for (const line of lines ?? []) {
    const text = typeof line === 'string' ? line : line.text;
    // Shaped text is cut, not wrapped, by the writer below, so split long values first.
    for (const row of wrapPrinterText(text, cols)) {
      print(enc, row, warnings, false, arabicShaping, undefined, cols).newline();
    }
  }
}
