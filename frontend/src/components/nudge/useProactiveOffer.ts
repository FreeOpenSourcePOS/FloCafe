'use client';

/**
 * Shared timing for the unprompted cards (store review, RevFlo). The backend answers "is this
 * person eligible"; the screen vetoes are added here. One card per surface per session.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { usePathname } from 'next/navigation';
import api from '@/lib/api';
import { useCartStore } from '@/store/cart';
import { useStoreHealthStore, deriveStatusBarHealthPills } from '@/store/store-health';
import { hasOpenBlockingDialog, isGuidedTourActive } from '@/lib/onboarding';
import {
  claimProactiveSurface,
  isProactiveSurfaceTaken,
  releaseProactiveSurface,
  useProactiveSurface,
  type ProactiveSurface,
} from '@/lib/proactive-surface';
import {
  isReviewSuppressedPath,
  reviewClientBlocker,
  type ReviewAction,
  type ReviewClientEnv,
} from '../../../../shared/review-prompt';

const SETTLE_MS = 2000;
const BLOCKER_POLL_MS = 1000;
const RECHECK_MS = 15 * 60 * 1000;

// Module-level on purpose: a remount or route change never re-pops a card in the same session.
const shownThisSession = new Set<ProactiveSurface>();
const lastCheckAt = new Map<ProactiveSurface, number>();

function readClientEnv(surface: ProactiveSurface, pathname: string | null): ReviewClientEnv {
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
    otherProactiveSurfaceShown: isProactiveSurfaceTaken(surface),
  };
}

export function useProactiveOffer<T>(options: {
  surface: ProactiveSurface;
  /** Base API path; `shown` and the owner's answers are posted to `${apiPath}/events`. */
  apiPath: string;
  enabled: boolean;
  /** Resolves the offer to show, or null. Must be stable across renders. */
  prepare: () => Promise<T | null>;
  /** An extra screen veto. Must be stable across renders. */
  isExtraBlocked?: () => boolean;
}) {
  const { surface, apiPath, enabled, prepare, isExtraBlocked } = options;
  const pathname = usePathname();
  const cartItemCount = useCartStore((s) => s.items.length);
  const [offer, setOffer] = useState<T | null>(null);
  const pathnameRef = useRef(pathname);
  useEffect(() => {
    pathnameRef.current = pathname;
  }, [pathname]);

  const mountedRef = useRef(false);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const blockedNow = useCallback(
    () =>
      Boolean(reviewClientBlocker(readClientEnv(surface, pathnameRef.current))) ||
      Boolean(isExtraBlocked?.()),
    [surface, isExtraBlocked],
  );

  useEffect(() => {
    if (!enabled || shownThisSession.has(surface)) return;
    const last = lastCheckAt.get(surface);
    if (last !== undefined && Date.now() - last < RECHECK_MS) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      // Cheap vetoes first, so a busy screen never costs a request.
      if (cancelled || blockedNow()) return;
      lastCheckAt.set(surface, Date.now());
      try {
        const next = await prepare();
        // Re-check the screen: it may have changed while the request was out.
        if (cancelled || next === null || blockedNow() || shownThisSession.has(surface)) return;
        if (!claimProactiveSurface(surface)) return;
        try {
          await api.post(`${apiPath}/events`, { event: 'shown' });
        } catch (error) {
          releaseProactiveSurface(surface);
          throw error;
        }
        shownThisSession.add(surface);
        // A host that left while recording must not keep the lock.
        if (!mountedRef.current) {
          releaseProactiveSurface(surface);
          return;
        }
        setOffer(() => next);
      } catch {
        // Offline, locked, or refused: stay quiet.
      }
    }, SETTLE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [enabled, surface, apiPath, prepare, blockedNow, pathname]);

  // The card yields to every screen that blocks asking and returns when they clear.
  // Starts blocked so a new offer never paints before its first check.
  const [polledBlocked, setBlocked] = useState(true);
  useEffect(() => {
    if (offer === null) return;
    const check = () => {
      const blocked = blockedNow();
      if (blocked) releaseProactiveSurface(surface);
      setBlocked(blocked);
    };
    check();
    const timer = setInterval(check, BLOCKER_POLL_MS);
    return () => clearInterval(timer);
  }, [offer, surface, blockedNow, pathname, cartItemCount]);

  // Route and cart are known at render time, so they never wait for the poll.
  const blocked = polledBlocked || isReviewSuppressedPath(pathname) || cartItemCount > 0;
  const visible = useProactiveSurface(surface, offer !== null && !blocked);

  const close = useCallback(() => {
    setOffer(null);
    releaseProactiveSurface(surface);
  }, [surface]);

  /** Best effort: the owner's click already worked, so a failed record must not surface. */
  const record = useCallback(
    async (event: ReviewAction): Promise<boolean> => {
      try {
        await api.post(`${apiPath}/events`, { event });
        return true;
      } catch {
        return false;
      }
    },
    [apiPath],
  );

  const [saving, setSaving] = useState(false);
  /** "Don't ask again" must stick: the card stays until the server has recorded it. */
  const decline = useCallback(async (): Promise<boolean> => {
    if (saving) return false;
    setSaving(true);
    const saved = await record('declined');
    setSaving(false);
    if (saved) close();
    return saved;
  }, [saving, record, close]);

  return { offer: visible ? offer : null, close, record, decline };
}
