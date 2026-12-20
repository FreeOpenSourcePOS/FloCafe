'use client';

import { useId } from 'react';
import { useTranslations } from 'use-intl';
import { cn } from '@/lib/utils';
import type { StationMode } from './routing';

interface RoutingModeCardsProps {
  value: StationMode;
  onChange: (mode: StationMode) => void;
  /** Name of the other station already using "Everything else", if any. */
  restTakenBy: string | null;
}

export function RoutingModeCards({ value, onChange, restTakenBy }: RoutingModeCardsProps) {
  const t = useTranslations('settings');
  const groupName = useId();
  const options: { mode: StationMode; title: string; hint: string }[] = [
    { mode: 'all', title: t('stationModeAll'), hint: t('stationModeAllHint') },
    { mode: 'selected', title: t('stationModeSelected'), hint: t('stationModeSelectedHint') },
    { mode: 'rest', title: t('stationModeRest'), hint: t('stationModeRestHint') },
  ];
  return (
    <div role="radiogroup" aria-label={t('stationWhatPrints')} className="grid gap-2">
      {options.map(({ mode, title, hint }) => {
        const disabled = mode === 'rest' && restTakenBy !== null && value !== 'rest';
        const checked = value === mode;
        return (
          <label
            key={mode}
            className={cn(
              'flex min-h-11 items-start gap-3 rounded-lg border p-3 transition-colors',
              checked ? 'border-brand bg-brand/5' : 'border-border',
              disabled ? 'cursor-not-allowed opacity-60' : 'cursor-pointer hover:bg-muted/50',
              'focus-within:ring-2 focus-within:ring-brand/40',
            )}
          >
            <input
              type="radio"
              name={groupName}
              value={mode}
              checked={checked}
              disabled={disabled}
              onChange={() => onChange(mode)}
              className="mt-1 size-4 shrink-0 border-gray-300 text-brand focus:ring-brand dark:border-border"
            />
            <span className="min-w-0">
              <span className="block text-sm font-medium text-foreground">{title}</span>
              <span className="block text-xs text-muted-foreground">{hint}</span>
              {disabled && restTakenBy ? (
                <span className="mt-1 block text-xs font-medium text-muted-foreground">
                  {t('stationAlreadyUsedBy', { station: restTakenBy })}
                </span>
              ) : null}
            </span>
          </label>
        );
      })}
    </div>
  );
}
