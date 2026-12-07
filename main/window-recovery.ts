/**
 * Main-window failed-load, unresponsive-renderer, and crash-dialog recovery.
 *
 * Failed-load recovery destroys the failed window before its replacement exists -
 * the only way to reuse Electron's persisted window name. Destroying the last
 * window raises `window-all-closed`, so the replacement flag has to be set before
 * the destroy or Windows/Linux quit the app mid-recovery.
 */

import { performance } from 'node:perf_hooks';
import { classifyStallDurationBucket, type PowerMonitorLike } from './hang-watchdog';
import type { RendererUnresponsiveResolution, StallDurationBucket } from './lib/operation-failure';
import { getRecoveryMessages } from './recovery-messages';

export const DEFAULT_UNRESPONSIVE_PROMPT_THRESHOLD_MS = 10_000;

export interface RecoverableWindow {
  isDestroyed(): boolean;
  destroy(): void;
}

export interface UnresponsiveWebContentsLike {
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  removeListener?(event: string, listener: (...args: unknown[]) => void): unknown;
  off?(event: string, listener: (...args: unknown[]) => void): unknown;
  reload(): void;
}

export interface UnresponsiveWindowLike {
  isDestroyed(): boolean;
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  removeListener?(event: string, listener: (...args: unknown[]) => void): unknown;
  off?(event: string, listener: (...args: unknown[]) => void): unknown;
  webContents: UnresponsiveWebContentsLike;
}

export interface RecoveryMessageBoxOptions {
  type: 'warning' | 'error';
  title: string;
  message: string;
  detail: string;
  buttons: string[];
  defaultId?: number;
  cancelId?: number;
  noLink?: boolean;
  signal?: AbortSignal;
}

export interface RendererUnresponsiveDiagnostic {
  capture_point: 'fc.electron.renderer.unresponsive';
  outcome: 'unknown';
  facts: {
    duration_bucket: StallDurationBucket;
    resolution: RendererUnresponsiveResolution;
  };
}

export interface RendererUnresponsiveRecoveryOptions {
  thresholdMs?: number;
  isAborted?: () => boolean;
  getLanguage?: () => string | null | undefined;
  powerMonitor?: PowerMonitorLike | null;
  nowMs?: () => number;
  showMessageBox: (
    window: UnresponsiveWindowLike,
    options: RecoveryMessageBoxOptions,
  ) => Promise<{ response: number }>;
  onDiagnostic?: (event: RendererUnresponsiveDiagnostic, durationMs: number) => void;
  log?: {
    info?(...args: unknown[]): void;
    warn(...args: unknown[]): void;
    error(...args: unknown[]): void;
  };
}

export interface RendererUnresponsiveController {
  dispose(): void;
  isUnresponsive(): boolean;
  isDialogOpen(): boolean;
}

/** Builds localized dialog options for `render-process-gone` with safe English fallback. */
export function buildRendererCrashDialogOptions(
  reason: string,
  languageOrGetter?: string | null | (() => string | null | undefined),
): RecoveryMessageBoxOptions {
  const strings = getRecoveryMessages(languageOrGetter);
  return {
    type: 'error',
    title: strings.crashTitle,
    message: strings.crashMessage,
    detail: `${strings.crashDetailLabel}: ${reason}`,
    buttons: [strings.crashOkButton],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
  };
}

function detachEvent(
  emitter: {
    removeListener?(event: string, listener: (...args: unknown[]) => void): unknown;
    off?(event: string, listener: (...args: unknown[]) => void): unknown;
  },
  event: string,
  listener: (...args: unknown[]) => void,
): void {
  if (typeof emitter.removeListener === 'function') {
    emitter.removeListener(event, listener);
  } else if (typeof emitter.off === 'function') {
    emitter.off(event, listener);
  }
}

/**
 * Tracks renderer `unresponsive` / `responsive` transitions, records zero-PII stall
 * duration telemetry, and offers a non-destructive localized Wait / Reload Screen prompt
 * after sustained unresponsiveness while keeping the `:3001` backend and active shift intact.
 */
