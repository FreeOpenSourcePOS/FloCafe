import type * as http from 'node:http';
import type * as net from 'node:net';
import { WebSocket, type WebSocketServer } from 'ws';

/** Maximum duration allowed for clean shutdown before forceful termination. */
export const SHUTDOWN_TIMEOUT_MS = 10_000;

export function createShutdownCancellationError(label: string): Error & { code: string } {
  const error = new Error(`${label} startup cancelled during shutdown`) as Error & { code: string };
  error.code = 'ERR_SHUTDOWN_ABORTED';
  return error;
}

type ClosableHttpServer = http.Server & {
  closeIdleConnections?: () => void;
  closeAllConnections?: () => void;
};

type HttpRequestState = {
  controller: AbortController;
  work: Set<Promise<unknown>>;
  released: boolean;
  owner: HttpServerState;
  response: http.ServerResponse;
  socket: net.Socket | null;
};

type HttpServerState = {
  requests: Set<HttpRequestState>;
  sockets: Map<net.Socket, number>;
  upgradedSockets: Set<net.Socket>;
  closing: boolean;
  closed: boolean;
};

const httpServerStates = new WeakMap<http.Server, HttpServerState>();
const trackedHttpServerStates = new Set<HttpServerState>();
const httpRequestStates = new WeakMap<object, HttpRequestState>();
const shuttingDownHttpServers = new Set<HttpServerState>();

function disableKeepAlive(response: http.ServerResponse): void {
  response.shouldKeepAlive = false;
  if (!response.headersSent && typeof response.setHeader === 'function') {
    try {
      response.setHeader('Connection', 'close');
    } catch {
      // Ignore if the response stream is already finalized or destroyed.
    }
  }
}

function endSocketIfIdle(state: HttpServerState, socket: net.Socket | null): void {
  if (!state.closing || !socket || socket.destroyed) return;
  if (state.upgradedSockets.has(socket)) return;
  if ((state.sockets.get(socket) ?? 0) > 0) return;
  if (typeof socket.destroySoon === 'function') {
    socket.destroySoon();
  } else if (!socket.writableEnded) {
    socket.end();
  }
}

function closeUnstartedSockets(state: HttpServerState): void {
  // Node's closeIdleConnections() skips preconnected sockets with zero bytes read.
  for (const [socket, activeRequests] of state.sockets) {
    if (activeRequests > 0 || state.upgradedSockets.has(socket) || socket.destroyed) continue;
    if (socket.bytesRead === 0) socket.destroy();
  }
}

