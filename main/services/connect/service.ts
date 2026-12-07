/** What the settings page can do with FloConnect: turn it on or off, choose the server, pair and revoke phones. */
import {
  normalizeServerUrl,
  type ConnectStatus,
  type DeviceInfo,
} from '../../../shared/connect-protocol';
import { withTxn } from '../../db';
import { isDemoMode } from '../../demo/runtime';
import { recordAudit } from '../audit-log';
import { assertOnlineAllowed } from '../offline-mode';
import { PairingError } from './pairing';
import { ConnectError, connectConnector } from './connector';
import { EnrollError, clearEnrollFailure, enrollNow, forgetEnrollment } from './enroll';
import { secureStorageAvailable } from './credential';
import {
  clearConnectEnrollment,
  readConnectSettings,
  setConnectEnabled,
  setConnectServerUrl,
  writeConnectStop,
} from './settings';

export { ConnectError } from './connector';

const ENROLL_STATUS: Record<EnrollError['code'], number> = {
  offline_mode: 409,
  not_enabled: 409,
  invalid_server_url: 400,
  secure_storage_unavailable: 409,
  unreachable: 502,
  update_required: 426,
  enrol_capped: 503,
  rate_limited: 429,
  enroll_failed: 502,
};

/** Maps the errors of this feature to one shape for the routes. */
export function toConnectError(error: unknown): ConnectError | null {
  if (error instanceof ConnectError) return error;
  if (error instanceof PairingError)
    return new ConnectError(error.code, error.status, error.message);
  if (error instanceof EnrollError) {
    return new ConnectError(error.code, ENROLL_STATUS[error.code], error.message);
  }
  return null;
}

function audit(
  action: Parameters<typeof recordAudit>[0]['action'],
  details: Record<string, unknown>,
): void {
  try {
    withTxn(() => {
      recordAudit({
        action,
        entityId: 'connect',
        entityName: 'FloConnect',
        details,
      });
    });
  } catch (error) {
    console.warn('[Connect] Failed to record audit:', (error as Error)?.message);
  }
}

function requireOnline(): void {
  if (isDemoMode()) throw new ConnectError('offline_mode', 403, 'FloConnect is off in Demo mode');
  try {
    assertOnlineAllowed('FloConnect');
  } catch {
    throw new ConnectError('offline_mode', 409, 'Offline mode is on');
  }
}

export function connectStatus(): ConnectStatus {
  return connectConnector.status();
}

/** Turning it on enrols the store at the chosen server; the connector keeps retrying if that fails. */
export async function setConnectEnabledFlag(enabled: unknown): Promise<ConnectStatus> {
  if (typeof enabled !== 'boolean') {
    throw new ConnectError('bad_request', 400, 'enabled must be a boolean');
  }
  const before = readConnectSettings().enabled;
  if (enabled) {
    requireOnline();
    if (!secureStorageAvailable()) {
      throw new ConnectError(
        'secure_storage_unavailable',
        409,
        'This computer has no secure storage for the FloConnect credential',
      );
    }
  }
  if (before !== enabled) {
    withTxn(() => {
      setConnectEnabled(enabled);
      writeConnectStop(null);
    });
    audit(enabled ? 'connect.enabled' : 'connect.disabled', {});
  }
  clearEnrollFailure();
  connectConnector.settingsChanged();
  if (enabled) await enrollNow().catch(() => undefined);
  connectConnector.settingsChanged();
  return connectStatus();
}

/** A credential belongs to the server that minted it, so a new server means a new store and re-paired phones. */
export async function setConnectServer(input: unknown): Promise<ConnectStatus> {
  const parsed = normalizeServerUrl(typeof input === 'string' ? input : '');
  if (!parsed.ok) {
    throw new ConnectError(
      'invalid_server_url',
      400,
      `The server address is not valid (${parsed.reason})`,
    );
  }
  const before = readConnectSettings();
  if (parsed.origin === before.serverUrl) return connectStatus();
  if (before.enabled) requireOnline();
  withTxn(() => {
    clearConnectEnrollment();
    setConnectServerUrl(parsed.origin);
  });
  forgetEnrollment();
  audit('connect.server_changed', {
    from: before.serverUrl,
    to: parsed.origin,
  });
  connectConnector.settingsChanged();
  if (before.enabled) {
    await enrollNow().catch(() => undefined);
    connectConnector.settingsChanged();
  }
  return connectStatus();
}

export async function openConnectPairing(revokeAll: unknown) {
  const pairing = await connectConnector.openPairing(revokeAll === true);
  if (revokeAll === true) audit('connect.device_revoked', { all: true, via: 'pair_open' });
  return pairing;
}

connectConnector.onQrPaired = (device) => {
  audit('connect.device_paired', {
    device_name: typeof device.name === 'string' ? device.name : undefined,
    platform: typeof device.platform === 'string' ? device.platform : undefined,
    route: 'qr',
  });
};

export async function decideConnectPairing(
  attemptId: unknown,
  approve: unknown,
): Promise<ConnectStatus> {
  if (typeof attemptId !== 'string' || typeof approve !== 'boolean') {
    throw new ConnectError('bad_request', 400, 'attempt_id and approve are required');
  }
  const attempt = connectStatus().attempt;
  await connectConnector.decide(attemptId, approve);
  if (approve) {
    audit('connect.device_paired', {
      device_name: attempt?.device_name,
      platform: attempt?.platform,
    });
  }
  return connectStatus();
}

export function listConnectDevices(): Promise<DeviceInfo[]> {
  return connectConnector.listDevices();
}

export async function revokeConnectDevice(input: {
  deviceId?: unknown;
  all?: unknown;
}): Promise<{ revoked: number }> {
  if (input.all === true) {
    const revoked = await connectConnector.revokeDevice({ all: true });
    audit('connect.device_revoked', { all: true, revoked });
    return { revoked };
  }
  if (typeof input.deviceId !== 'string') {
    throw new ConnectError('bad_request', 400, 'device_id is required');
  }
  const revoked = await connectConnector.revokeDevice({
    deviceId: input.deviceId,
  });
  audit('connect.device_revoked', { device_id: input.deviceId, revoked });
  return { revoked };
}
