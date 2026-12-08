/**
 * Main-thread hang watchdog and event-loop stall probe.
 *
 * Combines a lightweight worker_threads heartbeat over a SharedArrayBuffer with
 * Node's perf_hooks.monitorEventLoopDelay() histogram. OS sleep/wake and screen
 * lock pause detection cleanly so lid-sleep never triggers false hang alerts.
 */

import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import { Worker } from 'node:worker_threads';
import type { MainStallSource, StallDurationBucket } from './lib/operation-failure';

type EventLoopHistogram = ReturnType<typeof monitorEventLoopDelay>;

export const DEFAULT_STALL_THRESHOLD_MS = 2_000;
export const DEFAULT_HEARTBEAT_INTERVAL_MS = 250;
export const DEFAULT_WORKER_CHECK_INTERVAL_MS = 250;
export const DEFAULT_EVENT_LOOP_PROBE_INTERVAL_MS = 5_000;
export const DEFAULT_RESUME_GRACE_MS = 3_000;

const SEQ_INDEX = 0;
const PAUSED_INDEX = 1;
const STOP_INDEX = 2;
const LAST_GAP_MS_INDEX = 3;
const WORKER_SEQ_INDEX = 4;

export interface PowerMonitorLike {
  on(event: string, listener: () => void): unknown;
  removeListener?(event: string, listener: () => void): unknown;
  off?(event: string, listener: () => void): unknown;
}

export interface WatchdogLogger {
  info?(...args: unknown[]): void;
  warn(...args: unknown[]): void;
}

export interface MainThreadStallDiagnostic {
  capture_point: 'fc.electron.main.stall';
  outcome: 'unknown';
  facts: {
    duration_bucket: StallDurationBucket;
    source: MainStallSource;
  };
}

export interface MainThreadHangWatchdogOptions {
  stallThresholdMs?: number;
  heartbeatIntervalMs?: number;
  workerCheckIntervalMs?: number;
  eventLoopProbeIntervalMs?: number;
  resumeGraceMs?: number;
  sleepJumpThresholdMs?: number;
  enableWorker?: boolean;
  enableEventLoopProbe?: boolean;
  powerMonitor?: PowerMonitorLike | null;
  nowMs?: () => number;
  onDiagnostic?: (event: MainThreadStallDiagnostic, durationMs: number) => void;
  onStallDetected?: (elapsedMs: number) => void;
  log?: WatchdogLogger;
}

export interface MainThreadHangWatchdog {
  start(): void;
  pause(reason?: string): void;
  resume(reason?: string): void;
  isPaused(): boolean;
  isRunning(): boolean;
  stop(): Promise<void>;
  recordSampledStall(durationMs: number, source: MainStallSource): boolean;
}

/** Maps a stall duration in milliseconds to a bounded diagnostic bucket (zero PII, low cardinality). */
export function classifyStallDurationBucket(durationMs: number): StallDurationBucket {
  if (!Number.isFinite(durationMs) || durationMs < 2_000) return 'under_2s';
  if (durationMs < 5_000) return '2s_5s';
  if (durationMs < 10_000) return '5s_10s';
  if (durationMs < 30_000) return '10s_30s';
  return '30s_plus';
}

interface WorkerMessage {
  type: 'stall-detected' | 'stall-recovered' | 'sleep-jump';
  elapsedMs?: number;
  durationMs?: number;
  tickDeltaMs?: number;
}

