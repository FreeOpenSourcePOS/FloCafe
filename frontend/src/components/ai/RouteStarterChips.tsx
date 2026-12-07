'use client';

import { Sparkles } from 'lucide-react';
import { useTranslations } from 'use-intl';
import type { AiStarterChip } from './recipes';

type RouteStarterChipsProps = {
  chips: readonly AiStarterChip[];
  disabled?: boolean;
  onSelect: (chip: AiStarterChip) => void;
};

export function RouteStarterChips({ chips, disabled = false, onSelect }: RouteStarterChipsProps) {
  const t = useTranslations('ai');

  if (chips.length === 0) return null;

  return (
    <div data-testid="ai-starter-chips" className="space-y-2 pt-1">
      <p className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
        <Sparkles size={13} aria-hidden="true" />
        <span>{t('starterSuggestionsLabel')}</span>
      </p>
      <div className="flex flex-wrap gap-1.5">
        {chips.map((chip) => (
          <button
            key={chip.id}
            type="button"
            disabled={disabled}
            data-testid={`ai-starter-chip-${chip.id}`}
            onClick={() => onSelect(chip)}
            className="inline-flex min-h-8 max-w-full flex-wrap items-center gap-1.5 rounded-lg border border-border bg-background px-2.5 py-1.5 text-start text-xs font-medium text-foreground transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50"
          >
            {chip.command && (
              <code dir="ltr" className="font-mono text-[11px] text-muted-foreground">
                {chip.command}
              </code>
            )}
            <span>{t(chip.labelKey)}</span>
          </button>
        ))}
      </div>
    </div>
  );
}
