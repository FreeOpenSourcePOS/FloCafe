'use client';

import axios from 'axios';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { Button } from '@/components/ui/button';

export const INPUT_CLASS =
  'w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground';

export function errorMessage(error: unknown, fallback: string): string {
  const body = axios.isAxiosError(error) ? error.response?.data : undefined;
  return typeof body?.error === 'string' ? body.error : fallback;
}

/** A secret the server returns once; leaving the card discards it. */
export function SecretNotice({ secret, onDone }: { secret: string; onDone: () => void }) {
  const t = useTranslations('integrations');
  const tCommon = useTranslations('common');
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(secret);
      toast.success(t('copied'));
    } catch {
      toast.error(t('copyFailed'));
    }
  };
  return (
    <div role="status" className="space-y-2 rounded-lg border border-amber-500 bg-amber-500/10 p-3">
      <p className="font-medium">{t('secretOnce')}</p>
      <code dir="ltr" className="block break-all text-xs" data-testid="integration-secret">
        {secret}
      </code>
      <div className="flex gap-2">
        <Button size="sm" onClick={() => void copy()}>
          {t('copy')}
        </Button>
        <Button size="sm" variant="outline" onClick={onDone}>
          {tCommon('done')}
        </Button>
      </div>
    </div>
  );
}
