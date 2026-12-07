'use client';

import { useCallback, useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import {
  SettingsSectionCard,
  SettingsSectionHeader,
} from '@/components/settings/SettingsSectionCard';
import { Toggle } from '@/components/settings/Toggle';
import { INPUT_CLASS, errorMessage } from '@/components/settings/integrations/shared';
import { Button } from '@/components/ui/button';
import api from '@/lib/api';

type Provider = { id: string; name: string; status: string };
type Settings = {
  providerId: string | null;
  allowPayNow: boolean;
  autoAcceptPaid: boolean;
  expiryMinutes: number;
  keyLastFour: string | null;
  webhookLastFour: string | null;
};

export function OnlinePaymentsCard({ isActive }: { isActive: boolean }) {
  const t = useTranslations('onlinePayments');
  const tCommon = useTranslations('common');
  const [settings, setSettings] = useState<Settings | null>(null);
  const [providers, setProviders] = useState<Provider[]>([]);
  const [secretKey, setSecretKey] = useState('');
  const [webhookSecret, setWebhookSecret] = useState('');
  const load = useCallback(
    () =>
      api
        .get('/online-payments')
        .then(({ data }) => {
          setSettings(data.settings);
          setProviders(data.providers);
        })
        .catch(() => undefined),
    [],
  );
  useEffect(() => {
    if (isActive) void load();
  }, [isActive, load]);
  if (!settings) return null;
  const chosen = providers.find((provider) => provider.id === settings.providerId);
  const save = async () => {
    try {
      const { data } = await api.put('/online-payments', {
        ...settings,
        secretKey: secretKey || undefined,
        webhookSecret: webhookSecret || undefined,
      });
      setSettings(data.settings);
      setSecretKey('');
      setWebhookSecret('');
      toast.success(t('saved'));
    } catch (error) {
      toast.error(errorMessage(error, t('hint')));
    }
  };
  return (
    <SettingsSectionCard
      as="section"
      data-tour="settings-online-payments"
      className="space-y-4 text-sm"
    >
      <SettingsSectionHeader title={t('title')} description={t('hint')} />
      <label className="block space-y-1">
        <span className="font-medium">{t('provider')}</span>
        <select
          className={INPUT_CLASS}
          value={settings.providerId ?? ''}
          onChange={(event) => setSettings({ ...settings, providerId: event.target.value })}
        >
          <option value="" />
          {providers.map((provider) => (
            <option key={provider.id} value={provider.id}>
              {provider.name}
              {provider.status === 'unverified' ? ` - ${t('unverified')}` : ''}
            </option>
          ))}
        </select>
      </label>
      <label className="block space-y-1">
        <span>
          {t('secretKey')}
          {settings.keyLastFour ? ` ••••${settings.keyLastFour}` : ''}
        </span>
        <input
          type="password"
          autoComplete="new-password"
          className={INPUT_CLASS}
          value={secretKey}
          onChange={(event) => setSecretKey(event.target.value)}
        />
      </label>
      <label className="block space-y-1">
        <span>
          {t('webhookSecret')}
          {settings.webhookLastFour ? ` ••••${settings.webhookLastFour}` : ''}
        </span>
        <input
          type="password"
          autoComplete="new-password"
          className={INPUT_CLASS}
          value={webhookSecret}
          onChange={(event) => setWebhookSecret(event.target.value)}
        />
      </label>
      <label className="flex items-center justify-between gap-4">
        <span>{t('allowPayNow')}</span>
        <Toggle
          value={settings.allowPayNow}
          disabled={chosen?.status !== 'verified'}
          label={t('allowPayNow')}
          onChange={(allowPayNow) => setSettings({ ...settings, allowPayNow })}
        />
      </label>
      <label className="flex items-center justify-between gap-4">
        <span>{t('autoAcceptPaid')}</span>
        <Toggle
          value={settings.autoAcceptPaid}
          label={t('autoAcceptPaid')}
          onChange={(autoAcceptPaid) => setSettings({ ...settings, autoAcceptPaid })}
        />
      </label>
      <label className="block space-y-1">
        <span className="block">{t('expiry')}</span>
        <input
          type="number"
          min={5}
          max={120}
          className={`${INPUT_CLASS} w-28`}
          value={settings.expiryMinutes}
          onChange={(event) =>
            setSettings({ ...settings, expiryMinutes: Number(event.target.value) })
          }
        />
      </label>
      <Button onClick={() => void save()}>{tCommon('save')}</Button>
    </SettingsSectionCard>
  );
}
