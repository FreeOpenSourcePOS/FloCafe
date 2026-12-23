'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'use-intl';
import { AgentRequestCard } from '@/components/ai/AgentRequestCard';
import { SecretNotice } from '@/components/settings/integrations/shared';
import { Card } from '@/components/ui/card';
import { useAgentRequestStore } from '@/store/agent-requests';

export default function AgentRequestsPage() {
  const t = useTranslations('ai');
  const tNav = useTranslations('nav');
  const requests = useAgentRequestStore((s) => s.requests);
  const refresh = useAgentRequestStore((s) => s.refresh);
  const [secret, setSecret] = useState<string | null>(null);

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => void refresh(), 5_000);
    return () => window.clearInterval(timer);
  }, [refresh]);

  const waiting = requests?.filter((request) => request.status === 'pending') ?? [];
  const earlier = requests?.filter((request) => request.status !== 'pending') ?? [];

  return (
    <div className="mx-auto w-full max-w-3xl space-y-4 p-4 sm:p-6">
      <header>
        <h1 className="text-2xl font-semibold">{tNav('agentRequests')}</h1>
        <p className="text-sm text-muted-foreground">{t('agentRequestsHint')}</p>
      </header>
      {secret && <SecretNotice secret={secret} onDone={() => setSecret(null)} />}
      {requests && waiting.length === 0 && (
        <Card className="p-6 text-center text-sm text-muted-foreground">
          {t('agentRequestsEmpty')}
        </Card>
      )}
      <ul className="space-y-3" data-testid="agent-requests-waiting">
        {waiting.map((request) => (
          <li key={request.id}>
            <AgentRequestCard request={request} onSecret={setSecret} onChange={refresh} />
          </li>
        ))}
      </ul>
      {earlier.length > 0 && (
        <section className="space-y-2">
          <h2 className="font-medium">{t('agentEarlier')}</h2>
          <ul className="space-y-3">
            {earlier.map((request) => (
              <li key={request.id}>
                <AgentRequestCard request={request} onSecret={setSecret} onChange={refresh} />
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}