export function installHttpShutdownTracking(server: http.Server): HttpServerState {
  const existing = httpServerStates.get(server);
  if (existing) return existing;

  const state: HttpServerState = {
    requests: new Set(),
    sockets: new Map(),
    upgradedSockets: new Set(),
    closing: false,
    closed: false,
  };
  httpServerStates.set(server, state);
  trackedHttpServerStates.add(state);

  const registerSocket = (socket: net.Socket): void => {
    if (state.sockets.has(socket)) return;
    state.sockets.set(socket, 0);
    socket.once('close', () => {
      state.sockets.delete(socket);
      state.upgradedSockets.delete(socket);
    });
  };

  const onConnection = (socket: net.Socket): void => {
    registerSocket(socket);
    if (
      state.closing &&
      !state.upgradedSockets.has(socket) &&
      socket.bytesRead === 0 &&
      !socket.destroyed
    ) {
      socket.destroy();
    }
  };

  const onUpgrade = (_request: http.IncomingMessage, socket: net.Socket): void => {
    if (socket.destroyed) return;
    state.upgradedSockets.add(socket);
    socket.once('close', () => state.upgradedSockets.delete(socket));
  };
  let upgradeTrackerAttached = false;
  let mutatingUpgradeTracker = false;

  const attachUpgradeTracker = (): void => {
    if (upgradeTrackerAttached) return;
    upgradeTrackerAttached = true;
    mutatingUpgradeTracker = true;
    try {
      server.prependListener('upgrade', onUpgrade);
    } finally {
      mutatingUpgradeTracker = false;
    }
  };

  const detachUpgradeTracker = (): void => {
    if (!upgradeTrackerAttached) return;
    upgradeTrackerAttached = false;
    mutatingUpgradeTracker = true;
    try {
      server.off('upgrade', onUpgrade);
    } finally {
      mutatingUpgradeTracker = false;
    }
  };

  server.prependListener('connection', onConnection);
  server.prependListener('secureConnection', onConnection);
  // Keep listenerCount('upgrade') === 0 unless the server registers an upgrade handler.
  if (server.listenerCount('upgrade') > 0) attachUpgradeTracker();
  server.on('newListener', (event: string | symbol) => {
    if (event === 'upgrade' && !mutatingUpgradeTracker) attachUpgradeTracker();
  });
  server.on('removeListener', (event: string | symbol, listener: (...args: unknown[]) => void) => {
    if (event !== 'upgrade' || mutatingUpgradeTracker) return;
    if (listener === onUpgrade) {
      upgradeTrackerAttached = false;
      if (server.listenerCount('upgrade') > 0) attachUpgradeTracker();
      return;
    }
    if (upgradeTrackerAttached && server.listenerCount('upgrade') === 1) {
      detachUpgradeTracker();
    }
  });

  server.prependListener('request', (request, response) => {
    const socket = (request.socket as net.Socket | null) ?? null;
    if (socket) {
      registerSocket(socket);
      state.sockets.set(socket, (state.sockets.get(socket) ?? 0) + 1);
    }
    if (state.closing) disableKeepAlive(response);

    const requestState: HttpRequestState = {
      controller: new AbortController(),
      work: new Set(),
      released: false,
      owner: state,
      response,
      socket,
    };
    state.requests.add(requestState);
    httpRequestStates.set(request, requestState);
    const release = (): void => {
      if (requestState.released) return;
      requestState.released = true;
      if (socket && state.sockets.has(socket)) {
        const nextCount = Math.max(0, (state.sockets.get(socket) ?? 1) - 1);
        state.sockets.set(socket, nextCount);
      }
      if (requestState.work.size === 0) state.requests.delete(requestState);
      endSocketIfIdle(state, socket);
    };
    response.once('finish', release);
    response.once('close', release);
  });
  return state;
}

export function getHttpRequestSignal(request: object): AbortSignal | undefined {
  return httpRequestStates.get(request)?.controller.signal;
}

export function trackHttpRequestWork<T>(request: object, operation: Promise<T>): Promise<T> {
  const requestState = httpRequestStates.get(request);
  if (!requestState) return operation;
  requestState.work.add(operation);
  void operation
    .finally(() => {
      requestState.work.delete(operation);
      if (requestState.released && requestState.work.size === 0) {
        requestState.owner.requests.delete(requestState);
        if (requestState.owner.requests.size === 0) {
          shuttingDownHttpServers.delete(requestState.owner);
          if (requestState.owner.closed) trackedHttpServerStates.delete(requestState.owner);
        }
      }
    })
    .catch(() => {});
  return operation;
}

async function waitForHttpRequestWork(state: HttpServerState): Promise<void> {
  while (true) {
    const work = [...state.requests].flatMap((request) => [...request.work]);
    if (work.length === 0) return;
    await Promise.allSettled(work);
  }
}

function abortHttpRequests(state: HttpServerState): void {
  for (const request of state.requests) request.controller.abort();
}

export type ShutdownStep = {
  name: string;
  run: () => void | Promise<void>;
  blocksDatabase?: boolean;
  databaseClose?: boolean;
};

export type ShutdownCoordinatorOptions = {
  onFatalTimeout?: (error: unknown) => void;
};

function isAlreadyClosedError(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return code === 'ERR_SERVER_NOT_RUNNING' || code === 'ERR_SOCKET_CLOSED';
}

function createTimeoutError(label: string, timeoutMs: number): Error & { code: string } {
  const error = new Error(`${label} shutdown timed out after ${timeoutMs}ms`) as Error & {
    code: string;
  };
  error.code = 'ERR_SHUTDOWN_TIMEOUT';
  return error;
}

export function isShutdownTimeout(error: unknown): boolean {
  if ((error as { code?: unknown } | null)?.code === 'ERR_SHUTDOWN_TIMEOUT') return true;
  return (
    error instanceof AggregateError && error.errors.some((nested) => isShutdownTimeout(nested))
  );
}

