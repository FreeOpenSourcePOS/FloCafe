'use client';

import { useEffect, useRef, useState } from 'react';
import type { ReadonlyURLSearchParams } from 'next/navigation';

export interface PendingSettingsHighlight {
  id: string;
  fallbackId?: string;
  tab: string;
}

const HIGHLIGHT_CLASSES = ['ring-2', 'ring-brand', 'ring-offset-2', 'transition-all'] as const;
const LAZY_HIGHLIGHT_MAX_WAIT_TICKS = 600;
const SAFE_SECTION_ID_RE = /^[a-z0-9_-]+$/i;

function findVisibleSection(id: string): HTMLElement | null {
  const nodes = document.querySelectorAll<HTMLElement>('[data-setting-section]');
  for (const node of Array.from(nodes)) {
    if (node.getAttribute('data-setting-section') === id && !node.closest?.('[hidden]')) {
      return node;
    }
  }
  if (SAFE_SECTION_ID_RE.test(id) && typeof document.querySelector === 'function') {
    const direct = document.querySelector<HTMLElement>(`[data-setting-section="${id}"]`);
    if (direct && !direct.closest?.('[hidden]')) {
      return direct;
    }
  }
  return null;
}

function isLazyTabLoading(): boolean {
  return Array.from(
    document.querySelectorAll<HTMLElement>('[data-settings-tab-skeleton="true"]'),
  ).some((el) => !el.closest?.('[hidden]'));
}

export function useSettingsSectionHighlight(params: {
  activeTab: string;
  requestedTab: string;
  canManageAi: boolean;
  searchParams: ReadonlyURLSearchParams | null;
  replaceUrl: (href: string) => void;
}) {
  const { activeTab, requestedTab, canManageAi, searchParams, replaceUrl } = params;
  const requestedSection = searchParams?.get('section');
  const requestedFallbackSection = searchParams?.get('fallback') || undefined;

  const [pendingHighlightSection, setPendingHighlightSection] =
    useState<PendingSettingsHighlight | null>(null);
  const highlightTimeoutRef = useRef<number | null>(null);
  const highlightedElementRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    return () => {
      if (highlightTimeoutRef.current !== null) {
        window.clearTimeout(highlightTimeoutRef.current);
      }
      if (highlightedElementRef.current) {
        highlightedElementRef.current.classList.remove(...HIGHLIGHT_CLASSES);
        highlightedElementRef.current.removeAttribute('data-setting-highlighted');
      }
    };
  }, []);

  useEffect(() => {
    if (!requestedSection || requestedTab === 'diagnostics') return;
    const targetTab = requestedTab === 'ai' && !canManageAi ? 'store' : requestedTab;
    // Deep-link section highlight arrives from Next.js navigation query params.
    // oxlint-disable-next-line react-hooks/set-state-in-effect
    setPendingHighlightSection({
      id: requestedSection,
      fallbackId: requestedFallbackSection,
      tab: targetTab,
    });
    const nextParams = new URLSearchParams(searchParams?.toString());
    nextParams.delete('section');
    nextParams.delete('fallback');
    const query = nextParams.toString();
    replaceUrl(query ? `/settings?${query}` : '/settings');
  }, [
    requestedSection,
    requestedFallbackSection,
    requestedTab,
    canManageAi,
    searchParams,
    replaceUrl,
  ]);

  useEffect(() => {
    if (!pendingHighlightSection || activeTab !== pendingHighlightSection.tab) return;

    let cancelled = false;
    let attempts = 0;
    let lazyWaitTicks = 0;
    let retryTimer: number | null = null;

    const clearPreviousHighlight = () => {
      if (highlightTimeoutRef.current !== null) {
        window.clearTimeout(highlightTimeoutRef.current);
        highlightTimeoutRef.current = null;
      }
      if (highlightedElementRef.current) {
        highlightedElementRef.current.classList.remove(...HIGHLIGHT_CLASSES);
        highlightedElementRef.current.removeAttribute('data-setting-highlighted');
        highlightedElementRef.current = null;
      }
    };

    const tryHighlight = () => {
      if (cancelled) return;
      if (isLazyTabLoading()) {
        lazyWaitTicks += 1;
        if (lazyWaitTicks < LAZY_HIGHLIGHT_MAX_WAIT_TICKS) {
          retryTimer = window.setTimeout(tryHighlight, 50);
        } else {
          setPendingHighlightSection(null);
        }
        return;
      }

      const primary = findVisibleSection(pendingHighlightSection.id);
      const target =
        primary ??
        (pendingHighlightSection.fallbackId && attempts >= 4
          ? findVisibleSection(pendingHighlightSection.fallbackId)
          : null);

      if (target) {
        clearPreviousHighlight();
        setPendingHighlightSection(null);
        target.scrollIntoView({ behavior: 'smooth', block: 'center' });
        target.classList.add(...HIGHLIGHT_CLASSES);
        target.setAttribute('data-setting-highlighted', 'true');
        highlightedElementRef.current = target;
        highlightTimeoutRef.current = window.setTimeout(() => {
          target.classList.remove(...HIGHLIGHT_CLASSES);
          target.removeAttribute('data-setting-highlighted');
          if (highlightedElementRef.current === target) {
            highlightedElementRef.current = null;
          }
          highlightTimeoutRef.current = null;
        }, 2000);
        return;
      }

      attempts += 1;
      if (attempts < 30) {
        retryTimer = window.setTimeout(tryHighlight, 50);
      } else {
        setPendingHighlightSection(null);
      }
    };

    const rafId = window.requestAnimationFrame(tryHighlight);
    return () => {
      cancelled = true;
      window.cancelAnimationFrame(rafId);
      if (retryTimer !== null) {
        window.clearTimeout(retryTimer);
      }
    };
  }, [activeTab, pendingHighlightSection]);

  return { setPendingHighlightSection };
}
