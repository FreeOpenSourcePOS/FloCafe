'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Check, Copy, ExternalLink } from 'lucide-react';
import { useTranslations } from 'use-intl';
import type { AiUiAction } from '@shared/ai-ui';
import { Button } from '@/components/ui/button';
import { AI_UI_PAGE_ROUTES } from '@/lib/ai-ui-spec';

/** Catalogue actions carry no authority: copy text, or open a page that already exists. */
export function AiRichActions({ actions }: { actions: readonly AiUiAction[] }) {
  const t = useTranslations('ai');
  const router = useRouter();
  const [copied, setCopied] = useState<number | null>(null);
  if (actions.length === 0) return null;
  return (
    <div className="mt-1 flex flex-wrap gap-1" data-testid="ai-rich-actions">
      {actions.map((action, i) =>
        action.type === 'copy' ? (
          <Button
            key={i}
            type="button"
            size="sm"
            variant="outline"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(action.text);
                setCopied(i);
              } catch {
                setCopied(null);
              }
            }}
          >
            {copied === i ? (
              <Check size={14} className="me-1" />
            ) : (
              <Copy size={14} className="me-1" />
            )}
            <span aria-live="polite">{copied === i ? t('richCopied') : action.label}</span>
          </Button>
        ) : (
          <Button
            key={i}
            type="button"
            size="sm"
            variant="outline"
            onClick={() => router.push(AI_UI_PAGE_ROUTES[action.page])}
          >
            <ExternalLink size={14} className="me-1 rtl-flip" />
            {action.label}
          </Button>
        ),
      )}
    </div>
  );
}