async function withShutdownTimeout<T>(
  operation: Promise<T>,
  label: string,
  forceClose: () => void,
  timeoutMs = SHUTDOWN_TIMEOUT_MS,
): Promise<T> {
  let timeout: NodeJS.Timeout | undefined;
  const timeoutPromise = new Promise<T>((_resolve, reject) => {
    timeout = setTimeout(() => {
      const timeoutError = createTimeoutError(label, timeoutMs);
      try {
        forceClose();
      } catch (error) {
        reject(new AggregateError([timeoutError, error], `${label} forced shutdown failed`));
        return;
      }
      reject(timeoutError);
    }, timeoutMs);
  });

  try {
    return await Promise.race([operation, timeoutPromise]);
  } finally {
    if (timeout) clearTimeout(timeout);
  }
}

/** Stop accepting HTTP connections and wait for active requests to finish. */
export async function closeHttpServer(
  server: http.Server,
  label: string,
  timeoutMs = SHUTDOWN_TIMEOUT_MS,
): Promise<void> {
  const closableServer = server as ClosableHttpServer;
  const requestState = installHttpShutdownTracking(server);
  requestState.closing = true;
  for (const activeRequest of requestState.requests) {
    if (!activeRequest.released) disableKeepAlive(activeRequest.response);
  }
  shuttingDownHttpServers.add(requestState);
  const closeListenerPromise = new Promise<void>((resolve, reject) => {
    try {
      closableServer.close((error?: Error) => {
        if (error && !isAlreadyClosedError(error)) {
          reject(error);
        } else {
          resolve();
        }
      });
      // Compatibility hook to ensure older runtimes do not hang on idle clients.
      closableServer.closeIdleConnections?.();
      closeUnstartedSockets(requestState);
    } catch (error) {
      if (isAlreadyClosedError(error)) resolve();
      else reject(error);
    }
  });
  const closePromise = Promise.all([
    closeListenerPromise,
    waitForHttpRequestWork(requestState),
  ]).then(() => undefined);

  try {
    await withShutdownTimeout(
      closePromise,
      label,
      () => {
        abortHttpRequests(requestState);
        closableServer.closeAllConnections?.();
      },
      timeoutMs,
    );
  } catch (error) {
    if ((error as { code?: string }).code !== 'ERR_SHUTDOWN_TIMEOUT') throw error;
    try {
      await withShutdownTimeout(
        waitForHttpRequestWork(requestState),
        `${label} handler`,
        () => {
          abortHttpRequests(requestState);
          closableServer.closeAllConnections?.();
        },
        timeoutMs,
      );
    } catch (drainError) {
      throw new AggregateError([error, drainError], `${label} shutdown failed`);
    }
    throw error;
  } finally {
    requestState.closed = true;
    if (requestState.requests.size === 0) shuttingDownHttpServers.delete(requestState);
    if (requestState.requests.size === 0) trackedHttpServerStates.delete(requestState);
  }
}

export async function waitForHttpShutdownWork(timeoutMs = SHUTDOWN_TIMEOUT_MS): Promise<void> {
  const states = [...shuttingDownHttpServers];
  try {
    await withShutdownTimeout(
      Promise.all(states.map((state) => waitForHttpRequestWork(state))).then(() => undefined),
      'HTTP handler cleanup',
      () => states.forEach(abortHttpRequests),
      timeoutMs,
    );
  } finally {
    for (const state of states) {
      if (state.requests.size === 0) shuttingDownHttpServers.delete(state);
    }
  }
}

export function cancelHttpShutdownWork(): void {
  for (const state of trackedHttpServerStates) abortHttpRequests(state);
}

function terminateWebSocketClients(wss: WebSocketServer): void {
  for (const client of wss.clients) {
    try {
      client.terminate();
    } catch {
      // closeWebSocketServer reports the server-level failure. A client that
      // cannot be terminated cannot be allowed to keep the process alive.
    }
  }
}

function drainWebSocketClients(
  wss: WebSocketServer,
  onError: (error: unknown) => void,
): Promise<void> {
  const clients = [...wss.clients];
  return Promise.all(
    clients.map(
      (client) =>
        new Promise<void>((resolve) => {
          if (client.readyState === WebSocket.CLOSED) {
            resolve();
            return;
          }

          let settled = false;
          const onClientError = (error: unknown): void => {
            onError(error);
          };
          const finish = (): void => {
            if (settled) return;
            settled = true;
            client.off('close', finish);
            client.off('error', onClientError);
            resolve();
          };
          client.once('close', finish);
          client.once('error', onClientError);
          try {
            if (client.readyState === WebSocket.OPEN) client.close(1001, 'Server shutting down');
            else client.terminate();
          } catch (error) {
            onError(error);
            finish();
          }
        }),
    ),
  ).then(() => undefined);
}

