'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'use-intl';
import type { AiModelInfo } from '@shared/ai';
import api from '@/lib/api';
import { Button } from '@/components/ui/button';
import { AiModelPicker } from './AiModelPicker';
import { AiModelTest } from './AiModelTest';
import { suggestReplacement } from './ai-model-catalogue';

const INPUT = 'w-full rounded-lg border border-border bg-background p-2 disabled:opacity-60';

type Assignment = { providerId: string; model: string };
export type AssignableCapability = 'chat' | 'vision' | 'image_generation';
const COPY = {
  vision: { title: 'capabilityVisionTitle', hint: 'capabilityVisionHint' },
  image_generation: { title: 'capabilityImageTitle', hint: 'capabilityImageHint' },
} as const;
type Props = {
  /** Which job the model is for; chat is the default and the only one with a connection test. */
  capability?: AssignableCapability;
  providers: { id: string; name: string }[];
  saved: Assignment;
  busy: boolean;
  /** Bumped when another control reloaded a provider's model list. */
  modelsVersion: number;
  run: (action: () => Promise<unknown>, done?: string) => Promise<void>;
  refresh: (providerId: string) => Promise<AiModelInfo[] | null>;
};

export function AiChatModelSection({
  capability = 'chat',
  providers,
  saved,
  busy,
  modelsVersion,
  run,
  refresh,
}: Props) {
  const t = useTranslations('ai');
  const tCommon = useTranslations('common');
  const [chat, setChat] = useState<Assignment>(saved);
  const [models, setModels] = useState<AiModelInfo[]>([]);
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  const [acknowledged, setAcknowledged] = useState(false);
  const [manual, setManual] = useState(false);

  // Reads the cached list only; nothing is fetched from the network here.
  useEffect(() => {
    let cancelled = false;
    void (
      chat.providerId
        ? api.get(`/ai/providers/${chat.providerId}/models`).then(({ data }) => data)
        : Promise.resolve(null)
    )
      .catch(() => null)
      .then((data) => {
        if (cancelled) return;
        setModels(Array.isArray(data?.models) ? data.models : []);
        setUpdatedAt(data?.updatedAt ?? null);
      });
    return () => {
      cancelled = true;
    };
  }, [chat.providerId, modelsVersion]);

  const model = chat.model.trim();
  const picked = models.find((item) => item.id === model);
  const isSaved = chat.providerId === saved.providerId && model === saved.model;
  const unconfirmed =
    Boolean(model) && !isSaved && picked?.capabilities[capability] !== 'supported';
  const vanished = Boolean(model) && isSaved && models.length > 0 && !picked;
  const replacement = vanished ? suggestReplacement(models, model) : null;
  const choose = (id: string) => {
    setAcknowledged(false);
    setChat({ ...chat, model: id });
  };

  const onRefresh = async () => {
    const list = await refresh(chat.providerId);
    if (list) setModels(list);
    setUpdatedAt(list ? new Date().toISOString() : updatedAt);
  };

  return (
    <div
      className="space-y-3 border-t border-border pt-4"
      data-testid={`ai-assignment-${capability}`}
    >
      {capability !== 'chat' && (
        <div>
          <h3 className="text-sm font-semibold">{t(COPY[capability].title)}</h3>
          <p className="text-xs text-muted-foreground">{t(COPY[capability].hint)}</p>
        </div>
      )}
      <label className="block text-sm">
        <span className="mb-1 block font-medium">
          {capability === 'chat' ? t('chatProvider') : t('capabilityProvider')}
        </span>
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

      {chat.providerId && models.length > 0 && (
        <AiModelPicker
          models={models}
          value={model}
          updatedAt={updatedAt}
          disabled={busy}
          onPick={choose}
          onRefresh={() => void onRefresh()}
        />
      )}
      {chat.providerId && models.length === 0 && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-muted-foreground">{t('noCachedModels')}</span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => void onRefresh()}
          >
            {t('refreshModels')}
          </Button>
        </div>
      )}

      {chat.providerId && (
        <div className="space-y-2 text-sm">
          {models.length > 0 && (
            <button type="button" className="text-xs underline" onClick={() => setManual(!manual)}>
              {t('enterManually')}
            </button>
          )}
          {(manual || models.length === 0) && (
            <label className="block">
              <span className="mb-1 block font-medium">
                {capability === 'chat' ? t('chatModel') : t('capabilityModel')}
              </span>
              <input
                disabled={busy}
                className={INPUT}
                value={chat.model}
                onChange={(event) => choose(event.target.value)}
              />
            </label>
          )}
          {model && (
            <p>
              {t('selectedModel')}: <span className="font-medium">{picked?.name ?? model}</span>
            </p>
          )}
        </div>
      )}

      {vanished && (
        <div role="alert" className="space-y-1 text-sm text-destructive">
          <p>{t('modelVanished', { model })}</p>
          {replacement && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => choose(replacement.id)}
            >
              {t('useSuggested', { name: replacement.name })}
            </Button>
          )}
        </div>
      )}
      {picked?.tools === 'unsupported' && (
        <p role="note" className="text-sm text-amber-600">
          {t('noToolSupport')}
        </p>
      )}
      {unconfirmed && (
        <label className="flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            checked={acknowledged}
            onChange={(event) => setAcknowledged(event.target.checked)}
          />
          <span>{capability === 'chat' ? t('useUnverified') : t('useUnverifiedCapability')}</span>
        </label>
      )}
      <Button
        type="button"
        disabled={busy || !chat.providerId || !model || (unconfirmed && !acknowledged)}
        onClick={() =>
          void run(() => api.put(`/ai/assignments/${capability}`, { ...chat, model, acknowledged }))
        }
      >
        {tCommon('save')}
      </Button>
      {capability !== 'chat' && saved.providerId && saved.model && (
        <Button
          type="button"
          variant="outline"
          disabled={busy}
          onClick={() => void run(() => api.delete(`/ai/assignments/${capability}`))}
        >
          {t('capabilityRemove')}
        </Button>
      )}
      {capability === 'chat' && isSaved && saved.providerId && saved.model && (
        <AiModelTest providerId={saved.providerId} model={saved.model} />
      )}
    </div>
  );
}
