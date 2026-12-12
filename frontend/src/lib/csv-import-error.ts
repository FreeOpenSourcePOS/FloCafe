import { isAxiosError } from 'axios';

/** "Import failed: <what the server rejected>", so the row and column reach the screen. */
export function csvImportErrorText(error: unknown, prefix: string): string {
  // Only a 400 carries the importer's reason; other failures keep the localized message alone.
  const detail =
    isAxiosError<{ error?: unknown }>(error) && error.response?.status === 400
      ? error.response.data?.error
      : null;
  return typeof detail === 'string' && detail ? `${prefix}: ${detail}` : prefix;
}
