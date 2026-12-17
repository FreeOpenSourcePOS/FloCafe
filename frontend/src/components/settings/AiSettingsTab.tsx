'use client';

import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'use-intl';
import toast from 'react-hot-toast';
import api from '@/lib/api';
import { creditsToMicro, microToCredits, useAiCredits } from '@/lib/ai-credits';
import { Button } from '@/components/ui/button';
import { SettingsSectionCard, SettingsSectionHeader } from './SettingsSectionCard';
import { SettingsTabShell } from './SettingsTabShell';
import { AiDailySummaryCard } from './AiDailySummaryCard';
import { AiCreditsCard } from './AiCreditsCard';
import { AiMcpSettingsCard } from './AiMcpSettingsCard';
import { AiProvidersCard } from './AiProvidersCard';
import { AiToolsCard } from './AiToolsCard';
import { AiUsageCard } from './AiUsageCard';

type AiSettingsForm = {
  ai_monthly_budget_micros: string;
  ai_request_budget_micros: string;
  ai_monthly_credits_budget_micro: string;
  ai_history_limit: string;
};

type SentPreview = {
  provider: string;
  model: string;
  message: string;
  attachments: { name: string; mimeType: string; bytes: number }[];
};

const DEFAULT_FORM: AiSettingsForm = {
  ai_monthly_budget_micros: '0',
  ai_request_budget_micros: '0',
  ai_monthly_credits_budget_micro: '0',
  ai_history_limit: '30',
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
  const next: AiSettingsForm = { ...current };
  for (const key of Object.keys(DEFAULT_FORM) as (keyof AiSettingsForm)[]) {
    const raw = incoming?.[key];
    if (typeof raw === 'string' && raw.trim() !== '') next[key] = raw;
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
  const [demo, setDemo] = useState(false);
  const [offline, setOffline] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<SentPreview | null>(null);
  const credits = useAiCredits(isActive);
  const [creditsInput, setCreditsInput] = useState('0');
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
        setCreditsInput(
          String(microToCredits(Number(merged.ai_monthly_credits_budget_micro) || 0)),
        );
        setDemo(Boolean(data?.demo));
        setOffline(Boolean(data?.offline));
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

  const updateField = <K extends keyof AiSettingsForm>(key: K, value: AiSettingsForm[K]) => {
    if (controlsDisabled) return;
    dirtyRef.current = true;
    setForm((current) => ({ ...current, [key]: value }));
  };

  const save = async () => {
    if (controlsDisabled) return;
    setBusy(true);
    try {
      const { data } = await api.put('/ai/settings', form);
      const merged = mergeNonEmptySettings(form, data?.settings);
      setForm(merged);
      setCreditsInput(String(microToCredits(Number(merged.ai_monthly_credits_budget_micro) || 0)));
      setDemo(Boolean(data?.demo));
      dirtyRef.current = false;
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
    extra?: { min?: number; max?: number },
  ) => (
    <label className="block text-sm">
      <span className="mb-1 block font-medium">{label}</span>
      <input
        type="number"
        min={extra?.min}
        max={extra?.max}
        disabled={controlsDisabled}
        className="w-full rounded-lg border border-border bg-background p-2 disabled:opacity-60"
        value={form[key]}
        onChange={(event) => updateField(key, event.target.value)}
      />
    </label>
  );

  return (
    <SettingsTabShell>
      <AiProvidersCard isActive={isActive} />
      <AiCreditsCard isActive={isActive} />
      <AiToolsCard isActive={isActive} />
      <AiUsageCard isActive={isActive} />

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

        <div className="grid items-end gap-3 sm:grid-cols-2">
          {field('ai_monthly_budget_micros', t('monthlyBudget'), { min: 0 })}
          {field('ai_request_budget_micros', t('requestBudget'), { min: 0 })}
        </div>
        {(credits.overview?.available || Number(form.ai_monthly_credits_budget_micro) > 0) && (
          <label className="block max-w-sm text-sm">
            <span className="mb-1 block font-medium">{t('creditsBudget')}</span>
            <input
              type="number"
              min={0}
              step="any"
              data-testid="ai-credits-budget"
              disabled={controlsDisabled}
              className="w-full rounded-lg border border-border bg-background p-2 disabled:opacity-60"
              value={creditsInput}
              onChange={(event) => {
                if (controlsDisabled) return;
                setCreditsInput(event.target.value);
                updateField(
                  'ai_monthly_credits_budget_micro',
                  String(Math.max(0, creditsToMicro(Number(event.target.value) || 0))),
                );
              }}
            />
          </label>
        )}
        <p className="text-sm text-muted-foreground">{t('budgetScope')}</p>

        {field('ai_history_limit', t('historyLimit'), { min: 1, max: 100 })}

        <div className="flex flex-wrap gap-2">
          <Button type="button" disabled={controlsDisabled} onClick={() => void save()}>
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

      <AiDailySummaryCard isActive={isActive} />

      <AiMcpSettingsCard isActive={isActive} />
    </SettingsTabShell>
  );
}
