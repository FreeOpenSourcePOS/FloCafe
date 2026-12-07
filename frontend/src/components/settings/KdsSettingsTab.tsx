'use client';

import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { AlertTriangle, ChefHat, Info, Monitor, QrCode, RefreshCw } from 'lucide-react';
import api from '@/lib/api';
import { Ltr } from '@/components/layout/Ltr';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { CustomerDisplayCard } from '@/components/settings/CustomerDisplayCard';
import { Toggle } from '@/components/settings/Toggle';
import {
  SettingsControlRow,
  SettingsSectionCard,
  SettingsSectionHeader,
} from '@/components/settings/SettingsSectionCard';
import { SettingsTabShell } from '@/components/settings/SettingsTabShell';

export interface NetworkPairingInfo {
  mdns_url: string;
  ip_url: string;
  qr_url: string;
  qr_data_url: string | null;
  ips_data?: { ip: string; url: string; qr_data: string | null }[];
}

function KdsDefaultViewCard({ canManage = true }: { canManage?: boolean } = {}) {
  const t = useTranslations('settings');
  const tCommon = useTranslations('common');
  const [view, setView] = useState<'tabs' | 'kanban'>('kanban');
  const [savedView, setSavedView] = useState<'tabs' | 'kanban'>('kanban');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    api
      .get('/settings/kds', { signal: controller.signal })
      .then((res) => {
        if (controller.signal.aborted) return;
        const v = res.data?.kds_default_view === 'tabs' ? 'tabs' : 'kanban';
        setView(v);
        setSavedView(v);
      })
      .catch(() => {});
    return () => controller.abort();
  }, []);

  const dirty = view !== savedView;

  async function save() {
    if (!canManage) return;
    setSaving(true);
    try {
      const { data } = await api.put('/settings/kds', { kds_default_view: view });
      const next = data?.kds_default_view === 'tabs' ? 'tabs' : 'kanban';
      setSavedView(next);
      setView(next);
      try {
        window.localStorage.setItem('kds_view_override', next);
        window.dispatchEvent(new Event('kds_view_override_changed'));
      } catch {
        // Ignore localStorage failures in restricted browser contexts.
      }
      toast.success(t('kdsViewSaved'));
    } catch {
      toast.error(t('kdsViewSaveFailed'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <SettingsSectionCard data-setting-section="kds-default-view">
      <SettingsSectionHeader
        icon={<Monitor size={20} />}
        title={t('kdsDefaultView')}
        description={t('kdsDefaultViewHint')}
        className="mb-5"
      />

      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <button
          type="button"
          disabled={!canManage}
          onClick={() => {
            if (!canManage) return;
            setView('tabs');
          }}
          className={`text-start rounded-lg border-2 px-4 py-3 transition disabled:opacity-60 disabled:cursor-not-allowed ${
            view === 'tabs'
              ? 'border-brand bg-brand/5'
              : 'border-border hover:border-gray-300 dark:border-border'
          }`}
        >
          <div className="flex items-center gap-2 mb-1">
            <input
              type="radio"
              readOnly
              disabled={!canManage}
              checked={view === 'tabs'}
              className="text-brand disabled:cursor-not-allowed"
            />
            <span className="font-medium text-foreground">{t('kdsDefaultViewTabs')}</span>
          </div>
          <p className="text-xs text-muted-foreground ms-6">{t('kdsDefaultViewTabsHint')}</p>
        </button>
        <button
          type="button"
          disabled={!canManage}
          onClick={() => {
            if (!canManage) return;
            setView('kanban');
          }}
          className={`text-start rounded-lg border-2 px-4 py-3 transition disabled:opacity-60 disabled:cursor-not-allowed ${
            view === 'kanban'
              ? 'border-brand bg-brand/5'
              : 'border-border hover:border-gray-300 dark:border-border'
          }`}
        >
          <div className="flex items-center gap-2 mb-1">
            <input
              type="radio"
              readOnly
              disabled={!canManage}
              checked={view === 'kanban'}
              className="text-brand disabled:cursor-not-allowed"
            />
            <span className="font-medium text-foreground">{t('kdsDefaultViewKanban')}</span>
          </div>
          <p className="text-xs text-muted-foreground ms-6">{t('kdsDefaultViewKanbanHint')}</p>
        </button>
      </div>

      <div className="flex justify-end mt-5 pt-4 border-t border-border">
        <button
          type="button"
          onClick={save}
          disabled={!canManage || !dirty || saving}
          className="px-4 py-2 bg-brand text-white rounded-lg hover:opacity-90 disabled:opacity-50 disabled:cursor-not-allowed font-medium text-sm"
        >
          {saving ? tCommon('saving') : tCommon('save')}
        </button>
      </div>
    </SettingsSectionCard>
  );
}

export interface KdsSettingsTabProps {
  isAdmin: boolean;
  canManageKdsView: boolean;
  kdsEnabledSetting: boolean;
  kotPrintingEnabledSetting: boolean;
  requireKitchenDeliveredSetting: boolean;
  kdsInfo: NetworkPairingInfo | null;
  kdsInfoLoading: boolean;
  onSaveKdsEnabled: (enabled: boolean) => Promise<void>;
  onSaveRequireKitchenDelivered: (enabled: boolean) => Promise<void>;
  onRefreshKdsInfo: () => void;
}

export function KdsSettingsTab({
  isAdmin,
  canManageKdsView,
  kdsEnabledSetting,
  kotPrintingEnabledSetting,
  requireKitchenDeliveredSetting,
  kdsInfo,
  kdsInfoLoading,
  onSaveKdsEnabled,
  onSaveRequireKitchenDelivered,
  onRefreshKdsInfo,
}: KdsSettingsTabProps) {
  const t = useTranslations('settings');

  return (
    <SettingsTabShell>
      <SettingsSectionCard data-setting-section="kds-enable">
        <SettingsControlRow
          title={t('kdsEnabledToggle')}
          description={t('kdsEnabledToggleHint')}
          control={
            <Toggle
              value={kdsEnabledSetting}
              label={t('kdsEnabledToggle')}
              disabled={!isAdmin}
              onChange={(v) => {
                if (!isAdmin) return;
                void onSaveKdsEnabled(v);
              }}
            />
          }
        />
        {!kdsEnabledSetting && !kotPrintingEnabledSetting && (
          <div className="mt-4 flex items-start gap-2 p-3 bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/40 rounded-lg">
            <AlertTriangle
              size={16}
              className="text-amber-600 dark:text-amber-400 shrink-0 mt-0.5"
            />
            <p className="text-xs text-amber-800 dark:text-amber-300">
              {t('kitchenWorkflowBothOffNote')}
            </p>
          </div>
        )}
      </SettingsSectionCard>

      <SettingsSectionCard data-setting-section="kds-require-delivered">
        <SettingsControlRow
          title={t('requireKitchenDeliveredToggle')}
          description={t('requireKitchenDeliveredHint')}
          control={
            <Toggle
              value={requireKitchenDeliveredSetting}
              label={t('requireKitchenDeliveredToggle')}
              disabled={!isAdmin}
              onChange={(value) => {
                if (!isAdmin) return;
                void onSaveRequireKitchenDelivered(value);
              }}
            />
          }
        />
      </SettingsSectionCard>

      {!kdsEnabledSetting && (
        <p
          data-setting-section="kds-pairing"
          className="text-sm text-muted-foreground italic rounded-lg"
        >
          {t('kdsPairingHiddenHint')}
        </p>
      )}

      {kdsEnabledSetting && (
        <SettingsSectionCard data-setting-section="kds-pairing">
          <SettingsSectionHeader
            icon={<ChefHat size={20} />}
            title={t('kds')}
            description={t('kdsPairingHint')}
            className="mb-5"
          />

          {kdsInfoLoading && (
            <div className="flex items-center justify-center py-10">
              <div className="w-6 h-6 border-2 border-brand border-t-transparent rounded-full animate-spin" />
            </div>
          )}

          {kdsInfo && !kdsInfoLoading && (
            <div className="flex flex-col gap-6 w-full">
              {kdsInfo.ips_data && kdsInfo.ips_data.length > 0 ? (
                <>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 w-full">
                    {kdsInfo.ips_data.map((ipInfo, idx) => (
                      <div
                        key={idx}
                        className="flex flex-col items-center p-4 bg-muted border border-border rounded-lg"
                      >
                        <div className="w-full mb-3">
                          <div className="flex items-center justify-center gap-1.5 text-xs font-semibold text-muted-foreground uppercase tracking-wide">
                            <span>
                              {ipInfo.ip.startsWith('100.')
                                ? t('vpnMeshNetwork')
                                : t('localNetwork')}
                            </span>
                            <TooltipProvider>
                              <Tooltip>
                                <TooltipTrigger asChild>
                                  <button
                                    type="button"
                                    aria-label={
                                      ipInfo.ip.startsWith('100.')
                                        ? t('vpnMeshNetwork')
                                        : t('localNetwork')
                                    }
                                    className="rounded-sm text-muted-foreground hover:text-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2"
                                  >
                                    <Info size={14} aria-hidden="true" />
                                  </button>
                                </TooltipTrigger>
                                <TooltipContent className="max-w-xs text-center">
                                  {ipInfo.ip.startsWith('100.')
                                    ? t('vpnMeshNetworkHint')
                                    : t('localNetworkHint')}
                                </TooltipContent>
                              </Tooltip>
                            </TooltipProvider>
                          </div>
                          <p className="mt-1 text-[11px] text-muted-foreground text-center">
                            {ipInfo.ip.startsWith('100.')
                              ? t('vpnMeshNetworkHint')
                              : t('localNetworkHint')}
                          </p>
                        </div>
                        {ipInfo.qr_data ? (
                          <img
                            src={ipInfo.qr_data}
                            alt={`QR Code for ${ipInfo.ip}`}
                            className="w-40 h-40 rounded-lg mb-3 bg-card p-2 border border-border"
                          />
                        ) : (
                          <div className="w-40 h-40 bg-muted rounded-lg flex items-center justify-center mb-3">
                            <QrCode size={40} className="text-muted-foreground" />
                          </div>
                        )}
                        <Ltr
                          as="a"
                          href={ipInfo.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-xs font-mono text-brand hover:underline break-all text-center"
                        >
                          {ipInfo.url}
                        </Ltr>
                      </div>
                    ))}
                  </div>
                  <div className="bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800/40 rounded-lg p-4">
                    <div className="flex items-start gap-3">
                      <div className="flex-1">
                        <p className="text-xs font-semibold text-blue-700 dark:text-blue-300 uppercase tracking-wide mb-1">
                          {t('appleDevices')}
                        </p>
                        <Ltr
                          as="a"
                          href={kdsInfo.mdns_url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="block font-mono text-sm text-blue-600 dark:text-blue-400 break-all hover:underline"
                        >
                          {kdsInfo.mdns_url}
                        </Ltr>
                        <p className="text-xs text-blue-600 dark:text-blue-400 mt-2">
                          {t('appleDevicesHint')}
                        </p>
                      </div>
                    </div>
                  </div>
                </>
              ) : (
                <div className="flex flex-col sm:flex-row gap-6 items-start">
                  <div className="shrink-0">
                    {kdsInfo.qr_data_url ? (
                      <img
                        src={kdsInfo.qr_data_url}
                        alt={t('kdsQrAlt')}
                        className="w-48 h-48 rounded-xl border border-border"
                      />
                    ) : (
                      <div className="w-48 h-48 rounded-xl border border-border flex items-center justify-center text-muted-foreground">
                        <QrCode size={48} />
                      </div>
                    )}
                  </div>
                  <div className="flex-1 space-y-4">
                    <div>
                      <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-1">
                        {t('directIp')}
                      </p>
                      <Ltr
                        as="a"
                        href={kdsInfo.ip_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="block font-mono text-sm text-brand break-all hover:underline"
                      >
                        {kdsInfo.ip_url}
                      </Ltr>
                    </div>
                    <div>
                      <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-1">
                        {t('mdnsAlwaysStable')}
                      </p>
                      <Ltr
                        as="a"
                        href={kdsInfo.mdns_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="block font-mono text-sm text-foreground break-all hover:underline"
                      >
                        {kdsInfo.mdns_url}
                      </Ltr>
                    </div>
                  </div>
                </div>
              )}

              <div className="flex justify-end border-t border-border pt-4">
                <button
                  onClick={onRefreshKdsInfo}
                  disabled={kdsInfoLoading}
                  className="flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground"
                >
                  <RefreshCw size={14} className={kdsInfoLoading ? 'animate-spin' : ''} />
                  {t('refreshUrls')}
                </button>
              </div>
            </div>
          )}

          {!kdsInfo && !kdsInfoLoading && (
            <>
              <p className="text-sm text-muted-foreground mb-3">{t('kdsLoadHint')}</p>
              <button
                onClick={onRefreshKdsInfo}
                className="px-4 py-2 text-sm bg-brand text-white rounded-lg hover:opacity-90 font-medium"
              >
                {t('loadKdsInfo')}
              </button>
            </>
          )}
        </SettingsSectionCard>
      )}

      <KdsDefaultViewCard canManage={canManageKdsView} />
      <CustomerDisplayCard canManage={isAdmin} />
    </SettingsTabShell>
  );
}

export default KdsSettingsTab;
