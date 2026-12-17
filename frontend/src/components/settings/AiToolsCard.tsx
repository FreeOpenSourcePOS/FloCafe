'use client';

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'use-intl';
import toast from 'react-hot-toast';
import { Wrench } from 'lucide-react';
import api from '@/lib/api';
import { toolLabelKey } from '@/components/ai/AiToolChips';
import {
  SettingsControlRow,
  SettingsSectionCard,
  SettingsSectionHeader,
} from './SettingsSectionCard';

type ToolSettings = {
  enabled: boolean;
  disabledReadTools: string[];
  tools: { id: string; tier: number }[];
};

export function AiToolsCard({ isActive }: { isActive: boolean }) {
  const t = useTranslations('ai');
  const tCommon = useTranslations('common');
  const tSettings = useTranslations('settings');
  const [settings, setSettings] = useState<ToolSettings | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!isActive) return;
    let cancelled = false;
    api
      .get('/ai/tool-settings')
      .then(({ data }) => {
        if (!cancelled) setSettings(data as ToolSettings);
      })
      .catch(() => {
        if (!cancelled) toast.error(tCommon('saveFailed'));
      });
    return () => {
      cancelled = true;
    };
  }, [isActive, tCommon]);

  const save = useCallback(
    async (patch: Partial<Pick<ToolSettings, 'enabled' | 'disabledReadTools'>>) => {
      setBusy(true);
      try {
        const { data } = await api.put('/ai/tool-settings', patch);
        setSettings(data as ToolSettings);
        toast.success(tSettings('allSaved'));
      } catch {
        toast.error(tCommon('saveFailed'));
      } finally {
        setBusy(false);
      }
    },
    [tCommon, tSettings],
  );

  const labelFor = (id: string) => {
    const key = toolLabelKey(id.replace(/\./g, '_'));
    return key ? t(key) : id;
  };

  const toggleTool = (id: string, allowed: boolean) => {
    if (!settings) return;
    const next = new Set(settings.disabledReadTools);
    if (allowed) next.delete(id);
    else next.add(id);
    void save({ disabledReadTools: [...next] });
  };

  return (
    <SettingsSectionCard
      as="section"
      id="settings-section-ai-tools"
      data-setting-section="ai-tools"
      className="space-y-4"
    >
      <SettingsSectionHeader
        title={t('toolsTitle')}
        description={t('toolsHint')}
        icon={<Wrench className="h-5 w-5 text-brand" />}
      />
      {!settings && (
        <div role="status" className="text-sm text-muted-foreground">
          {tSettings('loading')}
        </div>
      )}
      {settings && (
        <>
          <SettingsControlRow
            title={t('toolsEnable')}
            control={
              <input
                type="checkbox"
                data-testid="ai-tools-enabled-toggle"
                className="h-5 w-5"
                aria-label={t('toolsEnable')}
                disabled={busy}
                checked={settings.enabled}
                onChange={(event) => void save({ enabled: event.target.checked })}
              />
            }
          />
          {[
            { heading: t('toolsReadHeading'), tools: settings.tools.filter((x) => x.tier === 0) },
            { heading: t('toolsWriteHeading'), tools: settings.tools.filter((x) => x.tier > 0) },
          ].map(
            (group) =>
              group.tools.length > 0 && (
                <div key={group.heading} className="space-y-2 border-t border-border pt-4">
                  <p className="text-sm font-medium text-foreground">{group.heading}</p>
                  {group.tools.map((tool) => (
                    <label
                      key={tool.id}
                      className="flex min-h-11 cursor-pointer items-center gap-3 text-sm"
                    >
                      <input
                        type="checkbox"
                        data-testid={`ai-tool-toggle-${tool.id}`}
                        className="h-5 w-5"
                        disabled={busy || !settings.enabled}
                        checked={!settings.disabledReadTools.includes(tool.id)}
                        onChange={(event) => toggleTool(tool.id, event.target.checked)}
                      />
                      <span>{labelFor(tool.id)}</span>
                    </label>
                  ))}
                </div>
              ),
          )}
        </>
      )}
    </SettingsSectionCard>
  );
}
