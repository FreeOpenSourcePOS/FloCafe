import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import log from 'electron-log/main';
import { GENERIC_THERMAL_CAPABILITIES } from '../shared/print/thermal-capabilities';
import {
  createPrintRasterRenderer,
  renderUnsupportedRasterLines,
  destroySharedRasterRenderer,
  getSharedRasterRenderer,
} from '../main/printers/raster-renderer';

function fakeWindow(opts: { autoReady: boolean }, ipc: EventEmitter, log: FakeWindow[]) {
  const contents = Object.assign(new EventEmitter(), {
    loadURL: async () => undefined,
    send: (_channel: string, message: any) => {
      const requestId = message.request.requestId;
      setImmediate(() =>
        ipc.emit(
          'flo:raster-result',
          {
            sender: contents,
          },
          {
            version: 1,
            result: {
              version: 1,
              requestId,
              ok: true,
              unit: { unitId: requestId, financial: false, complete: true, bands: [] },
            },
          },
        ),
      );
    },
    setWindowOpenHandler: () => undefined,
  });
  let destroyed = false;
  const win = new EventEmitter() as FakeWindow;
  Object.defineProperty(win, 'webContents', {
    get() {
      if (destroyed) throw new TypeError('Object has been destroyed');
      return contents;
    },
  });
  win.contents = contents;
  win.isDestroyed = () => destroyed;
  win.close = () => {
    destroyed = true;
    win.closeCalls += 1;
    win.emit('closed');
  };
  win.closeCalls = 0;
  win.ready = () => ipc.emit('flo:raster-ready', { sender: contents });
  if (opts.autoReady) setImmediate(() => win.ready());
  log.push(win);
  return win;
}
type FakeWindow = EventEmitter & Record<string, any>;

const request = (requestId: string) => ({
  version: 1 as const,
  requestId,
  text: 'Receipt',
  widthDots: 576,
  maxBandHeight: 200,
  direction: 'ltr' as const,
  style: 'normal' as const,
  financial: false,
  maxLines: 4,
});

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function sharedRendererIsReplacedAfterReadinessTimeout(): Promise<void> {
  destroySharedRasterRenderer();
  const ipc = new EventEmitter();
  const windows: FakeWindow[] = [];
  let autoReady = false;
  const options = {
    timeoutMs: 30,
    ipc: ipc as any,
    windowFactory: () => fakeWindow({ autoReady }, ipc, windows) as any,
  };
  const first = getSharedRasterRenderer(options);
  const failed = await first.render(request('timeout-1'));
  assert.equal(failed.ok, false);
  assert.match((failed as any).detail, /readiness timed out/);
  assert.equal(first.isDestroyed(), true, 'a readiness timeout retires the renderer');
  assert.equal(windows[0].closeCalls, 1, 'the timed-out window is closed');

  autoReady = true;
  const second = getSharedRasterRenderer(options);
  assert.notEqual(second, first, 'the next print gets a fresh renderer');
  assert.equal((await second.render(request('timeout-2'))).ok, true);
  assert.doesNotThrow(() => windows[0].ready(), 'late ready from the old window is ignored');
  assert.equal(second.isDestroyed(), false);
  destroySharedRasterRenderer();
}

function harness(readyPlan: boolean[]) {
  const ipc = new EventEmitter();
  const windows: FakeWindow[] = [];
  let created = 0;
  const options = {
    timeoutMs: 30,
    ipc: ipc as any,
    windowFactory: () =>
      fakeWindow({ autoReady: readyPlan[created++] ?? true }, ipc, windows) as any,
  };
  return { options, windows, created: () => created };
}

async function retrySucceedsOnFreshRenderer(): Promise<void> {
  destroySharedRasterRenderer();
  const h = harness([false, true]);
  const print = createPrintRasterRenderer(() => getSharedRasterRenderer(h.options));
  assert.equal((await print.render(request('retry-1'))).ok, true);
  assert.equal((await print.render(request('retry-2'))).ok, true);
  assert.equal(h.created(), 2, 'one replacement window, reused for later lines');
  destroySharedRasterRenderer();
}

async function retryIsBoundedPerPrint(): Promise<void> {
  destroySharedRasterRenderer();
  const h = harness([false, false, true]);
  const print = createPrintRasterRenderer(() => getSharedRasterRenderer(h.options));
  const started = Date.now();
  for (let i = 0; i < 5; i += 1) {
    const result = await print.render({ ...request(`bounded-${i}`), financial: i === 4 });
    assert.equal(result.ok, false);
    assert.match((result as any).detail, /readiness timed out/);
  }
  assert.equal(h.created(), 2, 'at most one retry per print');
  assert.ok(Date.now() - started < 30 * 2 + 400, 'at most two readiness waits per print');
  destroySharedRasterRenderer();
}

