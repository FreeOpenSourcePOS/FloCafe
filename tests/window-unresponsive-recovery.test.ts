import * as assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { LANGUAGES } from '../frontend/src/lib/i18n/languages';
import { getRecoveryMessages, RECOVERY_LANGUAGES } from '../main/recovery-messages';
import {
  attachRendererUnresponsiveRecovery,
  buildRendererCrashDialogOptions,
  type RecoveryMessageBoxOptions,
  type RendererUnresponsiveDiagnostic,
  type UnresponsiveWindowLike,
} from '../main/window-recovery';

function createFakeWindow() {
  const winEmitter = new EventEmitter();
  const wcEmitter = new EventEmitter();
  let destroyed = false;
  let reloadCalls = 0;

  const win: UnresponsiveWindowLike = {
    isDestroyed: () => destroyed,
    on: (event, listener) => winEmitter.on(event, listener),
    removeListener: (event, listener) => winEmitter.removeListener(event, listener),
    webContents: {
      on: (event, listener) => wcEmitter.on(event, listener),
      removeListener: (event, listener) => wcEmitter.removeListener(event, listener),
      reload: () => {
        reloadCalls += 1;
      },
    },
  };

  return {
    win,
    winEmitter,
    wcEmitter,
    getReloadCalls: () => reloadCalls,
    markDestroyed: () => {
      destroyed = true;
    },
  };
}

async function wait(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate: () => boolean, timeoutMs = 1_500): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await wait(5);
  }
}

async function testRecoveryMessagesParityAndFallback(): Promise<void> {
  const appLanguages = Object.keys(LANGUAGES);
  assert.ok(appLanguages.length >= 24, 'registered app languages present');
  assert.deepEqual(
    [...RECOVERY_LANGUAGES].sort(),
    [...appLanguages].sort(),
    'recovery messages match registered app languages bidirectionally',
  );

  for (const lang of appLanguages) {
    const msgs = getRecoveryMessages(lang);
    for (const [key, value] of Object.entries(msgs)) {
      assert.ok(value.trim().length > 0, `${lang}.${key} is non-empty`);
    }
  }

  // Fallback when locale getter throws or returns unknown locale.
  const fallbackThrown = getRecoveryMessages(() => {
    throw new Error('db unavailable');
  });
  assert.equal(fallbackThrown.waitButton, 'Wait');
  assert.equal(fallbackThrown.reloadScreenButton, 'Reload Screen');

  const esCrash = buildRendererCrashDialogOptions('oom', () => 'es-MX');
  assert.equal(esCrash.type, 'error');
  assert.equal(esCrash.title, 'Reiniciando pantalla');
  assert.equal(esCrash.detail, 'Motivo: oom');
  assert.deepEqual(esCrash.buttons, ['Aceptar']);

  const fallbackCrash = buildRendererCrashDialogOptions('crashed', () => {
    throw new Error('locale read failed');
  });
  assert.equal(fallbackCrash.title, 'Screen Restarting');
  assert.equal(fallbackCrash.detail, 'Reason: crashed');
}

async function testEarlyResponsiveCancelsDialogAndRecordsDuration(): Promise<void> {
  const { win, wcEmitter, getReloadCalls } = createFakeWindow();
  const powerMonitor = new EventEmitter();
  let fakeNow = 1_000;
  const dialogs: RecoveryMessageBoxOptions[] = [];
  const diagnostics: Array<{ event: RendererUnresponsiveDiagnostic; durationMs: number }> = [];

  const controller = attachRendererUnresponsiveRecovery(win, {
    thresholdMs: 80,
    powerMonitor,
    nowMs: () => fakeNow,
    getLanguage: () => 'en',
    showMessageBox: async (_w, opts) => {
      dialogs.push(opts);
      return { response: 0 };
    },
    onDiagnostic: (event, durationMs) => diagnostics.push({ event, durationMs }),
  });

  wcEmitter.emit('unresponsive');
  assert.equal(controller.isUnresponsive(), true);

  fakeNow += 2_400;
  await wait(25);
  wcEmitter.emit('responsive');
  assert.equal(controller.isUnresponsive(), false);

  await wait(100);
  assert.equal(dialogs.length, 0, 'early responsive cancels recovery prompt');
  assert.equal(getReloadCalls(), 0);
  assert.equal(diagnostics.length, 1);
  assert.deepEqual(diagnostics[0].event, {
    capture_point: 'fc.electron.renderer.unresponsive',
    outcome: 'unknown',
    facts: { duration_bucket: '2s_5s', resolution: 'recovered' },
  });
  assert.equal(diagnostics[0].durationMs, 2400);

  controller.dispose();
}

