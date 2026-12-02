'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'use-intl';
import toast from 'react-hot-toast';
import api from '@/lib/api';
import { Button } from '@/components/ui/button';
import { SettingsTabShell } from './SettingsTabShell';

type AiSettingsForm = {
  ai_provider: string;
  ai_base_url: string;
  ai_chat_model: string;
  ai_monthly_budget_micros: string;
  ai_request_budget_micros: string;
  ai_history_limit: string;
  ai_consent: string;
  apiKey: string;
};

type SentPreview = {
  provider: string;
  model: string;
  message: string;
  attachments: { name: string; mimeType: string; bytes: number }[];
};

const DEFAULT_FORM: AiSettingsForm = {
  ai_provider: 'openrouter',
  ai_base_url: '',
  ai_chat_model: 'openai/gpt-4.1-mini',
  ai_monthly_budget_micros: '0',
  ai_request_budget_micros: '0',
  ai_history_limit: '30',
  ai_consent: 'false',
  apiKey: '',
};

function apiErrorMessage(error: unknown): string | undefined {
  if (!error || typeof error !== 'object' || !('response' in error)) return undefined;
  const response = (error as { response?: { data?: { error?: unknown } } }).response;
  return typeof response?.data?.error === 'string' ? response.data.error : undefined;
}

function mergeNonEmptySettings(
  current: AiSettingsForm,
  incoming: Record<string, unknown> | undefined,
): AiSettingsForm {
  if (!incoming || typeof incoming !== 'object') return { ...current, apiKey: '' };
  const next: AiSettingsForm = { ...DEFAULT_FORM, ...current, apiKey: '' };
  const keys: (keyof AiSettingsForm)[] = [
    'ai_provider',
    'ai_base_url',
    'ai_chat_model',
    'ai_monthly_budget_micros',
    'ai_request_budget_micros',
    'ai_history_limit',
    'ai_consent',
  ];
  for (const key of keys) {
    const raw = incoming[key];
    if (typeof raw !== 'string') continue;
    if (key === 'ai_base_url') {
      next[key] = raw;
    } else if (raw.trim() !== '') {
      next[key] = raw;
    }
  }
  return next;
}

