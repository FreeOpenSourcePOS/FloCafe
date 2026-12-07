'use client';

import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { usePathname } from 'next/navigation';
import { PlayCircle } from 'lucide-react';
import { useTranslations } from 'use-intl';
import { Button } from '@/components/ui/button';
import { useAuthStore } from '@/store/auth';
import { isDemoMode, subscribeDemoMode } from '@/lib/demo';
import { startTour } from '@/lib/tour/engine';
import { FULL_TOUR_ID } from '@/lib/tour/tours';
import { useTourContext } from '@/components/tour/TourHost';
import { normalizePathname } from '@/lib/utils';
import {
  getServerDemoMode,
  hasOpenBlockingDialog,
  isGuidedTourActive,
  isTrainingTourCardEligible,
  readOnboardingState,
  writeOnboardingState,
} from '@/lib/onboarding';

/** Demo-mode entry to the training tour for roles that never see the Getting Started card. */
export default function TrainingTourCard() {
  const t = useTranslations('onboarding');
  const tTour = useTranslations('tour');
  const pathname = normalizePathname(usePathname());
  const user = useAuthStore((s) => s.user);
  const currentTenant = useAuthStore((s) => s.currentTenant);
  const demoMode = useSyncExternalStore(subscribeDemoMode, isDemoMode, getServerDemoMode);
  const [dismissed, setDismissed] = useState(true);
  const [dialogBlocking, setDialogBlocking] = useState(false);
  const [guidedTourActive, setGuidedTourActive] = useState(false);
  const [diagnosticsPromptOpen, setDiagnosticsPromptOpen] = useState(false);
  const [pageTourButtonOpen, setPageTourButtonOpen] = useState(false);
  const restoreFocusToCardRef = useRef(false);
  const wasGuidedTourActiveRef = useRef(false);

  const { features, touch } = useTourContext();

  const eligible = isTrainingTourCardEligible({
    pathname,
    user,
    currentTenant,
    demoMode,
    features,
    touch,
  });

  useEffect(() => {
    // Device-local state is only readable after hydration.
    // oxlint-disable-next-line react-hooks/set-state-in-effect
    setDismissed(readOnboardingState('demo').dismissed);
  }, [demoMode]);

  useEffect(() => {
    if (!eligible || dismissed) return;
    let frame: number | null = null;
    const checkOverlays = () => {
      frame = null;
      const blocking = hasOpenBlockingDialog(document);
      setDialogBlocking(blocking);
      setGuidedTourActive(isGuidedTourActive(document));
      setDiagnosticsPromptOpen(
        Boolean(document.querySelector('[data-testid="diagnostics-prompt"]')),
      );
      setPageTourButtonOpen(Boolean(document.querySelector('[data-tour="tour-page-button"]')));
      if (blocking) {
        restoreFocusToCardRef.current = false;
      }
    };
    const scheduleCheck = () => {
      if (frame !== null) return;
      frame = window.requestAnimationFrame(checkOverlays);
    };
    checkOverlays();
    const observer = new MutationObserver(scheduleCheck);
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: [
        'data-state',
        'data-tour',
        'aria-hidden',
        'open',
        'inert',
        'role',
        'hidden',
      ],
    });
    return () => {
      observer.disconnect();
      if (frame !== null) window.cancelAnimationFrame(frame);
    };
  }, [dismissed, eligible, pathname]);

  const showCard = eligible && !dismissed && !guidedTourActive && !dialogBlocking;

  useEffect(() => {
    const tourJustClosed = wasGuidedTourActiveRef.current && !guidedTourActive;
    wasGuidedTourActiveRef.current = guidedTourActive;
    if (!tourJustClosed || !restoreFocusToCardRef.current) return;
    restoreFocusToCardRef.current = false;
    if (!showCard) return;
    const raf = window.requestAnimationFrame(() => {
      const trigger = document.querySelector<HTMLElement>(
        '[data-testid="training-tour-start-btn"]',
      );
      try {
        trigger?.focus();
      } catch {
        // Ignore focus failures if the element became unfocusable.
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [guidedTourActive, showCard]);

  if (!showCard) return null;

  const dismiss = () => {
    restoreFocusToCardRef.current = false;
    writeOnboardingState('demo', { ...readOnboardingState('demo'), dismissed: true });
    setDismissed(true);
  };

  const handleStartTour = () => {
    restoreFocusToCardRef.current = true;
    startTour(FULL_TOUR_ID, 'practice');
  };

  const endClearanceClass = `${pageTourButtonOpen ? ' pe-12' : ''}${diagnosticsPromptOpen ? ' md:pe-[21.5rem]' : ''}`;

  return (
    <aside
      role="region"
      aria-label={t('demoCardTitle')}
      data-onboarding-ui="card"
      data-testid="training-tour-card"
      className={`shrink-0 border-t border-border bg-card text-card-foreground${endClearanceClass}`}
    >
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
          <h2 className="text-xs font-semibold text-foreground">{t('demoCardTitle')}</h2>
          <p className="text-[11px] text-muted-foreground">{t('demoCardSubtitle')}</p>
        </div>
        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-1.5">
          <Button
            type="button"
            size="sm"
            data-testid="training-tour-start-btn"
            onClick={handleStartTour}
            className="min-h-9 gap-1.5 bg-brand px-2.5 text-xs font-semibold text-white hover:bg-brand-hover"
          >
            <PlayCircle className="size-3.5 shrink-0" aria-hidden="true" />
            <span>{tTour('trainingTour')}</span>
          </Button>
          <button
            type="button"
            data-testid="training-tour-dismiss-btn"
            onClick={dismiss}
            className="inline-flex min-h-9 items-center rounded-md px-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            {t('skipDontShow')}
          </button>
        </div>
      </div>
    </aside>
  );
}
