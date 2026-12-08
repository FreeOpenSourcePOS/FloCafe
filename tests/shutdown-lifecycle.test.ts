import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as http from 'node:http';
import * as net from 'node:net';
import * as os from 'node:os';
import * as path from 'node:path';
import { once } from 'node:events';
import { WebSocket } from 'ws';
import {
  closeServerResources,
  cancelHttpShutdownWork,
  createExitCodeAwareShutdown,
  createShutdownCoordinator,
  createShutdownEntrypoints,
  installHttpShutdownTracking,
  runShutdownSteps,
  trackHttpRequestWork,
  waitForHttpShutdownWork,
} from '../main/shutdown';
import {
  createAutoUpdaterErrorHandler,
  createRestartAndInstallHandler,
  type UpdateShutdownState,
} from '../main/updater-shutdown';
import {
  createFailedWindowRecovery,
  shouldQuitOnAllWindowsClosed,
  type FailedWindowRecovery,
  type RecoverableWindow,
} from '../main/window-recovery';
import { startStandaloneServers } from '../main/standalone-startup';

const testDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-shutdown-lifecycle-'));

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function flushEventLoop(turns = 3): Promise<void> {
  for (let i = 0; i < turns; i++) {
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
}

async function raceWithTimeout<T>(promise: Promise<T>, ms: number, fallback: T): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((resolve) => {
        timer = setTimeout(() => resolve(fallback), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function getFreeTcpPort(): Promise<number> {
  const probe = net.createServer();
  await new Promise<void>((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', resolve);
  });
  const address = probe.address();
  assert(address && typeof address !== 'string');
  const port = address.port;
  await new Promise<void>((resolve, reject) =>
    probe.close((error) => (error ? reject(error) : resolve())),
  );
  return port;
}

class AppDouble {
  private listeners = new Map<string, Array<(...args: any[]) => void>>();
  quitCount = 0;
  exitCodes: number[] = [];

  on(event: string, listener: (...args: any[]) => void): void {
    const listeners = this.listeners.get(event) || [];
    listeners.push(listener);
    this.listeners.set(event, listeners);
  }

  emit(event: string, ...args: any[]): void {
    for (const listener of this.listeners.get(event) || []) listener(...args);
  }

  quit(): void {
    this.quitCount++;
  }

  exit(code = 0): void {
    this.exitCodes.push(code);
  }
}

class ProcessDouble {
  private listeners = new Map<string, Array<(...args: any[]) => void>>();
  exitCodes: number[] = [];

  once(event: string, listener: (...args: any[]) => void): void {
    const wrapped = (...args: any[]) => {
      const listeners = this.listeners.get(event) || [];
      this.listeners.set(
        event,
        listeners.filter((candidate) => candidate !== wrapped),
      );
      listener(...args);
    };
    const listeners = this.listeners.get(event) || [];
    listeners.push(wrapped);
    this.listeners.set(event, listeners);
  }

  on(event: string, listener: (...args: any[]) => void): void {
    const listeners = this.listeners.get(event) || [];
    listeners.push(listener);
    this.listeners.set(event, listeners);
  }

  emit(event: string): void {
    for (const listener of [...(this.listeners.get(event) || [])]) listener();
  }

  exit(code = 0): void {
    this.exitCodes.push(code);
  }
}

async function testCoordinatorOrderingAndIdempotency(): Promise<void> {
  const events: string[] = [];
  const shutdown = createShutdownCoordinator(() => [
    {
      name: 'http',
      run: async () => {
        events.push('http:start');
        await delay(10);
        events.push('http:end');
      },
    },
    {
      name: 'websocket',
      run: () => {
        events.push('websocket');
      },
    },
    {
      name: 'database',
      run: () => {
        events.push('database');
      },
    },
  ]);

  const first = shutdown();
  const second = shutdown();
  assert.strictEqual(first, second, 'concurrent shutdown callers share one promise');
  await Promise.all([first, second]);
  assert.deepEqual(events, ['http:start', 'http:end', 'websocket', 'database']);
  assert.strictEqual(shutdown(), first, 'repeated shutdown returns the settled promise');

  const startupFailure = new Error('startup failed');
  const failureEvents: string[] = [];
  const failingShutdown = createShutdownCoordinator(() => [
    {
      name: 'failed listener',
      run: () => {
        failureEvents.push('listener');
        throw startupFailure;
      },
    },
    {
      name: 'database',
      run: () => {
        failureEvents.push('database');
      },
    },
  ]);
  await assert.rejects(failingShutdown(), (error: unknown) => {
    return error instanceof AggregateError && error.errors.includes(startupFailure);
  });
  assert.deepEqual(
    failureEvents,
    ['listener', 'database'],
    'later cleanup still runs after startup failure',
  );
}

async function testDatabaseCloseRequiresSuccessfulDrains(): Promise<void> {
  const events: string[] = [];
  await assert.rejects(
    runShutdownSteps([
      {
        name: 'listener',
        blocksDatabase: true,
        run: () => {
          events.push('listener');
          throw new Error('listener did not drain');
        },
      },
      {
        name: 'database admission',
        run: () => {
          events.push('admission');
        },
      },
      {
        name: 'database requests',
        run: () => {
          events.push('requests');
        },
      },
      {
        name: 'database',
        databaseClose: true,
        run: () => {
          events.push('database');
        },
      },
    ]),
  );
  assert.deepEqual(
    events,
    ['listener', 'admission', 'requests'],
    'database closure waits for required drains',
  );
}

async function testTimedOutCleanupUsesFatalBarrier(): Promise<void> {
  const timeout = Object.assign(new Error('Drive ownership did not settle'), {
    code: 'ERR_SHUTDOWN_TIMEOUT',
  });
  const events: string[] = [];
  let fatalTimeoutObserved = false;
  await assert.rejects(
    runShutdownSteps(
      [
        {
          name: 'Google Drive',
          blocksDatabase: true,
          run: () => {
            events.push('drive');
            throw timeout;
          },
        },
        {
          name: 'WhatsApp',
          blocksDatabase: true,
          run: () => {
            events.push('whatsapp');
          },
        },
        {
          name: 'database admission',
          run: () => {
            events.push('admission');
          },
        },
        {
          name: 'database',
          databaseClose: true,
          run: () => {
            events.push('database');
          },
        },
      ],
      {
        onFatalTimeout: () => {
          fatalTimeoutObserved = true;
          events.push('fatal-timeout');
        },
      },
    ),
    (error: unknown) => error === timeout,
  );
  assert.equal(fatalTimeoutObserved, true, 'a bounded timeout invokes the fatal termination hook');
  assert.deepEqual(
    events,
    ['drive', 'fatal-timeout'],
    'a bounded timeout stops cleanup before later side effects or database progression',
  );
}

async function testActiveHttpAndWebSocketDrain(): Promise<void> {
  let releaseHeldResponse: (() => void) | null = null;
  const requestStarted = new Promise<void>((resolve) => {
    releaseHeldResponse = resolve;
  });
  let heldResponse: http.ServerResponse | null = null;
  const server = http.createServer((req, res) => {
    if (req.url === '/hold') {
      heldResponse = res;
      releaseHeldResponse?.();
      return;
    }
    res.end('ok');
  });
  const wss = new (await import('ws')).WebSocketServer({ server });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert(address && typeof address !== 'string');
  const port = address.port;

  const wsClient = new WebSocket(`ws://127.0.0.1:${port}`);
  wsClient.on('error', () => {});
  await once(wsClient, 'open');

  const heldRequest = http.get({ host: '127.0.0.1', port, path: '/hold' }, (response) => {
    response.resume();
  });
  heldRequest.on('error', () => {});
  await requestStarted;

  let shutdownSettled = false;
  const shutdown = closeServerResources(server, wss, 'lifecycle test').then(() => {
    shutdownSettled = true;
  });
  if (wsClient.readyState !== WebSocket.CLOSED) await once(wsClient, 'close');
  await flushEventLoop();
  assert.equal(shutdownSettled, false, 'shutdown waits for the active HTTP request');
  assert.equal(
    wsClient.readyState,
    WebSocket.CLOSED,
    'shutdown closes WebSocket clients while HTTP drains',
  );

  heldResponse?.end('drained');
  await shutdown;
  heldRequest.destroy();
}

async function testHttpStopsAcceptingBeforeSlowWebSocketDrain(): Promise<void> {
  const server = http.createServer((_request, response) => response.end('ok'));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  let websocketDrainFinished = false;
  let releaseWsClose: (() => void) | null = null;
  let releaseWssClose: (() => void) | null = null;
  const slowWss = {
    clients: new Set([
      {
        readyState: WebSocket.OPEN,
        close: () => {},
        once: (event: string, listener: () => void) => {
          if (event === 'close') releaseWsClose = listener;
        },
        off: () => {},
        terminate: () => {},
      },
    ]),
    close: (callback: () => void) => {
      releaseWssClose = () => {
        websocketDrainFinished = true;
        callback();
      };
    },
  } as any;

  try {
    const shutdown = closeServerResources(server, slowWss, 'slow WebSocket test');
    await flushEventLoop();
    assert.equal(
      server.listening,
      false,
      'HTTP stops accepting before a slow WebSocket drain finishes',
    );
    assert.equal(websocketDrainFinished, false, 'the WebSocket drain is still pending');
    releaseWsClose?.();
    await flushEventLoop();
    releaseWssClose?.();
    await shutdown;
  } finally {
    releaseWsClose?.();
    releaseWssClose?.();
    if (server.listening) server.close();
  }
}

async function testTrackedHttpHandlerDrain(): Promise<void> {
  let releaseHandler: (() => void) | null = null;
  let requestStarted: (() => void) | null = null;
  const handlerStarted = new Promise<void>((resolve) => {
    requestStarted = resolve;
  });
  const handlerWork = new Promise<void>((resolve) => {
    releaseHandler = resolve;
  });
  const server = http.createServer((request, response) => {
    requestStarted?.();
    void trackHttpRequestWork(request, handlerWork).then(() => response.end('done'));
  });
  installHttpShutdownTracking(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert(address && typeof address !== 'string');
  const heldRequest = http.get({ host: '127.0.0.1', port: address.port, path: '/' });
  heldRequest.on('error', () => {});
  await handlerStarted;

  let settled = false;
  const shutdown = closeServerResources(server, null, 'tracked HTTP handler test').then(() => {
    settled = true;
  });
  await flushEventLoop();
  assert.equal(settled, false, 'shutdown waits for tracked handler work after listener close');
  releaseHandler?.();
  await shutdown;
  heldRequest.destroy();
}

async function testTimedOutHttpHandlerBarrier(): Promise<void> {
  let releaseHandler: (() => void) | null = null;
  let requestStarted: (() => void) | null = null;
  const handlerStarted = new Promise<void>((resolve) => {
    requestStarted = resolve;
  });
  const handlerWork = new Promise<void>((resolve) => {
    releaseHandler = resolve;
  });
  const server = http.createServer((request, response) => {
    requestStarted?.();
    void trackHttpRequestWork(request, handlerWork).then(() => {
      if (!response.destroyed) response.end('done');
    });
  });
  installHttpShutdownTracking(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert(address && typeof address !== 'string');
  const heldRequest = http.get({ host: '127.0.0.1', port: address.port, path: '/' });
  heldRequest.on('error', () => {});
  await handlerStarted;

  await assert.rejects(
    closeServerResources(server, null, 'timed HTTP handler test', 20),
    (error: unknown) => error instanceof AggregateError,
    'forced listener shutdown reports an uncooperative handler',
  );
  await assert.rejects(
    waitForHttpShutdownWork(20),
    (error: any) => error?.code === 'ERR_SHUTDOWN_TIMEOUT',
    'the shared HTTP barrier remains active until the handler settles',
  );
  releaseHandler?.();
  await waitForHttpShutdownWork(20);
  heldRequest.destroy();
}

async function testStandaloneStartupCancellation(): Promise<void> {
  const events: string[] = [];
  let shutdownRequested = false;
  await assert.rejects(
    startStandaloneServers({
      initializeDatabase: () => {
        events.push('database');
      },
      prepare: () => {
        events.push('prepare');
      },
      startServer: async () => {
        events.push('main');
        shutdownRequested = true;
      },
      startKdsServer: async () => {
        events.push('kds');
      },
      startServerApp: async () => {
        events.push('server-app');
      },
      isShutdownRequested: () => shutdownRequested,
    }),
    (error: any) =>
      error?.code === 'ERR_SHUTDOWN_ABORTED' &&
      /startup cancelled during shutdown/.test(error.message),
  );
  assert.deepEqual(
    events,
    ['database', 'prepare', 'main'],
    'shutdown between startup awaits prevents later listeners',
  );
}

async function testDatabaseImportShutdownCancellation(): Promise<void> {
  for (const mode of ['import', 'reset'] as const) {
    const child = spawn(
      process.execPath,
      [path.join(__dirname, 'database-import-shutdown-child.cjs'), mode],
      {
        cwd: path.resolve(__dirname, '..'),
        env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );

    let output = '';
    child.stdout.on('data', (chunk: Buffer) => {
      output += chunk.toString();
    });
    child.stderr.on('data', (chunk: Buffer) => {
      output += chunk.toString();
    });
    try {
      const [code, signal] = await new Promise<[number | null, NodeJS.Signals | null]>(
        (resolve, reject) => {
          const timer = setTimeout(
            () => reject(new Error(`database ${mode} cancellation child timed out: ${output}`)),
            20_000,
          );
          child.once('error', (error) => {
            clearTimeout(timer);
            reject(error);
          });
          child.once('exit', (exitCode, exitSignal) => {
            clearTimeout(timer);
            resolve([exitCode, exitSignal]);
          });
        },
      );
      assert.equal(signal, null, `database ${mode} cancellation child exited by signal: ${output}`);
      assert.equal(code, 0, `database ${mode} cancellation regression failed: ${output}`);
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    }
  }
}

async function testPreconnectedIdleTcpSocketDoesNotBlockShutdown(): Promise<void> {
  const server = http.createServer((_request, response) => response.end('ok'));
  installHttpShutdownTracking(server);
  let onConnection: (() => void) | null = null;
  const connected = new Promise<void>((resolve) => {
    onConnection = resolve;
  });
  server.once('connection', () => onConnection?.());

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert(address && typeof address !== 'string');

  const preconnect = net.createConnection({ host: '127.0.0.1', port: address.port });
  preconnect.on('error', () => {});
  try {
    await connected;
    const startedAt = Date.now();
    await closeServerResources(server, null, 'preconnect test', 1_000);
    assert.ok(
      Date.now() - startedAt < 1_000,
      'unused preconnected socket is closed immediately on shutdown',
    );
  } finally {
    preconnect.destroy();
  }
}

async function testInFlightKeepAliveRequestClosesImmediatelyAfterDrain(): Promise<void> {
  for (const sendHeadersEarly of [false, true]) {
    let releaseResponse: (() => void) | null = null;
    let onRequest: (() => void) | null = null;
    const requestStarted = new Promise<void>((resolve) => {
      onRequest = resolve;
    });

    const server = http.createServer((_request, response) => {
      if (sendHeadersEarly) {
        response.writeHead(200, { 'Content-Type': 'text/plain' });
        response.write('head-');
      }
      releaseResponse = () => response.end('tail');
      onRequest?.();
    });
    installHttpShutdownTracking(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    assert(address && typeof address !== 'string');

    const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
    try {
      let body = '';
      let connectionHeader: string | undefined;
      const clientDone = new Promise<void>((resolve, reject) => {
        const req = http.get({ host: '127.0.0.1', port: address.port, path: '/', agent }, (res) => {
          connectionHeader = res.headers.connection;
          res.setEncoding('utf8');
          res.on('data', (chunk) => {
            body += chunk;
          });
          res.once('end', resolve);
          res.once('error', reject);
        });
        req.once('error', reject);
      });

      await requestStarted;
      const startedAt = Date.now();
      const shutdown = closeServerResources(
        server,
        null,
        `keep-alive drain (${sendHeadersEarly ? 'headers-sent' : 'headers-pending'})`,
        1_000,
      );
      await flushEventLoop();
      releaseResponse?.();

      await Promise.all([clientDone, shutdown]);
      assert.ok(
        Date.now() - startedAt < 1_000,
        'in-flight keep-alive socket closes promptly after draining',
      );
      assert.equal(body, sendHeadersEarly ? 'head-tail' : 'tail');
      if (!sendHeadersEarly) {
        assert.equal(connectionHeader, 'close');
      }
    } finally {
      agent.destroy();
    }
  }

  for (const sendHeadersEarly of [false, true]) {
    let releaseResponse: (() => void) | null = null;
    let onRequest: (() => void) | null = null;
    const requestStarted = new Promise<void>((resolve) => {
      onRequest = resolve;
    });

    const server = http.createServer((_request, response) => {
      if (sendHeadersEarly) {
        response.writeHead(200, { 'Content-Type': 'text/plain' });
        response.write('head-');
      }
      releaseResponse = () => response.end('tail');
      onRequest?.();
    });
    installHttpShutdownTracking(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    assert(address && typeof address !== 'string');

    const client = net.createConnection({
      host: '127.0.0.1',
      port: address.port,
      allowHalfOpen: true,
    });
    try {
      let rawResponse = '';
      const serverFin = new Promise<void>((resolve, reject) => {
        client.setEncoding('utf8');
        client.on('data', (chunk) => {
          rawResponse += chunk;
        });
        client.once('end', resolve);
        client.once('error', reject);
      });
      client.write('GET / HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: keep-alive\r\n\r\n');

      await requestStarted;
      const startedAt = Date.now();
      const shutdown = closeServerResources(
        server,
        null,
        `half-open keep-alive drain (${sendHeadersEarly ? 'headers-sent' : 'headers-pending'})`,
        1_000,
      );
      await flushEventLoop();
      releaseResponse?.();

      await Promise.all([serverFin, shutdown]);
      assert.ok(
        Date.now() - startedAt < 1_000,
        'half-open keep-alive socket closes promptly without waiting for peer FIN',
      );
      assert.equal(client.writableEnded, false);
      const headerEnd = rawResponse.indexOf('\r\n\r\n');
      assert.ok(headerEnd > 0, 'response must include HTTP headers');
      const headers = rawResponse.slice(0, headerEnd).toLowerCase();
      const rawBody = rawResponse.slice(headerEnd + 4);
      if (sendHeadersEarly) {
        assert.match(headers, /\r\nconnection:\s*keep-alive\b/);
        assert.equal(rawBody, '5\r\nhead-\r\n4\r\ntail\r\n0\r\n\r\n');
      } else {
        assert.match(headers, /\r\nconnection:\s*close\b/);
        assert.equal(rawBody, 'tail');
      }
    } finally {
      client.destroy();
    }
  }
}

async function testUpgradeListenerCountPreservedWithoutUpgradeHandler(): Promise<void> {
  let receivedHttpRequest = false;
  const server = http.createServer((_request, response) => {
    receivedHttpRequest = true;
    response.end('ok');
  });
  installHttpShutdownTracking(server);
  assert.equal(
    server.listenerCount('upgrade'),
    0,
    'shutdown tracking must not add an upgrade listener when the server has none',
  );

  // Adding and removing an application upgrade handler returns listenerCount to 0.
  const noopUpgrade = (_req: http.IncomingMessage, socket: net.Socket): void => {
    socket.destroy();
  };
  server.on('upgrade', noopUpgrade);
  assert.ok(server.listenerCount('upgrade') > 0);
  server.off('upgrade', noopUpgrade);
  assert.equal(server.listenerCount('upgrade'), 0);

  server.on('upgrade', noopUpgrade);
  server.removeAllListeners('upgrade');
  assert.equal(server.listenerCount('upgrade'), 0);

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert(address && typeof address !== 'string');

  const client = net.createConnection({ host: '127.0.0.1', port: address.port });
  client.on('error', () => {});
  try {
    let rawResponse = '';
    const gotResponse = new Promise<void>((resolve) => {
      client.setEncoding('utf8');
      client.on('data', (chunk) => {
        rawResponse += chunk;
        if (rawResponse.includes('\r\n\r\nok')) resolve();
      });
    });
    client.write(
      'GET /ws HTTP/1.1\r\n' +
        'Host: 127.0.0.1\r\n' +
        'Connection: Upgrade\r\n' +
        'Upgrade: websocket\r\n' +
        'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n' +
        'Sec-WebSocket-Version: 13\r\n\r\n',
    );
    const gotFallback = await raceWithTimeout(
      gotResponse.then(() => true),
      1_000,
      false,
    );
    assert.equal(
      gotFallback,
      true,
      'Upgrade request without a server upgrade handler was swallowed',
    );
    assert.equal(
      receivedHttpRequest,
      true,
      'Node falls back to normal HTTP handling when listenerCount(upgrade) is 0',
    );
    await closeServerResources(server, null, 'no-upgrade-handler test', 1_000);
  } finally {
    client.destroy();
  }
}

async function testTrackedServerWithUpgradeHandlerDrainsUpgradedSocket(): Promise<void> {
  const server = http.createServer((_request, response) => response.end('ok'));
  installHttpShutdownTracking(server);
  const wss = new (await import('ws')).WebSocketServer({ noServer: true });
  server.on('upgrade', (request, socket, head) => {
    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit('connection', ws, request);
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert(address && typeof address !== 'string');

  const wsClient = new WebSocket(`ws://127.0.0.1:${address.port}/kds`);
  wsClient.on('error', () => {});
  await once(wsClient, 'open');

  const closeEvent = once(wsClient, 'close');
  await closeServerResources(server, wss, 'tracked upgrade handler test', 2_000);
  const [closeCode] = (await closeEvent) as [number, Buffer];
  assert.equal(closeCode, 1001, 'upgraded WebSocket drains cleanly instead of abrupt destroy');
}

async function testPendingHttpListenIsCancelled(): Promise<void> {
  const server = http.createServer((_request, response) => response.end('ok'));
  server.listen(0, '127.0.0.1');
  await closeServerResources(server, null, 'pending HTTP listen test');
  await flushEventLoop();
  assert.equal(
    server.listening,
    false,
    'shutdown cancels an HTTP listener that has not finished starting',
  );
}

async function testEntrypointCoverage(): Promise<void> {
  const runScenario = async (signal: 'SIGTERM' | 'SIGINT'): Promise<void> => {
    const app = new AppDouble();
    const process = new ProcessDouble();
    let cleanupCalls = 0;
    let windowDestroyCalls = 0;
    let quittingCalls = 0;
    const entrypoints = createShutdownEntrypoints({
      app,
      process,
      cleanup: async () => {
        cleanupCalls++;
        await new Promise<void>((resolve) => setImmediate(resolve));
      },
      setQuitting: () => {
        quittingCalls++;
      },
      destroyWindow: () => {
        windowDestroyCalls++;
      },
    });

    const cleanupPromise = entrypoints.runCleanup();
    assert.equal(
      entrypoints.shutdownSignal.aborted,
      true,
      `${signal} aborts the shared shutdown signal before cleanup settles`,
    );
    assert.strictEqual(
      cleanupPromise,
      entrypoints.runCleanup(),
      'repeated shutdown calls share one cleanup promise',
    );
    process.emit(signal);
    process.emit(signal);
    await cleanupPromise;
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(cleanupCalls, 1, `${signal} runs cleanup once`);
    assert.deepEqual(process.exitCodes, [0], `${signal} exits once after repeated signals`);
    assert.equal(quittingCalls, 1, `${signal} marks the app as quitting`);
    assert.equal(
      windowDestroyCalls,
      0,
      `${signal} does not destroy the window through the quit path`,
    );
  };

  for (const [label, trayQuit] of [
    ['normal quit', false],
    ['tray quit', true],
  ] as const) {
    const app = new AppDouble();
    const process = new ProcessDouble();
    let cleanupCalls = 0;
    let windowDestroyCalls = 0;
    let quittingCalls = 0;
    const entrypoints = createShutdownEntrypoints({
      app,
      process,
      cleanup: async () => {
        cleanupCalls++;
        await new Promise<void>((resolve) => setImmediate(resolve));
      },
      setQuitting: () => {
        quittingCalls++;
      },
      destroyWindow: () => {
        windowDestroyCalls++;
      },
    });
    const firstWillQuit = {
      prevented: false,
      preventDefault: () => {
        firstWillQuit.prevented = true;
      },
    };
    app.emit('before-quit');
    if (trayQuit) quittingCalls++;
    app.emit('will-quit', firstWillQuit);
    await entrypoints.runCleanup();
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(firstWillQuit.prevented, true, `${label} waits for cleanup`);
    assert.deepEqual(app.exitCodes, [0], `${label} exits Electron cleanly after cleanup`);
    assert.equal(cleanupCalls, 1, `${label} runs cleanup once`);
    assert.equal(
      quittingCalls,
      trayQuit ? 3 : 2,
      `${label} marks both quit entrypoints as quitting`,
    );
    assert.equal(windowDestroyCalls, 1, `${label} destroys the window after cleanup`);

    const secondWillQuit = {
      prevented: false,
      preventDefault: () => {
        secondWillQuit.prevented = true;
      },
    };
    app.emit('will-quit', secondWillQuit);
    assert.equal(secondWillQuit.prevented, false, `${label} allows the resumed quit`);
  }

  {
    const app = new AppDouble();
    const process = new ProcessDouble();
    let isInstallingUpdate = false;
    let cleanupStarted = false;
    let releaseCleanup: (() => void) | null = null;
    const cleanupHeld = new Promise<void>((resolve) => {
      releaseCleanup = resolve;
    });
    const entrypoints = createShutdownEntrypoints({
      app,
      process,
      cleanup: async () => {
        cleanupStarted = true;
        await cleanupHeld;
      },
      setQuitting: () => {},
      destroyWindow: () => {},
      isInstallingUpdate: () => isInstallingUpdate,
    });

    process.emit('SIGTERM');
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(cleanupStarted, true, 'signal starts shared cleanup before updater handoff');
    isInstallingUpdate = true;
    releaseCleanup?.();
    await entrypoints.runCleanup();
    await new Promise<void>((resolve) => setImmediate(resolve));

    assert.deepEqual(process.exitCodes, [], 'signal does not exit while updater handoff is active');
  }

  {
    const app = new AppDouble();
    const process = new ProcessDouble();
    let isInstallingUpdate = false;
    let rejectCleanup: ((error: Error) => void) | null = null;
    const cleanupFailed = new Promise<void>((_resolve, reject) => {
      rejectCleanup = reject;
    });
    const failure = new Error('signal cleanup failed during updater handoff');
    const entrypoints = createShutdownEntrypoints({
      app,
      process,
      cleanup: async () => {
        await cleanupFailed;
      },
      setQuitting: () => {},
      destroyWindow: () => {},
      isInstallingUpdate: () => isInstallingUpdate,
    });

    process.emit('SIGTERM');
    await new Promise<void>((resolve) => setImmediate(resolve));
    isInstallingUpdate = true;
    rejectCleanup?.(failure);
    await assert.rejects(entrypoints.runCleanup(), (error: unknown) => error === failure);
    await new Promise<void>((resolve) => setImmediate(resolve));

    assert.deepEqual(
      process.exitCodes,
      [],
      'signal does not exit after failed cleanup during updater handoff',
    );
  }

  await runScenario('SIGTERM');
  await runScenario('SIGINT');

  const startupFailureProcess = new ProcessDouble();
  let startupFailureObserved = false;
  const startupFailureEntrypoints = createShutdownEntrypoints({
    app: new AppDouble(),
    process: startupFailureProcess,
    cleanup: async () => {
      await new Promise<void>((resolve) => setImmediate(resolve));
    },
    setQuitting: () => {},
    destroyWindow: () => {},
    getSignalExitCode: () => (startupFailureObserved ? 1 : 0),
  });
  const startupFailureCleanup = startupFailureEntrypoints.runCleanup();
  startupFailureObserved = true;
  startupFailureProcess.emit('SIGTERM');
  await startupFailureCleanup;
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(
    startupFailureProcess.exitCodes,
    [1],
    'signal cleanup preserves a concurrent startup failure exit code',
  );

  const startupFailure = new Error('startup failed');
  const failingEntrypoints = createShutdownEntrypoints({
    app: new AppDouble(),
    process: new ProcessDouble(),
    cleanup: async () => {
      throw startupFailure;
    },
    setQuitting: () => {},
    destroyWindow: () => {},
  });
  await assert.rejects(
    failingEntrypoints.runCleanup(),
    (error: unknown) => error === startupFailure,
  );

  const startupFailureApp = new AppDouble();
  const startupFailureQuit = createShutdownEntrypoints({
    app: startupFailureApp,
    process: new ProcessDouble(),
    cleanup: async () => {},
    setQuitting: () => {},
    destroyWindow: () => {},
    getQuitExitCode: () => 1,
  });
  const startupFailureQuitEvent = {
    prevented: false,
    preventDefault: () => {
      startupFailureQuitEvent.prevented = true;
    },
  };
  startupFailureApp.emit('will-quit', startupFailureQuitEvent);
  await startupFailureQuit.runCleanup();
  await new Promise<void>((resolve) => setImmediate(resolve));
  assert.deepEqual(
    startupFailureApp.exitCodes,
    [1],
    'normal Electron quit preserves a concurrent startup failure exit code',
  );
  assert.equal(
    startupFailureApp.quitCount,
    0,
    'startup failure does not resume Electron quit as success',
  );
}

async function testExitCodeEscalation(): Promise<void> {
  let releaseCleanup: (() => void) | null = null;
  const cleanupStarted = new Promise<void>((resolve) => {
    releaseCleanup = resolve;
  });
  const shutdown = createExitCodeAwareShutdown(async () => {
    await cleanupStarted;
    return 0;
  });

  const first = shutdown(0);
  const second = shutdown(1);
  assert.strictEqual(first, second, 'exit-code callers share one cleanup promise');
  releaseCleanup?.();
  assert.equal(await first, 1, 'a later fatal shutdown caller escalates the exit code');

  const events: string[] = [];
  const orderedShutdown = createExitCodeAwareShutdown(
    async () => {
      events.push('cleanup');
      return 0;
    },
    {
      onShutdownRequested: () => {
        events.push('requested');
      },
    },
  );
  await orderedShutdown();
  assert.deepEqual(
    events,
    ['requested', 'cleanup'],
    'shared standalone shutdown requests integration cancellation before HTTP abort',
  );
}

async function testStandaloneDevServerShutdown(): Promise<void> {
  const devServerDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'flo-dev-server-shutdown-'));
  const child = spawn(process.execPath, ['dev-server.js'], {
    cwd: path.resolve(__dirname, '..'),
    env: {
      ...process.env,
      ELECTRON_RUN_AS_NODE: '1',
      PORT: '0',
      KDS_PORT: '0',
      SERVER_APP_PORT: '0',
      FLO_DEV_USER_DATA: devServerDataDir,
    },
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  let output = '';
  const ready = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error(`dev-server did not start: ${output}`)),
      20_000,
    );
    const collect = (chunk: Buffer) => {
      output += chunk.toString();
      if (output.includes('Server App running')) {
        clearTimeout(timer);
        resolve();
      }
    };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once('exit', (code, signal) => {
      if (code !== null || signal !== null) {
        clearTimeout(timer);
        reject(new Error(`dev-server exited before ready (${code ?? signal}): ${output}`));
      }
    });
  });

  try {
    await ready;
    if (process.platform === 'win32') {
      child.stdin?.write('SIGTERM\n');
    } else {
      child.kill('SIGTERM');
    }
    const [code, signal] = await new Promise<[number | null, NodeJS.Signals | null]>(
      (resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error(`dev-server did not exit: ${output}`)),
          20_000,
        );
        child.once('exit', (exitCode, exitSignal) => {
          clearTimeout(timer);
          resolve([exitCode, exitSignal]);
        });
      },
    );
    assert.equal(signal, null, 'standalone dev-server exits through its shutdown handler');
    assert.equal(code, 0, `standalone dev-server exits successfully: ${output}`);
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    fs.rmSync(devServerDataDir, { recursive: true, force: true });
  }
}

async function testStartupEntrypoint(
  startupRace = false,
  startupFailureRace = false,
  options: { backgroundLaunch?: boolean; newerDbMode?: string } = {},
): Promise<void> {
  const childEnv = {
    ...process.env,
    ELECTRON_RUN_AS_NODE: '1',
  };
  if (startupRace) childEnv.FLO_STARTUP_RACE = '1';
  else delete childEnv.FLO_STARTUP_RACE;
  if (startupFailureRace) childEnv.FLO_STARTUP_FAILURE_RACE = '1';
  else delete childEnv.FLO_STARTUP_FAILURE_RACE;
  if (options.backgroundLaunch) childEnv.FLOCAFE_BACKGROUND_LAUNCH = '1';
  else delete childEnv.FLOCAFE_BACKGROUND_LAUNCH;
  if (options.newerDbMode) childEnv.FLO_STARTUP_NEWER_DB_MODE = options.newerDbMode;
  else delete childEnv.FLO_STARTUP_NEWER_DB_MODE;
  const child = spawn(
    process.execPath,
    [
      '-r',
      path.join(__dirname, 'register-tsx.cjs'),
      path.join(__dirname, 'startup-failure-child.cjs'),
    ],
    {
      cwd: path.resolve(__dirname, '..'),
      env: childEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );

  let output = '';
  child.stdout.on('data', (chunk: Buffer) => {
    output += chunk.toString();
  });
  child.stderr.on('data', (chunk: Buffer) => {
    output += chunk.toString();
  });
  const [code, signal] = await new Promise<[number | null, NodeJS.Signals | null]>(
    (resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error(`startup-failure child timed out: ${output}`)),
        20_000,
      );
      child.once('error', (error) => {
        clearTimeout(timer);
        reject(error);
      });
      child.once('exit', (exitCode, exitSignal) => {
        clearTimeout(timer);
        resolve([exitCode, exitSignal]);
      });
    },
  );
  assert.equal(signal, null, `startup-failure child exited by signal: ${output}`);
  assert.equal(
    code,
    0,
    `${startupFailureRace ? 'startup failure race' : startupRace ? 'startup cancellation' : 'startup failure'} entrypoint coverage failed: ${output}`,
  );
  const resultLine = output.trim().split('\n').at(-1) || '';
  assert.equal(JSON.parse(resultLine).passed, true, output);
}

async function testOwnedServerStopEntrypoints(): Promise<void> {
  process.env.PORT = '0';
  process.env.KDS_PORT = '0';
  // Server App records the configured port, so use a real nonzero free port
  // here instead of probing Node's port-0 default (port 80).
  process.env.SERVER_APP_PORT = String(await getFreeTcpPort());

  // Keep this test independent of a real Electron app while still exercising
  // the owned server entrypoints and their better-sqlite3-backed lifecycle.
  const Module = require('module');
  const originalLoad = Module._load;
  Module._load = function (request: string, parent: unknown, isMain: boolean) {
    if (request === 'electron') {
      return {
        app: {
          isPackaged: true,
          getPath: () => testDir,
          getVersion: () => 'test',
        },
        safeStorage: {
          isEncryptionAvailable: () => false,
          encryptString: (value: string) => Buffer.from(value),
          decryptString: (value: Buffer) => value.toString(),
        },
        shell: { openExternal: () => Promise.resolve() },
      };
    }
    return originalLoad.apply(this, arguments as any);
  };

  try {
    const {
      initDatabase,
      closeDatabase,
      getDatabase,
      beginDatabaseShutdown,
      waitForDatabaseRequests,
      withDatabaseRequest,
      withDatabaseMaintenanceLock,
      isDatabaseMaintenanceActive,
    } = await import('../main/db');
    const mainServer = await import('../main/server');
    const kdsServer = await import('../main/kds-server');
    const serverApp = await import('../main/server-app');
    const cloudSync = await import('../main/services/cloud-sync');

    await mainServer.stopServer();
    await kdsServer.stopKdsServer();
    await serverApp.stopServerApp();
    initDatabase();

    let releaseFirstMaintenance: (() => void) | null = null;
    let releaseSecondMaintenance: (() => void) | null = null;
    const firstMaintenance = withDatabaseMaintenanceLock(
      () =>
        new Promise<void>((resolve) => {
          releaseFirstMaintenance = resolve;
        }),
    );
    const secondMaintenance = withDatabaseMaintenanceLock(
      () =>
        new Promise<void>((resolve) => {
          releaseSecondMaintenance = resolve;
        }),
    );
    const maintenanceDrain = waitForDatabaseRequests();
    let maintenanceDrainSettled = false;
    void maintenanceDrain.then(() => {
      maintenanceDrainSettled = true;
    });
    await flushEventLoop();
    assert.equal(
      maintenanceDrainSettled,
      false,
      'the database barrier waits for queued maintenance',
    );
    releaseFirstMaintenance?.();
    await flushEventLoop();
    assert.equal(
      maintenanceDrainSettled,
      false,
      'the database barrier waits for the active queued operation',
    );
    releaseSecondMaintenance?.();
    await Promise.all([firstMaintenance, secondMaintenance, maintenanceDrain]);

    const queuedCloudSync = new cloudSync.CloudSyncService();
    const db = getDatabase();
    db.prepare(`
      INSERT INTO settings (key, value, updated_at) VALUES ('diagnostics_consent', 'true', ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
    `).run(new Date().toISOString());
    let releaseQueuedMaintenance: (() => void) | null = null;
    const queuedMaintenance = withDatabaseMaintenanceLock(
      () =>
        new Promise<void>((resolve) => {
          releaseQueuedMaintenance = resolve;
        }),
    );
    for (let attempt = 0; attempt < 20 && !isDatabaseMaintenanceActive(); attempt++) {
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    assert.equal(
      isDatabaseMaintenanceActive(),
      true,
      'database maintenance starts before CloudSync queues work',
    );
    const queuedRequest = new AbortController();
    const queuedCloudWork = queuedCloudSync.queueSupportTicket(
      {
        client_ticket_id: 'shutdown-lifecycle-cloud-queue',
        subject: 'shutdown test',
        message: 'cancel queued support work',
        severity: 'normal',
        event_code: 'shutdown.test',
        diagnostics: { test: true },
      },
      queuedRequest.signal,
    );
    await flushEventLoop();
    queuedRequest.abort();
    await assert.rejects(
      queuedCloudWork,
      (error: any) => error?.code === 'ERR_SHUTDOWN_ABORTED',
      'CloudSync-owned queued request work observes the request cancellation',
    );
    try {
      const queuedCloudShutdown = queuedCloudSync.shutdown();
      const queuedCloudShutdownSettled = await raceWithTimeout(
        queuedCloudShutdown.then(() => true),
        1_000,
        false,
      );
      assert.equal(
        queuedCloudShutdownSettled,
        true,
        'CloudSync shutdown cancels its queued database work',
      );
    } finally {
      releaseQueuedMaintenance?.();
      await queuedMaintenance;
    }
    assert.equal(
      db
        .prepare('SELECT 1 FROM support_ticket_outbox WHERE client_ticket_id = ?')
        .get('shutdown-lifecycle-cloud-queue'),
      undefined,
      'cancelled CloudSync work does not write after shutdown',
    );

    let releaseDatabaseRequest: (() => void) | null = null;
    const activeDatabaseRequest = withDatabaseRequest(
      () =>
        new Promise<void>((resolve) => {
          releaseDatabaseRequest = resolve;
        }),
    );
    const cloudShutdown = cloudSync.cloudSync.shutdown();
    assert.strictEqual(
      cloudShutdown,
      cloudSync.cloudSync.shutdown(),
      'cloud shutdown is idempotent',
    );
    await cloudShutdown;
    const databaseDrain = waitForDatabaseRequests();
    let cloudShutdownSettled = false;
    void cloudShutdown.then(() => {
      cloudShutdownSettled = true;
    });
    await flushEventLoop();
    assert.equal(
      cloudShutdownSettled,
      true,
      'cloud shutdown settles without waiting for HTTP database work',
    );
    let databaseDrainSettled = false;
    void databaseDrain.then(() => {
      databaseDrainSettled = true;
    });
    await flushEventLoop();
    assert.equal(
      databaseDrainSettled,
      false,
      'the final database barrier waits for in-flight work',
    );
    releaseDatabaseRequest?.();
    await activeDatabaseRequest;
    await databaseDrain;

    await mainServer.startServer();
    await kdsServer.startKdsServer();
    await serverApp.startServerApp();

    // Verify the listeners through their kernel-assigned ephemeral ports and
    // keep resource-level WebSocket coverage in the previous phase.
    await Promise.all([
      new Promise<void>((resolve, reject) => {
        const request = http.get(
          { host: '127.0.0.1', port: mainServer.getServerPort(), path: '/api/health' },
          (response) => {
            response.resume();
            response.once('end', resolve);
          },
        );
        request.once('error', reject);
      }),
      new Promise<void>((resolve, reject) => {
        const request = http.get(
          { host: '127.0.0.1', port: kdsServer.getKdsPort(), path: '/api/health' },
          (response) => {
            response.resume();
            response.once('end', resolve);
          },
        );
        request.once('error', reject);
      }),
      new Promise<void>((resolve, reject) => {
        const request = http.get(
          { host: '127.0.0.1', port: serverApp.getServerAppPort(), path: '/api/health' },
          (response) => {
            response.resume();
            response.once('end', resolve);
          },
        );
        request.once('error', reject);
      }),
    ]);

    const serverAppUserId = 'server-app-shutdown-user';
    db.prepare(`
      INSERT OR REPLACE INTO users (id, name, email, password, role, is_active, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 1, ?, ?)
    `).run(
      serverAppUserId,
      'Server App Test User',
      'server-app-shutdown@example.com',
      'test',
      'server',
      new Date().toISOString(),
      new Date().toISOString(),
    );
    const { getJWTSecret } = await import('../main/routes/auth');
    const jwt = require('jsonwebtoken');
    const token = jwt.sign(
      { userId: serverAppUserId, email: 'server-app-shutdown@example.com', role: 'server' },
      getJWTSecret(),
    );
    const originalFetch = globalThis.fetch;
    let fetchStarted!: () => void;
    const fetchStartedPromise = new Promise<void>((resolve) => {
      fetchStarted = resolve;
    });
    globalThis.fetch = ((...args: any[]) =>
      new Promise((_resolve, reject) => {
        const signal = args[1]?.signal as AbortSignal | undefined;
        const rejectAborted = () => {
          const error = new Error('forwarded request aborted');
          error.name = 'AbortError';
          reject(error);
        };
        fetchStarted();
        if (signal?.aborted) rejectAborted();
        else signal?.addEventListener('abort', rejectAborted, { once: true });
      })) as typeof fetch;
    try {
      const forwardedResponse = new Promise<number>((resolve, reject) => {
        const forwardedRequest = http.get(
          {
            host: '127.0.0.1',
            port: serverApp.getServerAppPort(),
            path: '/api/categories',
            headers: { Authorization: `Bearer ${token}` },
          },
          (response) => {
            response.resume();
            response.once('end', () => resolve(response.statusCode ?? 0));
          },
        );
        forwardedRequest.once('error', reject);
      });
      await fetchStartedPromise;
      cancelHttpShutdownWork();
      assert.equal(
        await forwardedResponse,
        503,
        'aborted Server App forwarding completes its HTTP response',
      );
    } finally {
      globalThis.fetch = originalFetch;
    }

    const firstMainStop = mainServer.stopServer();
    assert.strictEqual(
      firstMainStop,
      mainServer.stopServer(),
      'main stop is idempotent while draining',
    );
    await firstMainStop;
    assert.equal(mainServer.isServerRunning(), false);

    const firstKdsStop = kdsServer.stopKdsServer();
    assert.strictEqual(
      firstKdsStop,
      kdsServer.stopKdsServer(),
      'KDS stop is idempotent while draining',
    );
    await firstKdsStop;
    assert.equal(kdsServer.isKdsServerRunning(), false);

    const firstServerAppStop = serverApp.stopServerApp();
    assert.strictEqual(
      firstServerAppStop,
      serverApp.stopServerApp(),
      'server app stop is idempotent while draining',
    );
    await firstServerAppStop;
    assert.equal(serverApp.isServerAppRunning(), false);

    await mainServer.stopServer();
    await kdsServer.stopKdsServer();
    await serverApp.stopServerApp();
    let maintenanceStarted: (() => void) | null = null;
    const startedMaintenance = new Promise<void>((resolve) => {
      maintenanceStarted = resolve;
    });
    let releaseMaintenance: (() => void) | null = null;
    let maintenanceAbortObserved = false;
    const uncooperativeMaintenance = withDatabaseMaintenanceLock(
      (signal) =>
        new Promise<void>((resolve) => {
          signal.addEventListener(
            'abort',
            () => {
              maintenanceAbortObserved = true;
            },
            { once: true },
          );
          releaseMaintenance = resolve;
          maintenanceStarted?.();
        }),
    );
    await startedMaintenance;
    beginDatabaseShutdown();
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(
      maintenanceAbortObserved,
      true,
      'database shutdown aborts active maintenance work',
    );
    await assert.rejects(
      waitForDatabaseRequests(10),
      (error: any) => error?.code === 'ERR_SHUTDOWN_TIMEOUT',
      'database shutdown bounds a non-cooperative maintenance drain',
    );
    releaseMaintenance?.();
    await uncooperativeMaintenance;
    await waitForDatabaseRequests();
    let lateDatabaseOperationRan = false;
    await assert.rejects(
      withDatabaseRequest(() => {
        lateDatabaseOperationRan = true;
      }),
      (error: any) => error?.code === 'ERR_SHUTDOWN_ABORTED',
      'late database requests are rejected after shutdown admission closes',
    );
    assert.equal(lateDatabaseOperationRan, false, 'late database operations never enter SQLite');
    let lateMaintenanceRan = false;
    await assert.rejects(
      withDatabaseMaintenanceLock(() => {
        lateMaintenanceRan = true;
      }),
      (error: any) => error?.code === 'ERR_SHUTDOWN_ABORTED',
      'late maintenance requests are rejected after shutdown admission closes',
    );
    assert.equal(lateMaintenanceRan, false, 'late maintenance never enters SQLite');
    closeDatabase();
  } finally {
    Module._load = originalLoad;
    try {
      fs.rmSync(testDir, { recursive: true, force: true });
    } catch {}
  }
}

// ── quitAndInstall ordering regression (#544) ────────────────────────────────
// When restart-and-install is invoked, cleanup must run *before*
// autoUpdater.quitAndInstall() calls app.quit(). If cleanup runs after, the
// shutdown coordinator's will-quit handler blocks the first quit with
// event.preventDefault() and later re-issues a plain app.quit() — causing the
// platform installer (Squirrel.Mac / NSIS / AppImage) to never relaunch the
// new version. This test verifies the coordinator's will-quit behaviour in
// both orderings so a regression is immediately visible.
async function testQuitAndInstallCleanupOrdering(): Promise<void> {
  // --- Correct ordering: cleanup finishes before quitAndInstall's will-quit ---
  {
    const app = new AppDouble();
    const process = new ProcessDouble();
    let isInstallingUpdate = false;
    let cleanupCalls = 0;
    let installCalls = 0;
    let installWillQuitPrevented = false;
    const updateState: UpdateShutdownState = {
      setInstallingUpdate: (value) => {
        isInstallingUpdate = value;
      },
      setQuitting: () => {},
    };
    const entrypoints = createShutdownEntrypoints({
      app,
      process,
      cleanup: async () => {
        cleanupCalls++;
      },
      setQuitting: () => {},
      destroyWindow: () => {},
      isInstallingUpdate: () => isInstallingUpdate,
    });
    const handler = createRestartAndInstallHandler({
      isInstallReady: () => true,
      authorize: () => ({ ok: true }),
      runCleanup: entrypoints.runCleanup,
      quitAndInstall: () => {
        installCalls++;
        const willQuit = {
          prevented: false,
          preventDefault: () => {
            willQuit.prevented = true;
          },
        };
        app.emit('will-quit', willQuit);
        installWillQuitPrevented = willQuit.prevented;
      },
      updateState,
      onInstallFailure: () => {},
      warn: () => {},
      error: () => {},
    });

    const result = await handler({}, '1234');

    assert.deepEqual(result, { success: true });
    assert.equal(installCalls, 1, 'quitAndInstall runs once after handler cleanup');
    assert.equal(
      installWillQuitPrevented,
      false,
      'will-quit is NOT blocked after the handler cleanup (installer can relaunch)',
    );
    assert.equal(cleanupCalls, 1, 'cleanup ran exactly once');
  }

  // --- Handler waits for cleanup before installing ---
  {
    const app = new AppDouble();
    const process = new ProcessDouble();
    let isInstallingUpdate = false;
    let cleanupFinished = false;
    let installCalls = 0;
    let releaseCleanup: (() => void) | null = null;
    const cleanupHeld = new Promise<void>((resolve) => {
      releaseCleanup = resolve;
    });
    const updateState: UpdateShutdownState = {
      setInstallingUpdate: (value) => {
        isInstallingUpdate = value;
      },
      setQuitting: () => {},
    };

    const entrypoints = createShutdownEntrypoints({
      app,
      process,
      cleanup: async () => {
        await cleanupHeld;
        cleanupFinished = true;
      },
      setQuitting: () => {},
      destroyWindow: () => {},
      isInstallingUpdate: () => isInstallingUpdate,
    });
    const handler = createRestartAndInstallHandler({
      isInstallReady: () => true,
      authorize: () => ({ ok: true }),
      runCleanup: entrypoints.runCleanup,
      quitAndInstall: () => {
        installCalls++;
      },
      updateState,
      onInstallFailure: () => {},
      warn: () => {},
      error: () => {},
    });

    const installPromise = handler({}, '1234');
    await new Promise<void>((resolve) => setImmediate(resolve));
    assert.equal(installCalls, 0, 'quitAndInstall waits for handler cleanup');
    assert.equal(cleanupFinished, false, 'handler cleanup is still pending');

    releaseCleanup?.();
    const result = await installPromise;

    assert.deepEqual(result, { success: true });
    assert.equal(installCalls, 1, 'quitAndInstall runs after handler cleanup');
    assert.equal(cleanupFinished, true, 'handler cleanup settles before installation');
  }

  // --- A concurrent normal quit does not preempt the updater handoff ---
  {
    const app = new AppDouble();
    const process = new ProcessDouble();
    let releaseCleanup: (() => void) | null = null;
    const cleanupHeld = new Promise<void>((resolve) => {
      releaseCleanup = resolve;
    });
    let isInstallingUpdate = true;

    const entrypoints = createShutdownEntrypoints({
      app,
      process,
      cleanup: async () => {
        await cleanupHeld;
      },
      setQuitting: () => {},
      destroyWindow: () => {},
      isInstallingUpdate: () => isInstallingUpdate,
    });

    const cleanupPromise = entrypoints.runCleanup();
    const willQuit = {
      prevented: false,
      preventDefault: () => {
        willQuit.prevented = true;
      },
    };
    app.emit('will-quit', willQuit);
    assert.equal(willQuit.prevented, true, 'concurrent quit waits for in-flight cleanup');

    releaseCleanup?.();
    await cleanupPromise;
    await new Promise<void>((resolve) => setImmediate(resolve));

    assert.equal(app.quitCount, 0, 'normal quit does not preempt quitAndInstall after cleanup');
    assert.deepEqual(
      app.exitCodes,
      [],
      'normal quit does not call app.exit when installing update',
    );
    isInstallingUpdate = false;
  }

  // --- Timeout during pre-install cleanup: rejection settles and allows updater quit ---
  {
    const app = new AppDouble();
    const process = new ProcessDouble();
    const timeout = Object.assign(new Error('Cleanup step timed out'), {
      code: 'ERR_SHUTDOWN_TIMEOUT',
    });
    let isInstallingUpdate = true;
    let fatalExitCalled = false;

    const coordinator = createShutdownCoordinator(
      () => [
        {
          name: 'timed out service',
          run: () => {
            throw timeout;
          },
        },
      ],
      {
        onFatalTimeout: () => {
          if (!isInstallingUpdate) {
            fatalExitCalled = true;
            app.exit(1);
          }
        },
      },
    );

    const entrypoints = createShutdownEntrypoints({
      app,
      process,
      cleanup: coordinator,
      setQuitting: () => {},
      destroyWindow: () => {},
    });

    // When isInstallingUpdate = true, runCleanup() rejects with the timeout error
    // but onFatalTimeout does NOT force-kill the process via app.exit(1)
    await assert.rejects(entrypoints.runCleanup(), (error: unknown) => error === timeout);
    assert.equal(fatalExitCalled, false, 'pre-install timeout does not invoke fatal app.exit');
    assert.deepEqual(app.exitCodes, [], 'app.exit was not called on pre-install cleanup timeout');

    // Rejection still marks cleanup as finished, so subsequent quitAndInstall's will-quit is allowed
    const willQuit = {
      prevented: false,
      preventDefault: () => {
        willQuit.prevented = true;
      },
    };
    app.emit('will-quit', willQuit);
    await new Promise<void>((resolve) => setImmediate(resolve));

    assert.equal(
      willQuit.prevented,
      false,
      'will-quit is NOT blocked even if cleanup timed out (updater can still proceed to install)',
    );
  }

  // --- Concurrent quit during failing cleanup does not force app.exit when isInstallingUpdate is true ---
  {
    const app = new AppDouble();
    const process = new ProcessDouble();
    const failure = new Error('Cleanup failed during concurrent quit');
    let reportedFailure = false;

    const entrypoints = createShutdownEntrypoints({
      app,
      process,
      cleanup: async () => {
        throw failure;
      },
      setQuitting: () => {},
      destroyWindow: () => {},
      isInstallingUpdate: () => true,
      reportFailure: () => {
        reportedFailure = true;
      },
    });

    // Concurrent quit triggers will-quit before cleanup completes
    const willQuit = {
      prevented: false,
      preventDefault: () => {
        willQuit.prevented = true;
      },
    };
    app.emit('will-quit', willQuit);
    assert.equal(willQuit.prevented, true, 'concurrent quit waits for in-flight cleanup');

    // Let cleanup reject
    await assert.rejects(entrypoints.runCleanup(), (err: unknown) => err === failure);
    await new Promise<void>((resolve) => setImmediate(resolve));

    assert.equal(reportedFailure, true, 'failure is reported');
    assert.deepEqual(
      app.exitCodes,
      [],
      'app.exit was NOT called on concurrent quit rejection during update',
    );
  }

  // --- Concurrent quit during failing cleanup forces app.exit(1) when isInstallingUpdate is false ---
  {
    const app = new AppDouble();
    const process = new ProcessDouble();
    const failure = new Error('Cleanup failed during non-update concurrent quit');
    let reportedFailure = false;

    const entrypoints = createShutdownEntrypoints({
      app,
      process,
      cleanup: async () => {
        throw failure;
      },
      setQuitting: () => {},
      destroyWindow: () => {},
      isInstallingUpdate: () => false,
      reportFailure: () => {
        reportedFailure = true;
      },
    });

    const willQuit = {
      prevented: false,
      preventDefault: () => {
        willQuit.prevented = true;
      },
    };
    app.emit('will-quit', willQuit);
    assert.equal(willQuit.prevented, true, 'concurrent quit waits for in-flight cleanup');

    await assert.rejects(entrypoints.runCleanup(), (err: unknown) => err === failure);
    await new Promise<void>((resolve) => setImmediate(resolve));

    assert.equal(reportedFailure, true, 'failure is reported');
    assert.deepEqual(
      app.exitCodes,
      [1],
      'app.exit(1) was called on concurrent quit rejection when not updating',
    );
  }

  // --- Failed quitAndInstall hands off to relaunch ---
  {
    let isInstallingUpdate = false;
    let isQuitting = false;
    const updateState: UpdateShutdownState = {
      setInstallingUpdate: (value) => {
        isInstallingUpdate = value;
      },
      setQuitting: (value) => {
        isQuitting = value;
      },
    };
    const installError = new Error('Squirrel failed to spawn installer');
    let installSawActiveState = false;
    let cleanupFinished = false;
    let installFailureHandled = false;
    const handler = createRestartAndInstallHandler({
      isInstallReady: () => true,
      authorize: () => ({ ok: true }),
      runCleanup: async () => {
        cleanupFinished = true;
      },
      quitAndInstall: () => {
        installSawActiveState = isInstallingUpdate && isQuitting;
        throw installError;
      },
      updateState,
      onInstallFailure: (error) => {
        installFailureHandled = error === installError && cleanupFinished;
      },
      warn: () => {},
      error: () => {},
    });

    const result = await handler({}, '1234');
    assert.deepEqual(result, { success: false, error: installError.message });
    assert.equal(
      installSawActiveState,
      true,
      'quitAndInstall runs while updater shutdown state is active',
    );
    assert.equal(installFailureHandled, true, 'install failure is handed off after cleanup');
    assert.equal(isInstallingUpdate, true, 'failed installation keeps the relaunch handoff active');
    assert.equal(isQuitting, true, 'failed installation keeps shutdown active during relaunch');
  }

  // --- AutoUpdater error events during install hand off to relaunch ---
  {
    let isInstallingUpdate = true;
    let isQuitting = true;
    let updaterPhase: 'check' | 'download' = 'download';
    let reportedStatus: unknown;
    let installFailure: unknown;
    const handleError = createAutoUpdaterErrorHandler({
      getPhase: () => updaterPhase,
      setPhase: (phase) => {
        updaterPhase = phase;
      },
      isInstallReady: () => false,
      isInstallingUpdate: () => isInstallingUpdate,
      setUpdateStatus: (status) => {
        reportedStatus = status;
      },
      onInstallFailure: (error) => {
        installFailure = error;
      },
      logInfo: () => {},
    });
    const updaterError = new Error('Updater failed during background operation');

    handleError(updaterError);

    assert.equal(
      reportedStatus,
      undefined,
      'install error does not replace the staged update status during shutdown',
    );
    assert.equal(
      installFailure,
      updaterError,
      'install error event hands off to relaunch recovery',
    );
    assert.equal(updaterPhase, 'check', 'updater error callback resets its phase');
    assert.equal(isInstallingUpdate, true, 'updater error preserves active install state');
    assert.equal(isQuitting, true, 'updater error preserves quitting state');

    isInstallingUpdate = false;
    isQuitting = false;
    updaterPhase = 'download';
    reportedStatus = undefined;
    installFailure = undefined;
    handleError(updaterError);
    assert.deepEqual(
      reportedStatus,
      {
        status: 'check-failed',
        reason: 'download-failed',
        error: updaterError.message,
      },
      'background updater error still updates status outside installation',
    );
    assert.equal(installFailure, undefined, 'background updater error does not request a relaunch');
  }
}

/**
 * Reproduces the native event order that shut load recovery down on
 * Windows/Linux: destroying the last window raises `window-all-closed` while
 * the replacement window does not exist yet, so a quit admitted there aborts
 * recovery mid-flight.
 */
async function testFailedWindowRecovery(): Promise<void> {
  interface RecoveryHarness {
    recovery: FailedWindowRecovery;
    failedWindow: RecoverableWindow;
    mainWindow: RecoverableWindow | null;
    destroyed: { value: boolean };
    creates: { value: number };
    relaunches: string[];
    logErrors: unknown[];
    quitCalls: { value: number };
    aborted: { value: boolean };
    runtimeHealthy: { value: boolean };
    /** Wired exactly like the production all-closed listener. */
    handleAllWindowsClosed: (platform: string) => void;
  }

  const buildHarness = (
    createWindow: (harness: RecoveryHarness) => void,
    platform = 'win32',
  ): RecoveryHarness => {
    const destroyed = { value: false };
    const harness: RecoveryHarness = {
      failedWindow: {
        isDestroyed: () => destroyed.value,
        destroy: () => {
          destroyed.value = true;
          // Electron emits window-all-closed from the native destroy, before
          // the recovery path can create the replacement.
          harness.handleAllWindowsClosed(platform);
        },
      },
      mainWindow: null,
      destroyed,
      creates: { value: 0 },
      relaunches: [],
      logErrors: [],
      quitCalls: { value: 0 },
      aborted: { value: false },
      runtimeHealthy: { value: true },
      recovery: undefined as unknown as FailedWindowRecovery,
      handleAllWindowsClosed: (activePlatform: string) => {
        if (shouldQuitOnAllWindowsClosed(activePlatform, harness.recovery.isReplacingWindow())) {
          harness.quitCalls.value += 1;
        }
      },
    };
    harness.recovery = createFailedWindowRecovery({
      getMainWindow: () => harness.mainWindow,
      isAborted: () => harness.aborted.value,
      isRuntimeHealthy: () => harness.runtimeHealthy.value,
      requestRelaunch: (reason) => {
        harness.relaunches.push(reason);
      },
      createWindow: () => {
        harness.creates.value += 1;
        createWindow(harness);
      },
      logError: (_message, error) => {
        harness.logErrors.push(error);
      },
    });
    harness.mainWindow = harness.failedWindow;
    return harness;
  };

  const replaceWithLiveWindow = (harness: RecoveryHarness): void => {
    const replacement: RecoverableWindow = { isDestroyed: () => false, destroy: () => {} };
    harness.mainWindow = replacement;
    // A replacement that itself closes must be able to quit the app again.
    harness.handleAllWindowsClosed('win32');
  };

  // Success: the destroy raises all-closed while the replacement is pending,
  // yet neither quit nor relaunch is admitted.
  const success = buildHarness(replaceWithLiveWindow);
  success.recovery.recover(success.failedWindow);
  assert.equal(success.destroyed.value, true, 'recovery destroys the failed window');
  assert.equal(success.creates.value, 1, 'recovery builds exactly one replacement window');
  assert.equal(
    success.quitCalls.value,
    0,
    'destroying the failed window during recovery must not quit the app',
  );
  assert.deepEqual(success.relaunches, [], 'successful recovery does not request a relaunch');
  assert.equal(
    success.recovery.isReplacingWindow(),
    false,
    'recovery flag is restored after success',
  );
  assert.equal(
    shouldQuitOnAllWindowsClosed('win32', success.recovery.isReplacingWindow()),
    true,
    'a normal all-closed after recovery still quits on Windows',
  );

  // Create failure: relaunch is requested, the flag is restored, and the
  // queued all-closed event still cannot quit.
  const createFailure = buildHarness(() => {
    throw new Error('window construction failed');
  });
  createFailure.recovery.recover(createFailure.failedWindow);
  assert.deepEqual(
    createFailure.relaunches,
    ['window-load-recovery-create-failed'],
    'recreation failure requests a relaunch',
  );
  assert.equal(createFailure.logErrors.length, 1, 'recreation failure is logged');
  assert.equal(createFailure.quitCalls.value, 0, 'a failed replacement must not quit the app');
  assert.equal(
    createFailure.recovery.isReplacingWindow(),
    false,
    'recovery flag is restored after a failed create',
  );
  const afterFailure = buildHarness(replaceWithLiveWindow);
  afterFailure.recovery.recover(afterFailure.failedWindow);
  assert.equal(
    afterFailure.quitCalls.value,
    0,
    'the restored flag is a real flag, not a stuck one',
  );

  // Already-destroyed input: destroy is skipped but a replacement is still built.
  let redundantDestroys = 0;
  const alreadyDestroyed = buildHarness(replaceWithLiveWindow);
  alreadyDestroyed.destroyed.value = true;
  alreadyDestroyed.failedWindow.destroy = () => {
    redundantDestroys += 1;
  };
  alreadyDestroyed.recovery.recover(alreadyDestroyed.failedWindow);
  assert.equal(redundantDestroys, 0, 'an already-destroyed window is not destroyed twice');
  assert.equal(alreadyDestroyed.creates.value, 1, 'an already-destroyed window is still replaced');
  assert.equal(
    alreadyDestroyed.quitCalls.value,
    0,
    'replacement after double destroy does not quit',
  );

  // Normal close outside recovery keeps the platform quit policy, while startup suppresses it.
  const idle = buildHarness(replaceWithLiveWindow);
  idle.handleAllWindowsClosed('win32');
  idle.handleAllWindowsClosed('linux');
  assert.equal(idle.quitCalls.value, 2, 'normal Windows/Linux all-closed still quits');
  idle.handleAllWindowsClosed('darwin');
  assert.equal(idle.quitCalls.value, 2, 'macOS never quits on all-closed');
  assert.equal(
    shouldQuitOnAllWindowsClosed('win32', false, true),
    false,
    'Windows does not quit on all-closed while runtime is starting',
  );
  assert.equal(
    shouldQuitOnAllWindowsClosed('linux', false, true),
    false,
    'Linux does not quit on all-closed while runtime is starting',
  );

  // Unhealthy runtime relaunches instead of destroying a window it cannot replace.
  const unhealthy = buildHarness(replaceWithLiveWindow);
  unhealthy.runtimeHealthy.value = false;
  unhealthy.recovery.recover(unhealthy.failedWindow);
  assert.deepEqual(
    unhealthy.relaunches,
    ['window-load-retry-exhausted'],
    'unhealthy runtime relaunches',
  );
  assert.equal(unhealthy.destroyed.value, false, 'unhealthy runtime leaves the window alone');

  // Only one in-place recovery is attempted; later failures relaunch.
  const secondAttempt = buildHarness(replaceWithLiveWindow);
  secondAttempt.recovery.recover(secondAttempt.failedWindow);
  const secondFailure: RecoverableWindow = { isDestroyed: () => false, destroy: () => {} };
  secondAttempt.mainWindow = secondFailure;
  secondAttempt.recovery.recover(secondFailure);
  assert.deepEqual(
    secondAttempt.relaunches,
    ['window-load-recovery-failed'],
    'a second failure escalates to a relaunch',
  );
  assert.equal(secondAttempt.creates.value, 1, 'the second failure does not rebuild again');

  // A successful load re-arms in-place recovery for the replacement window.
  const rearmed = buildHarness(replaceWithLiveWindow);
  rearmed.recovery.recover(rearmed.failedWindow);
  rearmed.recovery.markLoadSucceeded();
  const reloadedWindow: RecoverableWindow = { isDestroyed: () => false, destroy: () => {} };
  rearmed.mainWindow = reloadedWindow;
  rearmed.recovery.recover(reloadedWindow);
  assert.equal(rearmed.creates.value, 2, 'a successful load re-arms in-place recovery');
  assert.deepEqual(rearmed.relaunches, [], 'the re-armed attempt does not relaunch first');

  // Quits and shutdowns already in progress own the lifecycle.
  const aborted = buildHarness(replaceWithLiveWindow);
  aborted.aborted.value = true;
  aborted.recovery.recover(aborted.failedWindow);
  assert.equal(
    aborted.destroyed.value,
    false,
    'an in-progress quit is not interrupted by recovery',
  );
  assert.deepEqual(aborted.relaunches, [], 'an in-progress quit does not relaunch');

  // A stale failed window is ignored once the main window moved on.
  const stale = buildHarness(replaceWithLiveWindow);
  stale.mainWindow = { isDestroyed: () => false, destroy: () => {} };
  stale.recovery.recover(stale.failedWindow);
  assert.equal(stale.destroyed.value, false, 'a window that is no longer main is not destroyed');

  console.log('Failed-window recovery lifecycle tests passed.');
}

(async () => {
  console.log('phase coordinator');
  await testCoordinatorOrderingAndIdempotency();
  await testDatabaseCloseRequiresSuccessfulDrains();
  await testTimedOutCleanupUsesFatalBarrier();
  console.log('phase resources');
  await testActiveHttpAndWebSocketDrain();
  await testHttpStopsAcceptingBeforeSlowWebSocketDrain();
  await testTrackedHttpHandlerDrain();
  await testTimedOutHttpHandlerBarrier();
  await testPreconnectedIdleTcpSocketDoesNotBlockShutdown();
  await testInFlightKeepAliveRequestClosesImmediatelyAfterDrain();
  await testUpgradeListenerCountPreservedWithoutUpgradeHandler();
  await testTrackedServerWithUpgradeHandlerDrainsUpgradedSocket();
  await testPendingHttpListenIsCancelled();
  console.log('phase entrypoints');
  await testEntrypointCoverage();
  await testExitCodeEscalation();
  await testStartupEntrypoint();
  await testStartupEntrypoint(true);
  await testStartupEntrypoint(false, true);
  await testStartupEntrypoint(false, false, { backgroundLaunch: true });
  await testStartupEntrypoint(false, false, {
    backgroundLaunch: true,
    newerDbMode: 'background',
  });
  await testStandaloneDevServerShutdown();
  await testStandaloneStartupCancellation();
  await testDatabaseImportShutdownCancellation();
  console.log('phase owned servers');
  await testOwnedServerStopEntrypoints();
  console.log('phase update install ordering');
  await testQuitAndInstallCleanupOrdering();
  console.log('phase window recovery');
  await testFailedWindowRecovery();
  console.log('Shutdown lifecycle tests passed.');
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
