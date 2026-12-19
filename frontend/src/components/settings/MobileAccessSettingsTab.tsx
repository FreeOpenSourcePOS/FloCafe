'use client';

import { useTranslations } from 'use-intl';
import type { MoreApp } from '@/components/settings/AboutSettingsTab';
import { ConnectCard } from '@/components/settings/ConnectCard';
import { SettingsTabShell } from '@/components/settings/SettingsTabShell';

export interface MobileAccessSettingsTabProps {
  canManageMobileAccess: boolean;
  canChangeSettings: boolean;
  revflo: MoreApp | null;
}

export function MobileAccessSettingsTab({
  canManageMobileAccess,
  canChangeSettings,
  revflo,
}: MobileAccessSettingsTabProps) {
  const t = useTranslations('settings');

  if (!canManageMobileAccess) {
    return (
      <SettingsTabShell>
        <div className="flex flex-col items-center justify-center py-24 text-center">
          <h1 className="text-xl font-bold text-foreground mb-2">{t('tabMobileAccess')}</h1>
          <p className="text-muted-foreground">{t('noAccessMobileAccess')}</p>
        </div>
      </SettingsTabShell>
    );
  }

  return (
    <SettingsTabShell title={t('tabMobileAccess')}>
      <ConnectCard canChangeSettings={canChangeSettings} canPair revflo={revflo} />
    </SettingsTabShell>
  );
}

export default MobileAccessSettingsTab;
