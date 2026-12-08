import { app, dialog, powerMonitor, type BrowserWindow } from 'electron';
import log from 'electron-log';
import { createMainThreadHangWatchdog, type MainThreadHangWatchdog } from '../hang-watchdog';
import {
  attachRendererUnresponsiveRecovery,
  buildRendererCrashDialogOptions,
  type RendererUnresponsiveController,
} from '../window-recovery';
import type { OperationFailure } from './operation-failure';

export interface WatchdogRuntimeOptions {
  getSettingValue: (key: string) => string | null;
  isAborted: () => boolean;
  onDiagnostic: (event: Pick<OperationFailure, 'capture_point' | 'outcome' | 'facts'>) => void;
}

export interface WatchdogRuntime {
  start: () => void;
  attachWindow: (win: BrowserWindow) => void;
  buildCrashDialogOptions: (reason: string) => ReturnType<typeof buildRendererCrashDialogOptions>;
  pauseForShutdown: () => void;
  stop: () => Promise<void>;
}

export function createWatchdogRuntime(options: WatchdogRuntimeOptions): WatchdogRuntime {
  let hangWatchdog: MainThreadHangWatchdog | null = null;
  let unresponsiveController: RendererUnresponsiveController | null = null;

  function resolveAppLanguage(): string | null {
    try {
      return options.getSettingValue('language') || app.getLocale();
    } catch {
      try {
        return app.getLocale();
      } catch {
        return null;
      }
    }
  }

  function disposeUnresponsiveController(): void {
    unresponsiveController?.dispose();
    unresponsiveController = null;
  }

  return {
    start() {
      if (hangWatchdog) return;
      hangWatchdog = createMainThreadHangWatchdog({
        powerMonitor,
        log,
        onDiagnostic: options.onDiagnostic,
      });
      hangWatchdog.start();
    },

    attachWindow(win) {
      disposeUnresponsiveController();
      unresponsiveController = attachRendererUnresponsiveRecovery(win, {
        isAborted: options.isAborted,
        getLanguage: resolveAppLanguage,
        powerMonitor,
        showMessageBox: (targetWin, opts) =>
          dialog.showMessageBox(targetWin as BrowserWindow, opts),
        onDiagnostic: options.onDiagnostic,
        log,
      });
    },

    buildCrashDialogOptions(reason) {
      return buildRendererCrashDialogOptions(reason, resolveAppLanguage);
    },

    pauseForShutdown() {
      disposeUnresponsiveController();
      hangWatchdog?.pause('shutdown');
    },

    async stop() {
      disposeUnresponsiveController();
      const active = hangWatchdog;
      hangWatchdog = null;
      if (active) await active.stop();
    },
  };
}
