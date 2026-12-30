'use client';

import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { Info, Monitor, QrCode, RefreshCw, Smartphone, Users } from 'lucide-react';
import api from '@/lib/api';
import { normalizeAutoLockMinutesValue, usePosSettingsStore } from '@/store/pos-settings';
import { Ltr } from '@/components/layout/Ltr';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { OrderTypesSettingsCard } from '@/components/settings/OrderTypesSettingsCard';
import { ChargesSettingsCard } from '@/components/settings/ChargesSettingsCard';
import { Toggle } from '@/components/settings/Toggle';
import { ItemNoteModeRow } from '@/components/settings/ItemNoteModeRow';
import {
  SettingsControlRow,
  SettingsSectionCard,
  SettingsSectionHeader,
} from '@/components/settings/SettingsSectionCard';
import { SettingsTabShell } from '@/components/settings/SettingsTabShell';
import type { NetworkPairingInfo } from '@/components/settings/KdsSettingsTab';

export type RefundManagerWindow = '30m' | '1h' | '2h' | '4h' | 'same_business_day';

let autoLockSaveGen = 0;

export interface PosWorkflowSettingsTabProps {
  isAdmin: boolean;
  canManageRefundPolicy: boolean;
  scheduledOrdersEnabled: boolean;
  savingScheduledOrdersEnabled: boolean;
  onSaveScheduledOrdersEnabled: (enabled: boolean) => Promise<void>;
  refundManagerEnabled: boolean;
  refundManagerWindow: RefundManagerWindow;
  refundPolicyHydrated: boolean;
  savingRefundPolicy: boolean;
  onSaveRefundManagerEnabled: (enabled: boolean) => Promise<void>;
  onSaveRefundManagerWindow: (windowValue: RefundManagerWindow) => Promise<void>;
  posInfo: NetworkPairingInfo | null;
  posInfoLoading: boolean;
  onRefreshPosInfo: () => void;
}

