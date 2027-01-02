'use client';

import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { KOT_LAYOUTS, type KotLayout } from '@print/kot-layout';
import api from '@/lib/api';
import { ensureReceiptSettingsLoaded } from '@/hooks/useReceiptSettingsSync';
import { usePosSettingsStore } from '@/store/pos-settings';
import { SettingsControlRow } from './SettingsSectionCard';
import { Toggle } from './Toggle';

interface KotTicketRowsProps {
  enabled: boolean;
  disabled: boolean;
  saving: boolean;
  onEnabledChange: (enabled: boolean) => Promise<void>;
}

/** Kitchen ticket printing switch and the ticket's layout. */
export function KotTicketRows({ enabled, disabled, saving, onEnabledChange }: KotTicketRowsProps) {
  const t = useTranslations('settings');
  const layout = usePosSettingsStore((s) => s.kotLayout);
  const setKotLayout = usePosSettingsStore((s) => s.setKotLayout);
  const showStaffName = usePosSettingsStore((s) => s.kotShowStaffName);
  const setShowStaffName = usePosSettingsStore((s) => s.setKotShowStaffName);
  const [savingStaffName, setSavingStaffName] = useState(false);
  const [savingLayout, setSavingLayout] = useState(false);

  useEffect(() => {
    // The last known layout stays selected when the read fails.
    void ensureReceiptSettingsLoaded().catch(() => undefined);
  }, []);

  const saveLayout = async (next: KotLayout) => {
    setSavingLayout(true);
    try {
      await api.put('/settings/kot_layout', { value: next });
      setKotLayout(next);
    } catch {
      toast.error(t('saveFailed'));
    } finally {
      setSavingLayout(false);
    }
  };

  const saveStaffName = async (next: boolean) => {
    setSavingStaffName(true);
    try {
      await api.put('/settings/kot_show_staff_name', { value: next });
      setShowStaffName(next);
    } catch {
      toast.error(t('saveFailed'));
    } finally {
      setSavingStaffName(false);
    }
  };

  return (
    <>
      <div
        data-setting-section="kot-printing"
        className="flex items-center justify-between gap-4 border-t border-border pt-4 rounded-lg"
      >
        <div className="flex-1 min-w-0">
          <p className="font-medium text-foreground">{t('kotPrintingEnabledToggle')}</p>
          <p className="text-sm text-muted-foreground">{t('kotPrintingEnabledToggleHint')}</p>
        </div>
        <Toggle
          value={enabled}
          label={t('kotPrintingEnabledToggle')}
          disabled={disabled || saving}
          onChange={(v) => {
            if (disabled || saving) return;
            void onEnabledChange(v);
          }}
        />
      </div>
      <SettingsControlRow
        className={enabled ? undefined : 'opacity-50'}
        title={t('kotLayout')}
        description={t('kotLayoutHint')}
        control={
          <select
            data-testid="setting-kot-layout"
            aria-label={t('kotLayout')}
            value={layout}
            disabled={disabled || savingLayout || !enabled}
            onChange={(e) => void saveLayout(e.target.value as KotLayout)}
            className="min-h-11 w-40 max-w-full px-3 py-1.5 text-sm border border-border rounded-lg outline-none focus:ring-1 focus:ring-brand bg-card"
          >
            {KOT_LAYOUTS.map((option) => (
              <option key={option} value={option}>
                {t(option === 'compact' ? 'billTemplateCompactName' : 'billTemplateClassicName')}
              </option>
            ))}
          </select>
        }
      />
      <div
        className={`flex items-center justify-between gap-4 ${enabled ? '' : 'opacity-50'}`}
        data-testid="setting-kot-staff-name"
      >
        <p className="text-sm text-foreground">{t('showStaffName')}</p>
        <Toggle
          value={showStaffName}
          label={t('showStaffName')}
          disabled={disabled || savingStaffName || !enabled}
          onChange={(v) => {
            if (disabled || savingStaffName || !enabled) return;
            void saveStaffName(v);
          }}
        />
      </div>
    </>
  );
}
