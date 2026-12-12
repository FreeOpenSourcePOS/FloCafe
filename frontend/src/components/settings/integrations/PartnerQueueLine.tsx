'use client';

import { useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { Button } from '@/components/ui/button';
import api from '@/lib/api';
import type { PartnerQueueStatus } from '@/lib/partners';
import { errorMessage } from './shared';

/** Shows undelivered partner updates with a manual retry and a way to clear the ones given up on. */
export function PartnerQueueLine({
  status,
  onChange,
}: {
  status: PartnerQueueStatus | undefined;
  onChange: () => void;
}) {
  const t = useTranslations('partners');
  const [busy, setBusy] = useState(false);
  if (!status || (status.pending === 0 && status.gave_up === 0)) return null;

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
      onChange();
    } catch (error) {
      toast.error(errorMessage(error, t('failed')));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      {status.pending > 0 && (
        <span className="text-muted-foreground">
          {t('queuePending', { count: status.pending })}
        </span>
      )}
      {status.gave_up > 0 && (
        <span role="alert" className="text-red-600">
          {t('queueFailed', { count: status.gave_up })}
        </span>
      )}
      {status.pending > 0 && (
        <Button
          variant="outline"
          disabled={busy}
          onClick={() => run(() => api.post(`/partners/queue/${status.provider}/retry`, {}))}
        >
          {t('retryNow')}
        </Button>
      )}
      {status.gave_up > 0 && (
        <Button
          variant="outline"
          disabled={busy}
          onClick={() => run(() => api.delete(`/partners/queue/${status.provider}`))}
        >
          {t('clearFailed')}
        </Button>
      )}
    </div>
  );
}
