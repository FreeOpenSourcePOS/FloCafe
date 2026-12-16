'use client';

import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import api from '@/lib/api';
import { DRIVE_THROUGH_CONFIG_EVENT } from '@/lib/pos-order-types';
import {
  REQUIRABLE_FIELDS,
  type DriveThroughConfig,
  type RequirableField,
} from '@/lib/drive-through';

const FIELD_LABELS = {
  call_out_name: 'dtCallOutName',
  lane: 'dtLane',
  vehicle_colour: 'dtColour',
  vehicle_make: 'dtMake',
  vehicle_plate: 'dtPlate',
} as const satisfies Record<RequirableField, string>;

const FLAGS = [
  ['enabled', 'dtEnable'],
  ['show_plate', 'dtShowPlate'],
  ['print_plate', 'dtPrintPlate'],
] as const;

/** Owner switches for drive-through orders; the plate is only asked for or printed when enabled. */
export function DriveThroughSettingsCard({ isOwner }: { isOwner: boolean }) {
  const t = useTranslations('settings');
  const tCommon = useTranslations('common');
  const tPos = useTranslations('pos');
  const [config, setConfig] = useState<DriveThroughConfig | null>(null);

  useEffect(() => {
    api
      .get('/drive-through/config')
      .then(({ data }) => setConfig(data.config))
      .catch(() => setConfig(null));
  }, []);

  if (!config) return null;

  const update = async <K extends keyof DriveThroughConfig>(
    key: K,
    value: DriveThroughConfig[K],
  ) => {
    const previous = config;
    setConfig({ ...config, [key]: value });
    try {
      const { data } = await api.put('/drive-through/config', { [key]: value });
      setConfig(data.config);
      window.dispatchEvent(new Event(DRIVE_THROUGH_CONFIG_EVENT));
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
      <fieldset className="mt-3" disabled={!isOwner || !config.enabled}>
        <legend className="text-sm text-foreground mb-1">{t('dtRequiredFields')}</legend>
        <div className="flex flex-wrap gap-x-4">
          {REQUIRABLE_FIELDS.filter((f) => f !== 'vehicle_plate' || config.show_plate).map(
            (field) => (
              <label key={field} className="flex items-center gap-2 text-sm min-h-11">
                <input
                  type="checkbox"
                  checked={config.required_fields.includes(field)}
                  onChange={(e) =>
                    void update(
                      'required_fields',
                      e.target.checked
                        ? [...config.required_fields, field]
                        : config.required_fields.filter((f) => f !== field),
                    )
                  }
                  className="rounded border-border text-brand focus:ring-brand"
                />
                {tPos(FIELD_LABELS[field])}
              </label>
            ),
          )}
        </div>
      </fieldset>
      <label className="mt-3 flex flex-wrap items-center gap-2 text-sm min-h-11">
        {t('dtAlertMinutes')}
        <input
          type="number"
          min={0}
          max={240}
          defaultValue={config.alert_minutes}
          disabled={!isOwner || !config.enabled}
          onBlur={(e) => {
            const minutes = Math.min(240, Math.max(0, Math.round(Number(e.target.value) || 0)));
            e.target.value = String(minutes);
            if (minutes !== config.alert_minutes) void update('alert_minutes', minutes);
          }}
          className="min-h-11 w-24 rounded-lg border border-border bg-background px-3 text-foreground tabular-nums"
        />
      </label>
    </section>
  );
}
