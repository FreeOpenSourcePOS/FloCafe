/** Request-level rules that apply while Demo mode is active. */
import type { NextFunction, Request, Response } from 'express';
import { DEMO_FILE_PREFIX } from '../../shared/demo';
import { isDemoMode } from './runtime';

/**
 * Writes under these paths reach an outside service, copy live data in, or reuse a
 * live-store reset. Reads stay open so screens can show their state.
 */
const REFUSED_WRITE_PREFIXES = [
  '/api/whatsapp',
  '/api/gateway',
  '/api/settings/cloud',
  '/api/settings/cloud-backup',
  '/api/settings/google-drive',
  '/api/settings/dropbox',
  '/api/settings/offline-mode',
  '/api/support-ticket',
  '/api/secure-network',
  '/api/connect',
  '/api/db/restore',
  '/api/db/import',
  '/api/db-tools/initialize',
  '/api/db-tools/currency-reset',
  '/api/db-tools/purge-transactions',
  '/api/auth/setup/restore',
  '/api/auth/recover-password/cloud',
  '/api/integrations',
];

export function isRefusedInDemo(method: string, path: string): boolean {
  if (['GET', 'HEAD', 'OPTIONS'].includes(method.toUpperCase())) return false;
  // Express matches routes without regard to case, so the check must too.
  const normalized = path.toLowerCase().replace(/\/{2,}/g, '/');
  return REFUSED_WRITE_PREFIXES.some(
    (prefix) => normalized === prefix || normalized.startsWith(`${prefix}/`),
  );
}

export function prefixAttachmentName(header: string): string {
  return header.replace(
    /(filename\*?\s*=\s*(?:UTF-8'')?)(?:(")([^"]*)"|([^;\s"]+))/gi,
    (
      match,
      prefix: string,
      quote: string | undefined,
      quotedName: string | undefined,
      bareName: string | undefined,
    ) => {
      const name = quotedName ?? bareName ?? '';
      if (!name || name.toUpperCase().startsWith(DEMO_FILE_PREFIX)) return match;
      return quote
        ? `${prefix}"${DEMO_FILE_PREFIX}${name}"`
        : `${prefix}${DEMO_FILE_PREFIX}${name}`;
    },
  );
}

/** Refuses outward actions and marks every downloaded file name as demo output. */
export function demoModeGuard(req: Request, res: Response, next: NextFunction): void {
  if (!isDemoMode()) return next();
  if (isRefusedInDemo(req.method, req.path)) {
    res.status(403).json({ error: 'This is unavailable in Demo mode', code: 'demo_mode' });
    return;
  }
  const setHeader = res.setHeader.bind(res);
  res.setHeader = ((name: string, value: number | string | readonly string[]) =>
    setHeader(
      name,
      name.toLowerCase() === 'content-disposition' && typeof value === 'string'
        ? prefixAttachmentName(value)
        : value,
    )) as typeof res.setHeader;
  next();
}
