'use client';

import { useEffect, useState, useSyncExternalStore } from 'react';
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
  const [yielding, setYielding] = useState(false);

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
    if (!eligible) return;
    const update = () =>
      setYielding(hasOpenBlockingDialog(document) || isGuidedTourActive(document));
    update();
    const observer = new MutationObserver(update);
    observer.observe(document.body, { childList: true, subtree: true, attributes: true });
    return () => observer.disconnect();
  }, [eligible, pathname]);

  if (!eligible || dismissed || yielding) return null;

  const dismiss = () => {
    writeOnboardingState('demo', { ...readOnboardingState('demo'), dismissed: true });
    setDismissed(true);
  };

  return (
    <aside
      role="region"
      aria-label={t('demoCardTitle')}
      data-onboarding-ui="card"
      data-testid="training-tour-card"
      className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-border bg-card px-3 py-1.5 text-card-foreground"
    >
      <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
        <h2 className="text-xs font-semibold text-foreground">{t('demoCardTitle')}</h2>
        <p className="text-[11px] text-muted-foreground">{t('demoCardSubtitle')}</p>
      </div>
      <div className="flex items-center gap-1.5">
        <Button
          type="button"
          size="sm"
          data-testid="training-tour-start-btn"
          onClick={() => startTour(FULL_TOUR_ID, 'practice')}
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
    </aside>
  );
}
