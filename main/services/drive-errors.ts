import log from 'electron-log';
import { sanitizeLogTail } from '../lib/log-sanitizer';

const MAX_LOGGED_MESSAGE = 300;
// Kept off the error object so a cause never reaches an API reply or telemetry.
const driveErrorCauses = new WeakMap<object, unknown>();

export function providerStatus(error: unknown): number | null {
  const candidate = error as { response?: { status?: unknown }; status?: unknown } | null;
  const status = candidate?.response?.status ?? candidate?.status;
  return typeof status === 'number' && Number.isInteger(status) ? status : null;
}

/** Remembers the error a safe Drive error code was made from, for the log. */
export function withDriveCause<T extends object>(classified: T, source: unknown): T {
  const known = source !== null && typeof source === 'object' && driveErrorCauses.get(source);
  driveErrorCauses.set(classified, known || source);
  return classified;
}

function providerReason(error: unknown): string | null {
  const body = (error as { response?: { data?: { error?: unknown } } } | null)?.response?.data
    ?.error;
  if (typeof body === 'string') return body;
  const details = body as { errors?: Array<{ reason?: unknown }>; status?: unknown } | undefined;
  const reason = details?.errors?.[0]?.reason ?? details?.status;
  return typeof reason === 'string' ? reason : null;
}

/** Writes why a Drive operation failed to the app log, without tokens or request details. */
export function logDriveFailure(operation: string, classified: { code?: unknown }): void {
  const cause = driveErrorCauses.get(classified) ?? classified;
  const source = cause as { name?: unknown; code?: unknown; message?: unknown } | null;
  log.error(
    `[Google Drive] ${operation} failed:`,
    JSON.stringify({
      result: classified.code,
      status: providerStatus(cause),
      reason: providerReason(cause),
      name: source?.name,
      code: source?.code,
      message: sanitizeLogTail(String(source?.message ?? cause)).slice(0, MAX_LOGGED_MESSAGE),
    }),
  );
}

/**
 * Whether Google no longer accepts the token. Google answers `invalid_token` when access was
 * already removed from the Google account, so there is nothing left to revoke.
 */
export async function isTokenRevoked(response: Response): Promise<boolean> {
  if (response.ok) return true;
  const body = (await response.json().catch(() => null)) as { error?: unknown } | null;
  if (response.status === 400 && body?.error === 'invalid_token') return true;
  log.warn('[Google Drive] Google did not confirm the disconnect:', response.status);
  return false;
}
