'use client';

import { useTranslations } from 'use-intl';
import { Info, QrCode, RefreshCw, Smartphone } from 'lucide-react';
import { Ltr } from '@/components/layout/Ltr';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { SecureNetworkCard } from '@/components/settings/SecureNetworkCard';
import { Toggle } from '@/components/settings/Toggle';
import {
  SettingsControlRow,
  SettingsSectionCard,
  SettingsSectionHeader,
} from '@/components/settings/SettingsSectionCard';
import { SettingsTabShell } from '@/components/settings/SettingsTabShell';
import type { NetworkPairingInfo } from '@/components/settings/KdsSettingsTab';

export interface ServerAppSettingsTabProps {
  isAdmin: boolean;
  serverAppEnabledSetting: boolean;
  savingServerAppEnabled: boolean;
  serverAppBillPrintingEnabledSetting: boolean;
  savingServerAppBillPrintingEnabled: boolean;
  serverAppInfo: NetworkPairingInfo | null;
  serverAppInfoLoading: boolean;
  onSaveServerAppEnabled: (enabled: boolean) => Promise<void>;
  onSaveServerAppBillPrintingEnabled: (enabled: boolean) => Promise<void>;
  onRefreshServerAppInfo: () => void;
}

export function ServerAppSettingsTab({
  isAdmin,
  serverAppEnabledSetting,
  savingServerAppEnabled,
  serverAppBillPrintingEnabledSetting,
  savingServerAppBillPrintingEnabled,
  serverAppInfo,
  serverAppInfoLoading,
  onSaveServerAppEnabled,
  onSaveServerAppBillPrintingEnabled,
  onRefreshServerAppInfo,
}: ServerAppSettingsTabProps) {
  const t = useTranslations('settings');

  return (
    <SettingsTabShell>
      <SecureNetworkCard canManage={isAdmin} />

      <SettingsSectionCard data-setting-section="server-app-enable">
        <SettingsControlRow
          title={t('serverApp')}
          description={t('serverAppEnabledHint')}
          control={
            <Toggle
              value={serverAppEnabledSetting}
              label={t('serverApp')}
              disabled={!isAdmin || savingServerAppEnabled}
              onChange={(v) => {
                if (!isAdmin || savingServerAppEnabled) return;
                void onSaveServerAppEnabled(v);
              }}
            />
          }
        />
      </SettingsSectionCard>

      {!serverAppEnabledSetting && (
        <p
          data-setting-section="server-app-pairing"
          className="text-sm text-muted-foreground italic rounded-lg"
        >
          {t('serverAppPairingHiddenHint')}
        </p>
      )}

      {serverAppEnabledSetting && (
        <SettingsSectionCard data-setting-section="server-app-printing">
          <SettingsControlRow
            title={t('serverAppBillPrinting')}
            description={t('serverAppBillPrintingHint')}
            control={
              <Toggle
                value={serverAppBillPrintingEnabledSetting}
                label={t('serverAppBillPrinting')}
                disabled={!isAdmin || savingServerAppBillPrintingEnabled}
                onChange={(v) => {
                  if (!isAdmin || savingServerAppBillPrintingEnabled) return;
                  void onSaveServerAppBillPrintingEnabled(v);
                }}
              />
            }
          />
        </SettingsSectionCard>
      )}

      {serverAppEnabledSetting && (
        <SettingsSectionCard data-setting-section="server-app-pairing">
          <SettingsSectionHeader
            icon={<Smartphone size={20} />}
            title={t('tablesideOrdering')}
            description={t('serverAppPairingHint')}
            className="mb-5"
          />

          {serverAppInfoLoading && (
            <div className="flex items-center justify-center py-10">
              <div className="w-6 h-6 border-2 border-brand border-t-transparent rounded-full animate-spin" />
            </div>
          )}

          {serverAppInfo && !serverAppInfoLoading && (
            <div className="flex flex-col gap-6 w-full">
              {serverAppInfo.ips_data && serverAppInfo.ips_data.length > 0 ? (
                <>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 w-full">
                    {serverAppInfo.ips_data.map((ipInfo, idx) => (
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
                    <p className="text-xs font-semibold text-blue-700 dark:text-blue-300 uppercase tracking-wide mb-1">
                      {t('appleDevices')}
                    </p>
                    <Ltr
                      as="a"
                      href={serverAppInfo.mdns_url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="block font-mono text-sm text-blue-600 dark:text-blue-400 break-all hover:underline"
                    >
                      {serverAppInfo.mdns_url}
                    </Ltr>
                    <p className="text-xs text-blue-600 dark:text-blue-400 mt-2">
                      {t('appleDevicesHint')}
                    </p>
                  </div>
                </>
              ) : (
                <div className="flex flex-col sm:flex-row gap-6 items-start">
                  <div className="shrink-0">
                    {serverAppInfo.qr_data_url ? (
                      <img
                        src={serverAppInfo.qr_data_url}
                        alt={t('serverAppQrAlt')}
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
                        href={serverAppInfo.ip_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="block font-mono text-sm text-brand break-all hover:underline"
                      >
                        {serverAppInfo.ip_url}
                      </Ltr>
                    </div>
                    <div>
                      <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-1">
                        {t('mdnsAlwaysStable')}
                      </p>
                      <Ltr
                        as="a"
                        href={serverAppInfo.mdns_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="block font-mono text-sm text-foreground break-all hover:underline"
                      >
                        {serverAppInfo.mdns_url}
                      </Ltr>
                    </div>
                  </div>
                </div>
              )}

              <div className="flex justify-end border-t border-border pt-4">
                <button
                  onClick={onRefreshServerAppInfo}
                  disabled={serverAppInfoLoading}
                  className="flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground"
                >
                  <RefreshCw size={14} className={serverAppInfoLoading ? 'animate-spin' : ''} />
                  {t('refreshUrls')}
                </button>
              </div>
            </div>
          )}

          {!serverAppInfo && !serverAppInfoLoading && (
            <>
              <p className="text-sm text-muted-foreground mb-3">{t('serverAppLoadHint')}</p>
              <button
                onClick={onRefreshServerAppInfo}
                className="px-4 py-2 text-sm bg-brand text-white rounded-lg hover:opacity-90 font-medium"
              >
                {t('loadServerAppInfo')}
              </button>
            </>
          )}
        </SettingsSectionCard>
      )}
    </SettingsTabShell>
  );
}

export default ServerAppSettingsTab;