/** Close WebSocket clients/server and wait for the ws close callback. */
export function closeWebSocketServer(
  wss: WebSocketServer,
  label: string,
  timeoutMs = SHUTDOWN_TIMEOUT_MS,
): Promise<void> {
  let clientCloseError: unknown;
  const clientsPromise = drainWebSocketClients(wss, (error) => {
    clientCloseError ??= error;
  });

  const serverPromise = new Promise<void>((resolve, reject) => {
    try {
      wss.close((error?: Error) => {
        if (error && !isAlreadyClosedError(error)) {
          reject(error);
        } else {
          resolve();
        }
      });
    } catch (error) {
      if (isAlreadyClosedError(error)) {
        resolve();
      } else {
        reject(error);
      }
    }
  });
  const closePromise = Promise.all([serverPromise, clientsPromise]).then(() => {
    if (clientCloseError) throw clientCloseError;
  });

  return withShutdownTimeout(closePromise, label, () => terminateWebSocketClients(wss), timeoutMs);
}

/** Close WebSocket resources and listener, waiting for each to settle. */
export async function closeServerResources(
  server: http.Server | null,
  wss: WebSocketServer | null,
  label: string,
  timeoutMs = SHUTDOWN_TIMEOUT_MS,
): Promise<void> {
  const errors: unknown[] = [];
  const closePromises: Promise<void>[] = [];

  if (server) {
    try {
      closePromises.push(closeHttpServer(server, `${label} HTTP`, timeoutMs));
    } catch (error) {
      errors.push(error);
    }
  }

  if (wss) {
    try {
      closePromises.push(closeWebSocketServer(wss, `${label} WebSocket`, timeoutMs));
    } catch (error) {
      errors.push(error);
    }
  }

  const results = await Promise.allSettled(closePromises);
  for (const result of results) {
    if (result.status === 'rejected') errors.push(result.reason);
  }

  if (errors.length > 0) {
    throw new AggregateError(errors, `${label} shutdown failed`);
  }
}

/** Run cleanup steps in order until a fatal timeout boundary is reached. */
export async function runShutdownSteps(
  steps: readonly ShutdownStep[],
  options: ShutdownCoordinatorOptions = {},
): Promise<void> {
  const errors: unknown[] = [];
  let databaseBlocked = false;
  for (const step of steps) {
    if (step.databaseClose && databaseBlocked) continue;
    try {
      const stepPromise = Promise.resolve().then(() => step.run());
      await withShutdownTimeout(stepPromise, step.name, () => {}, SHUTDOWN_TIMEOUT_MS);
    } catch (error) {
      errors.push(error);
      console.error(`[Shutdown] ${step.name} failed:`, error);
      if (step.blocksDatabase) databaseBlocked = true;
      if (isShutdownTimeout(error)) {
        options.onFatalTimeout?.(error);
        throw error;
      }
    }
  }
  if (errors.length > 0) {
    throw new AggregateError(errors, 'Shutdown failed');
  }
}

/** Creates an idempotent shutdown coordinator sharing a single execution promise. */
export function createShutdownCoordinator(
  getSteps: () => readonly ShutdownStep[],
  options: ShutdownCoordinatorOptions = {},
): () => Promise<void> {
  let shutdownPromise: Promise<void> | null = null;
  return () => {
    if (!shutdownPromise) {
      shutdownPromise = runShutdownSteps(getSteps(), options);
    }
    return shutdownPromise;
  };
}

export type ShutdownEvent = {
  preventDefault: () => void;
};

type ShutdownEventListener = (...args: never[]) => unknown;
type ShutdownAppEvent = 'before-quit' | 'will-quit';
type ShutdownProcessEvent = 'SIGINT' | 'SIGTERM' | 'uncaughtException' | 'unhandledRejection';

export type ShutdownEntrypointApp = {
  on: (event: ShutdownAppEvent, listener: ShutdownEventListener) => unknown;
  quit: () => void;
  exit: (code?: number) => void;
};

export type ShutdownEntrypointProcess = {
  on: (event: ShutdownProcessEvent, listener: ShutdownEventListener) => unknown;
  exit: (code?: number) => void;
};

