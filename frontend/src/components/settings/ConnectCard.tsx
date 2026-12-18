'use client';

import { useCallback, useEffect, useState } from 'react';
import axios from 'axios';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { AlertTriangle, Check, Copy, Plug, RefreshCw } from 'lucide-react';
import type { ConnectConnection, ConnectStatus, DeviceInfo } from '@shared/connect-protocol';
import api from '@/lib/api';
import { useConfirm } from '@/hooks/use-confirm';
import { useFormatDate } from '@/hooks/useFormatDate';
import { Ltr } from '@/components/layout/Ltr';
import { Button } from '@/components/ui/button';
import {
  SettingsSectionCard,
  SettingsSectionHeader,
} from '@/components/settings/SettingsSectionCard';
import { Toggle } from '@/components/settings/Toggle';
import { useConnectStore } from '@/store/connect';

const STATUS_KEYS = {
  connected: 'status.connected',
  connecting: 'status.connecting',
  disconnected: 'status.disconnected',
  offline_mode: 'status.offlineMode',
  demo: 'status.demo',
  secure_storage_unavailable: 'status.secureStorage',
  not_enrolled: 'status.notEnrolled',
  update_required: 'status.updateRequired',
  blocked: 'status.blocked',
} as const satisfies Partial<Record<ConnectConnection, string>>;

const toMs = (epoch: number) => (epoch < 1e11 ? epoch * 1000 : epoch);

function errorCode(error: unknown): string | null {
  if (!axios.isAxiosError(error)) return null;
  const code = (error.response?.data as { code?: unknown } | undefined)?.code;
  return typeof code === 'string' ? code : null;
}

