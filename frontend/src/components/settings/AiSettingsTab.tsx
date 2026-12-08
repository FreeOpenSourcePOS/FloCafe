'use client';

import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import toast from 'react-hot-toast';
import api from '@/lib/api';
import { Button } from '@/components/ui/button';
import { SettingsSectionCard, SettingsSectionHeader } from './SettingsSectionCard';
import { SettingsTabShell } from './SettingsTabShell';
import { AiMcpSettingsCard } from './AiMcpSettingsCard';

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

function normalizeEndpointUrl(provider: string, baseUrl: string): string {
  if (provider === 'openrouter') return '';
  let end = baseUrl.trim().length;
  const trimmed = baseUrl.trim();
  while (end > 0 && trimmed[end - 1] === '/') end -= 1;
  return trimmed.slice(0, end);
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
  const [savedEndpoint, setSavedEndpoint] = useState({ provider: 'openrouter', baseUrl: '' });
  const [keyConfigured, setKeyConfigured] = useState(false);
  const [lastFour, setLastFour] = useState<string | null>(null);
  const [demo, setDemo] = useState(false);
  const [offline, setOffline] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirmClearKey, setConfirmClearKey] = useState(false);
  const [preview, setPreview] = useState<SentPreview | null>(null);
  const loadedRef = useRef(false);
  const dirtyRef = useRef(false);

  useEffect(() => {
    if (!isActive || (loadedRef.current && dirtyRef.current)) return;
    let cancelled = false;
    api
      .get('/ai/settings')
      .then(({ data }) => {
        if (cancelled) return;
        const merged = mergeNonEmptySettings(DEFAULT_FORM, data?.settings);
        setForm(merged);
        setSavedEndpoint({
          provider: merged.ai_provider,
          baseUrl: normalizeEndpointUrl(merged.ai_provider, merged.ai_base_url),
        });
        const nextLastFour = typeof data?.keyLastFour === 'string' ? data.keyLastFour : null;
        setLastFour(nextLastFour);
        setKeyConfigured(Boolean(data?.keyConfigured ?? nextLastFour));
        setDemo(Boolean(data?.demo));
        setOffline(Boolean(data?.offline));
        setConfirmClearKey(false);
        loadedRef.current = true;
        dirtyRef.current = false;
        setLoaded(true);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        toast.error(apiErrorMessage(error) || tCommon('saveFailed'));
      });
    return () => {
      cancelled = true;
    };
  }, [isActive, tCommon]);

  const controlsDisabled = !loaded || busy;

  const endpointChanged =
    keyConfigured &&
    !demo &&
    !form.apiKey.trim() &&
    (form.ai_provider !== savedEndpoint.provider ||
      normalizeEndpointUrl(form.ai_provider, form.ai_base_url) !== savedEndpoint.baseUrl);

  const updateField = <K extends keyof AiSettingsForm>(key: K, value: AiSettingsForm[K]) => {
    if (controlsDisabled || (key === 'apiKey' && demo)) return;
    dirtyRef.current = true;
    if (key === 'ai_provider' || key === 'ai_base_url' || key === 'apiKey') {
      setConfirmClearKey(false);
    }
    setForm((current) => ({ ...current, [key]: value }));
  };

  const save = async () => {
    if (controlsDisabled || (endpointChanged && !confirmClearKey)) return;
    setBusy(true);
    try {
      const { data } = await api.put('/ai/settings', form);
      const merged = mergeNonEmptySettings(form, data?.settings);
      const nextLastFour = typeof data?.keyLastFour === 'string' ? data.keyLastFour : null;
      setLastFour(nextLastFour);
      setKeyConfigured(Boolean(data?.keyConfigured ?? nextLastFour));
      setDemo(Boolean(data?.demo));
      setForm(merged);
      setSavedEndpoint({
        provider: merged.ai_provider,
        baseUrl: normalizeEndpointUrl(merged.ai_provider, merged.ai_base_url),
      });
      setConfirmClearKey(false);
      dirtyRef.current = false;
      toast.success(tSettings('allSaved'));
    } catch (error: unknown) {
      toast.error(apiErrorMessage(error) || tCommon('saveFailed'));
    } finally {
      setBusy(false);
    }
  };

  const clearApiKey = async () => {
    if (controlsDisabled) return;
    setBusy(true);
    try {
      await api.put('/ai/settings', { clearKey: true });
      setKeyConfigured(false);
      setLastFour(null);
      setConfirmClearKey(false);
      setForm((current) => ({ ...current, apiKey: '' }));
      toast.success(tSettings('allSaved'));
    } catch (error: unknown) {
      toast.error(apiErrorMessage(error) || tCommon('saveFailed'));
    } finally {
      setBusy(false);
    }
  };

  const loadPreview = async () => {
    if (controlsDisabled) return;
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
    extra?: { min?: number; max?: number; disabled?: boolean },
  ) => (
    <label className="block text-sm">
      <span className="mb-1 block font-medium">{label}</span>
      <input
        type={type}
        min={extra?.min}
        max={extra?.max}
        disabled={controlsDisabled || Boolean(extra?.disabled)}
        className="w-full rounded-lg border border-border bg-background p-2 disabled:opacity-60"
        value={form[key]}
        onChange={(event) => updateField(key, event.target.value)}
      />
    </label>
  );

  return (
    <SettingsTabShell>
      <SettingsSectionCard
        as="section"
        id="settings-section-ai-assistant"
        data-setting-section="ai-assistant"
        className="space-y-4"
      >
        <SettingsSectionHeader title={t('settingsTitle')} description={t('settingsHint')} />

        {!loaded && (
          <div role="status" className="text-sm text-muted-foreground">
            {tSettings('loading')}
          </div>
        )}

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
            disabled={controlsDisabled}
            className="w-full rounded-lg border border-border bg-background p-2 disabled:opacity-60"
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
          {field(
            'apiKey',
            keyConfigured ? t('replaceKey', { lastFour: lastFour ?? '****' }) : t('apiKey'),
            'password',
            { disabled: demo },
          )}
          {keyConfigured && !demo && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={controlsDisabled}
              onClick={() => void clearApiKey()}
            >
              {tCommon('remove')} · {t('apiKey')}
            </Button>
          )}
        </div>

        {endpointChanged && keyConfigured && (
          <div
            role="alert"
            data-testid="ai-endpoint-key-warning"
            className="space-y-2 rounded-lg border border-amber-300/80 bg-amber-50/70 px-3 py-2 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-200"
          >
            <p className="font-medium">
              {tCommon('remove')} · {t('apiKey')} ({lastFour ?? '****'})
            </p>
            <label className="flex items-start gap-2 text-xs">
              <input
                type="checkbox"
                disabled={controlsDisabled}
                checked={confirmClearKey}
                onChange={(event) => setConfirmClearKey(event.target.checked)}
              />
              <span>
                {tCommon('confirm')}: {tCommon('remove')} {t('apiKey')}
              </span>
            </label>
          </div>
        )}

        {field('ai_chat_model', t('chatModel'))}

        <div className="grid items-end gap-3 sm:grid-cols-2">
          {field('ai_monthly_budget_micros', t('monthlyBudget'), 'number', { min: 0 })}
          {field('ai_request_budget_micros', t('requestBudget'), 'number', { min: 0 })}
        </div>

        {field('ai_history_limit', t('historyLimit'), 'number', { min: 1, max: 100 })}

        <label className="flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            disabled={controlsDisabled}
            checked={form.ai_consent === 'true'}
            onChange={(event) => updateField('ai_consent', String(event.target.checked))}
          />
          <span>{t('consent')}</span>
        </label>

        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            disabled={controlsDisabled || (endpointChanged && !confirmClearKey)}
            onClick={() => void save()}
          >
            {t('save')}
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={controlsDisabled}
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
      </SettingsSectionCard>

      <AiMcpSettingsCard isActive={isActive} />
    </SettingsTabShell>
  );
}