export type ShutdownEntrypointOptions = {
  app: ShutdownEntrypointApp;
  process: ShutdownEntrypointProcess;
  cleanup: () => Promise<void>;
  setQuitting: () => void;
  onShutdownRequested?: () => void;
  destroyWindow: () => void;
  isInstallingUpdate?: () => boolean;
  reportFailure?: (context: 'quit' | 'signal', error: unknown) => void;
  getSignalExitCode?: () => number;
  getQuitExitCode?: () => number;
};

export function createShutdownEntrypoints({
  app,
  process,
  cleanup,
  setQuitting,
  onShutdownRequested = () => {},
  destroyWindow,
  isInstallingUpdate = () => false,
  reportFailure = () => {},
  getSignalExitCode = () => 0,
  getQuitExitCode = () => 0,
}: ShutdownEntrypointOptions): {
  runCleanup: () => Promise<void>;
  isShutdownRequested: () => boolean;
  shutdownSignal: AbortSignal;
} {
  let cleanupPromise: Promise<void> | null = null;
  let cleanupFinished = false;
  let quitAfterCleanupRequested = false;
  let shutdownRequested = false;
  let signalExitRequested = false;
  const shutdownController = new AbortController();

  const beginShutdown = (): void => {
    if (!shutdownRequested) {
      shutdownRequested = true;
      onShutdownRequested();
      shutdownController.abort();
    }
    cancelHttpShutdownWork();
  };

  const requestShutdown = (): void => {
    beginShutdown();
    setQuitting();
  };

  const runCleanup = (): Promise<void> => {
    if (!cleanupPromise) {
      beginShutdown();
      cleanupPromise = Promise.resolve().then(cleanup);
      cleanupPromise.then(
        () => {
          cleanupFinished = true;
        },
        () => {
          cleanupFinished = true;
        },
      );
    }
    return cleanupPromise;
  };

  const quitAfterCleanup = (): void => {
    if (quitAfterCleanupRequested) return;
    quitAfterCleanupRequested = true;
    requestShutdown();
    void runCleanup().then(
      () => {
        const exitCode = getQuitExitCode();
        destroyWindow();
        if (isInstallingUpdate()) return;
        app.exit(exitCode);
      },
      (error) => {
        reportFailure('quit', error);
        if (!isInstallingUpdate()) {
          app.exit(1);
        }
      },
    );
  };

  app.on('before-quit', () => {
    requestShutdown();
  });

  app.on('will-quit', (event: ShutdownEvent) => {
    if (cleanupFinished) {
      destroyWindow();
      return;
    }
    event.preventDefault();
    quitAfterCleanup();
  });

  const exitAfterCleanup = (): void => {
    if (signalExitRequested) {
      void runCleanup();
      return;
    }
    signalExitRequested = true;
    requestShutdown();
    void runCleanup().then(
      () => {
        if (isInstallingUpdate()) return;
        process.exit(getSignalExitCode());
      },
      (error) => {
        reportFailure('signal', error);
        if (!isInstallingUpdate()) {
          process.exit(1);
        }
      },
    );
  };

  process.on('SIGTERM', exitAfterCleanup);
  process.on('SIGINT', exitAfterCleanup);

  return {
    runCleanup,
    isShutdownRequested: () => shutdownRequested,
    shutdownSignal: shutdownController.signal,
  };
}

export function createExitCodeAwareShutdown(
  cleanup: () => Promise<number>,
  options: {
    onShutdownRequested?: () => void;
    onFatalTimeout?: (error: unknown) => void;
  } = {},
): (exitCode?: number) => Promise<number> {
  let shutdownPromise: Promise<number> | null = null;
  let requestedExitCode = 0;

  return (exitCode = 0): Promise<number> => {
    requestedExitCode = Math.max(requestedExitCode, exitCode);
    if (!shutdownPromise) {
      options.onShutdownRequested?.();
      cancelHttpShutdownWork();
      shutdownPromise = (async () => {
        try {
          const cleanupExitCode = await cleanup();
          return Math.max(cleanupExitCode, requestedExitCode);
        } catch (error) {
          if (isShutdownTimeout(error)) options.onFatalTimeout?.(error);
          throw error;
        }
      })();
    }
    return shutdownPromise;
  };
}
