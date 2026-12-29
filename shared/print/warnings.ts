/** Common warning contract shared by native, WebUSB, and browser print adapters. */
export type PrintWarningKind = 'line' | 'financial' | 'configuration' | 'locale';

export interface PrintWarning {
  field: string;
  text: string;
  message: string;
  kind?: PrintWarningKind;
}

const RASTER_FAILURE_PREFIX = 'Raster rendering failed';

export function hasFinancialPrintWarning(warnings: readonly PrintWarning[]): boolean {
  return warnings.some((warning) => warning.kind === 'financial');
}

/**
 * Warnings for a job whose native text copy prints because image output failed. If that copy
 * dropped nothing, the image failures become one notice; otherwise they keep refusing the job.
 */
export function mergeRasterFallbackWarnings(
  native: readonly PrintWarning[],
  raster: readonly PrintWarning[],
): PrintWarning[] {
  const dropsText = (warning: PrintWarning): boolean =>
    warning.kind === 'line' || warning.kind === 'financial';
  if (!raster.some(dropsText) || native.some(dropsText)) return [...native, ...raster];
  return [
    ...native,
    ...raster.filter((warning) => !dropsText(warning)),
    {
      field: 'raster renderer',
      text: '',
      message:
        'Image printing failed, so the text copy was printed. Accented letters may be printed without their accents. Nothing is missing.',
      kind: 'configuration',
    },
  ];
}

/** Fail-closed refusal: names the row, why neither text nor image output worked, and what to try. */
/** `includeRowText: false` leaves out the row (amounts, item names) for reports that leave the machine. */
export function makeFinancialPrintRefusalMessage(
  warnings: readonly PrintWarning[],
  includeRowText = true,
): string {
  const financial = warnings.filter((warning) => warning.kind === 'financial');
  const row = financial.find((warning) => warning.text.trim().length > 0);
  const rasterFailure = financial.find((warning) =>
    warning.message.startsWith(RASTER_FAILURE_PREFIX),
  );
  const rowText = row && includeRowText ? `: ${row.text.trim().replace(/\s*\n\s*/g, ' / ')}` : '';
  const cause = rasterFailure
    ? `The printer cannot print these characters as text, and printing them as an image failed (${rasterFailure.message}).`
    : 'The printer cannot print these characters as text, and no image fallback is available on this print path.';
  return `Receipt not printed: a financial row contains unsupported printer text${rowText}. ${cause} Nothing was printed, so no amount is missing. Try again, or use system/browser printing.`;
}
