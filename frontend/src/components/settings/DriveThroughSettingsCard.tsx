'use client';

import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import api from '@/lib/api';
import type { DriveThroughConfig } from '@/lib/drive-through';

const FLAGS = [
  ['enabled', 'dtEnable'],
  ['show_plate', 'dtShowPlate'],
  ['print_plate', 'dtPrintPlate'],
] as const;

/** Owner switches for drive-through orders; the plate is only asked for or printed when enabled. */
export function DriveThroughSettingsCard({ isOwner }: { isOwner: boolean }) {
  const t = useTranslations('settings');
  const tCommon = useTranslations('common');
  const [config, setConfig] = useState<DriveThroughConfig | null>(null);

  useEffect(() => {
    api
      .get('/drive-through/config')
      .then(({ data }) => setConfig(data.config))
      .catch(() => setConfig(null));
  }, []);

  if (!config) return null;

  const update = async (key: keyof DriveThroughConfig, value: boolean) => {
    const previous = config;
    setConfig({ ...config, [key]: value });
    try {
      const { data } = await api.put('/drive-through/config', { [key]: value });
      setConfig(data.config);
    } catch {
      setConfig(previous);
      toast.error(tCommon('saveFailed'));
    }
  };

  return (
    <section
      className="mt-6 rounded-xl border border-border bg-card p-4"
      data-testid="drive-through-settings"
    >
      <h3 className="text-sm font-semibold text-foreground mb-3">{t('dtSettingsTitle')}</h3>
      <div className="space-y-2">
        {FLAGS.map(([key, label]) => (
          <label key={key} className="flex items-center gap-2 text-sm min-h-11">
            <input
              type="checkbox"
              checked={config[key]}
              disabled={!isOwner || (key !== 'enabled' && !config.enabled)}
              onChange={(e) => void update(key, e.target.checked)}
              className="rounded border-border text-brand focus:ring-brand"
            />
            {t(label)}
          </label>
        ))}
      </div>
    </section>
  );
}
