'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'use-intl';
import { Ltr } from '@/components/layout/Ltr';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import { createOperationReference } from '@/lib/api';
import type { AppendAttempt, AppendAttemptStorage } from '@/lib/append-attempt';
import { appendRefusalReason } from '@/lib/append-recovery';
import {
  describePendingAppend,
  discardPendingAppend,
  retryPendingAppend,
} from '@/lib/pending-append';

interface Props {
  attempt: AppendAttempt;
  getStorage: () => AppendAttemptStorage;
  send: (attempt: AppendAttempt) => Promise<{ data: Record<string, unknown> }>;
  onApplied: (attempt: AppendAttempt, cleared: boolean, data: Record<string, unknown>) => void;
  /** The attempt was refused or discarded; `cleared` says whether it left storage. */
  onDropped: (attempt: AppendAttempt, cleared: boolean) => void;
  onClose: () => void;
  onOpenOrder?: () => void;
}

type State =
  | { phase: 'stuck'; note?: 'unknown' | 'discardFailed' }
  | { phase: 'sending' | 'confirm' | 'applied' }
  | { phase: 'refused'; reason: string | null; cleared: boolean };

export function PendingAppendDialog({
  attempt,
  getStorage,
  send,
  onApplied,
  onDropped,
  onClose,
  onOpenOrder,
}: Props) {
  const t = useTranslations('pos');
  const router = useRouter();
  const [state, setState] = useState<State>({ phase: 'stuck' });
  const sending = state.phase === 'sending';
  const done = state.phase === 'applied' || (state.phase === 'refused' && state.cleared);
  const number = attempt.orderNumber || attempt.orderId;

  const retry = async () => {
    setState({ phase: 'sending' });
    // Older attempts have no operation id, and a refusal is only trusted when one was sent.
    const operationId = attempt.operationId || createOperationReference() || undefined;
    try {
      const result = await retryPendingAppend(getStorage(), { ...attempt, operationId }, send);
      if (result.kind === 'busy') return setState({ phase: 'stuck' });
      if (result.kind === 'gone') return onClose();
      if (result.kind === 'unknown') return setState({ phase: 'stuck', note: 'unknown' });
      if (result.kind === 'applied') {
        setState({ phase: 'applied' });
        return onApplied(result.attempt, result.cleared, result.data);
      }
      const reason = appendRefusalReason(result.error, result.attempt, t);
      setState({ phase: 'refused', reason, cleared: result.cleared });
      onDropped(result.attempt, result.cleared);
    } catch {
      setState({ phase: 'stuck', note: 'unknown' });
    }
  };

  const discard = () => {
    if (!discardPendingAppend(getStorage(), attempt))
      return setState({ phase: 'stuck', note: 'discardFailed' });
    onDropped(attempt, true);
    onClose();
  };

  const openOrder = () => {
    onClose();
    onOpenOrder?.();
    router.push(`/orders?search=${encodeURIComponent(number)}`);
  };

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !sending) onClose();
      }}
    >
      <DialogContent showCloseButton={false} className="max-h-[90dvh] overflow-y-auto">
        <DialogTitle>
          {t('pendingAppendTitle')} #<Ltr>{number}</Ltr>
        </DialogTitle>
        <DialogDescription role="status">
          {state.phase === 'applied'
            ? t('pendingAppendApplied')
            : state.phase === 'refused'
              ? (state.reason ?? t('operationNotSaved'))
              : state.phase === 'confirm'
                ? t('pendingAppendDiscardWarning')
                : t('appendOutcomeUnknown')}
        </DialogDescription>
        <ul className="max-h-48 space-y-1 overflow-y-auto text-sm">
          {describePendingAppend(attempt).map((line, index) => (
            <li key={index}>
              <span className="font-medium">
                <Ltr>{line.quantity} ×</Ltr> <bdi>{line.name}</bdi>
              </span>
              {line.details && (
                <bdi className="block text-xs text-muted-foreground">{line.details}</bdi>
              )}
            </li>
          ))}
        </ul>
        {state.phase === 'stuck' && state.note && (
          <p role="alert" className="text-sm text-destructive">
            {state.note === 'unknown'
              ? t('pendingAppendStillUnknown')
              : t('pendingAppendDiscardFailed')}
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          {state.phase === 'confirm' ? (
            <>
              <Button variant="outline" onClick={() => setState({ phase: 'stuck' })}>
                {t('pendingAppendKeep')}
              </Button>
              <Button variant="outline" onClick={openOrder}>
                {t('pendingAppendOpen')}
              </Button>
              <Button variant="destructive" onClick={discard}>
                {t('pendingAppendDiscardConfirm')}
              </Button>
            </>
          ) : (
            <>
              <Button variant="outline" disabled={sending} onClick={onClose}>
                {t('pendingAppendClose')}
              </Button>
              <Button variant="outline" disabled={sending} onClick={openOrder}>
                {t('pendingAppendOpen')}
              </Button>
              {!done && (
                <>
                  <Button
                    variant="outline"
                    disabled={sending}
                    onClick={() => setState({ phase: 'confirm' })}
                  >
                    {t('pendingAppendDiscard')}
                  </Button>
                  <Button disabled={sending} onClick={retry}>
                    {t('pendingAppendRetry')}
                  </Button>
                </>
              )}
            </>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
