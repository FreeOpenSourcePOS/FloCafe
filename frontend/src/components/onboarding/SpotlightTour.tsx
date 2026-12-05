'use client';

import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { usePathname } from 'next/navigation';
import { X } from 'lucide-react';
import { useTranslations, type AppConfig } from 'use-intl';
import { Button } from '@/components/ui/button';
import type { Tenant } from '@/lib/types';
import {
  computeTourPopoverPosition,
  getTourStops,
  type RectLike,
  type TourPopoverPosition,
  type TourTargetId,
} from '@/lib/onboarding';

type OnboardingKey = keyof AppConfig['Messages']['onboarding'];

interface SpotlightTourProps {
  open: boolean;
  demoMode: boolean;
  tenant?: Tenant | null;
  onClose: (completed: boolean) => void;
}

const DEFAULT_POPOVER_WIDTH = 336;
const DEFAULT_POPOVER_HEIGHT = 224;
const HIGHLIGHT_PAD = 6;

function isClippingOverflow(value: string): boolean {
  return value === 'hidden' || value === 'clip' || value === 'scroll' || value === 'auto';
}

function findRenderedTarget(target: string): HTMLElement | null {
  if (typeof document === 'undefined' || typeof window === 'undefined') return null;
  const candidates = document.querySelectorAll<HTMLElement>(`[data-onboarding-target="${target}"]`);
  for (const el of Array.from(candidates)) {
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) continue;
    if (window.getComputedStyle(el).visibility === 'hidden') continue;
    return el;
  }
  return null;
}

function readClippedRect(el: HTMLElement): RectLike | null {
  if (typeof window === 'undefined') return null;
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;

  let top = Math.max(0, rect.top);
  let left = Math.max(0, rect.left);
  let right = Math.min(window.innerWidth, rect.right);
  let bottom = Math.min(window.innerHeight, rect.bottom);

  if (window.getComputedStyle(el).position !== 'fixed') {
    let parent = el.parentElement;
    while (parent && parent !== document.body && parent !== document.documentElement) {
      const style = window.getComputedStyle(parent);
      const clipX = isClippingOverflow(style.overflowX);
      const clipY = isClippingOverflow(style.overflowY);
      if (clipX || clipY) {
        const parentRect = parent.getBoundingClientRect();
        if (clipX) {
          left = Math.max(left, parentRect.left);
          right = Math.min(right, parentRect.right);
        }
        if (clipY) {
          top = Math.max(top, parentRect.top);
          bottom = Math.min(bottom, parentRect.bottom);
        }
      }
      if (style.position === 'fixed') break;
      parent = parent.parentElement;
    }
  }

  const width = right - left;
  const height = bottom - top;
  if (width <= 0 || height <= 0) return null;

  return { top, left, width, height, right, bottom };
}

function resolveTourTargetElement(target: TourTargetId): HTMLElement | null {
  return (
    findRenderedTarget(target) ??
    (target === 'sidebar-nav' ? findRenderedTarget('sidebar-trigger') : null)
  );
}

function resolveTourTargetRect(target: TourTargetId): RectLike | null {
  const primaryEl = findRenderedTarget(target);
  const primaryRect = primaryEl ? readClippedRect(primaryEl) : null;
  if (primaryRect) return primaryRect;
  if (target === 'sidebar-nav') {
    const fallbackEl = findRenderedTarget('sidebar-trigger');
    if (fallbackEl) return readClippedRect(fallbackEl);
  }
  return null;
}

function readDocumentDir(): 'ltr' | 'rtl' {
  if (typeof document === 'undefined') return 'ltr';
  return document.documentElement.getAttribute('dir') === 'rtl' ? 'rtl' : 'ltr';
}