export default function AiSettingsTab({ isActive }: { isActive: boolean }) {
  const t = useTranslations('ai');
  const tCommon = useTranslations('common');
  const tSettings = useTranslations('settings');
  const tDemo = useTranslations('demo');
  const tGateway = useTranslations('gateway');

  const [form, setForm] = useState<AiSettingsForm>(DEFAULT_FORM);
  const [lastFour, setLastFour] = useState<string | null>(null);
  const [demo, setDemo] = useState(false);
  const [offline, setOffline] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<SentPreview | null>(null);

  useEffect(() => {
    if (!isActive || dirty) return;
    let cancelled = false;
    api
      .get('/ai/settings')
      .then(({ data }) => {
        if (cancelled) return;
        setForm((current) => mergeNonEmptySettings(current, data?.settings));
        setLastFour(typeof data?.keyLastFour === 'string' ? data.keyLastFour : null);
        setDemo(Boolean(data?.demo));
        setOffline(Boolean(data?.offline));
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        toast.error(apiErrorMessage(error) || tCommon('saveFailed'));
      });
    return () => {
      cancelled = true;
    };
  }, [isActive, dirty, tCommon]);

  const updateField = <K extends keyof AiSettingsForm>(key: K, value: AiSettingsForm[K]) => {
    setDirty(true);
    setForm((current) => ({ ...current, [key]: value }));
  };

  const save = async () => {
    setBusy(true);
    try {
      const { data } = await api.put('/ai/settings', form);
      setLastFour(typeof data?.keyLastFour === 'string' ? data.keyLastFour : null);
      setDemo(Boolean(data?.demo));
      setForm((current) => mergeNonEmptySettings(current, data?.settings));
      setDirty(false);
      toast.success(tSettings('allSaved'));
    } catch (error: unknown) {
      toast.error(apiErrorMessage(error) || tCommon('saveFailed'));
    } finally {
      setBusy(false);
    }
  };

  const clearApiKey = async () => {
    setBusy(true);
    try {
      await api.put('/ai/settings', { clearKey: true });
      setLastFour(null);
      setForm((current) => ({ ...current, apiKey: '' }));
      toast.success(tSettings('allSaved'));
    } catch (error: unknown) {
      toast.error(apiErrorMessage(error) || tCommon('saveFailed'));
    } finally {
      setBusy(false);
    }
  };

  const loadPreview = async () => {
    setBusy(true);
    try {
      const { data } = await api.post('/ai/chat', {
        message: 'Connection test',
        previewOnly: true,
        provider: form.ai_provider,
        model: form.ai_chat_model,
      });
      if (data?.preview) {
        setPreview(data.preview as SentPreview);
      }
    } catch (error: unknown) {
      toast.error(apiErrorMessage(error) || t('failed'));
    } finally {
      setBusy(false);
    }
  };

  const field = (
    key: keyof AiSettingsForm,
    label: string,
    type = 'text',
    extra?: { min?: number; max?: number },
  ) => (
    <label className="block text-sm">
      <span className="mb-1 block font-medium">{label}</span>
      <input
        type={type}
        min={extra?.min}
        max={extra?.max}
        className="w-full rounded-lg border border-border bg-background p-2"
        value={form[key]}
        onChange={(event) => updateField(key, event.target.value)}
      />
    </label>
  );

  return (
    <SettingsTabShell>
      <section
        id="settings-section-ai-assistant"
        className="space-y-4 rounded-xl border border-border bg-card p-6"
      >
        <div>
          <h2 className="font-semibold">{t('settingsTitle')}</h2>
          <p className="text-sm text-muted-foreground">{t('settingsHint')}</p>
        </div>

        {demo && (
          <div
            role="status"
            className="rounded-lg border border-amber-300/80 bg-amber-50/70 px-3 py-2 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200"
          >
            {tDemo('banner')}
          </div>
        )}

        {offline && (
          <div
            role="status"
            className="rounded-lg border border-border bg-muted/60 px-3 py-2 text-sm text-muted-foreground"
          >
            {tGateway('connOffline')}
          </div>
        )}

        <label className="block text-sm">
          <span className="mb-1 block font-medium">{t('provider')}</span>
          <select
            className="w-full rounded-lg border border-border bg-background p-2"
            value={form.ai_provider}
            onChange={(event) => updateField('ai_provider', event.target.value)}
          >
            <option value="openrouter">OpenRouter</option>
            <option value="openai-compatible">{t('compatible')}</option>
            <option value="local">{t('local')}</option>
          </select>
        </label>

        {form.ai_provider !== 'openrouter' && field('ai_base_url', t('baseUrl'))}

        <div className="space-y-2">
          {field('apiKey', lastFour ? t('replaceKey', { lastFour }) : t('apiKey'), 'password')}
          {lastFour && !demo && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => void clearApiKey()}
            >
              {tCommon('remove')} · {t('apiKey')}
            </Button>
          )}
        </div>

        {field('ai_chat_model', t('chatModel'))}

        <div className="grid gap-3 sm:grid-cols-2">
          {field('ai_monthly_budget_micros', t('monthlyBudget'), 'number', { min: 0 })}
          {field('ai_request_budget_micros', t('requestBudget'), 'number', { min: 0 })}
        </div>

        {field('ai_history_limit', t('historyLimit'), 'number', { min: 1, max: 100 })}

        <label className="flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            checked={form.ai_consent === 'true'}
            onChange={(event) => updateField('ai_consent', String(event.target.checked))}
          />
          <span>{t('consent')}</span>
        </label>

        <div className="flex flex-wrap gap-2">
          <Button type="button" disabled={busy} onClick={() => void save()}>
            {t('save')}
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={() => void loadPreview()}
          >
            {t('previewSent')}
          </Button>
        </div>

        {preview && (
          <div
            data-testid="ai-settings-preview"
            className="space-y-1 rounded-lg border border-border bg-muted/40 p-3 text-xs"
          >
            <div className="flex items-center justify-between gap-2 font-medium">
              <span>{t('previewSent')}</span>
              <button
                type="button"
                className="text-muted-foreground hover:text-foreground"
                onClick={() => setPreview(null)}
              >
                {tCommon('close')}
              </button>
            </div>
            <p>
              <strong>{t('provider')}:</strong> {preview.provider}
            </p>
            <p>
              <strong>{t('chatModel')}:</strong> {preview.model}
            </p>
            <p>
              <strong>{t('send')}:</strong> {preview.message}
            </p>
            <p>
              <strong>{t('attachments', { count: preview.attachments.length })}</strong>
            </p>
          </div>
        )}
      </section>
    </SettingsTabShell>
  );
}