async function testSustainedUnresponsiveWaitThenReloadFlow(): Promise<void> {
  const { win, wcEmitter, getReloadCalls } = createFakeWindow();
  const powerMonitor = new EventEmitter();
  let fakeNow = 5_000;
  const dialogs: RecoveryMessageBoxOptions[] = [];
  const answers: Array<(value: { response: number }) => void> = [];
  const diagnostics: Array<{ event: RendererUnresponsiveDiagnostic; durationMs: number }> = [];

  const controller = attachRendererUnresponsiveRecovery(win, {
    thresholdMs: 50,
    powerMonitor,
    nowMs: () => fakeNow,
    getLanguage: () => 'fr-FR',
    showMessageBox: async (_w, opts) => {
      dialogs.push(opts);
      // Each prompt stays open until the test answers it, so a slow machine cannot open the next one.
      return new Promise((resolve) => answers.push(resolve));
    },
    onDiagnostic: (event, durationMs) => diagnostics.push({ event, durationMs }),
  });

  wcEmitter.emit('unresponsive');
  fakeNow += 11_000;
  await waitFor(() => dialogs.length >= 1);

  assert.equal(dialogs.length, 1, 'sustained unresponsiveness opens localized dialog');
  assert.equal(dialogs[0].title, "L'écran ne répond pas");
  assert.deepEqual(dialogs[0].buttons, ['Attendre', "Recharger l'écran"]);
  assert.equal(dialogs[0].defaultId, 0, 'Wait is non-destructive default');
  assert.equal(dialogs[0].cancelId, 0, 'Cancel/Escape maps to Wait');
  answers[0]({ response: 0 });
  await waitFor(() => diagnostics.length >= 1);
  assert.equal(getReloadCalls(), 0, 'Wait keeps current screen without reloading');
  assert.equal(diagnostics.length, 1);
  assert.deepEqual(diagnostics[0].event.facts, {
    duration_bucket: '10s_30s',
    resolution: 'wait',
  });

  // Timer re-armed after Wait; second prompt user chooses Reload Screen (1).
  fakeNow += 20_000;
  await waitFor(() => dialogs.length >= 2);

  assert.equal(dialogs.length, 2, 'prompt re-arms when renderer remains unresponsive after Wait');
  answers[1]({ response: 1 });
  await waitFor(() => getReloadCalls() >= 1);
  assert.equal(getReloadCalls(), 1, 'Reload Screen reloads only the renderer webContents');
  assert.equal(
    win.isDestroyed(),
    false,
    'Reload Screen is non-destructive and does not destroy window',
  );
  assert.equal(
    controller.isUnresponsive(),
    true,
    'remains tracked until responsive or did-finish-load confirms reload recovered',
  );
  wcEmitter.emit('did-finish-load');
  assert.equal(controller.isUnresponsive(), false, 'did-finish-load confirms reload recovery');
  assert.equal(diagnostics.length, 2);
  assert.deepEqual(diagnostics[1].event.facts, {
    duration_bucket: '30s_plus',
    resolution: 'reload',
  });

  controller.dispose();
}

async function testOsSuspendSuppressesUnresponsivePrompt(): Promise<void> {
  const { win, wcEmitter, getReloadCalls } = createFakeWindow();
  const powerMonitor = new EventEmitter();
  const dialogs: RecoveryMessageBoxOptions[] = [];
  const diagnostics: RendererUnresponsiveDiagnostic[] = [];

  const controller = attachRendererUnresponsiveRecovery(win, {
    thresholdMs: 40,
    powerMonitor,
    showMessageBox: async (_w, opts) => {
      dialogs.push(opts);
      return { response: 1 };
    },
    onDiagnostic: (event) => diagnostics.push(event),
  });

  wcEmitter.emit('unresponsive');
  powerMonitor.emit('suspend');
  await wait(70);

  assert.equal(dialogs.length, 0, 'OS suspend suppresses unresponsive recovery dialog');
  assert.equal(getReloadCalls(), 0);
  wcEmitter.emit('responsive');
  assert.equal(diagnostics.length, 0, 'no false unresponsive diagnostic recorded across suspend');

  powerMonitor.emit('resume');
  controller.dispose();
  assert.equal(powerMonitor.listenerCount('suspend'), 0);
  assert.equal(powerMonitor.listenerCount('resume'), 0);
  assert.equal(wcEmitter.listenerCount('unresponsive'), 0);
  assert.equal(wcEmitter.listenerCount('responsive'), 0);
}

