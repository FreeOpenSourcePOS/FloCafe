'use client';

/** Settings switch for the automatic startup update check. */

import { useTranslations } from 'use-intl';
import toast from 'react-hot-toast';
import {
  SettingsSectionCard,
  SettingsSectionHeader,
} from '@/components/settings/SettingsSectionCard';
import { useAutoUpdateCheck } from '@/hooks/useAutoUpdateCheck';

export default function AutoUpdateCheckToggle({ disabled = false }: { disabled?: boolean }) {
  const t = useTranslations('update');
  const { supported, enabled, busy, setEnabled } = useAutoUpdateCheck();
  const isDisabled = disabled || supported !== true || busy;

  const handleChange = async (next: boolean) => {
    if (isDisabled) return;
    if (!(await setEnabled(next))) toast.error(t('autoCheckToggleFailed'));
  };

  if (supported === false) return null;

  return (
    <SettingsSectionCard
      data-setting-section="auto-update-check"
      data-testid="auto-update-check-toggle"
    >
      <SettingsSectionHeader
        headingAs="h3"
        title={t('autoCheckTitle')}
        description={t('autoCheckDescription')}
        actions={
          <label
            className={`inline-flex items-center ${isDisabled ? 'cursor-not-allowed' : 'cursor-pointer'}`}
          >
            <input
              type="checkbox"
              checked={enabled}
              disabled={isDisabled}
              onChange={(e) => void handleChange(e.target.checked)}
              data-testid="auto-update-check-checkbox"
              aria-label={t('autoCheckTitle')}
              className="sr-only peer"
            />
            <span
              className={`relative w-9 h-5 rounded-full transition-colors peer-focus-visible:ring-2 peer-focus-visible:ring-offset-2 peer-focus-visible:ring-brand ${
                enabled
                  ? 'bg-brand'
                  : 'bg-gray-300 dark:bg-white/35 dark:ring-1 dark:ring-inset dark:ring-white/15'
              } ${!isDisabled ? '' : 'opacity-40 cursor-not-allowed'}`}
            >
              <span
                className={`absolute top-0.5 start-0.5 w-4 h-4 bg-white rounded-full shadow transition-transform ${
                  enabled ? 'translate-x-4 rtl:-translate-x-4' : ''
                }`}
              />
            </span>
            <span className="ms-2 text-sm font-medium text-foreground">
              {enabled ? t('betaOn') : t('betaOff')}
            </span>
          </label>
        }
      />
    </SettingsSectionCard>
  );
}
