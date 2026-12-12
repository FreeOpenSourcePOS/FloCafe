'use client';

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'use-intl';
import toast from 'react-hot-toast';
import api from '@/lib/api';
import { Button } from '@/components/ui/button';
import { SettingsSectionCard, SettingsSectionHeader } from './SettingsSectionCard';

type Kind = 'openrouter' | 'openai' | 'gemini' | 'openai-compatible' | 'local';
type Provider = {
  id: string;
  name: string;
  kind: Kind;
  consented: boolean;
  hasKey: boolean;
  keyLastFour: string | null;
};
type Model = { id: string; capabilities: { chat: string } };

const NEEDS_ADDRESS: Kind[] = ['openai-compatible', 'local'];
const EMPTY = { kind: 'openrouter' as Kind, name: '', baseUrl: '', apiKey: '' };
const INPUT = 'w-full rounded-lg border border-border bg-background p-2 disabled:opacity-60';

function apiErrorMessage(error: unknown): string | undefined {
  const message = (error as { response?: { data?: { error?: unknown } } })?.response?.data?.error;
  return typeof message === 'string' ? message : undefined;
}

export function AiProvidersCard({ isActive }: { isActive: boolean }) {
  const t = useTranslations('ai');
  const tCommon = useTranslations('common');
  const tSettings = useTranslations('settings');

  const [providers, setProviders] = useState<Provider[]>([]);
  const [draft, setDraft] = useState(EMPTY);
  const [keys, setKeys] = useState<Record<string, string>>({});
  const [chat, setChat] = useState({ providerId: '', model: '' });
  const [models, setModels] = useState<Model[]>([]);
  const [acknowledged, setAcknowledged] = useState(false);
  const [removing, setRemoving] = useState<string | null>(null);
  const [saved, setSaved] = useState({ providerId: '', model: '' });
  const [busy, setBusy] = useState(false);

  const load = useCallback(
    () =>
      api.get('/ai/providers').then(({ data }) => {
        setProviders(Array.isArray(data?.providers) ? data.providers : []);
        const assigned = data?.assignments?.find(
          (item: { capability: string }) => item.capability === 'chat',
        );
        const next = { providerId: assigned?.providerId ?? '', model: assigned?.model ?? '' };
        setSaved(next);
        setChat(next);
      }),
    [],
  );

  useEffect(() => {
    if (!isActive) return;
    load().catch((error) => toast.error(apiErrorMessage(error) || tCommon('saveFailed')));
  }, [isActive, load, tCommon]);

  useEffect(() => {
    let cancelled = false;
    void (
      chat.providerId
        ? api.get(`/ai/providers/${chat.providerId}/models`).then(({ data }) => data?.models ?? [])
        : Promise.resolve([])
    )
      .catch(() => [])
      .then((list: Model[]) => {
        if (!cancelled) setModels(list);
      });
    return () => {
      cancelled = true;
    };
  }, [chat.providerId]);

  const run = async (action: () => Promise<unknown>, done = tSettings('allSaved')) => {
    setBusy(true);
    try {
      await action();
      await load();
      toast.success(done);
    } catch (error) {
      toast.error(apiErrorMessage(error) || tCommon('saveFailed'));
    } finally {
      setBusy(false);
    }
  };

  const typeName = (kind: Kind) =>
    ({
      openrouter: 'OpenRouter',
      openai: 'OpenAI',
      gemini: 'Google Gemini',
      'openai-compatible': t('compatible'),
      local: t('local'),
    })[kind];

  const add = () =>
    run(async () => {
      await api.post('/ai/providers', {
        kind: draft.kind,
        name: draft.name.trim() || typeName(draft.kind),
        ...(NEEDS_ADDRESS.includes(draft.kind) ? { baseUrl: draft.baseUrl } : {}),
        ...(draft.apiKey ? { apiKey: draft.apiKey } : {}),
      });
      setDraft(EMPTY);
    });

  const refresh = async (id: string) => {
    setBusy(true);
    try {
      const { data } = await api.post(`/ai/providers/${id}/models/refresh`);
      const list: Model[] = data?.models ?? [];
      if (id === chat.providerId) setModels(list);
      toast.success(t('modelsLoaded', { count: list.length }));
    } catch (error) {
      toast.error(apiErrorMessage(error) || t('failed'));
    } finally {
      setBusy(false);
    }
  };

  // A saved assignment was already confirmed; only a new choice asks again.
  const unconfirmed =
    Boolean(chat.model.trim()) &&
    (chat.providerId !== saved.providerId || chat.model.trim() !== saved.model) &&
    models.find((model) => model.id === chat.model.trim())?.capabilities.chat !== 'supported';

  return (
    <SettingsSectionCard as="section" className="space-y-4" data-testid="ai-providers">
      <SettingsSectionHeader title={t('providersTitle')} description={t('providersHint')} />

      {providers.map((provider) => (
        <div key={provider.id} className="space-y-2 rounded-lg border border-border p-3 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium">
              {provider.name} · {typeName(provider.kind)}
            </span>
            <span className="text-muted-foreground">
              {provider.hasKey ? `•••• ${provider.keyLastFour ?? ''}` : t('noKey')}
            </span>
          </div>
          <label className="flex items-start gap-2">
            <input
              type="checkbox"
              disabled={busy}
              checked={provider.consented}
              onChange={(event) =>
                void run(() =>
                  api.put(`/ai/providers/${provider.id}`, { consent: event.target.checked }),
                )
              }
            />
            <span>{t('providerConsent', { name: provider.name })}</span>
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="password"
              aria-label={t('apiKey')}
              placeholder={t('apiKey')}
              disabled={busy}
              className={`${INPUT} max-w-60`}
              value={keys[provider.id] ?? ''}
              onChange={(event) => setKeys({ ...keys, [provider.id]: event.target.value })}
            />
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy || !keys[provider.id]}
              onClick={() =>
                void run(async () => {
                  await api.put(`/ai/providers/${provider.id}`, { apiKey: keys[provider.id] });
                  setKeys({ ...keys, [provider.id]: '' });
                })
              }
            >
              {tCommon('save')}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => void refresh(provider.id)}
            >
              {t('refreshModels')}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => {
                if (provider.id === saved.providerId && removing !== provider.id) {
                  setRemoving(provider.id);
                  return;
                }
                setRemoving(null);
                void run(() => api.delete(`/ai/providers/${provider.id}?confirm=true`));
              }}
            >
              {tCommon('remove')}
            </Button>
          </div>
          {removing === provider.id && (
            <p role="alert" className="text-destructive">
              {t('confirmRemove', { name: provider.name })}
            </p>
          )}
        </div>
      ))}

      <div className="grid items-end gap-3 sm:grid-cols-2">
        <label className="block text-sm">
          <span className="mb-1 block font-medium">{t('provider')}</span>
          <select
            disabled={busy}
            className={INPUT}
            value={draft.kind}
            onChange={(event) => setDraft({ ...EMPTY, kind: event.target.value as Kind })}
          >
            {(['openrouter', 'openai', 'gemini', 'openai-compatible', 'local'] as const).map(
              (kind) => (
                <option key={kind} value={kind}>
                  {typeName(kind)}
                </option>
              ),
            )}
          </select>
        </label>
        <label className="block text-sm">
          <span className="mb-1 block font-medium">{t('providerName')}</span>
          <input
            disabled={busy}
            className={INPUT}
            value={draft.name}
            onChange={(event) => setDraft({ ...draft, name: event.target.value })}
          />
        </label>
        {NEEDS_ADDRESS.includes(draft.kind) && (
          <label className="block text-sm">
            <span className="mb-1 block font-medium">{t('baseUrl')}</span>
            <input
              disabled={busy}
              className={INPUT}
              value={draft.baseUrl}
              onChange={(event) => setDraft({ ...draft, baseUrl: event.target.value })}
            />
          </label>
        )}
        <label className="block text-sm">
          <span className="mb-1 block font-medium">{t('apiKey')}</span>
          <input
            type="password"
            disabled={busy}
            className={INPUT}
            value={draft.apiKey}
            onChange={(event) => setDraft({ ...draft, apiKey: event.target.value })}
          />
        </label>
      </div>
      <Button type="button" variant="outline" disabled={busy} onClick={() => void add()}>
        {t('addProvider')}
      </Button>

      {providers.length > 0 && (
        <div className="space-y-3 border-t border-border pt-4">
          <div className="grid items-end gap-3 sm:grid-cols-2">
            <label className="block text-sm">
              <span className="mb-1 block font-medium">{t('chatProvider')}</span>
              <select
                disabled={busy}
                className={INPUT}
                value={chat.providerId}
                onChange={(event) => {
                  setAcknowledged(false);
                  setChat({ providerId: event.target.value, model: '' });
                }}
              >
                <option value="">{t('chooseProvider')}</option>
                {providers.map((provider) => (
                  <option key={provider.id} value={provider.id}>
                    {provider.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="block text-sm">
              <span className="mb-1 block font-medium">{t('chatModel')}</span>
              <input
                list="ai-chat-models"
                disabled={busy || !chat.providerId}
                className={INPUT}
                value={chat.model}
                onChange={(event) => {
                  setAcknowledged(false);
                  setChat({ ...chat, model: event.target.value });
                }}
              />
              <datalist id="ai-chat-models">
                {models.map((model) => (
                  <option key={model.id} value={model.id} />
                ))}
              </datalist>
            </label>
          </div>
          {unconfirmed && (
            <label className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                checked={acknowledged}
                onChange={(event) => setAcknowledged(event.target.checked)}
              />
              <span>{t('useUnverified')}</span>
            </label>
          )}
          <Button
            type="button"
            disabled={
              busy || !chat.providerId || !chat.model.trim() || (unconfirmed && !acknowledged)
            }
            onClick={() =>
              void run(() => api.put('/ai/assignments/chat', { ...chat, acknowledged }))
            }
          >
            {tCommon('save')}
          </Button>
        </div>
      )}
    </SettingsSectionCard>
  );
}