export function SpotlightTour({ open, demoMode, tenant, onClose }: SpotlightTourProps) {
  const t = useTranslations('onboarding');
  const pathname = usePathname();
  const titleId = useId();
  const descId = useId();
  const stops = useMemo(() => getTourStops(demoMode, tenant), [demoMode, tenant]);
  const [stepIndex, setStepIndex] = useState(0);
  const [prevOpen, setPrevOpen] = useState(open);
  if (open !== prevOpen) {
    setPrevOpen(open);
    if (open) {
      setStepIndex(0);
    }
  }

  const popoverRef = useRef<HTMLDivElement | null>(null);
  const highlightRef = useRef<HTMLDivElement | null>(null);
  const backdropRef = useRef<HTMLDivElement | null>(null);
  const primaryBtnRef = useRef<HTMLButtonElement | null>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);

  const clampedIndex = Math.min(Math.max(stepIndex, 0), Math.max(0, stops.length - 1));
  const activeStop = stops[clampedIndex];
  const activeTarget = activeStop?.target ?? 'sidebar-nav';
  const activePreferredSide = activeStop?.preferredSide ?? 'inline-end';

  const closeTour = useCallback(
    (completed: boolean) => {
      onClose(completed);
      const prev = previousFocusRef.current;
      previousFocusRef.current = null;
      if (prev && prev.isConnected) {
        window.requestAnimationFrame(() => {
          try {
            prev.focus();
          } catch {
            // Ignore focus restoration errors if element became unfocusable.
          }
        });
      }
    },
    [onClose],
  );

  // Apply exact clamped coordinates directly to DOM nodes before paint so viewport resizes
  // or RTL switches never flash stale coordinates from an earlier open.
  const applyGeometry = useCallback(() => {
    if (!open || typeof window === 'undefined') return;
    const popoverEl = popoverRef.current;
    if (!popoverEl) return;

    const rect = resolveTourTargetRect(activeTarget);
    const measuredWidth =
      popoverEl.offsetWidth > 0
        ? popoverEl.offsetWidth
        : Math.min(DEFAULT_POPOVER_WIDTH, Math.max(240, window.innerWidth - 24));
    const measuredHeight =
      popoverEl.offsetHeight > 0 ? popoverEl.offsetHeight : DEFAULT_POPOVER_HEIGHT;

    const pos: TourPopoverPosition = computeTourPopoverPosition({
      targetRect: rect,
      popoverWidth: measuredWidth,
      popoverHeight: measuredHeight,
      viewportWidth: window.innerWidth,
      viewportHeight: window.innerHeight,
      dir: readDocumentDir(),
      preferredSide: activePreferredSide,
      bottomOffset: window.innerWidth < 768 ? 88 : 36,
    });

    popoverEl.style.top = `${pos.top}px`;
    popoverEl.style.left = `${pos.left}px`;
    popoverEl.style.right = 'auto';
    popoverEl.style.bottom = 'auto';
    popoverEl.dataset.tourPlacement = pos.placement;

    const highlightEl = highlightRef.current;
    const backdropEl = backdropRef.current;
    if (rect && highlightEl) {
      const highlightTop = Math.max(0, rect.top - HIGHLIGHT_PAD);
      const highlightLeft = Math.max(0, rect.left - HIGHLIGHT_PAD);
      const highlightWidth = Math.max(
        0,
        Math.min(window.innerWidth, rect.right + HIGHLIGHT_PAD) - highlightLeft,
      );
      const highlightHeight = Math.max(
        0,
        Math.min(window.innerHeight, rect.bottom + HIGHLIGHT_PAD) - highlightTop,
      );
      highlightEl.style.display = 'block';
      highlightEl.style.top = `${highlightTop}px`;
      highlightEl.style.left = `${highlightLeft}px`;
      highlightEl.style.width = `${highlightWidth}px`;
      highlightEl.style.height = `${highlightHeight}px`;
      if (backdropEl) backdropEl.style.display = 'none';
    } else {
      if (highlightEl) highlightEl.style.display = 'none';
      if (backdropEl) backdropEl.style.display = 'block';
    }
  }, [activePreferredSide, activeTarget, open]);

  useEffect(() => {
    if (!open) {
      previousFocusRef.current = null;
      return;
    }
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
  }, [open]);

  useLayoutEffect(() => {
    if (!open || typeof document === 'undefined') return;
    const targetEl = resolveTourTargetElement(activeTarget);
    if (targetEl && typeof targetEl.scrollIntoView === 'function') {
      targetEl.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
  }, [open, activeTarget, pathname]);

  // Promote via native manual Popover API and compute clamped placement synchronously before paint.
  useLayoutEffect(() => {
    if (!open) return;
    const el = popoverRef.current as
      | (HTMLDivElement & { showPopover?: () => void; hidePopover?: () => void })
      | null;
    if (el && typeof el.showPopover === 'function') {
      try {
        el.showPopover();
      } catch {
        // Already open or unsupported in the current browsing context.
      }
    }
    applyGeometry();
    return () => {
      if (el && typeof el.hidePopover === 'function') {
        try {
          el.hidePopover();
        } catch {
          // Ignore if already hidden or disconnected.
        }
      }
    };
  }, [open, applyGeometry]);

  // Move focus into the tour dialog after explicit user launch and on step transitions.
  useEffect(() => {
    if (!open) return;
    const raf = window.requestAnimationFrame(() => {
      applyGeometry();
      primaryBtnRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [open, clampedIndex, applyGeometry]);

  // Recompute placement on resize, scroll, dir changes, route transitions, or dynamic target mounts.
  useEffect(() => {
    if (!open) return;
    let rafId: number | null = null;
    const scheduleReposition = () => {
      if (rafId !== null) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        applyGeometry();
      });
    };
    applyGeometry();
    window.addEventListener('resize', scheduleReposition, { passive: true });
    window.addEventListener('scroll', scheduleReposition, { capture: true, passive: true });
    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined' && popoverRef.current) {
      resizeObserver = new ResizeObserver(scheduleReposition);
      resizeObserver.observe(popoverRef.current);
    }
    const dirObserver = new MutationObserver(scheduleReposition);
    dirObserver.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['dir'],
    });
    const domObserver = new MutationObserver(scheduleReposition);
    domObserver.observe(document.body, {
      childList: true,
      subtree: true,
    });
    return () => {
      if (rafId !== null) window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', scheduleReposition);
      window.removeEventListener('scroll', scheduleReposition, { capture: true });
      resizeObserver?.disconnect();
      dirObserver.disconnect();
      domObserver.disconnect();
    };
  }, [open, applyGeometry, pathname]);

  // Escape immediately exits the tour without blocking the rest of the workspace.
  useEffect(() => {
    if (!open) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        closeTour(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [open, closeTour]);

  if (!open || !activeStop) return null;

  const isFirst = clampedIndex === 0;
  const isLast = clampedIndex === stops.length - 1;

  return (
    <>
      <div
        aria-hidden="true"
        data-onboarding-ui="tour-scrim"
        onClick={() => closeTour(false)}
        className="fixed inset-0 z-[1490] bg-transparent"
      />
      <div
        ref={highlightRef}
        aria-hidden="true"
        data-onboarding-ui="tour-highlight"
        data-testid="onboarding-tour-highlight"
        className="pointer-events-none fixed z-[1500] rounded-xl border-2 border-brand shadow-[0_0_0_2px_rgba(37,99,235,0.4),0_0_0_9999px_rgba(15,23,42,0.52)] transition-all duration-200 dark:border-blue-400 dark:shadow-[0_0_0_2px_rgba(96,165,250,0.6),0_0_0_9999px_rgba(2,6,23,0.72)]"
        style={{ display: 'none' }}
      />
      <div
        ref={backdropRef}
        aria-hidden="true"
        data-onboarding-ui="tour-backdrop"
        className="pointer-events-none fixed inset-0 z-[1500] bg-slate-950/50 dark:bg-slate-950/72"
        style={{ display: 'none' }}
      />

      <div
        ref={popoverRef}
        {...({ popover: 'manual' } as Record<string, string>)}
        role="dialog"
        aria-modal="false"
        aria-labelledby={titleId}
        aria-describedby={descId}
        data-onboarding-ui="tour"
        data-testid="onboarding-tour-popover"
        data-tour-step={activeStop.id}
        className="fixed z-[1600] w-[21rem] max-w-[calc(100vw-1.5rem)] max-h-[calc(100dvh-1.5rem)] overflow-y-auto rounded-xl border border-border bg-popover p-4 text-popover-foreground shadow-2xl"
        style={{
          top: '12px',
          left: '12px',
          right: 'auto',
          bottom: 'auto',
          margin: 0,
        }}
      >
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p
              data-testid="onboarding-tour-progress"
              className="text-xs font-semibold tracking-wide text-brand dark:text-blue-400"
            >
              {t('tourProgress', { current: clampedIndex + 1, total: stops.length })}
            </p>
            <h2 id={titleId} className="mt-1 text-base font-semibold leading-snug text-foreground">
              {t(activeStop.titleKey as OnboardingKey)}
            </h2>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={() => closeTour(false)}
            aria-label={t('tourClose')}
            data-testid="onboarding-tour-close-btn"
            className="min-h-11 min-w-11 shrink-0 -me-2 -mt-2 text-muted-foreground hover:text-foreground"
          >
            <X className="size-4" aria-hidden="true" />
          </Button>
        </div>

        <p id={descId} className="mt-2 text-sm leading-relaxed text-muted-foreground">
          {t(activeStop.bodyKey as OnboardingKey)}
        </p>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-border">
          <Button
            type="button"
            variant="ghost"
            onClick={() => closeTour(false)}
            data-testid="onboarding-tour-skip-btn"
            className="min-h-11 px-3 text-xs text-muted-foreground hover:text-foreground"
          >
            {t('tourSkip')}
          </Button>

          <div className="flex items-center gap-2 ms-auto">
            {!isFirst && (
              <Button
                type="button"
                variant="outline"
                onClick={() => setStepIndex((i) => Math.max(0, i - 1))}
                data-testid="onboarding-tour-back-btn"
                className="min-h-11 px-4"
              >
                {t('tourBack')}
              </Button>
            )}
            <Button
              ref={primaryBtnRef}
              type="button"
              onClick={() => {
                if (isLast) {
                  closeTour(true);
                } else {
                  setStepIndex((i) => Math.min(stops.length - 1, i + 1));
                }
              }}
              data-testid="onboarding-tour-next-btn"
              className="min-h-11 px-4"
            >
              {isLast ? t('tourFinish') : t('tourNext')}
            </Button>
          </div>
        </div>
      </div>
    </>
  );
}
