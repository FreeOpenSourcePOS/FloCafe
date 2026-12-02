import { getSettingValue } from '../db';
import { isDemoMode } from '../demo/runtime';

export const OFFLINE_MODE_SETTING = 'offline_mode';

export class OfflineModeError extends Error {
  readonly code = 'offline_mode';

  constructor(feature: string) {
    super(`${feature} is unavailable while Offline mode is on`);
    this.name = 'OfflineModeError';
  }
}

/** True when the owner switched every optional outbound connection off. */
export function isOfflineMode(): boolean {
  if (process.env.FLO_MATRIX_OFFLINE === '1' || isDemoMode()) return true;
  try {
    return getSettingValue(OFFLINE_MODE_SETTING) === 'true';
  } catch {
    return false;
  }
}

const enabledListeners = new Set<() => void>();
const disabledListeners = new Set<() => void>();
let offlineAbortController = new AbortController();

/** AbortSignal that aborts whenever the owner switches Offline mode on. */
export function getOfflineModeAbortSignal(): AbortSignal {
  if (isOfflineMode()) {
    return AbortSignal.abort(new OfflineModeError('Network request'));
  }
  return offlineAbortController.signal;
}

/** Runs `listener` whenever the owner switches Offline mode on, so live connections can close. */
export function onOfflineModeEnabled(listener: () => void): () => void {
  enabledListeners.add(listener);
  return () => {
    enabledListeners.delete(listener);
  };
}

/** Runs `listener` whenever the owner switches Offline mode off, so services can reconnect. */
export function onOfflineModeDisabled(listener: () => void): () => void {
  disabledListeners.add(listener);
  return () => {
    disabledListeners.delete(listener);
  };
}

export function notifyOfflineModeEnabled(): void {
  offlineAbortController.abort(new OfflineModeError('Network request'));
  offlineAbortController = new AbortController();
  for (const listener of enabledListeners) {
    try {
      listener();
    } catch (error) {
      console.error('[OfflineMode] Listener failed:', error);
    }
  }
}

export function notifyOfflineModeDisabled(): void {
  for (const listener of disabledListeners) {
    try {
      listener();
    } catch (error) {
      console.error('[OfflineMode] Listener failed:', error);
    }
  }
}

export function assertOnlineAllowed(feature: string): void {
  if (isOfflineMode()) throw new OfflineModeError(feature);
}
