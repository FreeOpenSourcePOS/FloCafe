'use client';

import { useCallback, useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import {
  CHANNEL_ACCEPTANCE_MODES,
  CHANNEL_LIMITS,
  CHANNEL_ORDER_TYPES,
  type ChannelOrderSettings,
  type ChannelOrderType,
} from '@shared/channel-orders';
import {
  SettingsSectionCard,
  SettingsSectionHeader,
} from '@/components/settings/SettingsSectionCard';
import { SettingsTabShell } from '@/components/settings/SettingsTabShell';
import { errorMessage } from '@/components/settings/integrations/shared';
import { GatewayCard } from '@/components/settings/online-ordering/GatewayCard';
import { ManualPaymentMethodsCard } from '@/components/settings/online-ordering/ManualPaymentMethodsCard';
import { OnlinePaymentsCard } from '@/components/settings/online-ordering/OnlinePaymentsCard';
import { OrderingPageCard } from '@/components/settings/online-ordering/OrderingPageCard';
import { TableQrCard } from '@/components/settings/online-ordering/TableQrCard';
import { Button } from '@/components/ui/button';
import api from '@/lib/api';

const MODE_LABELS = { cashier: 'modeCashier', auto: 'modeAuto' } as const;
const TYPE_LABELS = {
  dine_in: 'dineIn',
  takeaway: 'takeaway',
  delivery: 'delivery',
} as const satisfies Record<ChannelOrderType, string>;

export default function OnlineOrderingSettingsTab({ isActive }: { isActive: boolean }) {
  const t = useTranslations('channelOrders');
  const tCommon = useTranslations('common');
  const [settings, setSettings] = useState<ChannelOrderSettings | null>(null);
  const [domainRevision, setDomainRevision] = useState(0);
  const [siteRevision, setSiteRevision] = useState(0);

  const load = useCallback(
    () =>
      api
        .get('/channel-orders/settings')
        .then(({ data }) => setSettings(data.settings))
        .catch((error) => {
          toast.error(errorMessage(error, t('failed')));
        }),
    [t],
  );

  useEffect(() => {
    if (isActive) void load();
  }, [isActive, load]);

  const save = async () => {
    if (!settings) return;
    try {
      const { data } = await api.put('/channel-orders/settings', {
        acceptance_mode: settings.acceptance_mode,
        auto_accept_types: settings.auto_accept_types,
        expiry_minutes: settings.expiry_minutes,
      });
      setSettings(data.settings);
      toast.success(t('saved'));
    } catch (error) {
      toast.error(errorMessage(error, t('failed')));
    }
  };

  return (
    <SettingsTabShell>
      {settings && (
        <SettingsSectionCard as="section" className="space-y-4 text-sm">
          <SettingsSectionHeader title={t('settingsTitle')} description={t('settingsHint')} />
          <fieldset className="space-y-1">
            <legend className="font-medium">{t('acceptanceMode')}</legend>
            {CHANNEL_ACCEPTANCE_MODES.map((mode) => (
              <label key={mode} className="flex min-h-9 items-center gap-2">
                <input
                  type="radio"
                  name="channel-acceptance-mode"
                  checked={settings.acceptance_mode === mode}
                  onChange={() => setSettings({ ...settings, acceptance_mode: mode })}
                />
                {t(MODE_LABELS[mode])}
              </label>
            ))}
          </fieldset>
          {settings.acceptance_mode === 'auto' && (
            <fieldset className="space-y-1">
              <legend className="font-medium">{t('autoTypes')}</legend>
              {CHANNEL_ORDER_TYPES.map((type) => (
                <label key={type} className="flex min-h-9 items-center gap-2">
                  <input
                    type="checkbox"
                    name={type}
                    checked={settings.auto_accept_types.includes(type)}
                    onChange={(event) =>
                      setSettings({
                        ...settings,
                        auto_accept_types: event.target.checked
                          ? [...settings.auto_accept_types, type]
                          : settings.auto_accept_types.filter((entry) => entry !== type),
                      })
                    }
                  />
                  {t(TYPE_LABELS[type])}
                </label>
              ))}
            </fieldset>
          )}
          <label className="block space-y-1">
            <span className="block font-medium">{t('expiry')}</span>
            <input
              type="number"
              min={CHANNEL_LIMITS.expiryMinutes.min}
              max={CHANNEL_LIMITS.expiryMinutes.max}
              value={settings.expiry_minutes}
              onChange={(event) =>
                setSettings({ ...settings, expiry_minutes: Number(event.target.value) })
              }
              className="w-28 rounded-lg border border-border bg-background px-3 py-2"
            />
            <span className="block text-xs text-muted-foreground">{t('expiryHint')}</span>
          </label>
          <Button onClick={() => void save()}>{tCommon('save')}</Button>
        </SettingsSectionCard>
      )}
      <GatewayCard
        isActive={isActive}
        onDomainChange={() => setDomainRevision((count) => count + 1)}
      />
      <OnlinePaymentsCard isActive={isActive} />
      <ManualPaymentMethodsCard isActive={isActive} />
      <OrderingPageCard
        isActive={isActive}
        onSiteChange={() => setSiteRevision((count) => count + 1)}
      />
      <TableQrCard
        isActive={isActive}
        domainRevision={domainRevision}
        siteRevision={siteRevision}
      />
    </SettingsTabShell>
  );
}
