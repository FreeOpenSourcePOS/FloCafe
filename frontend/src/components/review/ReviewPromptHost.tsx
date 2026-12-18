'use client';

/**
 * Decides when the review card appears. The backend answers "is this person eligible"; this host
 * adds the vetoes only the screen knows, right before showing. One card per session at most.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { useTranslations } from 'use-intl';
import toast from 'react-hot-toast';
import api from '@/lib/api';
import { useAuthStore } from '@/store/auth';
import { useCartStore } from '@/store/cart';
import { useStoreHealthStore, deriveStatusBarHealthPills } from '@/store/store-health';
import { tenantCan } from '@/lib/permissions';
import { hasOpenBlockingDialog, isGuidedTourActive } from '@/lib/onboarding';
import { fetchIsDemoMode } from '@/lib/server-health';
import { requestReviewNudge } from '@/lib/review-nudge';
import {
  REVIEW_ACCEPTED_EVENT,
  REVIEW_MENU_EVENT,
  leaveReview,
  loadDistributionChannel,
  openReviewDestination,
  postReviewEvent,
  reviewStoreName,
} from '@/lib/review-client';
import {
  REVIEW_CHANNEL_POLICY,
  isReviewDestinationId,
  isReviewSuppressedPath,
  reviewClientBlocker,
  type ReviewClientEnv,
  type ReviewDestinationId,
  type ReviewVariant,
} from '../../../../shared/review-prompt';
import { ReviewPromptCard } from './ReviewPromptCard';

const SETTLE_MS = 2000;
const BLOCKER_POLL_MS = 1000;
const RECHECK_MS = 15 * 60 * 1000;
const OTHER_SURFACES =
  '[data-tour="support-flo-cafe-thank-you"], [data-testid="diagnostics-prompt"], [data-testid="whats-new-card"]';

type Eligibility = {
  decision: { show: boolean; variant?: ReviewVariant };
  destination: string;
  orders: number;
  days: number;
};

// Module-level on purpose: a remount or route change never re-pops a card in the same session.
let shownThisSession = false;
let lastCheckAt = 0;

function readClientEnv(pathname: string | null): ReviewClientEnv {
  const health = useStoreHealthStore.getState();
  const pills = deriveStatusBarHealthPills(health.summary, null, { stale: health.stale });
  return {
    isMainWindow: Boolean(window.electronAPI),
    onboardingComplete: true, // the dashboard is only reachable after setup
    tourActive: isGuidedTourActive(document),
    blockingDialogOpen: hasOpenBlockingDialog(document),
    cartItemCount: useCartStore.getState().items.length,
    pathname,
    storeHealthNeedsAttention:
      pills.attentionPill !== null || ['warn', 'fail'].includes(pills.servicesPill.status),
    otherProactiveSurfaceShown: Boolean(document.querySelector(OTHER_SURFACES)),
  };
}

export default function ReviewPromptHost() {
  const t = useTranslations('reviewPrompt');
  const router = useRouter();
  const pathname = usePathname();
  const token = useAuthStore((s) => s.token);
  const canManage = useAuthStore((s) => tenantCan(s.currentTenant, 'settings.manage'));
  const canSupport = useAuthStore((s) => tenantCan(s.currentTenant, 'support.use'));
  const cartItemCount = useCartStore((s) => s.items.length);
  const [offer, setOffer] = useState<{
    variant: ReviewVariant;
    destination: ReviewDestinationId;
    orders: number;
    days: number;
  } | null>(null);
  const pathnameRef = useRef(pathname);
  useEffect(() => {
    pathnameRef.current = pathname;
  }, [pathname]);

  useEffect(() => {
    if (!token || !canManage || shownThisSession) return;
    if (Date.now() - lastCheckAt < RECHECK_MS && lastCheckAt !== 0) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      // Cheap vetoes first, so a busy screen never costs a request.
      if (cancelled || reviewClientBlocker(readClientEnv(pathnameRef.current))) return;
      const channel = await loadDistributionChannel();
      if (cancelled || !channel || !REVIEW_CHANNEL_POLICY[channel].proactive) return;
      if (await fetchIsDemoMode().catch(() => true)) return;
      lastCheckAt = Date.now();
      try {
        const { data } = await api.get<Eligibility>('/review-prompt/eligibility');
        if (cancelled || !data?.decision?.show || !data.decision.variant) return;
        if (!isReviewDestinationId(data.destination)) return;
        // Re-check the screen: it may have changed while the request was out.
        if (reviewClientBlocker(readClientEnv(pathnameRef.current))) return;
        if (shownThisSession) return;
        await api.post('/review-prompt/events', { event: 'shown' });
        shownThisSession = true;
        setOffer({
          variant: data.decision.variant,
          destination: data.destination,
          orders: data.orders,
          days: data.days,
        });
      } catch {
        // Offline, locked, or refused: stay quiet.
      }
    }, SETTLE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [token, canManage, pathname]);

  useEffect(() => {
    if (!token || !canManage) return;
    const open = async () => {
      if (await fetchIsDemoMode().catch(() => true)) return;
      const result = await leaveReview();
      if (!result.ok && result.store) toast.error(t('openFailed', { store: result.store }));
    };
    const listener = () => void open();
    window.addEventListener(REVIEW_MENU_EVENT, listener);
    return () => window.removeEventListener(REVIEW_MENU_EVENT, listener);
  }, [token, canManage, t]);

  useEffect(() => {
    const close = () => setOffer(null);
    window.addEventListener(REVIEW_ACCEPTED_EVENT, close);
    return () => window.removeEventListener(REVIEW_ACCEPTED_EVENT, close);
  }, []);

  const findLater = useCallback(() => {
    toast(t('findLater'));
    requestReviewNudge();
  }, [t]);

  const onLater = useCallback(() => {
    setOffer(null);
    void postReviewEvent('snoozed');
    findLater();
  }, [findLater]);

  const [savingNever, setSavingNever] = useState(false);
  // "Don't ask again" must stick: keep the card, and its button, until the server has recorded it.
  const onNever = useCallback(async () => {
    if (savingNever) return;
    setSavingNever(true);
    const saved = await postReviewEvent('declined');
    setSavingNever(false);
    if (!saved) return;
    setOffer(null);
    findLater();
  }, [findLater, savingNever]);

  // The card yields to every screen that blocks asking (route, cart, tour, dialog, store health,
  // another proactive surface) and returns when they clear. The offer itself is kept.
  // Starts blocked so a new offer never paints before its first check.
  const [polledBlocked, setBlocked] = useState(true);
  useEffect(() => {
    if (!offer) return;
    const check = () =>
      setBlocked(Boolean(reviewClientBlocker(readClientEnv(pathnameRef.current))));
    check();
    const timer = setInterval(check, BLOCKER_POLL_MS);
    return () => clearInterval(timer);
  }, [offer, pathname, cartItemCount]);

  // Route and cart are known at render time, so they never wait for the poll.
  const blocked = polledBlocked || isReviewSuppressedPath(pathname) || cartItemCount > 0;
  if (!offer || blocked) return null;
  const store = reviewStoreName(offer.destination);

  return (
    <ReviewPromptCard
      {...offer}
      canContactSupport={canSupport}
      onLater={onLater}
      onNever={() => void onNever()}
      onTellUs={() => router.push('/support')}
      onWrite={() => {
        void openReviewDestination(offer.destination).then((opened) => {
          if (!opened) {
            toast.error(t('openFailed', { store }));
            return;
          }
          setOffer(null);
          toast.success(t('thanks'));
          void postReviewEvent('accepted'); // best effort; the card is already gone
        });
      }}
    />
  );
}
