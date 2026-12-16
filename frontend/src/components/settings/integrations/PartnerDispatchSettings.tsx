'use client';

import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { Button } from '@/components/ui/button';
import api from '@/lib/api';
import type { DispatchSettings, PartnerCard } from '@/lib/partners';
import { INPUT_CLASS, errorMessage } from './shared';

const POLICIES = [
  ['manual', 'policyManual'],
  ['when_accepted', 'policyWhenAccepted'],
  ['when_ready', 'policyWhenReady'],
] as const;

/** Which partner carries the restaurant's own deliveries, and when a rider is requested. */
export function PartnerDispatchSettings({ partners }: { partners: PartnerCard[] }) {
  const t = useTranslations('partners');
  const tCommon = useTranslations('common');
  const [settings, setSettings] = useState<DispatchSettings | null>(null);
  const [busy, setBusy] = useState(false);
  const riders = partners.filter(
    (p) => p.connection?.enabled && p.connection.capabilities.outboundDispatch,
  );

  useEffect(() => {
    api
      .get('/partners/dispatch-settings')
      .then(({ data }) => setSettings(data.settings))
      .catch(() => setSettings(null));
  }, []);

  if (riders.length === 0 || !settings) return null;

  const save = async () => {
    setBusy(true);
    try {
      const { data } = await api.put('/partners/dispatch-settings', settings);
      setSettings(data.settings);
      toast.success(t('dispatchSaved'));
    } catch (error) {
      toast.error(errorMessage(error, t('failed')));
    } finally {
      setBusy(false);
    }
  };

  const partnerSelect = (key: 'default_provider' | 'fallback_provider', label: string) => (
    <label className="block">
      <span className="text-xs font-medium">{label}</span>
      <select
        className={`${INPUT_CLASS} min-h-11`}
        value={settings[key]}
        onChange={(e) => setSettings({ ...settings, [key]: e.target.value })}
      >
        <option value="">{t('noneOption')}</option>
        {settings[key] && !riders.some((p) => p.id === settings[key]) && (
          <option value={settings[key]}>
            {t('unavailableOption', {
              name: partners.find((p) => p.id === settings[key])?.name ?? settings[key],
            })}
          </option>
        )}
        {riders.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>
    </label>
  );

  return (
    <fieldset
      disabled={busy}
      className="space-y-2 rounded-lg border border-border p-3"
      data-testid="partner-dispatch-settings"
    >
      <legend className="px-1 font-medium">{t('dispatchSettings')}</legend>
      {partnerSelect('default_provider', t('defaultPartner'))}
      {partnerSelect('fallback_provider', t('fallbackPartner'))}
      <label className="block">
        <span className="text-xs font-medium">{t('dispatchPolicy')}</span>
        <select
          className={`${INPUT_CLASS} min-h-11`}
          value={settings.policy}
          onChange={(e) =>
            setSettings({ ...settings, policy: e.target.value as DispatchSettings['policy'] })
          }
        >
          {POLICIES.map(([value, label]) => (
            <option key={value} value={value}>
              {t(label)}
            </option>
          ))}
        </select>
      </label>
      {settings.policy !== 'manual' && (
        <>
          <label className="flex min-h-11 items-center gap-2">
            <input
              type="checkbox"
              checked={settings.auto_dispatch_unpaid}
              onChange={(e) => setSettings({ ...settings, auto_dispatch_unpaid: e.target.checked })}
            />
            {t('dispatchUnpaid')}
          </label>
          <p className="text-xs text-muted-foreground">{t('dispatchUnpaidHelp')}</p>
        </>
      )}
      <Button onClick={() => void save()}>{tCommon('save')}</Button>
    </fieldset>
  );
}
