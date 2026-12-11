'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import {
  INTEGRATION_API_BASE,
  MENU_FIELD_GROUPS,
  type ApiKeySummary,
  type IntegrationSettings,
  type MenuFieldGroup,
  type WebhookSummary,
} from '@shared/integrations';
import {
  SettingsSectionCard,
  SettingsSectionHeader,
} from '@/components/settings/SettingsSectionCard';
import { SettingsTabShell } from '@/components/settings/SettingsTabShell';
import { Toggle } from '@/components/settings/Toggle';
import { PartnersCard } from '@/components/settings/integrations/PartnersCard';
import { ApiKeysCard } from '@/components/settings/integrations/ApiKeysCard';
import { WebhooksCard } from '@/components/settings/integrations/WebhooksCard';
import { errorMessage } from '@/components/settings/integrations/shared';
import api from '@/lib/api';

const GROUP_LABELS = {
  price: 'groupPrice',
  availability: 'groupAvailability',
  description: 'groupDescription',
  images: 'groupImages',
} as const satisfies Record<MenuFieldGroup, string>;

type State = {
  settings: IntegrationSettings;
  keys: ApiKeySummary[];
  webhooks: WebhookSummary[];
  paused: 'offline' | 'demo' | null;
};

export default function IntegrationsSettingsTab({ isActive }: { isActive: boolean }) {
  const t = useTranslations('integrations');
  const [state, setState] = useState<State | null>(null);
  const settingsRef = useRef<IntegrationSettings | null>(null);
  const saveQueueRef = useRef<Promise<void>>(Promise.resolve());
  const saveSeqRef = useRef(0);
  const settledSeqRef = useRef(0);

  const load = useCallback(() => {
    const loadSeq = saveSeqRef.current;
    const startedDuringSave = loadSeq !== settledSeqRef.current;
    return Promise.all([
      api.get('/integrations/settings'),
      api.get('/integrations/keys'),
      api.get('/integrations/webhooks'),
    ])
      .then(([settings, keys, webhooks]) => {
        const fetchedSettings = settings.data.settings as IntegrationSettings;
        const canApplySettings = !startedDuringSave && saveSeqRef.current === loadSeq;
        const nextSettings =
          canApplySettings || !settingsRef.current ? fetchedSettings : settingsRef.current;
        settingsRef.current = nextSettings;
        setState({
          settings: nextSettings,
          keys: keys.data.keys,
          webhooks: webhooks.data.webhooks,
          paused: webhooks.data.paused,
        });
      })
      .catch((error) => {
        toast.error(errorMessage(error, t('failed')));
      });
  }, [t]);

  useEffect(() => {
    if (isActive) void load();
  }, [isActive, load]);

  const enqueueSave = (update: (current: IntegrationSettings) => Partial<IntegrationSettings>) => {
    const current = settingsRef.current;
    if (!current) return;
    const change = update(current);
    const next = { ...current, ...change };
    settingsRef.current = next;
    setState((prev) => (prev ? { ...prev, settings: next } : prev));
    const seq = (saveSeqRef.current += 1);
    saveQueueRef.current = saveQueueRef.current
      .then(async () => {
        try {
          await api.put('/integrations/settings', change);
        } catch (error) {
          toast.error(errorMessage(error, t('failed')));
        } finally {
          settledSeqRef.current = seq;
        }
        if (saveSeqRef.current === seq) {
          await load();
        }
      })
      .catch(() => undefined);
  };

  if (!state) return <SettingsTabShell>{null}</SettingsTabShell>;
  const { settings } = state;

  return (
    <SettingsTabShell>
      <SettingsSectionCard as="section" className="space-y-4 text-sm">
        <SettingsSectionHeader
          title={t('title')}
          description={t('description')}
          actions={
            <Toggle
              value={settings.api_enabled}
              label={t('title')}
              onChange={(api_enabled) => enqueueSave(() => ({ api_enabled }))}
            />
          }
        />
        <div>
          <p className="text-muted-foreground">{t('lanNote')}</p>
          <code dir="ltr" className="block break-all text-xs">
            {INTEGRATION_API_BASE}
          </code>
        </div>
        <fieldset>
          <legend className="font-medium">{t('menuWrite')}</legend>
          <p className="text-muted-foreground">{t('menuWriteHint')}</p>
          {MENU_FIELD_GROUPS.map((group) => (
            <label key={group} className="flex min-h-9 items-center gap-2">
              <input
                type="checkbox"
                name={group}
                checked={settings.menu_write_groups.includes(group)}
                onChange={(event) => {
                  const checked = event.target.checked;
                  enqueueSave((current) => ({
                    menu_write_groups: checked
                      ? Array.from(new Set([...current.menu_write_groups, group]))
                      : current.menu_write_groups.filter((entry) => entry !== group),
                  }));
                }}
              />
              {t(GROUP_LABELS[group])}
            </label>
          ))}
        </fieldset>
      </SettingsSectionCard>
      <PartnersCard />
      <ApiKeysCard keys={state.keys} onChange={load} />
      <WebhooksCard
        webhooks={state.webhooks}
        keys={state.keys}
        supported={settings.webhooks_supported}
        paused={state.paused}
        onChange={load}
      />
    </SettingsTabShell>
  );
}
