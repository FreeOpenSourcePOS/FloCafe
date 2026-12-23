'use client';

import axios from 'axios';
import Link from 'next/link';
import { useState, type FormEvent } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import type { McpApprovalView } from '@shared/ai-mcp';
import { Ltr } from '@/components/layout/Ltr';
import { INPUT_CLASS, errorMessage } from '@/components/settings/integrations/shared';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { useFormatDate } from '@/hooks/useFormatDate';
import api from '@/lib/api';
import { preparedScreenHref } from '@/lib/prepared-search';

const shown = (value: unknown): string =>
  Array.isArray(value) && value.every((entry) => typeof entry !== 'object')
    ? value.join(', ')
    : typeof value === 'object' && value !== null
      ? JSON.stringify(value)
      : String(value ?? '–');

/** New keys and signing secrets answer as `secret`, at the top or one level down. */
function secretIn(reply: unknown): string | null {
  if (!reply || typeof reply !== 'object') return null;
  if ('secret' in reply && typeof reply.secret === 'string') return reply.secret;
  return (
    Object.values(reply)
      .map((child) =>
        child && typeof child === 'object' && typeof child.secret === 'string'
          ? (child.secret as string)
          : null,
      )
      .find(Boolean) ?? null
  );
}

export function AgentRequestCard({
  request,
  onSecret,
  onChange,
}: {
  request: McpApprovalView;
  onSecret: (secret: string) => void;
  onChange: () => Promise<void>;
}) {
  const t = useTranslations('ai');
  const tCommon = useTranslations('common');
  const { formatTime, formatDateTime } = useFormatDate();
  const { preview } = request;
  const [secret, setSecret] = useState('');
  const [fields, setFields] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const pending = request.status === 'pending';
  const outcome = {
    pending: '',
    executing: tCommon('loading'),
    executed: tCommon('done'),
    failed: t('toolFailed'),
    cancelled: t('agentDeclined'),
    expired: t('creditsTypeExpiry'),
  }[request.status];
  const details = [
    ...Object.entries({ ...preview.path, ...preview.query }).map(([name, value]) => ({
      name,
      value,
      current: undefined,
    })),
    ...preview.fields,
  ];

  const decide = async (action: 'approve' | 'decline' | 'finish') => {
    setBusy(true);
    try {
      const { data } = await api.post(
        `/ai/mcp/approvals/${request.id}/${action}`,
        action === 'approve' ? { ...(secret ? { secret } : {}), fields } : {},
        { timeout: 60_000 },
      );
      const created = secretIn(data.reply?.body);
      if (created) onSecret(created);
      if (data.approval?.status === 'failed') {
        toast.error(data.approval.error?.message ?? t('toolFailed'));
      }
    } catch (error) {
      const code = axios.isAxiosError(error) ? error.response?.data?.code : undefined;
      toast.error(
        code === 'stale'
          ? t('agentStale')
          : code === 'password_wrong'
            ? t('agentWrongSecret')
            : errorMessage(error, t('toolFailed')),
      );
    } finally {
      setSecret('');
      setFields({});
      setBusy(false);
      await onChange();
    }
  };

  const approve = (event: FormEvent) => {
    event.preventDefault();
    void decide('approve');
  };

  return (
    <Card className="gap-3 p-4 text-sm" data-testid={`agent-request-${request.status}`}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="font-medium">
            {preview.summary}
            {preview.subject && <>: {preview.subject}</>}
          </p>
          <p className="text-xs text-muted-foreground">
            {t('agentAsked', { agent: request.agent })}
          </p>
        </div>
        <p className="text-xs text-muted-foreground">
          {pending
            ? t('confirmExpires', { time: formatTime(request.expiresAt) })
            : `${outcome} · ${formatDateTime(request.decidedAt ?? request.createdAt)}`}
        </p>
      </div>
      {details.length > 0 && (
        <dl className="max-h-72 space-y-1 overflow-y-auto rounded-lg bg-muted/40 p-3">
          {details.map(({ name, value, current }) => (
            <div key={name} className="flex flex-wrap gap-x-2">
              <dt>
                <Ltr className="font-mono text-xs text-muted-foreground">{name}</Ltr>
              </dt>
              <dd className="min-w-0 break-words whitespace-pre-wrap">
                {shown(value)}
                {current !== undefined && (
                  <span className="ms-2 text-muted-foreground">
                    {t('agentCurrent', { value: shown(current) })}
                  </span>
                )}
              </dd>
            </div>
          ))}
        </dl>
      )}
      <Ltr as="code" className="block break-all text-xs text-muted-foreground">
        {preview.operation}
      </Ltr>
      {preview.reason && (
        <p className="text-muted-foreground">{t('agentReason', { reason: preview.reason })}</p>
      )}
      {request.error && !pending && (
        <p className="text-muted-foreground">{request.error.message}</p>
      )}
      {pending && preview.how === 'approve' && (
        <form className="space-y-3" onSubmit={approve}>
          {preview.approverFields.map((field) => (
            <label key={field} className="block space-y-1">
              <span className="font-medium">{t('agentNewPassword')}</span>
              <input
                required
                type="password"
                autoComplete="new-password"
                value={fields[field] ?? ''}
                onChange={(event) => setFields({ ...fields, [field]: event.target.value })}
                className={INPUT_CLASS}
              />
            </label>
          ))}
          {preview.confirmIdentity && (
            <label className="block space-y-1">
              <span className="font-medium">{t('agentSecret')}</span>
              <input
                required
                type="password"
                autoComplete="current-password"
                value={secret}
                onChange={(event) => setSecret(event.target.value)}
                className={INPUT_CLASS}
              />
            </label>
          )}
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={busy}>
              {t('agentApprove')}
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={() => void decide('decline')}
            >
              {t('agentDecline')}
            </Button>
          </div>
        </form>
      )}
      {pending && preview.how === 'screen' && preview.screen && (
        <div className="flex flex-wrap gap-2">
          <Button asChild>
            <Link
              href={
                preview.screen.search
                  ? preparedScreenHref(
                      'orders',
                      preview.screen.search,
                      Date.parse(request.createdAt),
                    )
                  : preview.screen.href
              }
            >
              {t('agentOpenScreen')}
            </Link>
          </Button>
          <Button variant="outline" disabled={busy} onClick={() => void decide('finish')}>
            {t('agentMarkDone')}
          </Button>
          <Button variant="outline" disabled={busy} onClick={() => void decide('decline')}>
            {t('agentDecline')}
          </Button>
        </div>
      )}
    </Card>
  );
}
