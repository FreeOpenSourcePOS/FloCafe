'use client';

import { useCallback, useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { ORDERING_MODES, TABLE_QR_LIMITS, type OrderingSiteSettings } from '@shared/table-qr';
import {
  SettingsSectionCard,
  SettingsSectionHeader,
} from '@/components/settings/SettingsSectionCard';
import { Toggle } from '@/components/settings/Toggle';
import { INPUT_CLASS, errorMessage } from '@/components/settings/integrations/shared';
import { Button } from '@/components/ui/button';
import api from '@/lib/api';

const FLAGS = [
  ['call_waiter', 'callWaiter'],
  ['request_bill', 'requestBill'],
  ['counter_ordering', 'counterOrdering'],
  ['ask_name', 'askName'],
  ['ask_phone', 'askPhone'],
] as const;

export function OrderingPageCard({
  isActive,
  onSiteChange,
}: {
  isActive: boolean;
  onSiteChange?: () => void;
}) {
  const t = useTranslations('tableQr');
  const tCommon = useTranslations('common');
  const [site, setSite] = useState<OrderingSiteSettings | null>(null);

  const load = useCallback(
    () =>
      api
        .get('/table-qr')
        .then(({ data }) => setSite(data.site as OrderingSiteSettings))
        .catch((error) => {
          toast.error(errorMessage(error, t('failed')));
        }),
    [t],
  );

  useEffect(() => {
    if (isActive) void load();
  }, [isActive, load]);

  if (!site) return null;

  const save = async () => {
    try {
      const { data } = await api.put('/table-qr/site', site);
      setSite(data.site as OrderingSiteSettings);
      onSiteChange?.();
      toast.success(t('saved'));
    } catch (error) {
      toast.error(errorMessage(error, t('failed')));
    }
  };

  return (
    <SettingsSectionCard
      as="section"
      data-setting-section="online-ordering-page"
      className="space-y-4 text-sm"
      data-testid="ordering-page-card"
    >
      <SettingsSectionHeader title={t('pageTitle')} description={t('pageHint')} />
      <fieldset className="space-y-1">
        <legend className="font-medium">{t('mode')}</legend>
        {ORDERING_MODES.map((mode) => (
          <label key={mode} className="flex min-h-9 items-center gap-2">
            <input
              type="radio"
              name="ordering-page-mode"
              checked={site.mode === mode}
              onChange={() => setSite({ ...site, mode })}
            />
            {t(mode === 'order' ? 'modeOrder' : 'modeMenuOnly')}
          </label>
        ))}
      </fieldset>
      {FLAGS.map(([key, label]) => (
        <div key={key} className="flex items-center justify-between gap-4">
          <span>{t(label)}</span>
          <Toggle
            value={site[key]}
            label={t(label)}
            onChange={(value) => setSite({ ...site, [key]: value })}
          />
        </div>
      ))}
      <label className="block space-y-1">
        <span className="font-medium">{t('payNote')}</span>
        <textarea
          rows={2}
          maxLength={TABLE_QR_LIMITS.payNote}
          value={site.pay_note}
          onChange={(event) => setSite({ ...site, pay_note: event.target.value })}
          className={INPUT_CLASS}
        />
        <span className="block text-xs text-muted-foreground">{t('payNoteHint')}</span>
      </label>
      <Button onClick={() => void save()}>{tCommon('save')}</Button>
    </SettingsSectionCard>
  );
}