export function attachRendererUnresponsiveRecovery(
  window: UnresponsiveWindowLike,
  options: RendererUnresponsiveRecoveryOptions,
): RendererUnresponsiveController {
  const thresholdMs = options.thresholdMs ?? DEFAULT_UNRESPONSIVE_PROMPT_THRESHOLD_MS;
  const isAborted = options.isAborted ?? (() => false);
  const nowMs = options.nowMs ?? (() => performance.now());
  const powerMonitor = options.powerMonitor ?? null;
  const activePauseReasons = new Set<string>();

  let rendererUnresponsive = false;
  let unresponsiveSince: number | null = null;
  let promptTimer: ReturnType<typeof setTimeout> | null = null;
  let dialogOpen = false;
  let hangEpisode = 0;
  let activePromptAbort: AbortController | null = null;
  let disposed = false;

  const clearPromptTimer = (): void => {
    if (promptTimer) {
      clearTimeout(promptTimer);
      promptTimer = null;
    }
  };

  const invalidateActivePrompt = (): void => {
    hangEpisode += 1;
    const pending = activePromptAbort;
    activePromptAbort = null;
    pending?.abort();
  };

  const isSuspended = (): boolean => activePauseReasons.size > 0;

  const emitDiagnostic = (durationMs: number, resolution: RendererUnresponsiveResolution): void => {
    const rounded = Math.max(0, Math.round(durationMs));
    const durationBucket = classifyStallDurationBucket(rounded);
    options.log?.warn(
      `[Window] Renderer unresponsive (resolution=${resolution}, durationMs=${rounded}, bucket=${durationBucket})`,
    );
    options.onDiagnostic?.(
      {
        capture_point: 'fc.electron.renderer.unresponsive',
        outcome: 'unknown',
        facts: {
          duration_bucket: durationBucket,
          resolution,
        },
      },
      rounded,
    );
  };

  const armPromptTimer = (): void => {
    if (
      promptTimer ||
      dialogOpen ||
      disposed ||
      !rendererUnresponsive ||
      isAborted() ||
      isSuspended()
    ) {
      return;
    }
    promptTimer = setTimeout(() => {
      promptTimer = null;
      void showRecoveryPrompt();
    }, thresholdMs);
    promptTimer.unref?.();
  };

  const showRecoveryPrompt = async (): Promise<void> => {
    if (
      disposed ||
      isAborted() ||
      isSuspended() ||
      dialogOpen ||
      !rendererUnresponsive ||
      unresponsiveSince === null ||
      window.isDestroyed()
    ) {
      return;
    }

    const episode = hangEpisode;
    const abortController = new AbortController();
    activePromptAbort = abortController;
    dialogOpen = true;
    const strings = getRecoveryMessages(options.getLanguage);
    try {
      const { response } = await options.showMessageBox(window, {
        type: 'warning',
        title: strings.unresponsiveTitle,
        message: strings.unresponsiveMessage,
        detail: strings.unresponsiveDetail,
        buttons: [strings.waitButton, strings.reloadScreenButton],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
        signal: abortController.signal,
      });
      dialogOpen = false;
      if (activePromptAbort === abortController) activePromptAbort = null;

      if (
        disposed ||
        isAborted() ||
        window.isDestroyed() ||
        episode !== hangEpisode ||
        abortController.signal.aborted ||
        !rendererUnresponsive ||
        isSuspended()
      ) {
        return;
      }

      const activeElapsedMs =
        unresponsiveSince !== null ? Math.max(0, nowMs() - unresponsiveSince) : null;
      if (activeElapsedMs === null) return;

      if (response === 1) {
        clearPromptTimer();
        emitDiagnostic(activeElapsedMs, 'reload');
        // Keep recovery active until responsive or did-finish-load confirms the reload succeeded.
        unresponsiveSince = nowMs();
        try {
          window.webContents.reload();
        } catch (error) {
          options.log?.error('[Window] Renderer reload after unresponsive prompt failed:', error);
        }
        if (rendererUnresponsive && !disposed && !isAborted() && !isSuspended()) {
          armPromptTimer();
        }
        return;
      }

      emitDiagnostic(activeElapsedMs, 'wait');
      armPromptTimer();
    } catch (error) {
      dialogOpen = false;
      if (activePromptAbort === abortController) activePromptAbort = null;
      if (!abortController.signal.aborted) {
        options.log?.error('[Window] Unresponsive recovery dialog failed:', error);
      }
      if (
        episode === hangEpisode &&
        rendererUnresponsive &&
        !isSuspended() &&
        !disposed &&
        !isAborted() &&
        !window.isDestroyed()
      ) {
        armPromptTimer();
      }
    } finally {
      dialogOpen = false;
      if (activePromptAbort === abortController) activePromptAbort = null;
    }
  };

  const onUnresponsive = (): void => {
    if (disposed || isAborted() || window.isDestroyed()) return;
    rendererUnresponsive = true;
    if (isSuspended()) return;
    if (unresponsiveSince === null) {
      unresponsiveSince = nowMs();
    }
    armPromptTimer();
  };

  const onResponsive = (): void => {
    clearPromptTimer();
    invalidateActivePrompt();
    rendererUnresponsive = false;
    if (unresponsiveSince === null) return;
    const durationMs = Math.max(0, nowMs() - unresponsiveSince);
    unresponsiveSince = null;
    if (!disposed && !isAborted() && !isSuspended()) {
      emitDiagnostic(durationMs, 'recovered');
    }
  };

  const onDidFinishLoad = (): void => {
    if (!rendererUnresponsive && !dialogOpen && !promptTimer) return;
    clearPromptTimer();
    invalidateActivePrompt();
    rendererUnresponsive = false;
    unresponsiveSince = null;
  };

  const pauseForPowerEvent = (reason: string): void => {
    activePauseReasons.add(reason);
    clearPromptTimer();
    invalidateActivePrompt();
    unresponsiveSince = null;
  };

  const resumeFromPowerEvent = (reason: string): void => {
    activePauseReasons.delete(reason);
    if (
      !isSuspended() &&
      rendererUnresponsive &&
      !disposed &&
      !isAborted() &&
      !window.isDestroyed()
    ) {
      unresponsiveSince = nowMs();
      armPromptTimer();
    }
  };

  const onSuspend = (): void => pauseForPowerEvent('suspend');
  const onResume = (): void => resumeFromPowerEvent('suspend');
  const onLockScreen = (): void => pauseForPowerEvent('lock-screen');
  const onUnlockScreen = (): void => resumeFromPowerEvent('lock-screen');

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    clearPromptTimer();
    invalidateActivePrompt();
    rendererUnresponsive = false;
    unresponsiveSince = null;
    try {
      detachEvent(window.webContents, 'unresponsive', onUnresponsive);
      detachEvent(window.webContents, 'responsive', onResponsive);
      detachEvent(window.webContents, 'did-finish-load', onDidFinishLoad);
      detachEvent(window.webContents, 'render-process-gone', dispose);
      detachEvent(window, 'closed', dispose);
    } catch {
      // Ignore listener teardown on an already-destroyed window.
    }
    if (powerMonitor) {
      detachEvent(powerMonitor, 'suspend', onSuspend);
      detachEvent(powerMonitor, 'resume', onResume);
      detachEvent(powerMonitor, 'lock-screen', onLockScreen);
      detachEvent(powerMonitor, 'unlock-screen', onUnlockScreen);
    }
  };

  window.webContents.on('unresponsive', onUnresponsive);
  window.webContents.on('responsive', onResponsive);
  window.webContents.on('did-finish-load', onDidFinishLoad);
  window.webContents.on('render-process-gone', dispose);
  window.on('closed', dispose);

  if (powerMonitor) {
    powerMonitor.on('suspend', onSuspend);
    powerMonitor.on('resume', onResume);
    powerMonitor.on('lock-screen', onLockScreen);
    powerMonitor.on('unlock-screen', onUnlockScreen);
  }

  return {
    dispose,
    isUnresponsive: () => rendererUnresponsive,
    isDialogOpen: () => dialogOpen,
  };
}

