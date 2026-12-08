import * as assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import {
  classifyStallDurationBucket,
  createMainThreadHangWatchdog,
  type MainThreadStallDiagnostic,
} from '../main/hang-watchdog';
import { serializeOperationFailure } from '../main/lib/operation-failure';

function busyWait(ms: number): void {
  const end = performance.now() + ms;
  while (performance.now() < end) {
    // Intentional synchronous stall to exercise the worker heartbeat.
  }
}

async function waitFor(predicate: () => boolean, timeoutMs = 2_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 15));
  }
}

async function testDurationBucketsAndZeroPiiSerialization(): Promise<void> {
  assert.equal(classifyStallDurationBucket(0), 'under_2s');
  assert.equal(classifyStallDurationBucket(1999), 'under_2s');
  assert.equal(classifyStallDurationBucket(2000), '2s_5s');
  assert.equal(classifyStallDurationBucket(4999), '2s_5s');
  assert.equal(classifyStallDurationBucket(5000), '5s_10s');
  assert.equal(classifyStallDurationBucket(9999), '5s_10s');
  assert.equal(classifyStallDurationBucket(10_000), '10s_30s');
  assert.equal(classifyStallDurationBucket(29_999), '10s_30s');
  assert.equal(classifyStallDurationBucket(30_000), '30s_plus');

  const serializedMain = serializeOperationFailure({
    capture_point: 'fc.electron.main.stall',
    outcome: 'unknown',
    facts: { duration_bucket: '2s_5s', source: 'heartbeat' },
  });
  assert.ok(serializedMain, 'fc.electron.main.stall serializes with bounded facts');
  assert.equal(serializedMain.reason_code, 'app.main_thread_stall');
  assert.deepEqual(serializedMain.facts, { duration_bucket: '2s_5s', source: 'heartbeat' });

  const rejectedPii = serializeOperationFailure({
    capture_point: 'fc.electron.main.stall',
    outcome: 'unknown',
    facts: { duration_bucket: '2s_5s', source: 'heartbeat', user_email: 'owner@cafe.test' },
  });
  assert.equal(rejectedPii, null, 'extra/PII facts are strictly rejected');

  const serializedRenderer = serializeOperationFailure({
    capture_point: 'fc.electron.renderer.unresponsive',
    outcome: 'unknown',
    facts: { duration_bucket: '10s_30s', resolution: 'reload' },
  });
  assert.ok(serializedRenderer, 'fc.electron.renderer.unresponsive serializes with bounded facts');
  assert.equal(serializedRenderer.reason_code, 'app.renderer_unresponsive');
}

