'use client';

import { useRouter } from 'next/navigation';
import { useTranslations } from 'use-intl';
import { Button } from '@/components/ui/button';
import type { AiStreamErrorInfo } from '@/lib/ai-sse';
import { aiErrorPresentation } from './ai-errors';

type Props = {
  error: AiStreamErrorInfo;
  canRetry: boolean;
  onTryAgain: () => void;
  onNewConversation: () => void;
};

export function AiErrorNotice({ error, canRetry, onTryAgain, onNewConversation }: Props) {
  const t = useTranslations('ai');
  const router = useRouter();
  const presentation = aiErrorPresentation(error.code, error.provider);
  if (!presentation.messageKey) return null;
  const retryAfterMs = Number(error.details?.retryAfterMs);
  const text =
    presentation.useServerMessage && error.message
      ? error.message
      : error.code === 'rate_limited' && retryAfterMs > 0
        ? t('errRateLimitedIn', { seconds: Math.max(1, Math.ceil(retryAfterMs / 1000)) })
        : t(presentation.messageKey);
  return (
    <div role="alert" data-testid="ai-error" data-code={error.code} className="space-y-2">
      <p className="text-destructive">{text}</p>
      <div className="flex flex-wrap gap-2">
        {presentation.action === 'settings' && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={() => router.push('/settings?tab=ai')}
          >
            {t('openAiSettings')}
          </Button>
        )}
        {presentation.action === 'credits' && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="min-h-11"
            onClick={() => router.push('/settings?tab=ai#settings-section-ai-credits')}
          >
            {t('creditsTopUp')}
          </Button>
        )}
        {presentation.action === 'newConversation' && (
          <Button type="button" size="sm" variant="outline" onClick={onNewConversation}>
            {t('startNewConversation')}
          </Button>
        )}
        {canRetry && error.retryable && (
          <Button type="button" size="sm" variant="outline" onClick={onTryAgain}>
            {t('tryAgain')}
          </Button>
        )}
      </div>
    </div>
  );
}
