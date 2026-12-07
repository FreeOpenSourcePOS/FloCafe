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
  const responses = [0, 1]; // First click Wait (0), second click Reload Screen (1).
  const diagnostics: Array<{ event: RendererUnresponsiveDiagnostic; durationMs: number }> = [];

  const controller = attachRendererUnresponsiveRecovery(win, {
    thresholdMs: 40,
    powerMonitor,
    nowMs: () => fakeNow,
    getLanguage: () => 'fr-FR',
    showMessageBox: async (_w, opts) => {
      dialogs.push(opts);
      const next = responses.shift() ?? 0;
      return { response: next };
    },
    onDiagnostic: (event, durationMs) => diagnostics.push({ event, durationMs }),
  });

  wcEmitter.emit('unresponsive');
  fakeNow += 11_000;
  await wait(65);

  assert.equal(dialogs.length, 1, 'sustained unresponsiveness opens localized dialog');
  assert.equal(dialogs[0].title, "L'écran ne répond pas");
  assert.deepEqual(dialogs[0].buttons, ['Attendre', "Recharger l'écran"]);
  assert.equal(dialogs[0].defaultId, 0, 'Wait is non-destructive default');
  assert.equal(dialogs[0].cancelId, 0, 'Cancel/Escape maps to Wait');
  assert.equal(getReloadCalls(), 0, 'Wait keeps current screen without reloading');
  assert.equal(diagnostics.length, 1);
  assert.deepEqual(diagnostics[0].event.facts, {
    duration_bucket: '10s_30s',
    resolution: 'wait',
  });

  // Timer re-armed after Wait; second prompt user chooses Reload Screen (1).
  fakeNow += 20_000;
  await wait(65);

  assert.equal(dialogs.length, 2, 'prompt re-arms when renderer remains unresponsive after Wait');
  assert.equal(getReloadCalls(), 1, 'Reload Screen reloads only the renderer webContents');
  assert.equal(
    win.isDestroyed(),
    false,
    'Reload Screen is non-destructive and does not destroy window',
  );
  assert.equal(controller.isUnresponsive(), false);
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

    const controller = attachRendererUnresponsiveRecovery(win, {
      thresholdMs: 30,
      powerMonitor,
      nowMs: () => fakeNow,
      showMessageBox: () =>
        new Promise((resolve) => {
          resolveDialog = resolve;
        }),
      onDiagnostic: (event, durationMs) => diagnostics.push({ event, durationMs }),
    });

    wcEmitter.emit('unresponsive');
    fakeNow += 12_000;
    await wait(55);
    assert.equal(controller.isDialogOpen(), true);

    // Renderer recovers before the user clicks Reload Screen.
    wcEmitter.emit('responsive');
    assert.equal(diagnostics.length, 1);
    assert.equal(diagnostics[0].event.facts.resolution, 'recovered');

    resolveDialog!({ response: 1 });
    await wait(15);

    assert.equal(getReloadCalls(), 1, 'explicit reload click still reloads renderer');
    assert.equal(diagnostics.length, 1, 'no duplicate reload diagnostic emitted after recovery');
    controller.dispose();
  }

  {
    const { win, wcEmitter, getReloadCalls } = createFakeWindow();
    const powerMonitor = new EventEmitter();
    let resolveDialog: ((value: { response: number }) => void) | null = null;
    const diagnostics: RendererUnresponsiveDiagnostic[] = [];

    const controller = attachRendererUnresponsiveRecovery(win, {
      thresholdMs: 30,
      powerMonitor,
      showMessageBox: () =>
        new Promise((resolve) => {
          resolveDialog = resolve;
        }),
      onDiagnostic: (event) => diagnostics.push(event),
    });

    wcEmitter.emit('unresponsive');
    await wait(55);
    assert.equal(controller.isDialogOpen(), true);

    powerMonitor.emit('suspend');
    resolveDialog!({ response: 1 });
    await wait(15);

    assert.equal(getReloadCalls(), 1);
    assert.equal(diagnostics.length, 0, 'no post-suspend reload diagnostic emitted');
    controller.dispose();
  }
}

async function main(): Promise<void> {
  await testRecoveryMessagesParityAndFallback();
  await testEarlyResponsiveCancelsDialogAndRecordsDuration();
  await testSustainedUnresponsiveWaitThenReloadFlow();
  await testOsSuspendSuppressesUnresponsivePrompt();
  await testReloadAfterResponsiveOrSuspendEmitsNoDuplicateDiagnostic();
  console.log('Window unresponsive recovery tests passed');
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