async function testReloadAfterResponsiveOrSuspendEmitsNoDuplicateDiagnostic(): Promise<void> {
  {
    const { win, wcEmitter, getReloadCalls } = createFakeWindow();
    const powerMonitor = new EventEmitter();
    let fakeNow = 10_000;
    let resolveDialog: ((value: { response: number }) => void) | null = null;
    const diagnostics: Array<{ event: RendererUnresponsiveDiagnostic; durationMs: number }> = [];

    let capturedSignal: AbortSignal | undefined;
    const controller = attachRendererUnresponsiveRecovery(win, {
      thresholdMs: 30,
      powerMonitor,
      nowMs: () => fakeNow,
      showMessageBox: (_w, opts) => {
        capturedSignal = opts.signal;
        return new Promise((resolve) => {
          resolveDialog = resolve;
        });
      },
      onDiagnostic: (event, durationMs) => diagnostics.push({ event, durationMs }),
    });

    wcEmitter.emit('unresponsive');
    fakeNow += 12_000;
    await waitFor(() => controller.isDialogOpen());
    assert.equal(controller.isDialogOpen(), true);
    assert.equal(capturedSignal?.aborted, false);

    // Renderer recovers while dialog is pending: abort signal closes prompt and ignores late click.
    wcEmitter.emit('responsive');
    assert.equal(capturedSignal?.aborted, true, 'responsive aborts open recovery dialog signal');
    assert.equal(diagnostics.length, 1);
    assert.equal(diagnostics[0].event.facts.resolution, 'recovered');

    resolveDialog!({ response: 1 });
    await waitFor(() => !controller.isDialogOpen());

    assert.equal(
      getReloadCalls(),
      0,
      'stale Reload Screen click after recovery must not reload healthy screen',
    );
    assert.equal(diagnostics.length, 1, 'no duplicate reload diagnostic emitted after recovery');
    controller.dispose();
  }

  {
    const { win, wcEmitter, getReloadCalls } = createFakeWindow();
    const powerMonitor = new EventEmitter();
    let resolveDialog: ((value: { response: number }) => void) | null = null;
    let capturedSignal: AbortSignal | undefined;
    const diagnostics: RendererUnresponsiveDiagnostic[] = [];

    const controller = attachRendererUnresponsiveRecovery(win, {
      thresholdMs: 30,
      powerMonitor,
      showMessageBox: (_w, opts) => {
        capturedSignal = opts.signal;
        return new Promise((resolve) => {
          resolveDialog = resolve;
        });
      },
      onDiagnostic: (event) => diagnostics.push(event),
    });

    wcEmitter.emit('unresponsive');
    await waitFor(() => controller.isDialogOpen());
    assert.equal(controller.isDialogOpen(), true);

    powerMonitor.emit('suspend');
    assert.equal(capturedSignal?.aborted, true, 'suspend aborts open recovery dialog signal');
    resolveDialog!({ response: 1 });
    await waitFor(() => !controller.isDialogOpen());

    assert.equal(getReloadCalls(), 0, 'stale Reload Screen click after suspend does not reload');
    assert.equal(diagnostics.length, 0, 'no post-suspend reload diagnostic emitted');
    controller.dispose();
  }
}

async function testContinuousHangReArmsAfterSuspendAndLock(): Promise<void> {
  const { win, wcEmitter } = createFakeWindow();
  const powerMonitor = new EventEmitter();
  const dialogs: RecoveryMessageBoxOptions[] = [];

  const controller = attachRendererUnresponsiveRecovery(win, {
    thresholdMs: 35,
    powerMonitor,
    showMessageBox: async (_w, opts) => {
      dialogs.push(opts);
      return { response: 0 };
    },
  });

  wcEmitter.emit('unresponsive');
  powerMonitor.emit('suspend');
  powerMonitor.emit('lock-screen');
  await wait(70);
  assert.equal(dialogs.length, 0, 'suppressed while suspended and locked');

  powerMonitor.emit('resume');
  await wait(70);
  assert.equal(dialogs.length, 0, 'still suppressed until unlock-screen clears');

  // No second unresponsive event is emitted; unlock alone must re-arm recovery.
  powerMonitor.emit('unlock-screen');
  await waitFor(() => dialogs.length >= 1);
  assert.ok(dialogs.length >= 1, 're-arms recovery prompt after final resume/unlock');
  controller.dispose();
}

