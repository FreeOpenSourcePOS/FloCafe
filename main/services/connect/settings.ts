import { DEFAULT_SERVER_ORIGIN, normalizeServerUrl } from '../../../shared/connect-protocol';
import { getSettingValue, upsertSettings } from '../../db';

const KEYS = {
  enabled: 'connect_enabled',
  serverUrl: 'connect_server_url',
  storeId: 'connect_store_id',
  enrolledOrigin: 'connect_enrolled_origin',
  claimLog: 'connect_claim_log',
  stop: 'connect_stop',
  deviceNames: 'connect_device_names',
} as const;

export type ConnectStop = { until: number; code: 'update_required' | 'blocked'; version: string };

export type ConnectSettings = {
  enabled: boolean;
  /** The normalised origin the owner chose, the default when unset, or the disallowed saved URL. */
  serverUrl: string;
  /** True when a non-empty saved URL is rejected by `normalizeServerUrl`. */
  serverUrlInvalid: boolean;
  storeId: string | null;
  /** The origin that minted the stored credential. */
  enrolledOrigin: string | null;
};

export function readConnectSettings(): ConnectSettings {
  const rawServerUrl = (getSettingValue(KEYS.serverUrl) ?? '').trim();
  const saved = rawServerUrl ? normalizeServerUrl(rawServerUrl) : null;
  const serverUrlInvalid = saved !== null && !saved.ok;
  return {
    enabled: getSettingValue(KEYS.enabled) === '1',
    serverUrl: !rawServerUrl ? DEFAULT_SERVER_ORIGIN : saved?.ok ? saved.origin : rawServerUrl,
    serverUrlInvalid,
    storeId: getSettingValue(KEYS.storeId) || null,
    enrolledOrigin: getSettingValue(KEYS.enrolledOrigin) || null,
  };
}

export function setConnectEnabled(enabled: boolean): void {
  upsertSettings({ [KEYS.enabled]: enabled ? '1' : '0' });
}

export function setConnectServerUrl(origin: string): void {
  upsertSettings({ [KEYS.serverUrl]: origin });
}

export function saveConnectEnrollment(storeId: string, origin: string): void {
  upsertSettings({ [KEYS.storeId]: storeId, [KEYS.enrolledOrigin]: origin });
}

export function clearConnectEnrollment(): void {
  upsertSettings({
    [KEYS.storeId]: '',
    [KEYS.enrolledOrigin]: '',
    [KEYS.claimLog]: '',
    [KEYS.stop]: '',
    [KEYS.deviceNames]: '',
  });
}

/** Names the owner gave to paired phones, by device id. They stay on this computer. */
export function readDeviceNames(): Record<string, string> {
  try {
    const parsed = JSON.parse(getSettingValue(KEYS.deviceNames) || '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return Object.fromEntries(
      Object.entries(parsed).filter(
        (entry): entry is [string, string] => typeof entry[1] === 'string',
      ),
    );
  } catch {
    return {};
  }
}

export function writeDeviceNames(names: Record<string, string>): void {
  upsertSettings({
    [KEYS.deviceNames]: Object.keys(names).length ? JSON.stringify(names) : '',
  });
}

/** Timestamps of accepted pairing claims, kept so a restart does not reset the daily limit. */
export function readClaimLog(): number[] {
  try {
    const parsed = JSON.parse(getSettingValue(KEYS.claimLog) || '[]');
    return Array.isArray(parsed) ? parsed.filter((t) => Number.isFinite(t)).slice(-100) : [];
  } catch {
    return [];
  }
}

export function writeClaimLog(log: number[]): void {
  upsertSettings({ [KEYS.claimLog]: JSON.stringify(log.slice(-100)) });
}

export function readConnectStop(): ConnectStop | null {
  try {
    const parsed = JSON.parse(getSettingValue(KEYS.stop) || 'null');
    if (
      Number.isFinite(parsed?.until) &&
      (parsed.code === 'update_required' || parsed.code === 'blocked') &&
      typeof parsed.version === 'string'
    ) {
      return parsed;
    }
  } catch {
    /* no stop recorded */
  }
  return null;
}

export function writeConnectStop(stop: ConnectStop | null): void {
  upsertSettings({ [KEYS.stop]: stop ? JSON.stringify(stop) : '' });
}
