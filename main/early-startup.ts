/**
 * Must be the first import of the main process: it fixes the data directory, takes
 * the single-instance lock and selects live or Demo mode before anything else runs.
 */
import { app } from 'electron';
import log from 'electron-log/main';
import * as os from 'node:os';
import * as path from 'node:path';
import { installDemoNetworkGuard } from './demo/network-guard';
import { applyStartupMode } from './demo/startup';
import { getSingleInstanceLockData } from './window-options';

if (process.env.FLO_E2E_USER_DATA_DIR) {
  // Use isolated profile directory in E2E tests.
  app.setPath('userData', path.resolve(process.env.FLO_E2E_USER_DATA_DIR));
} else if (process.platform === 'linux') {
  // Set explicit paths on Linux to avoid temporary mount directories.
  app.name = 'flo-desktop';
  app.setPath('userData', path.join(os.homedir(), '.config', 'flo-desktop'));
}

// Locked on the live directory in both modes, so only one instance runs.
export const gotSingleInstanceLock = app.requestSingleInstanceLock(getSingleInstanceLockData());
if (!gotSingleInstanceLock) {
  console.log('[Lock] Another instance is already running. Quitting.');
  app.quit();
  process.exit(0);
}

const startup = applyStartupMode(app, process.argv);
if (startup.demoDirectory) {
  const logFile = path.join(startup.demoDirectory, 'logs', 'main.log');
  log.transports.file.resolvePathFn = () => logFile;
  installDemoNetworkGuard();
}