// Inline CommonJS worker script so packaged asar builds require no extra unpacked files.
const WATCHDOG_WORKER_SOURCE = `'use strict';
const { parentPort, workerData } = require('node:worker_threads');
const { performance } = require('node:perf_hooks');

const SEQ_INDEX = 0;
const PAUSED_INDEX = 1;
const STOP_INDEX = 2;
const LAST_GAP_MS_INDEX = 3;
const WORKER_SEQ_INDEX = 4;

const shared = new Int32Array(workerData.buffer);
const heartbeatIntervalMs = Math.max(0, workerData.heartbeatIntervalMs || 0);
const checkIntervalMs = workerData.checkIntervalMs;
const stallThresholdMs = workerData.stallThresholdMs;
const sleepJumpThresholdMs = workerData.sleepJumpThresholdMs;

let lastSeenSeq = Atomics.load(shared, SEQ_INDEX);
let lastProgressAt = performance.now();
let lastTickAt = lastProgressAt;
let stallActive = false;
let stallStartAt = 0;

const timer = setInterval(() => {
  if (Atomics.load(shared, STOP_INDEX) !== 0) {
    clearInterval(timer);
    return;
  }

  const now = performance.now();
  const tickDelta = now - lastTickAt;
  lastTickAt = now;

  const seq = Atomics.load(shared, SEQ_INDEX);
  const paused = Atomics.load(shared, PAUSED_INDEX) !== 0;

  // If the worker itself was frozen alongside the main thread, treat it as OS sleep/suspension.
  if (paused || tickDelta > sleepJumpThresholdMs) {
    Atomics.store(shared, LAST_GAP_MS_INDEX, 0);
    lastSeenSeq = seq;
    lastProgressAt = now;
    stallActive = false;
    stallStartAt = 0;
    if (!paused && tickDelta > sleepJumpThresholdMs) {
      Atomics.store(shared, PAUSED_INDEX, 1);
      if (parentPort) {
        parentPort.postMessage({ type: 'sleep-jump', tickDeltaMs: Math.round(tickDelta) });
      }
    }
    return;
  }

  Atomics.add(shared, WORKER_SEQ_INDEX, 1);

  if (seq !== lastSeenSeq) {
    const reportedGapMs = Atomics.exchange(shared, LAST_GAP_MS_INDEX, 0);
    const rawDurationMs =
      reportedGapMs > 0
        ? reportedGapMs
        : stallActive
          ? Math.round(now - stallStartAt)
          : 0;
    const durationMs = Math.max(0, rawDurationMs - heartbeatIntervalMs);
    const wasStallActive = stallActive;
    stallActive = false;
    stallStartAt = 0;
    if ((wasStallActive || reportedGapMs > 0) && durationMs > stallThresholdMs && parentPort) {
      parentPort.postMessage({ type: 'stall-recovered', durationMs });
    }
    lastSeenSeq = seq;
    lastProgressAt = now;
    return;
  }

  const overdueMs = Math.round(now - lastProgressAt - heartbeatIntervalMs);
  if (!stallActive && overdueMs > stallThresholdMs) {
    stallActive = true;
    stallStartAt = lastProgressAt;
    if (parentPort) {
      parentPort.postMessage({ type: 'stall-detected', elapsedMs: overdueMs });
    }
  }
}, checkIntervalMs);
`;

function detachListener(emitter: PowerMonitorLike, event: string, listener: () => void): void {
  if (typeof emitter.removeListener === 'function') {
    emitter.removeListener(event, listener);
  } else if (typeof emitter.off === 'function') {
    emitter.off(event, listener);
  }
}

