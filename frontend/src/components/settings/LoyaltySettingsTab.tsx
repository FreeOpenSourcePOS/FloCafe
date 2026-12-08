'use client';

import { Gift } from 'lucide-react';
import { useTranslations } from 'use-intl';
import { Toggle } from '@/components/settings/Toggle';
import {
  SettingsControlRow,
  SettingsSectionCard,
  SettingsSectionHeader,
} from '@/components/settings/SettingsSectionCard';
import { SettingsTabShell } from '@/components/settings/SettingsTabShell';

export interface LoyaltySettingsTabProps {
  isAdmin: boolean;
  canManageCatalog: boolean;
  loyaltyEnabled: boolean;
  globalCashbackPercent: string;
  globalRateCandidates: number;
  applyingGlobalRate: boolean;
  onChangeLoyaltyEnabled: (enabled: boolean) => void;
  onChangeGlobalCashbackPercent: (value: string) => void;
  onApplyGlobalRateToProducts: () => void;
}

export function LoyaltySettingsTab({
  isAdmin,
  canManageCatalog,
  loyaltyEnabled,
  globalCashbackPercent,
  globalRateCandidates,
  applyingGlobalRate,
  onChangeLoyaltyEnabled,
  onChangeGlobalCashbackPercent,
  onApplyGlobalRateToProducts,
}: LoyaltySettingsTabProps) {
  const t = useTranslations('settings');

  return (
    <SettingsTabShell>
      <SettingsSectionCard data-setting-section="loyalty-program">
        <SettingsSectionHeader
          icon={<Gift size={20} />}
          title={t('loyaltyProgram')}
          className="mb-4"
        />
        <div className="space-y-5">
          <SettingsControlRow
            title={t('enableLoyalty')}
            description={t('loyaltyHint')}
            control={
              <Toggle
                value={loyaltyEnabled}
                label={t('enableLoyalty')}
                disabled={!isAdmin}
                onChange={(v) => {
                  if (!isAdmin) return;
                  onChangeLoyaltyEnabled(v);
                }}
              />
            }
          />
          {loyaltyEnabled && (
            <SettingsControlRow
              divided
              title={t('globalLoyaltyRate')}
              description={t('globalLoyaltyRateHint')}
              control={
                <div className="flex items-center gap-2">
                  <input
                    type="number"
                    min="0"
                    max="100"
                    step="0.1"
                    disabled={!isAdmin}
                    value={globalCashbackPercent}
                    onChange={(e) => {
                      if (!isAdmin) return;
                      onChangeGlobalCashbackPercent(e.target.value);
                    }}
                    placeholder="0"
                    className="w-20 px-3 py-2 border border-gray-300 dark:border-border rounded-lg focus:ring-2 focus:ring-brand focus:border-brand transition-shadow text-end disabled:bg-muted disabled:cursor-not-allowed"
                  />
                  <span className="text-muted-foreground font-medium">%</span>
                </div>
              }
            />
          )}
          {canManageCatalog && loyaltyEnabled && globalRateCandidates > 0 && (
            <div className="pt-4 border-t border-border">
              <p className="font-medium text-foreground">{t('applyGlobalRateTitle')}</p>
              <p className="text-sm text-muted-foreground mt-1">
                {t('applyGlobalRateHint', { count: globalRateCandidates })}
              </p>
              <button
                type="button"
                onClick={onApplyGlobalRateToProducts}
                disabled={!canManageCatalog || applyingGlobalRate}
                className="mt-3 px-4 py-2 text-sm font-medium rounded-lg border border-gray-300 dark:border-border hover:bg-muted disabled:opacity-50"
              >
                {applyingGlobalRate
                  ? t('applyGlobalRateWorking')
                  : t('applyGlobalRateAction', { count: globalRateCandidates })}
              </button>
            </div>
          )}
        </div>
      </SettingsSectionCard>
    </SettingsTabShell>
  );
}

export default LoyaltySettingsTab;