async function testThresholdAndPowerMonitorSuppression(): Promise<void> {
  const powerMonitor = new EventEmitter();
  let fakeNow = 10_000;
  const recorded: Array<{ event: MainThreadStallDiagnostic; durationMs: number }> = [];
  const logs: string[] = [];

  const watchdog = createMainThreadHangWatchdog({
    stallThresholdMs: 2_000,
    resumeGraceMs: 3_000,
    eventLoopProbeIntervalMs: 5_000,
    enableWorker: false,
    enableEventLoopProbe: false,
    powerMonitor,
    nowMs: () => fakeNow,
    log: {
      warn: (...args) => logs.push(args.map(String).join(' ')),
    },
    onDiagnostic: (event, durationMs) => {
      recorded.push({ event, durationMs });
    },
  });

  watchdog.start();
  assert.equal(watchdog.isRunning(), true);
  assert.equal(watchdog.isPaused(), false);

  // Threshold boundary: <= 2000ms must not fire; > 2000ms fires.
  assert.equal(watchdog.recordSampledStall(1_999, 'heartbeat'), false);
  assert.equal(watchdog.recordSampledStall(2_000, 'heartbeat'), false);
  assert.equal(recorded.length, 0);

  assert.equal(watchdog.recordSampledStall(2_001, 'heartbeat'), true);
  assert.equal(recorded.length, 1);
  assert.deepEqual(recorded[0].event, {
    capture_point: 'fc.electron.main.stall',
    outcome: 'unknown',
    facts: { duration_bucket: '2s_5s', source: 'heartbeat' },
  });
  assert.equal(recorded[0].durationMs, 2001);

  // Deduplicate event_loop_delay right after heartbeat for the same stall window.
  fakeNow += 500;
  assert.equal(watchdog.recordSampledStall(2_100, 'event_loop_delay'), false);
  assert.equal(recorded.length, 1);

  // Two non-overlapping stalls inside the same 5s probe interval both report cleanly.
  fakeNow += 2_100;
  assert.equal(watchdog.recordSampledStall(2_200, 'event_loop_delay'), true);
  assert.equal(recorded.length, 2);
  assert.deepEqual(recorded[1].event.facts, {
    duration_bucket: '2s_5s',
    source: 'event_loop_delay',
  });

  // After window elapses, event_loop_delay continues to report independently.
  fakeNow += 6_000;
  assert.equal(watchdog.recordSampledStall(5_500, 'event_loop_delay'), true);
  assert.equal(recorded.length, 3);
  assert.deepEqual(recorded[2].event.facts, {
    duration_bucket: '5s_10s',
    source: 'event_loop_delay',
  });

  // Deduplicate trailing heartbeat right after event_loop_delay for the same stall.
  fakeNow += 250;
  assert.equal(watchdog.recordSampledStall(5_500, 'heartbeat'), false);
  assert.equal(recorded.length, 3);

  // After stallThresholdMs elapses, a distinct heartbeat stall reports normally.
  fakeNow += 2_000;
  assert.equal(watchdog.recordSampledStall(2_500, 'heartbeat'), true);
  assert.equal(recorded.length, 4);
  assert.deepEqual(recorded[3].event.facts, {
    duration_bucket: '2s_5s',
    source: 'heartbeat',
  });

  // OS suspend suppresses stall reporting completely.
  powerMonitor.emit('suspend');
  assert.equal(watchdog.isPaused(), true);
  fakeNow += 60_000;
  assert.equal(watchdog.recordSampledStall(60_000, 'heartbeat'), false);
  assert.equal(watchdog.recordSampledStall(60_000, 'event_loop_delay'), false);
  assert.equal(recorded.length, 4);

  // Resume activates post-resume grace window (3000ms): no false alert during wake burst.
  powerMonitor.emit('resume');
  assert.equal(watchdog.isPaused(), false);
  fakeNow += 1_500;
  assert.equal(watchdog.recordSampledStall(4_000, 'heartbeat'), false);
  assert.equal(recorded.length, 4);

  // After resume grace window clears, genuine stalls are detected again.
  fakeNow += 2_000;
  assert.equal(watchdog.recordSampledStall(3_200, 'heartbeat'), true);
  assert.equal(recorded.length, 5);

  // Overlapping lock-screen + suspend stays paused until both clear.
  powerMonitor.emit('lock-screen');
  powerMonitor.emit('suspend');
  assert.equal(watchdog.isPaused(), true);
  powerMonitor.emit('resume');
  assert.equal(watchdog.isPaused(), true, 'still paused while screen remains locked');
  fakeNow += 10_000;
  assert.equal(watchdog.recordSampledStall(5_000, 'heartbeat'), false);
  powerMonitor.emit('unlock-screen');
  assert.equal(watchdog.isPaused(), false);
  fakeNow += 4_000;
  assert.equal(watchdog.recordSampledStall(3_500, 'heartbeat'), true);
  assert.equal(recorded.length, 6);

  // Clean disposal detaches powerMonitor listeners and stops reporting.
  await watchdog.stop();
  await watchdog.stop();
  assert.equal(watchdog.isRunning(), false);
  assert.equal(powerMonitor.listenerCount('suspend'), 0);
  assert.equal(powerMonitor.listenerCount('resume'), 0);
  assert.equal(powerMonitor.listenerCount('lock-screen'), 0);
  assert.equal(powerMonitor.listenerCount('unlock-screen'), 0);
  assert.equal(watchdog.recordSampledStall(9_000, 'heartbeat'), false);

  // Zero-PII check on log lines.
  for (const line of logs) {
    assert.doesNotMatch(line, /@|password|token|customer/i);
  }
}

