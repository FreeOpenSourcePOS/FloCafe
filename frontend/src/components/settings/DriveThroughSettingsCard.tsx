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

/** Owner switches for drive-through orders; showing the plate everywhere implies asking for it. */
export function DriveThroughSettingsCard({ isOwner }: { isOwner: boolean }) {
  const t = useTranslations('settings');
  const tCommon = useTranslations('common');
  const tPos = useTranslations('pos');
  const [config, setConfig] = useState<DriveThroughConfig | null>(null);
  // One save at a time: each request replaces values that the next edit is built from.
  const [saving, setSaving] = useState(false);
  const [minutesDraft, setMinutesDraft] = useState<string | null>(null);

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
    setSaving(true);
    // Mirrors the server coupling until its response arrives.
    setConfig({
      ...config,
      [key]: value,
      ...(key === 'print_plate' && value ? { show_plate: true } : {}),
      ...(key === 'show_plate' && !value ? { print_plate: false } : {}),
    });
    try {
      const { data } = await api.put('/drive-through/config', { [key]: value });
      setConfig(data.config);
      window.dispatchEvent(new Event(DRIVE_THROUGH_CONFIG_EVENT));
    } catch {
      setConfig(previous);
      toast.error(tCommon('saveFailed'));
    } finally {
      setSaving(false);
    }
  };

  const saveMinutes = (value: number) => {
    const minutes = Math.min(240, Math.max(0, Math.round(value || 0)));
    setMinutesDraft(null);
    if (minutes !== config.alert_minutes) void update('alert_minutes', minutes);
  };
  const locked = !isOwner || !config.enabled || saving;
  const stepClass =
    'min-h-11 min-w-11 rounded-lg border border-border text-lg font-medium disabled:opacity-50';

  return (
    <section
      className="mt-6 rounded-xl border border-border bg-card p-4"
      data-testid="drive-through-settings"
    >
      <h3 className="text-sm font-semibold text-foreground mb-3">{t('dtSettingsTitle')}</h3>
      <div className="space-y-2">
        {FLAGS.map(([key, label]) => (
          <label
            key={key}
            className={`flex items-center gap-2 text-sm min-h-11 ${key === 'print_plate' ? 'ms-6' : ''}`}
          >
            <input
              type="checkbox"
              checked={config[key]}
              disabled={!isOwner || saving || (key !== 'enabled' && !config.enabled)}
              onChange={(e) => void update(key, e.target.checked)}
              className="rounded border-border text-brand focus:ring-brand"
            />
            {t(label)}
          </label>
        ))}
      </div>
      <fieldset className="mt-3" disabled={locked}>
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
      <div className="mt-3 flex flex-wrap items-center gap-2 text-sm min-h-11">
        <label htmlFor="drive-through-alert-minutes">{t('dtAlertMinutes')}</label>
        <button
          type="button"
          className={stepClass}
          aria-label={`${t('dtAlertMinutes')}: -1`}
          disabled={locked || config.alert_minutes <= 0}
          onClick={() => saveMinutes(config.alert_minutes - 1)}
        >
          -
        </button>
        <input
          id="drive-through-alert-minutes"
          type="number"
          min={0}
          max={240}
          value={minutesDraft ?? String(config.alert_minutes)}
          disabled={locked}
          onChange={(e) => setMinutesDraft(e.target.value)}
          onBlur={(e) => saveMinutes(Number(e.target.value))}
          className="min-h-11 w-24 rounded-lg border border-border bg-background px-3 text-foreground tabular-nums"
        />
        <button
          type="button"
          className={stepClass}
          aria-label={`${t('dtAlertMinutes')}: +1`}
          disabled={locked || config.alert_minutes >= 240}
          onClick={() => saveMinutes(config.alert_minutes + 1)}
        >
          +
        </button>
      </div>
    </section>
  );
}
