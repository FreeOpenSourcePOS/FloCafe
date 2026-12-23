'use client';

import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { DOMAIN_EVENT_TYPES } from '@shared/domain-events';
import type { ApiKeySummary, WebhookDelivery, WebhookSummary } from '@shared/integrations';
import {
  SettingsSectionCard,
  SettingsSectionHeader,
} from '@/components/settings/SettingsSectionCard';
import { SelectAllControl } from '@/components/settings/SelectAllControl';
import { Toggle } from '@/components/settings/Toggle';
import { Button } from '@/components/ui/button';
import { useConfirm } from '@/hooks/use-confirm';
import { useFormatDate } from '@/hooks/useFormatDate';
import api from '@/lib/api';
import { INPUT_CLASS, SecretNotice, errorMessage } from './shared';

// Online payment and gateway events have no producer yet.
const OFFERED_EVENTS = DOMAIN_EVENT_TYPES.filter(
  (type) => !/^(payment\.online|gateway)[._]/.test(type),
);
const STATUS_LABELS = {
  pending: 'statusPending',
  delivered: 'statusDelivered',
  dead: 'statusDead',
} as const;

function DeliveryLog({
  webhookId,
  refreshKey,
  onChange,
}: {
  webhookId: string;
  refreshKey: number;
  onChange: () => Promise<void>;
}) {
  const t = useTranslations('integrations');
  const { formatDateTime } = useFormatDate();
  const [open, setOpen] = useState(false);
  const [deliveries, setDeliveries] = useState<WebhookDelivery[] | null>(null);
  const loadSeqRef = useRef(0);

  const load = useCallback(() => {
    const seq = ++loadSeqRef.current;
    return api
      .get(`/integrations/webhooks/${webhookId}/deliveries`)
      .then(({ data }) => {
        if (loadSeqRef.current === seq) setDeliveries(data.deliveries);
      })
      .catch((error) => {
        if (loadSeqRef.current === seq) toast.error(errorMessage(error, t('failed')));
      });
  }, [webhookId, t]);

  useEffect(() => {
    if (open) void load();
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [open, refreshKey, load]);

  const resend = async (id: number) => {
    try {
      await api.post(`/integrations/deliveries/${id}/replay`, {});
      await Promise.all([load(), onChange()]);
    } catch (error) {
      toast.error(errorMessage(error, t('failed')));
    }
  };

  return (
    <details onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer font-medium">{t('log')}</summary>
      {deliveries?.length === 0 && <p className="text-muted-foreground">{t('noDeliveries')}</p>}
      <ul className="mt-2 max-h-72 space-y-2 overflow-auto">
        {deliveries?.map((delivery) => (
          <li key={delivery.id} className="flex flex-wrap items-center justify-between gap-2">
            <span className="min-w-0 text-xs">
              <span dir="ltr" className="font-mono">
                {delivery.event_type}
              </span>{' '}
              · {t(STATUS_LABELS[delivery.status])} · {t('attempts', { count: delivery.attempts })}{' '}
              · {formatDateTime(delivery.created_at)}
              {delivery.last_error && (
                <span dir="ltr" className="block break-all text-destructive">
                  {delivery.last_error}
                </span>
              )}
            </span>
            {delivery.status !== 'pending' && (
              <Button size="sm" variant="outline" onClick={() => void resend(delivery.id)}>
                {t('resend')}
              </Button>
            )}
          </li>
        ))}
      </ul>
    </details>
  );
}

export function WebhooksCard({
  webhooks,
  keys,
  supported,
  paused,
  onChange,
}: {
  webhooks: WebhookSummary[];
  keys: ApiKeySummary[];
  supported: boolean;
  paused: 'offline' | 'demo' | null;
  onChange: () => Promise<void>;
}) {
  const t = useTranslations('integrations');
  const tCommon = useTranslations('common');
  const { confirm, ConfirmDialog } = useConfirm();
  const [label, setLabel] = useState('');
  const [url, setUrl] = useState('');
  const [types, setTypes] = useState<string[]>([]);
  const [origin, setOrigin] = useState('');
  const [secret, setSecret] = useState<string | null>(null);
  const [refreshKeys, setRefreshKeys] = useState<Record<string, number>>({});

  const run = async (work: () => Promise<unknown>) => {
    try {
      await work();
      await onChange();
      return true;
    } catch (error) {
      toast.error(errorMessage(error, t('failed')));
      return false;
    }
  };

  const create = async (event: FormEvent) => {
    event.preventDefault();
    const created = await run(async () => {
      const { data } = await api.post('/integrations/webhooks', {
        label,
        url,
        event_types: types,
        api_key_id: origin || null,
      });
      setSecret(data.secret);
    });
    if (!created) return;
    setLabel('');
    setUrl('');
    setTypes([]);
    setOrigin('');
  };

  const rotate = async (webhook: WebhookSummary) => {
    if (!(await confirm(t('newSecretConfirm', { name: webhook.label })))) return;
    await run(async () => {
      const { data } = await api.post(`/integrations/webhooks/${webhook.id}/secret`, {});
      setSecret(data.secret);
    });
  };

  const remove = async (webhook: WebhookSummary) => {
    const accepted = await confirm(t('deleteWebhookConfirm', { name: webhook.label }), {
      destructive: true,
    });
    if (accepted) await run(() => api.delete(`/integrations/webhooks/${webhook.id}`));
  };

  const test = (webhook: WebhookSummary) =>
    run(async () => {
      const { data } = await api.post(`/integrations/webhooks/${webhook.id}/test`, {});
      if (data.delivery.status === 'delivered') toast.success(t('testOk'));
      else toast.error(t('testFailed', { error: data.delivery.last_error ?? '' }));
      setRefreshKeys((current) => ({
        ...current,
        [webhook.id]: (current[webhook.id] ?? 0) + 1,
      }));
    });

  return (
    <SettingsSectionCard as="section" className="space-y-4 text-sm">
      <SettingsSectionHeader headingAs="h3" title={t('webhooks')} description={t('webhooksHint')} />
      {!supported && <p>{t('webhooksUnsupported')}</p>}
      {paused && <p role="status">{t(paused === 'demo' ? 'pausedDemo' : 'pausedOffline')}</p>}
      {secret && <SecretNotice secret={secret} onDone={() => setSecret(null)} />}
      {webhooks.length === 0 ? (
        <p className="text-muted-foreground">{t('noWebhooks')}</p>
      ) : (
        <ul className="divide-y divide-border">
          {webhooks.map((webhook) => (
            <li key={webhook.id} className="space-y-2 py-3">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <p className="font-medium">{webhook.label}</p>
                  <p dir="ltr" className="break-all font-mono text-xs text-muted-foreground">
                    {webhook.url}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {t('counts', { pending: webhook.pending, dead: webhook.dead })}
                  </p>
                  {webhook.needs_secret && <p className="text-xs">{t('needsSecret')}</p>}
                  {webhook.last_error && (
                    <p dir="ltr" className="break-all text-xs text-destructive">
                      {webhook.last_error}
                    </p>
                  )}
                </div>
                <Toggle
                  value={webhook.enabled}
                  label={`${t('enabled')}: ${webhook.label}`}
                  disabled={webhook.needs_secret}
                  onChange={(enabled) =>
                    void run(() => api.patch(`/integrations/webhooks/${webhook.id}`, { enabled }))
                  }
                />
              </div>
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={webhook.needs_secret || paused !== null}
                  onClick={() => void test(webhook)}
                >
                  {t('test')}
                </Button>
                <Button size="sm" variant="outline" onClick={() => void rotate(webhook)}>
                  {t('newSecret')}
                </Button>
                <Button size="sm" variant="destructive" onClick={() => void remove(webhook)}>
                  {tCommon('delete')}
                </Button>
              </div>
              <DeliveryLog
                webhookId={webhook.id}
                refreshKey={refreshKeys[webhook.id] ?? 0}
                onChange={onChange}
              />
            </li>
          ))}
        </ul>
      )}
      {supported && (
        <form className="space-y-3 border-t border-border pt-4" onSubmit={create}>
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="space-y-1">
              <span className="font-medium">{t('name')}</span>
              <input
                required
                maxLength={60}
                value={label}
                onChange={(event) => setLabel(event.target.value)}
                className={INPUT_CLASS}
              />
            </label>
            <label className="space-y-1">
              <span className="font-medium">{t('url')}</span>
              <input
                required
                type="url"
                dir="ltr"
                maxLength={500}
                placeholder="https://"
                value={url}
                onChange={(event) => setUrl(event.target.value)}
                className={INPUT_CLASS}
              />
            </label>
          </div>
          <fieldset>
            <legend className="font-medium">{t('events')}</legend>
            <SelectAllControl options={OFFERED_EVENTS} selected={types} onChange={setTypes} />
            <div className="grid max-h-56 overflow-auto sm:grid-cols-2">
              {OFFERED_EVENTS.map((type) => (
                <label key={type} className="flex min-h-8 items-center gap-2">
                  <input
                    type="checkbox"
                    name={type}
                    checked={types.includes(type)}
                    onChange={(event) =>
                      setTypes((current) =>
                        event.target.checked
                          ? [...current, type]
                          : current.filter((entry) => entry !== type),
                      )
                    }
                  />
                  <span dir="ltr" className="font-mono text-xs">
                    {type}
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
          <label className="block space-y-1">
            <span className="font-medium">{t('sourceKey')}</span>
            <select
              value={origin}
              onChange={(event) => setOrigin(event.target.value)}
              className={INPUT_CLASS}
            >
              <option value="">{t('none')}</option>
              {keys.map((key) => (
                <option key={key.id} value={key.id}>
                  {key.label}
                </option>
              ))}
            </select>
          </label>
          <Button type="submit" disabled={types.length === 0}>
            {t('addWebhook')}
          </Button>
        </form>
      )}
      {ConfirmDialog}
    </SettingsSectionCard>
  );
}
