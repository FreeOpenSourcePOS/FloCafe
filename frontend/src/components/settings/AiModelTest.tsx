'use client';

import { useState } from 'react';
import { useTranslations } from 'use-intl';
import api from '@/lib/api';
import { Button } from '@/components/ui/button';

type Outcome = { ok: boolean; text: string } | null;

function errorText(error: unknown): string | undefined {
  const message = (error as { response?: { data?: { error?: unknown } } })?.response?.data?.error;
  return typeof message === 'string' ? message : undefined;
}

/** Sends one short fixed message to the saved provider and model. */
export function AiModelTest({ providerId, model }: { providerId: string; model: string }) {
  const t = useTranslations('ai');
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<Outcome>(null);

  const run = async () => {
    setBusy(true);
    setOutcome(null);
    try {
      const { data } = await api.post(`/ai/providers/${providerId}/test`, { model });
      setOutcome({
        ok: true,
        text: t('testOk', { seconds: ((data?.elapsedMs ?? 0) / 1000).toFixed(1) }),
      });
    } catch (error) {
      setOutcome({ ok: false, text: errorText(error) || t('testFailed') });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-1 text-sm">
      <Button type="button" variant="outline" disabled={busy} onClick={() => void run()}>
        {busy ? t('testing') : t('testModel')}
      </Button>
      <p className="text-xs text-muted-foreground">{t('testHint')}</p>
      {outcome && (
        <p
          role={outcome.ok ? 'status' : 'alert'}
          className={outcome.ok ? undefined : 'text-destructive'}
        >
          {outcome.text}
        </p>
      )}
    </div>
  );
}
