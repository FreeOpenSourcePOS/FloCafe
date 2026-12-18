import { shell } from 'electron';
import type { IpcMainInvokeEvent } from 'electron';
import { withDatabaseRequest } from './db';
import { DemoModeError, isDemoMode } from './demo/runtime';
import { resolveDistributionChannel } from './build-flavor';
import { authorizeRendererPermission } from './security/ipc-auth';
import { isOfflineMode } from './services/offline-mode';
import { sanitizeLogText } from './services/whatsapp';
import {
  REVIEW_CHANNEL_POLICY,
  REVIEW_DESTINATIONS,
  isAllowedReviewUrl,
  isReviewDestinationId,
} from '../shared/review-prompt';

type ReviewOpenResult = { success: true } | { success: false; error: string };

/** Opens this install's store review page. Only a destination id crosses the IPC boundary. */
export function openReviewDestination(
  event: IpcMainInvokeEvent,
  destination: unknown,
  authToken?: unknown,
): Promise<ReviewOpenResult> {
  return withDatabaseRequest(async (): Promise<ReviewOpenResult> => {
    if (isDemoMode()) return { success: false, error: new DemoModeError('Review links').message };
    if (
      isOfflineMode() ||
      process.env.FLO_E2E_SKIP_OPTIONAL_NETWORK === '1' ||
      process.env.FLO_MATRIX_OFFLINE === '1'
    ) {
      return { success: false, error: 'Review links are unavailable while offline' };
    }
    const auth = await authorizeRendererPermission(event, authToken, 'settings.manage');
    if (!auth.ok) return { success: false, error: auth.error || 'Insufficient permissions' };
    if (
      !isReviewDestinationId(destination) ||
      REVIEW_CHANNEL_POLICY[resolveDistributionChannel()].destination !== destination
    ) {
      return { success: false, error: 'Invalid review destination' };
    }
    const target = REVIEW_DESTINATIONS[destination];
    for (const url of [target.url, target.fallbackUrl]) {
      if (!url || !isAllowedReviewUrl(url)) continue;
      try {
        await shell.openExternal(url);
        return { success: true };
      } catch (error) {
        console.error('[IPC] Review link open failed:', sanitizeLogText(error));
      }
    }
    return { success: false, error: 'Failed to open review link' };
  });
}
