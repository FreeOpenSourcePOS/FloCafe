'use client';

/** Store-review copy on the shared nudge card. Decisions live in the host. */

import { Star } from 'lucide-react';
import { useTranslations } from 'use-intl';
import { Button } from '@/components/ui/button';
import type { ReviewDestinationId, ReviewVariant } from '../../../../shared/review-prompt';
import { reviewStoreName } from '@/lib/review-client';
import { NudgeCard } from '@/components/nudge/NudgeCard';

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
  const args = { orders, days, store: reviewStoreName(destination) };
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
    <NudgeCard
      id="review-prompt"
      icon={<Star size={16} className="mt-0.5 shrink-0 text-amber-500" aria-hidden="true" />}
      title={title}
      body={body}
      closeLabel={t('closeAria')}
      primary={{
        label: t(destination === 'github' ? 'writeStar' : 'write'),
        testId: 'review-prompt-write',
        onClick: props.onWrite,
      }}
      laterLabel={t('later')}
      neverLabel={t('never')}
      onLater={props.onLater}
      onNever={props.onNever}
    >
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
    </NudgeCard>
  );
}
