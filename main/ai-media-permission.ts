import type { Session } from 'electron';

export function allowAiAudioCapture(
  permission: string,
  requestingUrl: string,
  mediaTypes: readonly string[] | undefined,
  trustedOrigin: string,
): boolean {
  if (permission !== 'media' || !mediaTypes?.includes('audio') || mediaTypes.includes('video'))
    return false;
  try {
    return new URL(requestingUrl).origin === trustedOrigin;
  } catch {
    return false;
  }
}

const TRUSTED_ORIGIN_PERMISSIONS = new Set(['usb', 'clipboard-sanitized-write', 'fullscreen']);

export function allowTrustedAppPermission(
  permission: string,
  requestingUrl: string,
  mediaTypes: readonly string[] | undefined,
  trustedOrigin: string,
): boolean {
  let sameOrigin = false;
  try {
    sameOrigin = new URL(requestingUrl).origin === trustedOrigin;
  } catch {
    return false;
  }
  if (!sameOrigin) return false;
  if (TRUSTED_ORIGIN_PERMISSIONS.has(permission)) return true;
  return allowAiAudioCapture(permission, requestingUrl, mediaTypes, trustedOrigin);
}

export function registerAiAudioPermission(session: Session, trustedOrigin: string): void {
  session.setPermissionRequestHandler((webContents, permission, callback, details) => {
    const mediaTypes = 'mediaTypes' in details ? details.mediaTypes : undefined;
    callback(
      allowTrustedAppPermission(
        permission,
        details.requestingUrl || webContents.getURL(),
        mediaTypes,
        trustedOrigin,
      ),
    );
  });
}
