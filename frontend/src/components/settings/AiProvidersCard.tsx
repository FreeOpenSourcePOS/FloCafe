'use client';

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'use-intl';
import toast from 'react-hot-toast';
import api from '@/lib/api';
import type { AiModelInfo } from '@shared/ai';
import { Button } from '@/components/ui/button';
import { AiChatModelSection } from './AiChatModelSection';
import { SettingsSectionCard, SettingsSectionHeader } from './SettingsSectionCard';

type Kind =
  | 'openrouter'
  | 'openai'
  | 'gemini'
  | 'cloudflare'
  | 'openai-compatible'
  | 'local'
  | 'flo-credits';
type AddableKind = Exclude<Kind, 'flo-credits'>;
type Provider = {
  id: string;
  name: string;
  kind: Kind;
  consented: boolean;
  hasKey: boolean;
  keyLastFour: string | null;
  /** Provided by FloCafe: no key, no removal; only consent can change. */
  system?: boolean;
};

const NEEDS_ADDRESS: AddableKind[] = ['openai-compatible', 'local'];
const HOSTED: AddableKind[] = ['openrouter', 'openai', 'gemini', 'cloudflare'];
/** Cloudflare's own page for creating a Workers AI token; it also shows the Account ID. */
const CLOUDFLARE_TOKEN_URL = 'https://dash.cloudflare.com/?to=/:account/ai/workers-ai';
const NONE = { providerId: '', model: '' };
const EMPTY = {
  kind: 'openrouter' as AddableKind,
  name: '',
  baseUrl: '',
  accountId: '',
  apiKey: '',
};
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
  const [modelsVersion, setModelsVersion] = useState(0);
  const [removing, setRemoving] = useState<string | null>(null);
  const [saved, setSaved] = useState({ providerId: '', model: '' });
  const [others, setOthers] = useState({ vision: NONE, image_generation: NONE });
  const [busy, setBusy] = useState(false);

  const load = useCallback(
    () =>
      api.get('/ai/providers').then(({ data }) => {
        setProviders(Array.isArray(data?.providers) ? data.providers : []);
        const assignedTo = (capability: string) => {
          const found = data?.assignments?.find(
            (item: { capability: string }) => item.capability === capability,
          );
          return { providerId: found?.providerId ?? '', model: found?.model ?? '' };
        };
        setSaved(assignedTo('chat'));
        setOthers({
          vision: assignedTo('vision'),
          image_generation: assignedTo('image_generation'),
        });
      }),
    [],
  );

  useEffect(() => {
    if (!isActive) return;
    load().catch((error) => toast.error(apiErrorMessage(error) || tCommon('saveFailed')));
  }, [isActive, load, tCommon]);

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
      cloudflare: 'Cloudflare Workers AI',
      'openai-compatible': t('compatible'),
      local: t('local'),
      'flo-credits': 'Flo Credits',
    })[kind];

  const refresh = async (id: string, quiet = false): Promise<AiModelInfo[] | null> => {
    setBusy(true);
    try {
      const { data } = await api.post(`/ai/providers/${id}/models/refresh`);
      const list: AiModelInfo[] = data?.models ?? [];
      toast.success(t('modelsLoaded', { count: list.length }));
      return list;
    } catch (error) {
      if (!quiet) toast.error(apiErrorMessage(error) || t('failed'));
      return null;
    } finally {
      setBusy(false);
    }
  };

  // Adding a provider loads its models in the same step. A hosted one also reports a bad key; a
  // server at a custom address may simply have no model list, so that failure stays quiet.
  const add = async () => {
    setBusy(true);
    let createdId = '';
    try {
      const { data } = await api.post('/ai/providers', {
        kind: draft.kind,
        name: draft.name.trim() || typeName(draft.kind),
        ...(NEEDS_ADDRESS.includes(draft.kind) ? { baseUrl: draft.baseUrl } : {}),
        ...(draft.kind === 'cloudflare' ? { accountId: draft.accountId } : {}),
        ...(draft.apiKey ? { apiKey: draft.apiKey } : {}),
      });
      createdId = data?.provider?.id ?? '';
      setDraft(EMPTY);
      await load();
      toast.success(tSettings('allSaved'));
    } catch (error) {
      toast.error(apiErrorMessage(error) || tCommon('saveFailed'));
    } finally {
      setBusy(false);
    }
    if (createdId && (await refresh(createdId, !HOSTED.includes(draft.kind)))) {
      setModelsVersion((value) => value + 1);
    }
  };

  return (
    <SettingsSectionCard as="section" className="space-y-4" data-testid="ai-providers">
      <SettingsSectionHeader title={t('providersTitle')} description={t('providersHint')} />

      {providers.map((provider) => (
        <div key={provider.id} className="space-y-2 rounded-lg border border-border p-3 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium">
              {provider.system ? provider.name : `${provider.name} · ${typeName(provider.kind)}`}
            </span>
            <span className="text-muted-foreground">
              {provider.system
                ? t('creditsNoKeyNeeded')
                : provider.hasKey
                  ? `•••• ${provider.keyLastFour ?? ''}`
                  : t('noKey')}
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
            <span>
              {provider.system
                ? t('creditsProviderConsent')
                : t('providerConsent', { name: provider.name })}
            </span>
          </label>
          <div className="flex flex-wrap items-center gap-2">
            {!provider.system && (
              <>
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
              </>
            )}
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => void refresh(provider.id).then(() => setModelsVersion((v) => v + 1))}
            >
              {t('refreshModels')}
            </Button>
            {!provider.system && (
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
            )}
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
            onChange={(event) => setDraft({ ...EMPTY, kind: event.target.value as AddableKind })}
          >
            {[...HOSTED, ...NEEDS_ADDRESS].map((kind) => (
              <option key={kind} value={kind}>
                {typeName(kind)}
              </option>
            ))}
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
        {draft.kind === 'cloudflare' && (
          <label className="block text-sm">
            <span className="mb-1 block font-medium">{t('cloudflareAccountId')}</span>
            <input
              dir="ltr"
              disabled={busy}
              className={INPUT}
              value={draft.accountId}
              onChange={(event) => setDraft({ ...draft, accountId: event.target.value })}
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
      {draft.kind === 'cloudflare' && (
        <a
          href={CLOUDFLARE_TOKEN_URL}
          target="_blank"
          rel="noopener noreferrer"
          className="block text-sm underline"
        >
          {t('cloudflareTokenLink')}
        </a>
      )}
      <Button type="button" variant="outline" disabled={busy} onClick={() => void add()}>
        {t('addProvider')}
      </Button>

      {providers.length > 0 && (
        <AiChatModelSection
          key={`${saved.providerId}:${saved.model}`}
          providers={providers}
          saved={saved}
          busy={busy}
          modelsVersion={modelsVersion}
          run={run}
          refresh={refresh}
        />
      )}
      {providers.length > 0 &&
        (['vision', 'image_generation'] as const).map((capability) => (
          <AiChatModelSection
            key={`${capability}:${others[capability].providerId}:${others[capability].model}`}
            capability={capability}
            providers={providers}
            saved={others[capability]}
            busy={busy}
            modelsVersion={modelsVersion}
            run={run}
            refresh={refresh}
          />
        ))}
    </SettingsSectionCard>
  );
}