async function testWorkerHeartbeatDetectsRealMainThreadStall(): Promise<void> {
  const powerMonitor = new EventEmitter();
  const detected: number[] = [];
  const recovered: Array<{ event: MainThreadStallDiagnostic; durationMs: number }> = [];

  const watchdog = createMainThreadHangWatchdog({
    stallThresholdMs: 120,
    heartbeatIntervalMs: 30,
    workerCheckIntervalMs: 25,
    eventLoopProbeIntervalMs: 5_000,
    resumeGraceMs: 0,
    sleepJumpThresholdMs: 2_000,
    enableWorker: true,
    enableEventLoopProbe: false,
    powerMonitor,
    onStallDetected: (elapsedMs) => detected.push(elapsedMs),
    onDiagnostic: (event, durationMs) => recovered.push({ event, durationMs }),
  });

  watchdog.start();
  try {
    // Allow worker thread to boot and observe initial heartbeat.
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(recovered.length, 0, 'healthy main thread emits no false stall');

    // Synchronously block main thread longer than 120ms threshold.
    busyWait(280);

    await waitFor(() => recovered.length > 0, 2_000);
    assert.ok(detected.length >= 1, 'worker detected active main-thread stall');
    assert.ok(recovered.length >= 1, 'worker reported recovered stall once heartbeat resumed');
    assert.equal(recovered[0].event.capture_point, 'fc.electron.main.stall');
    assert.equal(recovered[0].event.facts.source, 'heartbeat');
    assert.ok(
      recovered[0].durationMs > 120,
      `expected >120ms stall, got ${recovered[0].durationMs}`,
    );
  } finally {
    await watchdog.stop();
  }
}

async function testHeartbeatIntervalDoesNotInflateSubThresholdPause(): Promise<void> {
  const detected: number[] = [];
  const recovered: Array<{ event: MainThreadStallDiagnostic; durationMs: number }> = [];

  const watchdog = createMainThreadHangWatchdog({
    stallThresholdMs: 180,
    heartbeatIntervalMs: 120,
    workerCheckIntervalMs: 25,
    eventLoopProbeIntervalMs: 5_000,
    resumeGraceMs: 0,
    sleepJumpThresholdMs: 2_000,
    enableWorker: true,
    enableEventLoopProbe: false,
    onStallDetected: (elapsedMs) => detected.push(elapsedMs),
    onDiagnostic: (event, durationMs) => recovered.push({ event, durationMs }),
  });

  watchdog.start();
  try {
    await new Promise((resolve) => setTimeout(resolve, 160));
    busyWait(100);
    await new Promise((resolve) => setTimeout(resolve, 180));
    assert.equal(detected.length, 0, 'sub-threshold pause does not trigger stall-detected');
    assert.equal(recovered.length, 0, 'sub-threshold pause does not trigger stall-recovered');
  } finally {
    await watchdog.stop();
  }
}

async function testResumeGraceWindowSuppressesWorkerAndHistogramStalls(): Promise<void> {
  const powerMonitor = new EventEmitter();
  const recovered: Array<{ event: MainThreadStallDiagnostic; durationMs: number }> = [];

  const watchdog = createMainThreadHangWatchdog({
    stallThresholdMs: 80,
    heartbeatIntervalMs: 25,
    workerCheckIntervalMs: 20,
    eventLoopProbeIntervalMs: 50,
    resumeGraceMs: 260,
    sleepJumpThresholdMs: 2_000,
    enableWorker: true,
    enableEventLoopProbe: true,
    powerMonitor,
    onDiagnostic: (event, durationMs) => recovered.push({ event, durationMs }),
  });

  watchdog.start();
  try {
    await new Promise((resolve) => setTimeout(resolve, 80));
    powerMonitor.emit('suspend');
    powerMonitor.emit('resume');
    // Wake-burst stall completely inside the 260ms grace window must not leak into post-grace alerts.
    busyWait(130);
    await new Promise((resolve) => setTimeout(resolve, 260));
    assert.equal(recovered.length, 0, 'wake-burst stall during grace window emits no false alert');
  } finally {
    await watchdog.stop();
  }
}

