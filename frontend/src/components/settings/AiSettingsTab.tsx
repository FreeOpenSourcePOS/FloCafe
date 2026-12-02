'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'use-intl';
import api from '@/lib/api';
import { Button } from '@/components/ui/button';
import { SettingsTabShell } from './SettingsTabShell';

export default function AiSettingsTab({ isActive }: { isActive: boolean }) {
  const t = useTranslations('ai');
  const [form, setForm] = useState({
    ai_provider: 'openrouter',
    ai_base_url: '',
    ai_chat_model: 'openai/gpt-4.1-mini',
    ai_monthly_budget_micros: '0',
    ai_request_budget_micros: '0',
    ai_history_limit: '30',
    ai_consent: 'false',
    apiKey: '',
  });
  const [lastFour, setLastFour] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (isActive)
      void api.get('/ai/settings').then(({ data }) => {
        setForm((current) => ({ ...current, ...data.settings, apiKey: '' }));
        setLastFour(data.keyLastFour);
      });
  }, [isActive]);
  const save = async () => {
    setBusy(true);
    try {
      const { data } = await api.put('/ai/settings', form);
      setLastFour(data.keyLastFour);
      setForm((current) => ({ ...current, apiKey: '' }));
    } finally {
      setBusy(false);
    }
  };
  const field = (key: keyof typeof form, label: string, type = 'text') => (
    <label className="block text-sm">
      <span className="mb-1 block font-medium">{label}</span>
      <input
        type={type}
        className="w-full rounded-lg border border-border bg-background p-2"
        value={form[key]}
        onChange={(event) => setForm({ ...form, [key]: event.target.value })}
      />
    </label>
  );
  return (
    <SettingsTabShell>
      <section className="space-y-4 rounded-xl border border-border bg-card p-6">
        <div>
          <h2 className="font-semibold">{t('settingsTitle')}</h2>
          <p className="text-sm text-muted-foreground">{t('settingsHint')}</p>
        </div>
        <label className="block text-sm">
          <span className="mb-1 block font-medium">{t('provider')}</span>
          <select
            className="w-full rounded-lg border p-2"
            value={form.ai_provider}
            onChange={(event) => setForm({ ...form, ai_provider: event.target.value })}
          >
            <option value="openrouter">OpenRouter</option>
            <option value="openai-compatible">{t('compatible')}</option>
            <option value="local">{t('local')}</option>
          </select>
        </label>
        {form.ai_provider !== 'openrouter' && field('ai_base_url', t('baseUrl'))}
        {field('apiKey', lastFour ? t('replaceKey', { lastFour }) : t('apiKey'), 'password')}
        {field('ai_chat_model', t('chatModel'))}
        <div className="grid gap-3 sm:grid-cols-2">
          {field('ai_monthly_budget_micros', t('monthlyBudget'), 'number')}
          {field('ai_request_budget_micros', t('requestBudget'), 'number')}
        </div>
        {field('ai_history_limit', t('historyLimit'), 'number')}
        <label className="flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            checked={form.ai_consent === 'true'}
            onChange={(event) => setForm({ ...form, ai_consent: String(event.target.checked) })}
          />
          <span>{t('consent')}</span>
        </label>
        <div className="flex gap-2">
          <Button disabled={busy} onClick={() => void save()}>
            {t('save')}
          </Button>
          <Button
            variant="outline"
            onClick={() =>
              void api
                .post('/ai/chat', { message: 'Connection test', previewOnly: true })
                .then(() => undefined)
            }
          >
            {t('previewSent')}
          </Button>
        </div>
      </section>
    </SettingsTabShell>
  );
}
