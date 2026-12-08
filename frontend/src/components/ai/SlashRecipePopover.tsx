'use client';

import { useEffect, useRef } from 'react';
import { useTranslations } from 'use-intl';
import type { AiRecipe } from './recipes';

type SlashRecipePopoverProps = {
  listboxId: string;
  optionIdPrefix: string;
  recipes: readonly AiRecipe[];
  activeIndex: number;
  onSelect: (recipe: AiRecipe) => void;
  onHover: (index: number) => void;
};

export function SlashRecipePopover({
  listboxId,
  optionIdPrefix,
  recipes,
  activeIndex,
  onSelect,
  onHover,
}: SlashRecipePopoverProps) {
  const t = useTranslations('ai');
  const activeOptionRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    activeOptionRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [activeIndex, recipes.length]);

  if (recipes.length === 0) return null;

  return (
    <div
      id={listboxId}
      role="listbox"
      aria-label={t('slashCommandsLabel')}
      data-testid="ai-slash-popover"
      className="absolute inset-x-0 bottom-full z-20 mb-1.5 overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-lg"
    >
      <div className="max-h-60 overflow-y-auto p-1">
        {recipes.map((recipe, index) => {
          const isActive = index === activeIndex;
          return (
            <button
              key={recipe.id}
              ref={isActive ? activeOptionRef : null}
              id={`${optionIdPrefix}-${recipe.id}`}
              type="button"
              role="option"
              aria-selected={isActive}
              tabIndex={-1}
              data-testid={`ai-slash-option-${recipe.id}`}
              onMouseEnter={() => onHover(index)}
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => onSelect(recipe)}
              className={`flex min-h-10 w-full flex-col gap-0.5 rounded-lg px-2.5 py-2 text-start text-xs transition-colors ${
                isActive
                  ? 'bg-accent text-accent-foreground'
                  : 'text-popover-foreground hover:bg-accent/60'
              }`}
            >
              <span className="flex flex-wrap items-center gap-2">
                <code
                  dir="ltr"
                  className="rounded bg-muted px-1.5 py-0.5 font-mono text-[11px] font-medium text-foreground"
                >
                  {recipe.command}
                </code>
                <span className="font-medium">{t(recipe.titleKey)}</span>
              </span>
              <span className="text-[11px] text-muted-foreground">{t(recipe.descriptionKey)}</span>
            </button>
          );
        })}
      </div>
      <div
        aria-hidden="true"
        className="flex items-center justify-end gap-2 border-t border-border bg-muted/40 px-2.5 py-1 text-[10px] text-muted-foreground"
      >
        <span>↑↓</span>
        <span>↵ / Tab</span>
        <span>Esc</span>
      </div>
    </div>
  );
}
