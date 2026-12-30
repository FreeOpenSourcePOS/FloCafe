'use client';

import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { isAxiosError } from 'axios';
import { ListChecks } from 'lucide-react';
import { useTranslations } from 'use-intl';
import api from '@/lib/api';
import { tenantCan } from '@/lib/permissions';
import {
  ORDER_TYPES,
  applyOrderTypeSettings,
  orderTypeIcons,
  type OrderType,
} from '@/lib/pos-order-types';
import { useAuthStore } from '@/store/auth';
import type { OrderTypeSettings } from '@/store/order-types';
import { DriveThroughSettingsCard } from '@/components/settings/DriveThroughSettingsCard';
import { Toggle } from '@/components/settings/Toggle';
import {
  SettingsControlRow,
  SettingsSectionCard,
  SettingsSectionHeader,
} from '@/components/settings/SettingsSectionCard';

const TYPE_LABELS = {
  dine_in: 'orderTypeDineIn',
  takeaway: 'orderTypeTakeaway',
  delivery: 'orderTypeDelivery',
  online: 'orderTypeOnline',
  drive_through: 'orderTypeDriveThrough',
} as const satisfies Record<OrderType, string>;

/** One place to choose how the store serves customers and which type new orders start with. */
export function OrderTypesSettingsCard() {
  const t = useTranslations('settings');
  const tPos = useTranslations('pos');
  const tCommon = useTranslations('common');
  const isOwner = useAuthStore((s) => tenantCan(s.currentTenant, 'cloud.account.manage'));
  const [settings, setSettings] = useState<OrderTypeSettings | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    api
      .get('/settings/order-types')
      .then(({ data }) => setSettings(data.order_types))
      .catch(() => setSettings(null));
  }, []);

  const save = async (patch: Partial<OrderTypeSettings>) => {
    if (!settings) return;
    const previous = settings;
    setSaving(true);
    setSettings({ ...settings, ...patch });
    try {
      const { data } = await api.put('/settings/order-types', patch);
      setSettings(data.order_types);
      applyOrderTypeSettings(data.order_types);
    } catch (error) {
      setSettings(previous);
      const held = isAxiosError(error) && error.response?.data?.code === 'held_orders_exist';
      toast.error(held ? t('orderTypesHeldOrders') : tCommon('saveFailed'));
    } finally {
      setSaving(false);
    }
  };

  const enabled = settings?.enabled ?? [];
  return (
    <>
      <SettingsSectionCard
        data-setting-section="pos-order-types"
        data-testid="order-types-settings"
      >
        <SettingsSectionHeader
          icon={<ListChecks size={20} />}
          title={t('orderTypesTitle')}
          description={t('orderTypesHint')}
          className="mb-4"
        />
        <div className="space-y-4">
          {ORDER_TYPES.map((type) => {
            const Icon = orderTypeIcons[type];
            const on = enabled.includes(type);
            return (
              <SettingsControlRow
                key={type}
                title={
                  <span className="flex items-center gap-2">
                    <Icon size={16} aria-hidden="true" />
                    {tPos(TYPE_LABELS[type])}
                  </span>
                }
                control={
                  <Toggle
                    value={on}
                    label={tPos(TYPE_LABELS[type])}
                    dataTestId={`setting-order-type-${type}`}
                    // The last type stays on: the POS always needs one.
                    disabled={!isOwner || !settings || saving || (on && enabled.length === 1)}
                    onChange={(next) =>
                      void save({
                        enabled: ORDER_TYPES.filter((o) =>
                          o === type ? next : enabled.includes(o),
                        ),
                      })
                    }
                  />
                }
              />
            );
          })}
          <SettingsControlRow
            divided
            title={t('defaultOrderType')}
            control={
              <select
                data-testid="setting-default-order-type"
                aria-label={t('defaultOrderType')}
                value={settings?.default ?? ''}
                disabled={!isOwner || !settings || saving}
                onChange={(e) => void save({ default: e.target.value as OrderType })}
                className="w-48 max-w-full px-3 py-1.5 text-sm border border-border rounded-lg outline-none focus:ring-1 focus:ring-brand bg-card"
              >
                {enabled.map((type) => (
                  <option key={type} value={type}>
                    {tPos(TYPE_LABELS[type])}
                  </option>
                ))}
              </select>
            }
          />
        </div>
      </SettingsSectionCard>
      {enabled.includes('drive_through') && <DriveThroughSettingsCard isOwner={isOwner} />}
    </>
  );
}