async function nonReadinessFailuresAreNotRetried(): Promise<void> {
  destroySharedRasterRenderer();
  const h = harness([true, true]);
  const print = createPrintRasterRenderer(() => getSharedRasterRenderer(h.options));
  const invalid = await print.render({ requestId: 'bad' });
  assert.equal((invalid as any).code, 'invalid-request');
  assert.equal(h.created(), 1, 'an invalid request is not retried');
  // A window that closes after readiness is a render failure, not a readiness timeout.
  const first = await print.render(request('ok-1'));
  assert.equal(first.ok, true);
  h.windows[0].emit('closed');
  const closed = await print.render(request('closed-1'));
  assert.equal(closed.ok, false);
  assert.equal(h.created(), 1, 'a closed surface is not retried');
  destroySharedRasterRenderer();
}

async function concurrentPrintsBothRecover(): Promise<void> {
  destroySharedRasterRenderer();
  const h = harness([false, true]);
  const a = createPrintRasterRenderer(() => getSharedRasterRenderer(h.options));
  const b = createPrintRasterRenderer(() => getSharedRasterRenderer(h.options));
  const [ra, rb] = await Promise.all([a.render(request('c-a')), b.render(request('c-b'))]);
  assert.equal(ra.ok, true);
  assert.equal(rb.ok, true);
  assert.equal(h.created(), 2, 'both prints share one fresh renderer');
  assert.equal(
    h.windows[1].closeCalls,
    0,
    'the fresh renderer is not destroyed by the other print',
  );
  assert.equal((await a.render(request('c-a2'))).ok, true);
  destroySharedRasterRenderer();
}

async function financialRowStillReportedWhenBothAttemptsFail(): Promise<void> {
  destroySharedRasterRenderer();
  const h = harness([false, false]);
  const caps = {
    ...GENERIC_THERMAL_CAPABILITIES,
    raster: {
      enabled: true,
      widthDots: 576,
      maxBandHeight: 200,
      modes: ['mixed' as const],
      font: { family: 'FloRaster', dataUrl: 'data:font/woff2;base64,AA==' },
    },
  };
  const outcome = await renderUnsupportedRasterLines(
    createPrintRasterRenderer(() => getSharedRasterRenderer(h.options)),
    ['{FINANCIAL}فارسی'],
    caps,
    'financial-timeout',
  );
  assert.equal(outcome.units.length, 0);
  assert.equal(
    outcome.failures.some((failure: any) => failure.financial === true),
    true,
    'financial row failure is reported',
  );
  destroySharedRasterRenderer();
}

async function readinessTimeoutLogsTheStepReached(): Promise<void> {
  const originalWarn = log.warn;
  const logged: string[] = [];
  log.warn = (line: string) => void logged.push(line);
  try {
    for (const reached of ['nothing', 'preload', 'loaded']) {
      destroySharedRasterRenderer();
      const ipc = new EventEmitter();
      const renderer = getSharedRasterRenderer({
        timeoutMs: 30,
        ipc: ipc as any,
        windowFactory: () => {
          const win = fakeWindow({ autoReady: false }, ipc, []);
          setImmediate(() => {
            if (reached === 'nothing') return;
            ipc.emit('flo:raster-preload', { sender: win.contents });
            if (reached === 'loaded') win.contents.emit('did-finish-load');
          });
          return win as any;
        },
      });
      assert.equal((await renderer.render(request(`step-${reached}`))).ok, false);
      assert.equal(ipc.listenerCount('flo:raster-preload'), 0, 'listeners are removed');
    }
  } finally {
    log.warn = originalWarn;
    destroySharedRasterRenderer();
  }
  assert.equal(logged.length, 3);
  assert.match(logged[0], /preload_ms=never preload_error_ms=never page_loaded_ms=never$/);
  assert.match(logged[1], /preload_ms=\d+ preload_error_ms=never page_loaded_ms=never$/);
  assert.match(logged[2], /preload_ms=\d+ preload_error_ms=never page_loaded_ms=\d+$/);
}

async function main(): Promise<void> {
  await sharedRendererIsReplacedAfterReadinessTimeout();
  await retrySucceedsOnFreshRenderer();
  await retryIsBoundedPerPrint();
  await nonReadinessFailuresAreNotRetried();
  await concurrentPrintsBothRecover();
  await financialRowStillReportedWhenBothAttemptsFail();
  await readinessTimeoutLogsTheStepReached();
  await sleep(0);
}

void main().then(
  () => console.log('raster-ready-timeout: passed'),
  (error) => {
    console.error(error);
    process.exit(1);
  },
);
