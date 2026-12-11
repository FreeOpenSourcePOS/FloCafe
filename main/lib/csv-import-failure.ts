import log from 'electron-log/main';

/**
 * Logs an unexpected menu CSV import failure with its cause for support and returns the generic
 * response body. The UI shows a localized message, so the English cause stays out of the response.
 */
export function menuCsvImportFailureBody(error: unknown): { error: string } {
  const message = error instanceof Error ? error.message : String(error);
  log.error('[MenuCsv] import failed', error instanceof Error ? error.stack || message : message);
  return { error: 'Menu CSV import failed' };
}
