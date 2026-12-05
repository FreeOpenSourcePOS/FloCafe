'use client';

import { useEffect, useState } from 'react';
import { Compass, PlayCircle } from 'lucide-react';
import { useTranslations } from 'use-intl';
import { Button } from '@/components/ui/button';
import { useAuthStore } from '@/store/auth';
import { isDemoMode } from '@/lib/demo';
import {
  ONBOARDING_EVENT_DEMO_MODE_CHANGED,
  canUseOnboardingForTenant,
  dispatchOnboardingOpen,
  dispatchOnboardingStartTour,
} from '@/lib/onboarding';

export function OnboardingReplayCard() {
  const t = useTranslations('onboarding');
  const currentTenant = useAuthStore((s) => s.currentTenant);
  const [demoMode, setDemoMode] = useState(false);

  useEffect(() => {
    // Sync client-only demo mode flag without extra API calls.
    // oxlint-disable-next-line react-hooks/set-state-in-effect
    setDemoMode(isDemoMode());
    const handleDemoChange = (event: Event) => {
      const detail = (event as CustomEvent<{ demo?: boolean }>).detail;
      setDemoMode(typeof detail?.demo === 'boolean' ? detail.demo : isDemoMode());
    };
    window.addEventListener(ONBOARDING_EVENT_DEMO_MODE_CHANGED, handleDemoChange);
    return () => window.removeEventListener(ONBOARDING_EVENT_DEMO_MODE_CHANGED, handleDemoChange);
  }, []);

  if (!canUseOnboardingForTenant(currentTenant, demoMode)) {
    return null;
  }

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
          onClick={() => dispatchOnboardingOpen()}
          data-testid="settings-show-onboarding-btn"
          className="min-h-10"
        >
          {t('showGuide')}
        </Button>
        <Button
          type="button"
          onClick={() => dispatchOnboardingStartTour()}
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
