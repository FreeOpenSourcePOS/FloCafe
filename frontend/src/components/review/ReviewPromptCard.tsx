'use client';

/** The card itself: non-modal, never takes focus, closes on Esc. Decisions live in the host. */

import { useEffect } from 'react';
import { Star, X } from 'lucide-react';
import { useTranslations } from 'use-intl';
import { Button } from '@/components/ui/button';
import type { ReviewDestinationId, ReviewVariant } from '../../../../shared/review-prompt';
import { reviewStoreName } from '@/lib/review-client';

export interface ReviewPromptCardProps {
  variant: ReviewVariant;
  destination: ReviewDestinationId;
  orders: number;
  days: number;
  canContactSupport: boolean;
  onWrite: () => void;
  onLater: () => void;
  onNever: () => void;
  onTellUs: () => void;
}

export function ReviewPromptCard(props: ReviewPromptCardProps) {
  const { variant, destination, orders, days, canContactSupport } = props;
  const t = useTranslations('reviewPrompt');
  const store = reviewStoreName(destination);
  const { onLater } = props;

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented) return;
      // A dialog on top owns Esc.
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
      onLater();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onLater]);

  const args = { orders, days, store };
  const title =
    variant === 'dayClose'
      ? t('dayCloseTitle', args)
      : variant === 'milestone'
        ? t('milestoneTitle', args)
        : t('lastAskTitle', args);
  const body =
    variant === 'dayClose'
      ? t('dayCloseBody', args)
      : variant === 'milestone'
        ? t('milestoneBody', args)
        : t('lastAskBody', args);
  return (
    <div
      role="region"
      aria-labelledby="review-prompt-title"
      data-testid="review-prompt"
      className="fixed bottom-12 end-4 z-40 flex w-96 max-w-[calc(100vw-2rem)] flex-col gap-3 rounded-xl border border-border bg-background p-4 text-sm shadow-lg motion-safe:animate-in motion-safe:fade-in motion-safe:slide-in-from-bottom-2"
    >
      <div className="flex items-start gap-2">
        <Star size={16} className="mt-0.5 shrink-0 text-amber-500" aria-hidden="true" />
        <div className="min-w-0 flex-1 space-y-1">
          <p id="review-prompt-title" className="font-semibold text-foreground">
            {title}
          </p>
          <p className="text-muted-foreground tabular-nums">{body}</p>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="-me-2 -mt-2 size-11 shrink-0"
          aria-label={t('closeAria')}
          data-testid="review-prompt-close"
          onClick={onLater}
        >
          <X size={16} aria-hidden="true" />
        </Button>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          className="min-h-11"
          data-testid="review-prompt-write"
          onClick={props.onWrite}
        >
          {t(destination === 'github' ? 'writeStar' : 'write')}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="min-h-11"
          data-testid="review-prompt-later"
          onClick={onLater}
        >
          {t('later')}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="min-h-11"
          data-testid="review-prompt-never"
          onClick={props.onNever}
        >
          {t('never')}
        </Button>
      </div>
      {canContactSupport && (
        <Button
          type="button"
          variant="link"
          size="sm"
          className="min-h-11 justify-start px-0"
          data-testid="review-prompt-tell-us"
          onClick={props.onTellUs}
        >
          {t('tellUs')}
        </Button>
      )}
    </div>
  );
}