export function createMainThreadHangWatchdog(
  options: MainThreadHangWatchdogOptions = {},
): MainThreadHangWatchdog {
  const stallThresholdMs = options.stallThresholdMs ?? DEFAULT_STALL_THRESHOLD_MS;
  const heartbeatIntervalMs = options.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS;
  const workerCheckIntervalMs = options.workerCheckIntervalMs ?? DEFAULT_WORKER_CHECK_INTERVAL_MS;
  const eventLoopProbeIntervalMs =
    options.eventLoopProbeIntervalMs ?? DEFAULT_EVENT_LOOP_PROBE_INTERVAL_MS;
  const resumeGraceMs = options.resumeGraceMs ?? DEFAULT_RESUME_GRACE_MS;
  const sleepJumpThresholdMs =
    options.sleepJumpThresholdMs ?? Math.max(workerCheckIntervalMs * 4, 3_000);
  const enableWorker = options.enableWorker ?? true;
  const enableEventLoopProbe = options.enableEventLoopProbe ?? true;
  const nowMs = options.nowMs ?? (() => performance.now());
  const powerMonitor = options.powerMonitor ?? null;
  const logger = options.log;

  const sharedBuffer = new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT * 5);
  const shared = new Int32Array(sharedBuffer);
  const activePauseReasons = new Set<string>();

  let running = false;
  let stopped = false;
  let resumeGraceUntil = 0;
  let lastHeartbeatReportAt = -Infinity;
  let lastEventLoopReportAt = -Infinity;
  let lastHeartbeatAt = nowMs();
  let lastProbeAt = nowMs();
  let lastHeartbeatWorkerSeq = 0;
  let lastProbeWorkerSeq = 0;
  let worker: Worker | null = null;
  let histogram: EventLoopHistogram | null = null;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  let probeTimer: ReturnType<typeof setInterval> | null = null;
  let resumeGraceTimer: ReturnType<typeof setTimeout> | null = null;
  let powerMonitorAttached = false;

  const isPaused = (): boolean => activePauseReasons.size > 0;

  const recordHeartbeatGap = (gapMs: number): void => {
    const clampedGapMs = Math.min(Math.max(0, gapMs), 0x7fffffff);
    let prev = Atomics.load(shared, LAST_GAP_MS_INDEX);
    while (clampedGapMs > prev) {
      const witnessed = Atomics.compareExchange(shared, LAST_GAP_MS_INDEX, prev, clampedGapMs);
      if (witnessed === prev) break;
      prev = witnessed;
    }
  };

  const clearResumeGraceTimer = (): void => {
    if (resumeGraceTimer) {
      clearTimeout(resumeGraceTimer);
      resumeGraceTimer = null;
    }
  };

  const resetEventLoopHistogram = (): void => {
    if (!histogram) return;
    try {
      histogram.reset();
    } catch {
      // Histogram may already be disposed.
    }
  };

  const enableEventLoopHistogram = (): void => {
    if (!histogram) return;
    try {
      histogram.enable();
    } catch {
      // Histogram may already be disposed.
    }
  };

  const disableAndResetEventLoopHistogram = (): void => {
    if (!histogram) return;
    try {
      histogram.disable();
      histogram.reset();
    } catch {
      // Ignore histogram teardown races.
    }
  };

  const syncTimerBaselines = (): void => {
    const current = nowMs();
    const workerSeq = Atomics.load(shared, WORKER_SEQ_INDEX);
    lastHeartbeatAt = current;
    lastProbeAt = current;
    lastHeartbeatWorkerSeq = workerSeq;
    lastProbeWorkerSeq = workerSeq;
  };

  const isLikelySleepJump = (
    elapsedMs: number,
    expectedIntervalMs: number,
    prevWorkerSeq: number,
  ): boolean => {
    if (elapsedMs <= expectedIntervalMs + sleepJumpThresholdMs) return false;
    if (worker) {
      // During a genuine main-thread hang, the worker ticks continuously; during OS sleep, both freeze.
      const workerTicks = Math.max(0, (Atomics.load(shared, WORKER_SEQ_INDEX) - prevWorkerSeq) | 0);
      const unaccountedMs = elapsedMs - workerTicks * workerCheckIntervalMs;
      return unaccountedMs > sleepJumpThresholdMs;
    }
    return true;
  };

  const enterResumeGraceWindow = (): void => {
    clearResumeGraceTimer();
    const graceEnd = nowMs() + resumeGraceMs;
    if (graceEnd > resumeGraceUntil) resumeGraceUntil = graceEnd;
    syncTimerBaselines();
    Atomics.store(shared, LAST_GAP_MS_INDEX, 0);

    if (resumeGraceMs <= 0) {
      if (!isPaused() && running && !stopped) {
        Atomics.add(shared, SEQ_INDEX, 1);
        resetEventLoopHistogram();
        enableEventLoopHistogram();
        Atomics.store(shared, PAUSED_INDEX, 0);
      }
      return;
    }

    Atomics.store(shared, PAUSED_INDEX, 1);
    disableAndResetEventLoopHistogram();

    resumeGraceTimer = setTimeout(() => {
      resumeGraceTimer = null;
      if (stopped || !running || isPaused()) return;
      syncTimerBaselines();
      Atomics.store(shared, LAST_GAP_MS_INDEX, 0);
      Atomics.add(shared, SEQ_INDEX, 1);
      resetEventLoopHistogram();
      enableEventLoopHistogram();
      Atomics.store(shared, PAUSED_INDEX, 0);
    }, resumeGraceMs);
    resumeGraceTimer.unref?.();
  };

  const recordSampledStall = (durationMs: number, source: MainStallSource): boolean => {
    if (!running || stopped || isPaused()) return false;
    const currentNow = nowMs();
    if (currentNow < resumeGraceUntil) return false;
    if (!Number.isFinite(durationMs) || durationMs <= stallThresholdMs) return false;

    const roundedDurationMs = Math.round(durationMs);
    if (source === 'heartbeat') {
      if (currentNow - lastEventLoopReportAt < stallThresholdMs) {
        return false;
      }
      lastHeartbeatReportAt = currentNow;
      resetEventLoopHistogram();
    } else {
      if (currentNow - lastHeartbeatReportAt < stallThresholdMs) {
        return false;
      }
      lastEventLoopReportAt = currentNow;
    }

    const durationBucket = classifyStallDurationBucket(roundedDurationMs);
    const diagnostic: MainThreadStallDiagnostic = {
      capture_point: 'fc.electron.main.stall',
      outcome: 'unknown',
      facts: {
        duration_bucket: durationBucket,
        source,
      },
    };
    logger?.warn(
      `[Watchdog] Main thread stall recovered (source=${source}, durationMs=${roundedDurationMs}, bucket=${durationBucket})`,
    );
    options.onDiagnostic?.(diagnostic, roundedDurationMs);
    return true;
  };

  const pause = (reason = 'manual'): void => {
    activePauseReasons.add(reason);
    clearResumeGraceTimer();
    syncTimerBaselines();
    Atomics.store(shared, PAUSED_INDEX, 1);
    Atomics.store(shared, LAST_GAP_MS_INDEX, 0);
    disableAndResetEventLoopHistogram();
  };

  const resume = (reason = 'manual'): void => {
    activePauseReasons.delete(reason);
    if (isPaused() || !running || stopped) return;
    enterResumeGraceWindow();
  };

  const onSuspend = (): void => pause('suspend');
  const onResume = (): void => resume('suspend');
  const onLockScreen = (): void => pause('lock-screen');
  const onUnlockScreen = (): void => resume('lock-screen');
  const onShutdown = (): void => pause('shutdown');

  const attachPowerMonitor = (): void => {
    if (!powerMonitor || powerMonitorAttached) return;
    powerMonitor.on('suspend', onSuspend);
    powerMonitor.on('resume', onResume);
    powerMonitor.on('lock-screen', onLockScreen);
    powerMonitor.on('unlock-screen', onUnlockScreen);
    powerMonitor.on('shutdown', onShutdown);
    powerMonitorAttached = true;
  };

  const detachPowerMonitor = (): void => {
    if (!powerMonitor || !powerMonitorAttached) return;
    detachListener(powerMonitor, 'suspend', onSuspend);
    detachListener(powerMonitor, 'resume', onResume);
    detachListener(powerMonitor, 'lock-screen', onLockScreen);
    detachListener(powerMonitor, 'unlock-screen', onUnlockScreen);
    detachListener(powerMonitor, 'shutdown', onShutdown);
    powerMonitorAttached = false;
  };

  const start = (): void => {
    if (running || stopped) return;
    running = true;
    Atomics.store(shared, STOP_INDEX, 0);
    Atomics.store(shared, PAUSED_INDEX, isPaused() ? 1 : 0);
    Atomics.store(shared, LAST_GAP_MS_INDEX, 0);
    Atomics.store(shared, WORKER_SEQ_INDEX, 0);
    Atomics.add(shared, SEQ_INDEX, 1);
    syncTimerBaselines();

    attachPowerMonitor();

    heartbeatTimer = setInterval(() => {
      const tickNow = nowMs();
      const workerSeq = Atomics.load(shared, WORKER_SEQ_INDEX);
      if (stopped || isPaused() || Atomics.load(shared, PAUSED_INDEX) !== 0) {
        lastHeartbeatAt = tickNow;
        lastHeartbeatWorkerSeq = workerSeq;
        return;
      }
      const gapMs = Math.max(0, Math.round(tickNow - lastHeartbeatAt));
      const prevWorkerSeq = lastHeartbeatWorkerSeq;
      lastHeartbeatAt = tickNow;
      lastHeartbeatWorkerSeq = workerSeq;
      if (isLikelySleepJump(gapMs, heartbeatIntervalMs, prevWorkerSeq)) {
        enterResumeGraceWindow();
        return;
      }
      recordHeartbeatGap(gapMs);
      Atomics.add(shared, SEQ_INDEX, 1);
    }, heartbeatIntervalMs);
    heartbeatTimer.unref?.();

    if (enableEventLoopProbe) {
      try {
        histogram = monitorEventLoopDelay({ resolution: 20 });
        if (!isPaused()) enableEventLoopHistogram();
        probeTimer = setInterval(() => {
          if (!histogram) return;
          const probeNow = nowMs();
          const workerSeq = Atomics.load(shared, WORKER_SEQ_INDEX);
          const probeElapsed = Math.max(0, probeNow - lastProbeAt);
          const prevWorkerSeq = lastProbeWorkerSeq;
          lastProbeAt = probeNow;
          lastProbeWorkerSeq = workerSeq;
          const maxNs = histogram.max;
          histogram.reset();
          if (stopped || isPaused() || Atomics.load(shared, PAUSED_INDEX) !== 0) return;
          if (isLikelySleepJump(probeElapsed, eventLoopProbeIntervalMs, prevWorkerSeq)) {
            enterResumeGraceWindow();
            return;
          }
          if (!Number.isFinite(maxNs) || maxNs <= 0) return;
          const maxMs = Math.round(maxNs / 1e6);
          if (maxMs > stallThresholdMs) {
            recordSampledStall(maxMs, 'event_loop_delay');
          }
        }, eventLoopProbeIntervalMs);
        probeTimer.unref?.();
      } catch (error) {
        logger?.warn('[Watchdog] Event-loop delay probe unavailable:', error);
      }
    }

    if (enableWorker) {
      try {
        const spawned = new Worker(WATCHDOG_WORKER_SOURCE, {
          eval: true,
          execArgv: [],
          workerData: {
            buffer: sharedBuffer,
            heartbeatIntervalMs,
            checkIntervalMs: workerCheckIntervalMs,
            stallThresholdMs,
            sleepJumpThresholdMs,
          },
        });
        spawned.unref();
        spawned.on('message', (msg: WorkerMessage) => {
          if (stopped || !running) return;
          if (msg.type === 'sleep-jump') {
            if (!isPaused()) enterResumeGraceWindow();
            return;
          }
          if (msg.type === 'stall-detected' && typeof msg.elapsedMs === 'number') {
            if (!isPaused() && nowMs() >= resumeGraceUntil) {
              logger?.warn(`[Watchdog] Main thread stall in progress (elapsedMs=${msg.elapsedMs})`);
              options.onStallDetected?.(msg.elapsedMs);
            }
            return;
          }
          if (msg.type === 'stall-recovered' && typeof msg.durationMs === 'number') {
            recordSampledStall(msg.durationMs, 'heartbeat');
          }
        });
        spawned.on('error', (error) => {
          logger?.warn('[Watchdog] Heartbeat worker error:', error);
        });
        worker = spawned;
      } catch (error) {
        logger?.warn('[Watchdog] Could not start heartbeat worker:', error);
      }
    }
  };

  const stop = async (): Promise<void> => {
    stopped = true;
    running = false;
    Atomics.store(shared, STOP_INDEX, 1);
    Atomics.store(shared, PAUSED_INDEX, 1);

    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
    if (probeTimer) {
      clearInterval(probeTimer);
      probeTimer = null;
    }
    clearResumeGraceTimer();
    detachPowerMonitor();

    disableAndResetEventLoopHistogram();
    histogram = null;

    const activeWorker = worker;
    worker = null;
    if (activeWorker) {
      try {
        await activeWorker.terminate();
      } catch {
        // Worker may already have exited cleanly.
      }
    }
  };

  return {
    start,
    pause,
    resume,
    isPaused,
    isRunning: () => running && !stopped,
    stop,
    recordSampledStall,
  };
}
