'use client';

import { useEffect, useState } from 'react';
import { useTranslations } from 'use-intl';
import toast from 'react-hot-toast';
import { CalendarClock } from 'lucide-react';
import api from '@/lib/api';
import { Button } from '@/components/ui/button';
import {
  SettingsControlRow,
  SettingsSectionCard,
  SettingsSectionHeader,
} from './SettingsSectionCard';

type Config = {
  enabled: boolean;
  time: string;
  deliver: boolean;
  recipientPhone: string;
  includeStaff: boolean;
};
type Latest = { businessDate: string; generatedAt: string; body: string } | null;

function apiErrorMessage(error: unknown): string | undefined {
  const response = (error as { response?: { data?: { error?: unknown } } })?.response;
  return typeof response?.data?.error === 'string' ? response.data.error : undefined;
}

export function AiDailySummaryCard({ isActive }: { isActive: boolean }) {
  const t = useTranslations('ai');
  const tCommon = useTranslations('common');
  const tSettings = useTranslations('settings');
  const tVariance = useTranslations('cashVariance');
  const [config, setConfig] = useState<Config | null>(null);
  const [latest, setLatest] = useState<Latest>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!isActive) return;
    let cancelled = false;
    api
      .get('/ai/daily-summary')
      .then(({ data }) => {
        if (cancelled) return;
        setConfig(data.config as Config);
        setLatest((data.latest as Latest) ?? null);
      })
      .catch(() => {
        if (!cancelled) toast.error(tCommon('saveFailed'));
      });
    return () => {
      cancelled = true;
    };
  }, [isActive, tCommon]);

  const save = async (next: Config) => {
    setBusy(true);
    try {
      const { data } = await api.put('/ai/daily-summary', next);
      setConfig(data.config as Config);
      toast.success(tSettings('allSaved'));
    } catch (error: unknown) {
      toast.error(apiErrorMessage(error) || tCommon('saveFailed'));
    } finally {
      setBusy(false);
    }
  };

  const preview = async () => {
    setBusy(true);
    try {
      const { data } = await api.post('/ai/daily-summary/preview');
      setLatest({ businessDate: data.businessDate, generatedAt: '', body: data.body });
    } catch (error: unknown) {
      toast.error(apiErrorMessage(error) || tCommon('saveFailed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <SettingsSectionCard
      as="section"
      id="settings-section-ai-daily-summary"
      data-setting-section="ai-daily-summary"
      className="space-y-4"
    >
      <SettingsSectionHeader
        title={t('dailySummaryTitle')}
        description={t('dailySummaryHint')}
        icon={<CalendarClock className="h-5 w-5 text-brand" />}
      />
      {!config && (
        <div role="status" className="text-sm text-muted-foreground">
          {tSettings('loading')}
        </div>
      )}
      {config && (
        <>
          <SettingsControlRow
            title={t('dailySummaryEnable')}
            control={
              <input
                type="checkbox"
                data-testid="ai-daily-summary-enabled"
                className="h-5 w-5"
                aria-label={t('dailySummaryEnable')}
                disabled={busy}
                checked={config.enabled}
                onChange={(event) => void save({ ...config, enabled: event.target.checked })}
              />
            }
          />
          <SettingsControlRow
            title={t('dailySummaryTime')}
            control={
              <input
                type="time"
                data-testid="ai-daily-summary-time"
                className="h-10 rounded-md border border-border bg-background px-2 text-sm"
                aria-label={t('dailySummaryTime')}
                disabled={busy || !config.enabled}
                value={config.time}
                onChange={(event) =>
                  event.target.value && void save({ ...config, time: event.target.value })
                }
              />
            }
          />
          <SettingsControlRow
            title={t('dailySummaryDeliver')}
            description={t('dailySummaryDeliverHint')}
            control={
              <input
                type="checkbox"
                data-testid="ai-daily-summary-deliver"
                className="h-5 w-5"
                aria-label={t('dailySummaryDeliver')}
                disabled={busy || !config.enabled || !config.recipientPhone}
                checked={config.deliver}
                onChange={(event) => void save({ ...config, deliver: event.target.checked })}
              />
            }
          />
          <SettingsControlRow
            title={tVariance('includeStaff')}
            control={
              <input
                type="checkbox"
                data-testid="ai-daily-summary-include-staff"
                className="h-5 w-5"
                aria-label={tVariance('includeStaff')}
                disabled={busy || !config.enabled}
                checked={config.includeStaff}
                onChange={(event) => void save({ ...config, includeStaff: event.target.checked })}
              />
            }
          />
          <form
            className="flex flex-wrap items-end gap-2"
            onSubmit={(event) => {
              event.preventDefault();
              const phone = String(new FormData(event.currentTarget).get('phone') ?? '');
              void save({ ...config, recipientPhone: phone });
            }}
          >
            <label className="text-sm">
              <span className="block font-medium">{t('dailySummaryPhone')}</span>
              <input
                name="phone"
                type="tel"
                dir="ltr"
                data-testid="ai-daily-summary-phone"
                key={config.recipientPhone}
                defaultValue={config.recipientPhone}
                className="mt-1 h-10 rounded-md border border-border bg-background px-2 text-sm"
              />
            </label>
            <Button type="submit" disabled={busy}>
              {t('save')}
            </Button>
          </form>
          <div className="space-y-2 border-t border-border pt-4">
            <Button type="button" variant="outline" disabled={busy} onClick={() => void preview()}>
              {t('dailySummaryShow')}
            </Button>
            <p className="text-xs text-muted-foreground">
              {latest?.generatedAt
                ? t('dailySummaryLatest', { date: latest.businessDate })
                : latest
                  ? latest.businessDate
                  : t('dailySummaryNone')}
            </p>
            {latest && (
              <pre
                data-testid="ai-daily-summary-body"
                className="max-h-64 overflow-auto whitespace-pre-wrap rounded-lg border border-border bg-muted/40 p-3 text-xs"
              >
                {latest.body}
              </pre>
            )}
          </div>
        </>
      )}
    </SettingsSectionCard>
  );
}
