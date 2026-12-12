import { isAxiosError } from 'axios';

/** "Import failed: <what the server rejected>", so the row and column reach the screen. */
export function csvImportErrorText(error: unknown, prefix: string): string {
  const detail = isAxiosError<{ error?: unknown }>(error) ? error.response?.data?.error : null;
  return typeof detail === 'string' && detail && detail !== 'regional_not_configured'
    ? `${prefix}: ${detail}`
    : prefix;
}
