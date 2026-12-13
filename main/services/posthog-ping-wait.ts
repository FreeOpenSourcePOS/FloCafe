/**
 * The launch ping runs at telemetry start, a few seconds before the startup update check. It waits
 * once for that check, so a store that restarts every day still reports a real status instead of
 * `not-checked-yet`. A check that never answers costs one wait and cannot hold the ping back.
 */

import { getSettingValue } from '../db';
import { AUTO_UPDATE_CHECK_SETTING_KEY, parseStoredAutoUpdateCheckEnabled } from '../update-state';

export const UPDATE_STATUS_WAIT_MS = 60_000;

let timer: ReturnType<typeof setTimeout> | null = null;

/** True when this install checks for updates by itself, so a status is coming. */
export function updateCheckIsAutomatic(): boolean {
  return parseStoredAutoUpdateCheckEnabled(getSettingValue(AUTO_UPDATE_CHECK_SETTING_KEY));
}

/** Runs `run` once, one bounded wait from now. A second call while a wait is pending does nothing. */
export function waitForUpdateCheck(run: () => void): void {
  if (timer) return;
  timer = setTimeout(() => {
    timer = null;
    run();
  }, UPDATE_STATUS_WAIT_MS);
  timer.unref();
}

export function clearUpdateWait(): void {
  if (!timer) return;
  clearTimeout(timer);
  timer = null;
}