export function ConnectCard({
  canChangeSettings,
  canPair,
}: {
  canChangeSettings: boolean;
  canPair: boolean;
}) {
  const tc = useTranslations('connect');
  const tSettings = useTranslations('settings');
  const { formatDate, formatTime } = useFormatDate();
  const { confirm, ConfirmDialog } = useConfirm();
  const status = useConnectStore((s) => s.status);
  const setStatus = useConnectStore((s) => s.setStatus);
  const refresh = useConnectStore((s) => s.refresh);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [devices, setDevices] = useState<DeviceInfo[]>([]);
  const [serverDraft, setServerDraft] = useState<string | null>(null);
  const [serverError, setServerError] = useState(false);
  const serverUrl = serverDraft ?? status?.server_url ?? '';

  const connected = status?.connection === 'connected';
  const pairingOpen = Boolean(status?.pairing);
  const attemptOpen = Boolean(status?.attempt);

  const loadDevices = useCallback(async () => {
    try {
      const { data } = await api.get<{ devices: DeviceInfo[] }>('/connect/devices');
      setDevices(Array.isArray(data.devices) ? data.devices : []);
    } catch {
      setDevices([]);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // A code was used, expired or approved: the list changed, so ask once.
  useEffect(() => {
    if (!canPair || !connected || pairingOpen || attemptOpen) return;
    let cancelled = false;
    api
      .get<{ devices: DeviceInfo[] }>('/connect/devices')
      .then(({ data }) => {
        if (!cancelled) setDevices(Array.isArray(data.devices) ? data.devices : []);
      })
      .catch(() => {
        if (!cancelled) setDevices([]);
      });
    return () => {
      cancelled = true;
    };
  }, [canPair, connected, pairingOpen, attemptOpen]);

  const act = async (work: () => Promise<ConnectStatus | void>, onError?: (e: unknown) => void) => {
    setBusy(true);
    try {
      const next = await work();
      if (next) setStatus(next);
    } catch (error) {
      if (onError) onError(error);
      else toast.error(tc('errors.action'));
    } finally {
      setBusy(false);
    }
  };

  const toggle = (enabled: boolean) =>
    act(
      async () => (await api.put<ConnectStatus>('/connect/enabled', { enabled })).data,
      (e) => {
        toast.error(
          errorCode(e) === 'secure_storage_unavailable'
            ? tc('status.secureStorage')
            : tc('errors.action'),
        );
      },
    );

  const showCode = () =>
    act(async () => (await api.post<ConnectStatus>('/connect/pairing', {})).data);

  const saveServer = async () => {
    if (!status || serverUrl.trim() === status.server_url) return;
    const ok = await confirm(tc('advanced.confirm', { url: serverUrl.trim() }), {
      destructive: true,
    });
    if (!ok) return;
    setServerError(false);
    await act(
      async () => {
        const { data } = await api.put<ConnectStatus>('/connect/server', { url: serverUrl });
        setServerDraft(null);
        setDevices([]);
        return data;
      },
      (e) => {
        if (errorCode(e) === 'invalid_server_url') setServerError(true);
        else toast.error(tc('errors.action'));
      },
    );
  };

  const revoke = async (device: DeviceInfo) => {
    if (!(await confirm(tc('devices.confirmOne', { name: device.name }), { destructive: true })))
      return;
    await act(async () => {
      await api.delete(`/connect/devices/${encodeURIComponent(device.device_id)}`);
      toast.success(tc('devices.revoked'));
      await loadDevices();
    });
  };

  const revokeAll = async () => {
    if (!(await confirm(tc('devices.confirmAll'), { destructive: true }))) return;
    await act(async () => {
      await api.delete('/connect/devices');
      toast.success(tc('devices.revoked'));
      await loadDevices();
    });
  };

  const copyCode = () => {
    if (!status?.pairing) return;
    void navigator.clipboard.writeText(status.pairing.code).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    });
  };

  const message = status?.enabled
    ? (STATUS_KEYS as Record<string, string>)[status.connection]
    : undefined;
  const needsAttention =
    status?.connection === 'update_required' ||
    status?.connection === 'blocked' ||
    status?.connection === 'secure_storage_unavailable';
  const retryAt = status?.enabled && !connected ? status.retry_at : null;

  return (
    <SettingsSectionCard
      data-setting-section="connect-live-reports"
      data-testid="connect-card"
      className="space-y-5 border-2 border-brand"
    >
      <SettingsSectionHeader
        icon={<Plug size={20} className="text-brand" />}
        title={tc('title')}
        description={tc('hint')}
      />

      <div className="flex items-start justify-between gap-4">
        <div>
          <p className="text-sm font-medium text-foreground">{tc('enable')}</p>
          <p className="text-xs text-muted-foreground mt-1">{tc('enableHint')}</p>
          {!canChangeSettings && (
            <p className="text-xs text-muted-foreground mt-1">{tc('ownerOnly')}</p>
          )}
        </div>
        <Toggle
          label={tc('enable')}
          value={Boolean(status?.enabled)}
          disabled={!canChangeSettings || busy || !status}
          onChange={(value) => void toggle(value)}
          dataTestId="connect-enabled"
        />
      </div>

      {message && (
        <div
          role="status"
          className={`rounded-lg border px-4 py-3 text-sm flex items-start gap-2 ${
            needsAttention
              ? 'border-amber-500/40 text-amber-700 dark:text-amber-400'
              : 'border-border text-foreground'
          }`}
        >
          {needsAttention && <AlertTriangle size={16} className="mt-0.5 shrink-0" />}
          <div>
            <p>{tc(message as 'status.connected')}</p>
            {retryAt && (
              <p className="text-xs text-muted-foreground mt-0.5">
                {tc('status.nextAttempt', { time: formatTime(retryAt) })}
              </p>
            )}
          </div>
        </div>
      )}

      {canPair && status && !status.enabled && (
        <p
          className="rounded-lg border border-dashed border-brand px-4 py-3 text-sm font-medium text-foreground"
          data-testid="connect-pair-off"
        >
          {tc('pair.off')}
        </p>
      )}

      {canPair && connected && (
        <div className="pt-5 border-t border-border space-y-4">
          <p className="text-sm font-medium text-foreground">{tc('pair.title')}</p>
          {status?.pairing ? (
            <div className="space-y-3">
              <p className="text-xs text-muted-foreground">{tc('pair.scan')}</p>
              <div className="flex flex-col sm:flex-row items-start gap-4">
                {status.pairing.qr_data_url && (
                  <img
                    src={status.pairing.qr_data_url}
                    alt={tc('pair.scan')}
                    className="w-40 h-40 rounded-lg border border-border bg-white"
                  />
                )}
                <div className="space-y-2">
                  <p className="text-xs text-muted-foreground">{tc('pair.orCode')}</p>
                  <div className="flex items-center gap-3">
                    <span
                      className="font-mono text-2xl font-bold tracking-[0.3em] text-foreground bg-muted border border-border rounded-lg px-4 py-3"
                      data-testid="connect-pairing-code"
                    >
                      <Ltr>{status.pairing.code}</Ltr>
                    </span>
                    <button
                      type="button"
                      onClick={copyCode}
                      className="p-2.5 border border-border rounded-lg hover:bg-muted text-muted-foreground"
                      title={tSettings('copyCode')}
                      aria-label={tSettings('copyCode')}
                    >
                      {copied ? <Check size={18} className="text-green-600" /> : <Copy size={18} />}
                    </button>
                  </div>
                  <p className="text-xs text-muted-foreground">
                    {tc('pair.expires', { time: formatTime(status.pairing.expires_at) })}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => void showCode()}
                disabled={busy}
                className="flex items-center gap-2 text-sm text-muted-foreground hover:text-foreground disabled:opacity-50"
              >
                <RefreshCw size={14} />
                {tc('pair.start')}
              </button>
            </div>
          ) : (
            <Button size="lg" onClick={() => void showCode()} disabled={busy}>
              {tc('pair.start')}
            </Button>
          )}

          <div className="space-y-2">
            <div className="flex items-center justify-between gap-3">
              <p className="text-sm font-medium text-foreground">{tc('devices.title')}</p>
              {devices.length > 0 && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  onClick={() => void revokeAll()}
                >
                  {tc('devices.revokeAll')}
                </Button>
              )}
            </div>
            {devices.length === 0 ? (
              <p className="text-sm text-muted-foreground">{tc('devices.none')}</p>
            ) : (
              devices.map((device) => (
                <div
                  key={device.device_id}
                  className="bg-muted border border-border rounded-lg px-4 py-3 text-sm flex items-center justify-between gap-3"
                >
                  <div className="min-w-0">
                    <p className="font-medium text-foreground truncate">
                      {device.name}
                      {device.platform ? ` · ${device.platform}` : ''}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {tc('devices.pairedOn', { date: formatDate(toMs(device.created_at)) })}
                      {device.last_used_day
                        ? ` · ${tc('devices.lastUsed', { date: formatDate(device.last_used_day) })}`
                        : ''}
                    </p>
                  </div>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={busy}
                    onClick={() => void revoke(device)}
                  >
                    {tc('devices.revoke')}
                  </Button>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {canChangeSettings && (
        <details className="pt-5 border-t border-border">
          <summary className="text-sm font-medium text-foreground cursor-pointer">
            {tc('advanced.title')}
          </summary>
          <div className="mt-3 space-y-2">
            <label className="text-sm text-foreground block" htmlFor="connect-server-url">
              {tc('advanced.serverUrl')}
            </label>
            <div className="flex gap-2">
              <input
                id="connect-server-url"
                dir="ltr"
                inputMode="url"
                autoComplete="off"
                spellCheck={false}
                value={serverUrl}
                onChange={(event) => {
                  setServerError(false);
                  setServerDraft(event.target.value);
                }}
                className="flex-1 min-w-0 rounded-lg border border-border bg-background px-3 py-2 text-sm"
              />
              <Button
                variant="outline"
                disabled={busy || !status || serverUrl.trim() === status.server_url}
                onClick={() => void saveServer()}
              >
                {tc('advanced.save')}
              </Button>
            </div>
            {serverError && <p className="text-xs text-destructive">{tc('advanced.invalid')}</p>}
            <p className="text-xs text-muted-foreground">{tc('advanced.serverHint')}</p>
            <p className="text-xs text-amber-600">{tc('advanced.warning')}</p>
          </div>
        </details>
      )}
      {ConfirmDialog}
    </SettingsSectionCard>
  );
}