export interface FailedWindowRecoveryOptions {
  getMainWindow: () => RecoverableWindow | null;
  /** True when a quit or shutdown already owns the lifecycle. */
  isAborted: () => boolean;
  /** False when runtime services are down, so relaunching is the only recovery. */
  isRuntimeHealthy: () => boolean;
  requestRelaunch: (reason: string) => void;
  createWindow: () => void;
  logError?: (message: string, error: unknown) => void;
}

export interface FailedWindowRecovery {
  /** True while a failed window is being replaced. */
  isReplacingWindow(): boolean;
  /** Runs `work` with the all-closed quit suppressed, restoring the prior state. */
  suppressAllClosedQuit<T>(work: () => T): T;
  /** Re-arms in-place recovery after a window loaded successfully. */
  markLoadSucceeded(): void;
  recover(failedWindow: RecoverableWindow): void;
}

/** Windows/Linux quit on the last closed window; macOS keeps the app alive. */
export function shouldQuitOnAllWindowsClosed(
  platform: string,
  replacingWindow: boolean,
  runtimeStarting = false,
): boolean {
  return platform !== 'darwin' && !replacingWindow && !runtimeStarting;
}

export function createFailedWindowRecovery(
  options: FailedWindowRecoveryOptions,
): FailedWindowRecovery {
  let recoveryAttempted = false;
  let replacingWindow = false;

  const suppressAllClosedQuit = <T>(work: () => T): T => {
    const previous = replacingWindow;
    replacingWindow = true;
    try {
      return work();
    } finally {
      replacingWindow = previous;
    }
  };

  const recover = (failedWindow: RecoverableWindow): void => {
    if (options.isAborted()) return;
    if (options.getMainWindow() !== failedWindow) return;
    if (!options.isRuntimeHealthy()) {
      options.requestRelaunch('window-load-retry-exhausted');
      return;
    }
    if (recoveryAttempted) {
      options.requestRelaunch('window-load-recovery-failed');
      return;
    }
    recoveryAttempted = true;
    suppressAllClosedQuit(() => {
      try {
        if (!failedWindow.isDestroyed()) failedWindow.destroy();
        options.createWindow();
      } catch (error) {
        options.logError?.('[Window] Window recreation failed:', error);
        options.requestRelaunch('window-load-recovery-create-failed');
      }
    });
  };

  return {
    isReplacingWindow: () => replacingWindow,
    suppressAllClosedQuit,
    markLoadSucceeded: () => {
      recoveryAttempted = false;
    },
    recover,
  };
}