async function testUnlockBeforeAbortedPromptSettlesStillReArms(): Promise<void> {
  const { win, wcEmitter } = createFakeWindow();
  const powerMonitor = new EventEmitter();
  let dialogCount = 0;
  let resolveFirstDialog: ((value: { response: number }) => void) | null = null;
  let firstSignal: AbortSignal | undefined;

  const controller = attachRendererUnresponsiveRecovery(win, {
    thresholdMs: 30,
    powerMonitor,
    showMessageBox: (_w, opts) => {
      dialogCount += 1;
      if (dialogCount === 1) {
        firstSignal = opts.signal;
        return new Promise((resolve) => {
          resolveFirstDialog = resolve;
        });
      }
      return Promise.resolve({ response: 0 });
    },
  });

  wcEmitter.emit('unresponsive');
  await waitFor(() => dialogCount === 1 && controller.isDialogOpen());

  // Lock aborts the in-flight prompt, and unlock fires BEFORE the aborted promise settles.
  powerMonitor.emit('lock-screen');
  assert.equal(firstSignal?.aborted, true, 'lock-screen aborts open dialog signal');
  powerMonitor.emit('unlock-screen');

  // Now the aborted first dialog settles asynchronously; recovery must still re-arm.
  resolveFirstDialog!({ response: 0 });
  await waitFor(() => dialogCount >= 2);
  assert.ok(
    dialogCount >= 2,
    're-arms prompt after aborted dialog settles when unlock occurred before settlement',
  );
  controller.dispose();
}

async function testReloadFailureOrStuckReloadAndDialogRejectionRetry(): Promise<void> {
  // 1. Thrown reload or hung reload re-arms the prompt instead of stranding the cashier.
  {
    const { win, wcEmitter } = createFakeWindow();
    let reloadAttempts = 0;
    win.webContents.reload = () => {
      reloadAttempts += 1;
      if (reloadAttempts === 1) throw new Error('reload failed');
    };
    let dialogCount = 0;
    const controller = attachRendererUnresponsiveRecovery(win, {
      thresholdMs: 35,
      showMessageBox: async () => {
        dialogCount += 1;
        return { response: 1 };
      },
    });

    wcEmitter.emit('unresponsive');
    await waitFor(() => reloadAttempts >= 1);
    assert.ok(reloadAttempts >= 1, 'first Reload Screen attempted');
    // Neither responsive nor did-finish-load fired; recovery must re-prompt.
    await waitFor(() => reloadAttempts >= 2);
    assert.ok(dialogCount >= 2, 're-prompts after failed or unrecovered reload');
    assert.ok(reloadAttempts >= 2, 'allows retrying Reload Screen');
    wcEmitter.emit('did-finish-load');
    controller.dispose();
  }

  // 2. Rejected showMessageBox re-arms and retries without a new unresponsive event.
  {
    const { win, wcEmitter } = createFakeWindow();
    let attempts = 0;
    const controller = attachRendererUnresponsiveRecovery(win, {
      thresholdMs: 35,
      showMessageBox: async () => {
        attempts += 1;
        if (attempts === 1) throw new Error('native dialog rejected');
        return { response: 0 };
      },
    });

    wcEmitter.emit('unresponsive');
    await waitFor(() => attempts >= 2);
    assert.ok(attempts >= 2, 'failed dialog re-arms and retries without new unresponsive event');
    controller.dispose();
  }
}

async function main(): Promise<void> {
  await testRecoveryMessagesParityAndFallback();
  await testEarlyResponsiveCancelsDialogAndRecordsDuration();
  await testSustainedUnresponsiveWaitThenReloadFlow();
  await testOsSuspendSuppressesUnresponsivePrompt();
  await testReloadAfterResponsiveOrSuspendEmitsNoDuplicateDiagnostic();
  await testContinuousHangReArmsAfterSuspendAndLock();
  await testUnlockBeforeAbortedPromptSettlesStillReArms();
  await testReloadFailureOrStuckReloadAndDialogRejectionRetry();
  console.log('Window unresponsive recovery tests passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
