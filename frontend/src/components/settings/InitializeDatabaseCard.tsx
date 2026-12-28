'use client';

import { AlertTriangle } from 'lucide-react';
import { useTranslations } from 'use-intl';
import {
  SettingsSectionCard,
  SettingsSectionHeader,
} from '@/components/settings/SettingsSectionCard';

export function InitializeDatabaseCard({ onRequest }: { onRequest: () => void }) {
  const t = useTranslations('settings');
  return (
    <SettingsSectionCard
      data-setting-section="initialize-database"
      className="border-red-200 dark:border-red-900/60"
    >
      <SettingsSectionHeader
        icon={<AlertTriangle size={20} className="text-red-600 dark:text-red-400" />}
        title={<span className="text-red-600 dark:text-red-400">{t('initializeDatabase')}</span>}
        description={t('initializeDatabaseDescription')}
        className="mb-4"
      />
      <button
        onClick={onRequest}
        className="px-5 py-2 text-sm bg-red-600 text-white rounded-lg hover:opacity-90 font-medium"
      >
        {t('initializeDatabaseButton')}
      </button>
    </SettingsSectionCard>
  );
}
