/** Chooses the environment before any module reads a path. */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { modeEvent, readMarker, removeDemoData, resetDemoData, writeMarker } from './marker';
import { activateDemoRuntime, demoDirectory } from './runtime';

/** Documented escape hatch: start in live mode whatever the marker says. */
export const LIVE_FLAG = '--live';

export type StartupApp = {
  getPath(name: 'userData'): string;
  setPath(name: 'userData', value: string): void;
  setAppLogsPath?(value: string): void;
};

/**
 * Call after the single-instance lock is held on the live directory, so that a
 * live and a demo instance can never run together.
 */
export function applyStartupMode(
  app: StartupApp,
  argv: readonly string[],
): { demo: boolean; demoDirectory: string | null } {
  const realDirectory = app.getPath('userData');
  const marker = readMarker(realDirectory);
  let changed = false;

  if (argv.includes(LIVE_FLAG) && marker.mode === 'demo') {
    marker.mode = 'live';
    marker.pending = null;
    marker.events.push(modeEvent('exited', 'command_line'));
    changed = true;
  }
  if (marker.pending === 'delete' && marker.mode === 'live') {
    removeDemoData(realDirectory);
    marker.pending = null;
    changed = true;
  }
  if (marker.pending === 'reset') {
    if (marker.mode === 'demo') {
      resetDemoData(realDirectory);
    }
    marker.pending = null;
    changed = true;
  }
  if (changed) writeMarker(realDirectory, marker);
  if (marker.mode !== 'demo') return { demo: false, demoDirectory: null };

  const directory = demoDirectory(realDirectory);
  fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
  app.setPath('userData', directory);
  app.setAppLogsPath?.(path.join(directory, 'logs'));
  activateDemoRuntime(realDirectory);
  return { demo: true, demoDirectory: directory };
}

/** After a failed demo start the next launch is live, so a broken demo cannot loop. */
export function fallBackToLive(realDirectory: string): void {
  const marker = readMarker(realDirectory);
  marker.mode = 'live';
  marker.pending = null;
  marker.events.push(modeEvent('exited', 'startup_failure'));
  writeMarker(realDirectory, marker);
}

/** Arguments for a mode-switch restart: neither the escape hatch nor recovery flags carry over. */
export function modeSwitchArguments(
  argv: readonly string[],
  dropFlags: readonly string[],
): string[] {
  return argv.filter((value) => value !== LIVE_FLAG && !dropFlags.includes(value));
}
