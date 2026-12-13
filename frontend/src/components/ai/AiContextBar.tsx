'use client';

import { useTranslations } from 'use-intl';
import { cn } from '@/lib/utils';
import { AI_CONTEXT_KINDS, type AiContextKind } from '@/store/ai-page-context';

const KIND_LABEL_KEYS = {
  general: 'kindGeneral',
  inventory: 'kindInventory',
  sales: 'kindSales',
  customers: 'kindCustomers',
  products: 'kindProducts',
} as const;

type Props = {
  kind: AiContextKind;
  onKindChange: (kind: AiContextKind) => void;
  /** The page being viewed offers context to share. */
  hasPageContext: boolean;
  includeContext: boolean;
  onIncludeChange: (include: boolean) => void;
  disabled?: boolean;
};

export function AiContextBar({
  kind,
  onKindChange,
  hasPageContext,
  includeContext,
  onIncludeChange,
  disabled = false,
}: Props) {
  const t = useTranslations('ai');
  return (
    <div className="space-y-1.5" data-testid="ai-context-bar">
      <div role="group" aria-label={t('contextKindLabel')} className="flex flex-wrap gap-1.5">
        {AI_CONTEXT_KINDS.map((item) => (
          <button
            key={item}
            type="button"
            data-testid={`ai-context-kind-${item}`}
            aria-pressed={kind === item}
            disabled={disabled}
            onClick={() => onKindChange(item)}
            className={cn(
              'min-h-8 rounded-full border px-2.5 text-xs font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring disabled:opacity-50',
              kind === item
                ? 'border-ring bg-accent text-accent-foreground'
                : 'border-border bg-background text-foreground hover:bg-accent',
            )}
          >
            {t(KIND_LABEL_KEYS[item])}
          </button>
        ))}
      </div>
      {hasPageContext && (
        <label className="flex items-center gap-2 text-xs text-muted-foreground">
          <input
            type="checkbox"
            data-testid="ai-context-toggle"
            checked={includeContext}
            disabled={disabled}
            onChange={(event) => onIncludeChange(event.target.checked)}
          />
          <span>{t('contextToggle')}</span>
        </label>
      )}
    </div>
  );
}
