'use client';

import { useEffect, useRef, useState } from 'react';
import { Check, Copy, RotateCcw } from 'lucide-react';
import { useLocale, useTranslations } from 'use-intl';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { AiAnswerTraceView } from './AiAnswerTrace';
import { AiErrorNotice } from './AiErrorNotice';
import { AiMarkdown } from './AiMarkdown';
import { AiToolChips } from './AiToolChips';
import { AiRichAnswer } from './rich/AiRichAnswer';
import { stripUiFence } from '@/lib/ai-ui-spec';
import { costUsdFromMicros, type AiPanelMessage } from './panel-helpers';

type Props = {
  message: AiPanelMessage;
  /** The latest saved reply, which the server lets the user regenerate. */
  canRetry: boolean;
  busy: boolean;
  onRetry: (assistantId: string) => void;
  onTryAgain: (clientId: number) => void;
  onNewConversation: () => void;
};

export function AiMessageBubble({
  message,
  canRetry,
  busy,
  onRetry,
  onTryAgain,
  onNewConversation,
}: Props) {
  const t = useTranslations('ai');
  const locale = useLocale();
  const [copied, setCopied] = useState(false);
  const timer = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (timer.current !== null) window.clearTimeout(timer.current);
    },
    [],
  );

  if (message.role === 'user') {
    return (
      <div className="ms-8 rounded-xl bg-brand p-3 text-sm whitespace-pre-wrap text-white">
        {message.content}
      </div>
    );
  }

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(message.content);
    } catch {
      return;
    }
    setCopied(true);
    if (timer.current !== null) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setCopied(false), 1500);
  };

  const shownText = message.streaming ? stripUiFence(message.content) : message.content;
  const waiting =
    message.streaming && !shownText && !message.ui && (message.tools?.length ?? 0) === 0;
  const settled = !message.streaming && !message.error;
  const preview = message.sentPreview;
  const cost = costUsdFromMicros(message.usage?.costMicros);

  return (
    <div
      data-testid="ai-assistant-message"
      className={cn(
        'me-8 space-y-2 rounded-xl bg-muted p-3 text-sm',
        message.streaming && 'ai-streaming',
      )}
    >
      <AiToolChips tools={message.tools ?? []} />
      {waiting && <p className="text-muted-foreground">{t('thinking')}</p>}
      {shownText && <AiMarkdown text={shownText} />}
      <AiRichAnswer spec={message.ui} />
      {settled && message.trace && <AiAnswerTraceView trace={message.trace} />}
      {message.stopped && (
        <p className="text-xs text-muted-foreground" data-testid="ai-stopped">
          {t('stopped')}
        </p>
      )}
      {message.fallback && (
        <p className="text-xs text-muted-foreground" data-testid="ai-fallback-notice">
          {t('fallbackNotice', { provider: message.fallback.from, model: message.fallback.model })}
        </p>
      )}
      {message.error && (
        <AiErrorNotice
          error={message.error}
          canRetry={Boolean(message.resend)}
          onTryAgain={() => onTryAgain(message.clientId ?? 0)}
          onNewConversation={onNewConversation}
        />
      )}
      {preview && (
        <details className="text-xs text-muted-foreground">
          <summary className="cursor-pointer">
            {t('sentTo', { provider: preview.provider })}
          </summary>
          <p className="mt-1 whitespace-pre-wrap">{preview.message}</p>
          <p className="mt-2 font-medium" data-testid="ai-sent-context-title">
            {t('contextSent')}
          </p>
          {preview.context?.text ? (
            <pre
              dir="ltr"
              data-testid="ai-sent-context"
              className="mt-1 max-h-40 overflow-auto rounded bg-background p-2 font-mono text-[11px] whitespace-pre-wrap"
            >
              {preview.context.text}
            </pre>
          ) : (
            <p data-testid="ai-sent-context-none">{t('contextNone')}</p>
          )}
          {preview.attachments.length > 0 && (
            <p className="mt-1">{preview.attachments.map((a) => a.name).join(', ')}</p>
          )}
        </details>
      )}
      {message.usage && settled && (
        <p className="text-xs text-muted-foreground tabular-nums">
          {t('tokensUsed', {
            input: message.usage.inputTokens,
            output: message.usage.outputTokens,
          })}
          {cost !== null && (
            <span data-testid="ai-message-cost">
              {' · '}
              {t('costEstimated', {
                cost: new Intl.NumberFormat(locale, {
                  style: 'currency',
                  currency: 'USD',
                  maximumFractionDigits: cost < 0.01 ? 4 : 2,
                }).format(cost),
              })}
            </span>
          )}
        </p>
      )}
      {!message.streaming && (
        <div className="flex flex-wrap gap-1">
          {message.content && (
            <Button type="button" size="sm" variant="ghost" onClick={() => void copy()}>
              {copied ? <Check size={14} className="me-1" /> : <Copy size={14} className="me-1" />}
              <span aria-live="polite">{copied ? t('copied') : t('copy')}</span>
            </Button>
          )}
          {message.stopped && message.resend && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => onTryAgain(message.clientId ?? 0)}
            >
              <RotateCcw size={14} className="me-1" />
              {t('tryAgain')}
            </Button>
          )}
          {settled && canRetry && message.id && (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => onRetry(message.id as string)}
            >
              <RotateCcw size={14} className="me-1" />
              {t('retry')}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
