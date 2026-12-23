'use client';

import { Percent } from 'lucide-react';
import { useTranslations } from 'use-intl';
import { CouponsCard } from '@/components/settings/coupons/CouponsCard';
import { Toggle } from '@/components/settings/Toggle';
import {
  SettingsControlRow,
  SettingsSectionCard,
  SettingsSectionHeader,
} from '@/components/settings/SettingsSectionCard';
import { SettingsTabShell } from '@/components/settings/SettingsTabShell';

export interface DiscountsSettingsTabProps {
  isAdmin: boolean;
  discountMode: string;
  discountMaxPct: number;
  discountMaxAmount: number;
  discountRequiresApproval: boolean;
  onChangeDiscountMode: (value: string) => void;
  onChangeDiscountMaxPct: (raw: string) => void;
  onChangeDiscountMaxAmount: (raw: string) => void;
  onChangeDiscountRequiresApproval: (value: boolean) => void;
}

export function DiscountsSettingsTab({
  isAdmin,
  discountMode,
  discountMaxPct,
  discountMaxAmount,
  discountRequiresApproval,
  onChangeDiscountMode,
  onChangeDiscountMaxPct,
  onChangeDiscountMaxAmount,
  onChangeDiscountRequiresApproval,
}: DiscountsSettingsTabProps) {
  const t = useTranslations('settings');

  return (
    <SettingsTabShell>
      <SettingsSectionCard data-setting-section="discount-limits">
        <SettingsSectionHeader
          icon={<Percent size={20} />}
          title={t('discountLimits')}
          className="mb-4"
        />
        <div className="space-y-5">
          <div>
            <p className="font-medium text-foreground">{t('discountMode')}</p>
            <p className="text-sm text-muted-foreground mb-2">{t('discountModeHint')}</p>
            <select
              value={discountMode}
              disabled={!isAdmin}
              onChange={(e) => {
                if (!isAdmin) return;
                onChangeDiscountMode(e.target.value);
              }}
              className="w-48 px-3 py-1.5 text-sm border border-border rounded-lg outline-none focus:ring-1 focus:ring-brand bg-card disabled:bg-muted disabled:cursor-not-allowed"
            >
              <option value="both">{t('discountBoth')}</option>
              <option value="percentage">{t('discountPercentageOnly')}</option>
              <option value="flat">{t('discountFlatOnly')}</option>
              <option value="none">{t('discountNone')}</option>
            </select>
          </div>

          {(discountMode === 'percentage' || discountMode === 'both') && (
            <div>
              <p className="font-medium text-foreground">{t('maxDiscountPercentage')}</p>
              <p className="text-sm text-muted-foreground mb-2">{t('maxDiscountPercentageHint')}</p>
              <div className="flex items-center gap-3">
                <input
                  type="number"
                  min={1}
                  max={100}
                  disabled={!isAdmin}
                  value={discountMaxPct}
                  onChange={(e) => {
                    if (!isAdmin) return;
                    onChangeDiscountMaxPct(e.target.value);
                  }}
                  className="w-24 px-3 py-1.5 text-sm border border-border rounded-lg outline-none focus:ring-1 focus:ring-brand disabled:bg-muted disabled:cursor-not-allowed"
                />
                <span className="text-sm text-muted-foreground">{t('percentMaximum')}</span>
              </div>
            </div>
          )}

          {(discountMode === 'flat' || discountMode === 'both') && (
            <div>
              <p className="font-medium text-foreground">{t('maxDiscountAmount')}</p>
              <p className="text-sm text-muted-foreground mb-2">{t('maxDiscountAmountHint')}</p>
              <div className="flex items-center gap-3">
                <input
                  type="number"
                  min={0}
                  max={999999}
                  disabled={!isAdmin}
                  value={discountMaxAmount}
                  onChange={(e) => {
                    if (!isAdmin) return;
                    onChangeDiscountMaxAmount(e.target.value);
                  }}
                  className="w-24 px-3 py-1.5 text-sm border border-border rounded-lg outline-none focus:ring-1 focus:ring-brand disabled:bg-muted disabled:cursor-not-allowed"
                />
                <span className="text-sm text-muted-foreground">{t('zeroNoLimit')}</span>
              </div>
            </div>
          )}

          {discountMode !== 'none' && (
            <SettingsControlRow
              title={t('requireApproval')}
              description={t('requireApprovalHint')}
              control={
                <Toggle
                  value={discountRequiresApproval}
                  label={t('requireApproval')}
                  disabled={!isAdmin}
                  onChange={(v) => {
                    if (!isAdmin) return;
                    onChangeDiscountRequiresApproval(v);
                  }}
                />
              }
            />
          )}
        </div>
      </SettingsSectionCard>
      <CouponsCard />
    </SettingsTabShell>
  );
}

export default DiscountsSettingsTab;