async function testProbeSuppressesClockJumpWithoutSuspendEvent(): Promise<void> {
  // 1. Production path (enableWorker: true): pre-sleep worker ticks must not defeat sleep-jump
  //    suppression on probeTimer, while a genuine hang after wake still reports normally.
  {
    let clockOffsetMs = 0;
    const recorded: Array<{ event: MainThreadStallDiagnostic; durationMs: number }> = [];

    const watchdog = createMainThreadHangWatchdog({
      stallThresholdMs: 150,
      heartbeatIntervalMs: 40,
      workerCheckIntervalMs: 25,
      eventLoopProbeIntervalMs: 80,
      sleepJumpThresholdMs: 500,
      resumeGraceMs: 180,
      enableWorker: true,
      enableEventLoopProbe: true,
      nowMs: () => performance.now() + clockOffsetMs,
      onDiagnostic: (event, durationMs) => recorded.push({ event, durationMs }),
    });

    watchdog.start();
    try {
      // Allow worker thread to accumulate >= 4 pre-sleep ticks inside the probe window.
      await new Promise((resolve) => setTimeout(resolve, 140));
      assert.equal(recorded.length, 0, 'healthy pre-sleep uptime emits no stall');

      // Simulate lid-sleep clock jump with no preceding powerMonitor suspend event.
      clockOffsetMs += 30_000;
      busyWait(190);
      await new Promise((resolve) => setTimeout(resolve, 260));
      assert.equal(
        recorded.length,
        0,
        'probeTimer suppresses lid-sleep clock jump even after pre-sleep worker ticks',
      );

      // Once resume grace clears, a genuine main-thread hang (worker keeps ticking) still reports.
      busyWait(240);
      await waitFor(() => recorded.length > 0, 2_000);
      assert.ok(recorded.length >= 1, 'genuine main-thread hang after wake still reports');
    } finally {
      await watchdog.stop();
    }
  }

  // 2. Fallback path (enableWorker: false): clock jump without worker still suppresses false stall.
  {
    let clockOffsetMs = 0;
    const recorded: Array<{ event: MainThreadStallDiagnostic; durationMs: number }> = [];

    const watchdog = createMainThreadHangWatchdog({
      stallThresholdMs: 150,
      heartbeatIntervalMs: 40,
      eventLoopProbeIntervalMs: 80,
      sleepJumpThresholdMs: 500,
      resumeGraceMs: 180,
      enableWorker: false,
      enableEventLoopProbe: true,
      nowMs: () => performance.now() + clockOffsetMs,
      onDiagnostic: (event, durationMs) => recorded.push({ event, durationMs }),
    });

    watchdog.start();
    try {
      await new Promise((resolve) => setTimeout(resolve, 90));
      clockOffsetMs += 30_000;
      busyWait(190);
      await new Promise((resolve) => setTimeout(resolve, 220));
      assert.equal(
        recorded.length,
        0,
        'probeTimer suppresses clock-jump sleep wake when worker is disabled',
      );
    } finally {
      await watchdog.stop();
    }
  }
}

async function main(): Promise<void> {
  await testDurationBucketsAndZeroPiiSerialization();
  await testThresholdAndPowerMonitorSuppression();
  await testWorkerHeartbeatDetectsRealMainThreadStall();
  await testHeartbeatIntervalDoesNotInflateSubThresholdPause();
  await testResumeGraceWindowSuppressesWorkerAndHistogramStalls();
  await testProbeSuppressesClockJumpWithoutSuspendEvent();
  console.log('Hang watchdog tests passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
