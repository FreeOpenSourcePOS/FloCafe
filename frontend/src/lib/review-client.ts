/** Renderer helpers shared by the review button and the review card. */

import api from '@/lib/api';
import {
  REVIEW_CHANNEL_POLICY,
  isDistributionChannel,
  type DistributionChannel,
  type ReviewAction,
  type ReviewDestinationId,
} from '../../../shared/review-prompt';

export const REVIEW_ACCEPTED_EVENT = 'flo:review-accepted';

let channelPromise: Promise<DistributionChannel | null> | null = null;

/** The install channel, resolved once. Null outside the desktop app, so nothing shows there. */
export function loadDistributionChannel(): Promise<DistributionChannel | null> {
  channelPromise ??= (async () => {
    const info = await window.electronAPI?.getAppInfo?.().catch(() => null);
    if (!info || 'error' in info) return null;
    return isDistributionChannel(info.distributionChannel) ? info.distributionChannel : null;
  })();
  return channelPromise;
}

export function reviewDestinationFor(channel: DistributionChannel): ReviewDestinationId {
  return REVIEW_CHANNEL_POLICY[channel].destination;
}

/** Main maps the id to the allowlisted URL; the renderer never sends a URL. */
export async function openReviewDestination(destination: ReviewDestinationId): Promise<boolean> {
  const result = await window.electronAPI?.openReviewLink?.(destination).catch(() => null);
  return Boolean(result && !('error' in result) && result.success);
}

/** Best effort: the owner's click already worked, so a failed record must not surface. */
export async function postReviewEvent(event: ReviewAction): Promise<boolean> {
  try {
    await api.post('/review-prompt/events', { event });
    return true;
  } catch {
    return false;
  }
}

const STORE_NAMES: Readonly<Record<ReviewDestinationId, string>> = {
  mas: 'Mac App Store',
  msstore: 'Microsoft Store',
  github: 'GitHub',
};

/** Brand names are not translated. */
export function reviewStoreName(destination: ReviewDestinationId): string {
  return STORE_NAMES[destination];
}

/** Opens the channel's review page and records it. Returns the store name on failure, else null. */
export async function leaveReview(): Promise<{ ok: boolean; store: string | null }> {
  const channel = await loadDistributionChannel();
  if (!channel || !REVIEW_CHANNEL_POLICY[channel].persistentButton)
    return { ok: false, store: null };
  const destination = reviewDestinationFor(channel);
  if (!(await openReviewDestination(destination))) {
    return { ok: false, store: reviewStoreName(destination) };
  }
  void postReviewEvent('accepted'); // best effort; the UI must not wait on it
  window.dispatchEvent(new Event(REVIEW_ACCEPTED_EVENT));
  return { ok: true, store: reviewStoreName(destination) };
}

export const REVIEW_MENU_EVENT = 'flo:review-open';