export function PosWorkflowSettingsTab({
  isAdmin,
  canManageRefundPolicy,
  scheduledOrdersEnabled,
  savingScheduledOrdersEnabled,
  onSaveScheduledOrdersEnabled,
  refundManagerEnabled,
  refundManagerWindow,
  refundPolicyHydrated,
  savingRefundPolicy,
  onSaveRefundManagerEnabled,
  onSaveRefundManagerWindow,
  posInfo,
  posInfoLoading,
  onRefreshPosInfo,
}: PosWorkflowSettingsTabProps) {
  const t = useTranslations('settings');
  const tPos = useTranslations('pos');
  const showProductImages = usePosSettingsStore((s) => s.showProductImages);
  const setShowProductImages = usePosSettingsStore((s) => s.setShowProductImages);
  const customerMandatory = usePosSettingsStore((s) => s.customerMandatory);
  const setCustomerMandatory = usePosSettingsStore((s) => s.setCustomerMandatory);
  const enforcePhoneLength = usePosSettingsStore((s) => s.enforcePhoneLength);
  const setEnforcePhoneLength = usePosSettingsStore((s) => s.setEnforcePhoneLength);
  const autoLockMinutes = usePosSettingsStore((s) => s.autoLockMinutes);
  const setAutoLockMinutes = usePosSettingsStore((s) => s.setAutoLockMinutes);

  return (
    <SettingsTabShell>
      <OrderTypesSettingsCard />

      <SettingsSectionCard data-setting-section="pos-display">
        <SettingsSectionHeader
          icon={<Monitor size={20} />}
          title={t('posDisplay')}
          className="mb-4"
        />
        <SettingsControlRow
          title={t('showProductImages')}
          description={t('showProductImagesHint')}
          control={
            <Toggle
              value={showProductImages}
              label={t('showProductImages')}
              disabled={!isAdmin}
              onChange={(v) => {
                if (!isAdmin) return;
                setShowProductImages(v);
                toast.success(v ? t('productImagesEnabled') : t('productImagesDisabled'), {
                  id: 'pos-local',
                });
              }}
            />
          }
        />
      </SettingsSectionCard>

      <SettingsSectionCard data-setting-section="pos-workflow">
        <SettingsSectionHeader
          icon={<Users size={20} />}
          title={t('posWorkflow')}
          className="mb-4"
        />
        <div className="space-y-4">
          <SettingsControlRow
            title={t('customerMandatory')}
            description={t('customerMandatoryHint')}
            control={
              <Toggle
                value={customerMandatory}
                label={t('customerMandatory')}
                disabled={!isAdmin}
                onChange={(v) => {
                  if (!isAdmin) return;
                  setCustomerMandatory(v);
                  toast.success(
                    v ? t('customerMandatoryEnabled') : t('customerMandatoryDisabled'),
                    { id: 'pos-local' },
                  );
                }}
              />
            }
          />
          <p className="text-sm text-muted-foreground">{t('phoneDigitsDerived')}</p>
          <SettingsControlRow
            divided
            title={t('enforcePhoneLength')}
            description={t('enforcePhoneLengthHint')}
            control={
              <Toggle
                value={enforcePhoneLength}
                label={t('enforcePhoneLength')}
                disabled={!isAdmin}
                onChange={(v) => {
                  if (!isAdmin) return;
                  setEnforcePhoneLength(v);
                  toast.success(
                    v ? t('enforcePhoneLengthEnabled') : t('enforcePhoneLengthDisabled'),
                    { id: 'pos-local' },
                  );
                }}
              />
            }
          />
          <SettingsControlRow
            divided
            data-setting-section="pos-auto-lock"
            className="rounded-lg"
            title={t('autoLockLabel')}
            description={t('autoLockHint')}
            control={
              <select
                data-testid="setting-auto-lock-minutes"
                aria-label={t('autoLockLabel')}
                value={String(autoLockMinutes)}
                disabled={!isAdmin}
                onChange={(e) => {
                  const prev = autoLockMinutes;
                  const next = normalizeAutoLockMinutesValue(e.target.value);
                  const saveGen = ++autoLockSaveGen;
                  setAutoLockMinutes(next);
                  void api.put('/settings/auto_lock_minutes', { value: String(next) }).catch(() => {
                    if (autoLockSaveGen === saveGen) {
                      setAutoLockMinutes(prev);
                    }
                    toast.error(t('saveFailed'));
                  });
                }}
                className="w-40 max-w-full px-3 py-1.5 text-sm border border-border rounded-lg outline-none focus:ring-1 focus:ring-brand bg-card"
              >
                <option value="0">{t('autoLockOff')}</option>
                {([1, 5, 15, 30] as const).map((mins) => (
                  <option key={mins} value={String(mins)}>
                    {t('autoLockMinutesOption', { count: mins })}
                  </option>
                ))}
              </select>
            }
          />
          <ItemNoteModeRow disabled={!isAdmin} />
          <SettingsControlRow
            divided
            data-setting-section="pos-scheduled-orders"
            className="rounded-lg"
            title={tPos('scheduledOrdersTitle')}
            description={tPos('scheduleOrderToggle')}
            control={
              <Toggle
                value={scheduledOrdersEnabled}
                onChange={(val) => void onSaveScheduledOrdersEnabled(val)}
                label={tPos('scheduledOrdersTitle')}
                disabled={!isAdmin || savingScheduledOrdersEnabled}
                dataTestId="setting-scheduled-orders-enabled"
              />
            }
          />
        </div>
      </SettingsSectionCard>

      <SettingsSectionCard className="space-y-5">
        <SettingsSectionHeader title={t('refundPolicyTitle')} description={t('refundPolicyHint')} />

        <div className="space-y-4">
          <SettingsControlRow
            title={t('refundManagerEnabled')}
            description={t('refundManagerEnabledHint')}
            control={
              <Toggle
                value={refundManagerEnabled}
                onChange={(val) => void onSaveRefundManagerEnabled(val)}
                label={t('refundManagerEnabled')}
                disabled={!canManageRefundPolicy || !refundPolicyHydrated || savingRefundPolicy}
                dataTestId="setting-refund-manager-enabled"
              />
            }
          />

          <SettingsControlRow
            divided
            title={t('refundManagerWindow')}
            description={t('refundManagerWindowHint')}
            control={
              <select
                aria-label={t('refundManagerWindow')}
                data-testid="setting-refund-manager-window"
                disabled={
                  !canManageRefundPolicy ||
                  !refundPolicyHydrated ||
                  !refundManagerEnabled ||
                  savingRefundPolicy
                }
                value={refundManagerWindow}
                onChange={(e) =>
                  void onSaveRefundManagerWindow(e.target.value as RefundManagerWindow)
                }
                className="w-48 max-w-full px-3 py-1.5 text-sm border border-border rounded-lg outline-none focus:ring-1 focus:ring-brand bg-card disabled:opacity-50"
              >
                <option value="30m">{t('refundWindow30m')}</option>
                <option value="1h">{t('refundWindow1h')}</option>
                <option value="2h">{t('refundWindow2h')}</option>
                <option value="4h">{t('refundWindow4h')}</option>
                <option value="same_business_day">{t('refundWindowSameDay')}</option>
              </select>
            }
          />

          <p className="text-xs text-muted-foreground pt-3 border-t border-border">
            {t('refundOwnerUnlimitedNote')}
          </p>
        </div>
      </SettingsSectionCard>

      <ChargesSettingsCard canManage={isAdmin} />

      <div className="bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800/40 rounded-xl p-4 text-sm text-blue-800 dark:text-blue-300">
        <strong>{t('howItWorks')}</strong> {t('howItWorksBody')}
      </div>

      <SettingsSectionCard data-setting-section="pos-pairing">
        <SettingsSectionHeader
          icon={<Smartphone size={20} />}
          title={t('posPairing')}
          description={t('posPairingHint')}
          className="mb-5"
        />

        {posInfoLoading && (
          <div className="flex items-center justify-center py-10">
            <div className="w-6 h-6 border-2 border-brand border-t-transparent rounded-full animate-spin" />
          </div>
        )}

        {posInfo && !posInfoLoading && (
          <div className="flex flex-col gap-6 w-full">
            {posInfo.ips_data && posInfo.ips_data.length > 0 ? (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 w-full">
                  {posInfo.ips_data.map((ipInfo, idx) => (
                    <div
                      key={idx}
                      className="flex flex-col items-center p-4 bg-muted border border-border rounded-lg"
                    >
                      <div className="w-full mb-3">
                        <div className="flex items-center justify-center gap-1.5 text-xs font-semibold text-muted-foreground uppercase tracking-wide">
                          <span>
                            {ipInfo.ip.startsWith('100.') ? t('vpnMeshNetwork') : t('localNetwork')}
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
                        href={posInfo.mdns_url}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="block font-mono text-sm text-blue-600 dark:text-blue-400 break-all hover:underline"
                      >
                        {posInfo.mdns_url}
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
                  {posInfo.qr_data_url ? (
                    <img
                      src={posInfo.qr_data_url}
                      alt={t('posQrAlt')}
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
                      href={posInfo.ip_url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="block font-mono text-sm text-brand break-all hover:underline"
                    >
                      {posInfo.ip_url}
                    </Ltr>
                  </div>
                  <div>
                    <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mb-1">
                      {t('mdnsAlwaysStable')}
                    </p>
                    <Ltr
                      as="a"
                      href={posInfo.mdns_url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="block font-mono text-sm text-foreground break-all hover:underline"
                    >
                      {posInfo.mdns_url}
                    </Ltr>
                  </div>
                </div>
              </div>
            )}

            <div className="flex justify-end border-t border-border pt-4">
              <button
                onClick={onRefreshPosInfo}
                disabled={posInfoLoading}
                className="flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground"
              >
                <RefreshCw size={14} className={posInfoLoading ? 'animate-spin' : ''} />
                {t('refreshUrls')}
              </button>
            </div>
          </div>
        )}

        {!posInfo && !posInfoLoading && (
          <>
            <p className="text-sm text-muted-foreground mb-3">{t('posLoadHint')}</p>
            <button
              onClick={onRefreshPosInfo}
              className="px-4 py-2 text-sm bg-brand text-white rounded-lg hover:opacity-90 font-medium"
            >
              {t('loadPosInfo')}
            </button>
          </>
        )}
      </SettingsSectionCard>
    </SettingsTabShell>
  );
}

export default PosWorkflowSettingsTab;
