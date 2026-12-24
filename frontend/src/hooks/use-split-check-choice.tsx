'use client';

import { useState, useCallback, useEffect, useRef, type ReactNode } from 'react';
import { useTranslations } from 'use-intl';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { clearStaleBodyPointerEvents } from '@/lib/utils';

export interface SplitCheckOption {
  id: number;
  bill_number?: string | null;
  label?: string | null;
  total?: number | string | null;
  balance?: number | string | null;
}

/** The open checks listed by a 409 SPLIT_CHECK_REQUIRED answer, or null for any other error. */
export function getSplitCheckOptions(error: unknown): SplitCheckOption[] | null {
  const data = (error as { response?: { status?: unknown; data?: Record<string, unknown> } })
    ?.response?.data;
  if (data?.code !== 'SPLIT_CHECK_REQUIRED' || !Array.isArray(data.split_checks)) return null;
  const checks = (data.split_checks as SplitCheckOption[]).filter(
    (check) => check && Number.isFinite(Number(check.id)),
  );
  return checks.length > 0 ? checks : null;
}

export type SplitCheckSender = <T>(send: (splitBillId?: number) => Promise<T>) => Promise<T>;

/**
 * Sends once; when the server asks which split check gets the new items, asks the cashier and
 * sends again with that choice. Cancelling rethrows the original error so "not saved" handling runs.
 */
export function useSplitCheckChoice(formatAmount: (amount: number) => string) {
  const t = useTranslations('pos');
  const tCommon = useTranslations('common');
  const [options, setOptions] = useState<SplitCheckOption[] | null>(null);
  const pendingRef = useRef<((id: number | null) => void) | null>(null);

  const settle = useCallback((id: number | null) => {
    const resolve = pendingRef.current;
    pendingRef.current = null;
    setOptions(null);
    clearStaleBodyPointerEvents();
    if (typeof window !== 'undefined') window.setTimeout(clearStaleBodyPointerEvents, 0);
    resolve?.(id);
  }, []);

  // A dialog still waiting when the page goes away counts as cancelled.
  useEffect(() => () => pendingRef.current?.(null), []);

  const ask = useCallback(
    (choices: SplitCheckOption[]) =>
      new Promise<number | null>((resolve) => {
        pendingRef.current?.(null);
        pendingRef.current = resolve;
        setOptions(choices);
      }),
    [],
  );

  const withSplitCheck = useCallback(
    async <T,>(send: (splitBillId?: number) => Promise<T>): Promise<T> => {
      let original: unknown;
      let choices: SplitCheckOption[] | null;
      try {
        return await send();
      } catch (error) {
        original = error;
        choices = getSplitCheckOptions(error);
        if (!choices) throw error;
      }
      while (choices) {
        const chosen = await ask(choices);
        if (chosen === null) throw original;
        try {
          return await send(chosen);
        } catch (error) {
          choices = getSplitCheckOptions(error);
          if (!choices) throw error;
        }
      }
      throw original;
    },
    [ask],
  );

  const SplitCheckDialog: ReactNode = options ? (
    <Dialog open onOpenChange={(open) => !open && settle(null)}>
      <DialogContent className="sm:max-w-md" showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>{t('splitCheckChoiceTitle')}</DialogTitle>
          <DialogDescription>{t('splitCheckChoiceHelp')}</DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-2">
          {options.map((check) => (
            <Button
              key={check.id}
              type="button"
              variant="outline"
              className="min-h-11 w-full justify-between"
              onClick={() => settle(Number(check.id))}
            >
              <span className="truncate">{check.label || check.bill_number || `#${check.id}`}</span>
              <span className="tabular-nums">
                {formatAmount(Number(check.balance ?? check.total ?? 0))}
              </span>
            </Button>
          ))}
        </div>
        <DialogFooter>
          <Button type="button" variant="ghost" className="min-h-11" onClick={() => settle(null)}>
            {tCommon('cancel')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  ) : null;

  return {
    withSplitCheck,
    SplitCheckDialog,
    isSplitCheckOpen: options !== null,
  };
}
