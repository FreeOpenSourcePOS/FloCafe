'use client';

import { useSyncExternalStore } from 'react';
import { Compass, PlayCircle } from 'lucide-react';
import { useTranslations } from 'use-intl';
import { Button } from '@/components/ui/button';
import { useAuthStore } from '@/store/auth';
import { isDemoMode } from '@/lib/demo';
import {
  canUseOnboardingForTenant,
  dispatchOnboardingOpen,
  getChecklistSteps,
  getServerDemoMode,
  launchOnboardingTour,
  subscribeDemoMode,
} from '@/lib/onboarding';

export function OnboardingReplayCard() {
  const t = useTranslations('onboarding');
  const user = useAuthStore((s) => s.user);
  const currentTenant = useAuthStore((s) => s.currentTenant);
  const demoMode = useSyncExternalStore(subscribeDemoMode, isDemoMode, getServerDemoMode);

  if (!canUseOnboardingForTenant(currentTenant, demoMode)) {
    return null;
  }

  const handleShowGuide = () => {
    const activeStepIds = getChecklistSteps(demoMode, currentTenant).map((step) => step.id);
    dispatchOnboardingOpen(demoMode ? 'demo' : 'live', activeStepIds);
  };

  const handleRestartTour = () => {
    launchOnboardingTour({
      demoMode,
      userId: user?.id,
      restart: true,
    });
  };

  return (
    <div
      data-setting-section="getting-started"
      data-testid="onboarding-replay-card"
      className="bg-card rounded-xl border border-border p-6"
    >
      <div className="flex items-center gap-2 mb-2">
        <Compass size={20} className="text-muted-foreground" aria-hidden="true" />
        <h2 className="font-semibold text-foreground">{t('replayTitle')}</h2>
      </div>
      <p className="text-sm text-muted-foreground mb-4">{t('replayDescription')}</p>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="outline"
          onClick={handleShowGuide}
          data-testid="settings-show-onboarding-btn"
          className="min-h-10"
        >
          {t('showGuide')}
        </Button>
        <Button
          type="button"
          onClick={handleRestartTour}
          data-testid="settings-restart-tour-btn"
          className="min-h-10 gap-1.5"
        >
          <PlayCircle className="size-4 shrink-0" aria-hidden="true" />
          <span>{t('restartTour')}</span>
        </Button>
      </div>
    </div>
  );
}
