import express, { type NextFunction, type Request, type Response } from 'express';
import expressRateLimit, { MemoryStore } from 'express-rate-limit';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  acquireDatabaseRequestReservation,
  admitDatabaseHttpRequest,
  isDatabaseMaintenanceActive,
  upsertSettings,
  type DatabaseAdmissionReservation,
} from './db';
import { setAiMcpBindError, setAiMcpPort } from './server-state';
import { AiError } from './services/ai-error';
import {
  AI_MCP_BODY_LIMIT,
  AI_MCP_TENANT_HEADER,
  JSON_RPC_ERRORS,
  getPersistedAiMcpPort,
  handleAiMcpJsonRpc,
  isStrictLoopbackAddress,
  isValidLoopbackHostHeader,
  isValidLoopbackOriginHeader,
  jsonRpcError,
  resetAiMcpToolCallBudgetForTests,
} from './services/ai-mcp-server';
import { recordStandaloneAudit } from './services/audit-log';
import {
  authenticateAiMcpBearerToken,
  configureAiMcp,
  getAiMcpStatus,
  isAiMcpEnabled,
  validateAiMcpConfigInput,
  type AiMcpStatus,
  type VerifiedAiMcpAuth,
} from './services/mcp/tokens';

const AI_MCP_BIND_HOST = '127.0.0.1';
export const DEFAULT_AI_MCP_PORT = 3004;
const PORT_FALLBACK_ATTEMPTS = 10;
const MCP_RATE_LIMIT_WINDOW_MS = 60_000;
const DEFAULT_MCP_OUTER_LIMIT = 300;
const DEFAULT_MCP_AUTH_FAIL_LIMIT = 20;
const DEFAULT_MCP_CALL_LIMIT = 60;

type RateLimitedRequest = Request & {
  mcpAuth?: VerifiedAiMcpAuth;
  databaseAdmissionReservation?: DatabaseAdmissionReservation;
  rateLimit?: {
    limit?: number;
    used?: number;
    resetTime?: Date;
  };
};

export type AiMcpRateLimitOverrides = {
  outerLimit?: number;
  authFailureLimit?: number;
  callLimit?: number;
};

const mcpOuterStore = new MemoryStore();
const mcpCallStore = new MemoryStore();
const rateLimitAuditedUntil = new Map<string, number>();
let mcpOuterLimit = DEFAULT_MCP_OUTER_LIMIT;
let mcpAuthFailureLimit = DEFAULT_MCP_AUTH_FAIL_LIMIT;
let mcpCallLimit = DEFAULT_MCP_CALL_LIMIT;
let authFailureWindow: { count: number; resetAt: number } = { count: 0, resetAt: 0 };

function shouldAuditRateLimitWindow(key: string, windowEndMs: number): boolean {
  const nowMs = Date.now();
  const auditedUntil = rateLimitAuditedUntil.get(key) ?? 0;
  if (auditedUntil > nowMs) return false;
  if (rateLimitAuditedUntil.size >= 100) {
    for (const [entryKey, expiry] of rateLimitAuditedUntil.entries()) {
      if (expiry <= nowMs) rateLimitAuditedUntil.delete(entryKey);
    }
  }
  rateLimitAuditedUntil.set(key, Math.max(windowEndMs, nowMs + 1));
  return true;
}

function resolveRateLimitResetMs(req: RateLimitedRequest): number {
  const resetMs = req.rateLimit?.resetTime?.getTime();
  return typeof resetMs === 'number' && Number.isFinite(resetMs) && resetMs > Date.now()
    ? resetMs
    : Date.now() + MCP_RATE_LIMIT_WINDOW_MS;
}

// Database-free coarse outer limiter runs before body parsing and auth so malformed or
// oversized bodies still count against the loopback traffic cap without touching SQLite.
const mcpOuterRateLimiter = expressRateLimit({
  windowMs: MCP_RATE_LIMIT_WINDOW_MS,
  limit: () => mcpOuterLimit,
  store: mcpOuterStore,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: () => 'mcp-loopback-outer',
  handler: (_req, res) => {
    res
      .status(429)
      .json(jsonRpcError(null, JSON_RPC_ERRORS.INVALID_REQUEST, 'MCP rate limit exceeded'));
  },
});

const mcpCallLimiter = expressRateLimit({
  windowMs: MCP_RATE_LIMIT_WINDOW_MS,
  limit: () => mcpCallLimit,
  store: mcpCallStore,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => `mcp:${(req as RateLimitedRequest).mcpAuth?.tokenId || 'loopback'}`,
  handler: (req, res) => {
    const typedReq = req as RateLimitedRequest;
    const auth = typedReq.mcpAuth;
    const auditKey = `call:${auth?.tokenId || 'loopback'}`;
    if (shouldAuditRateLimitWindow(auditKey, resolveRateLimitResetMs(typedReq))) {
      recordStandaloneAudit({
        action: 'ai_mcp.tool_called',
        entityId: 'rate_limit',
        outcome: 'rate_limited',
        source: 'ai',
        actor: auth
          ? { type: 'api_key', id: auth.tokenId, name: auth.label, role: auth.role }
          : { type: 'system', id: null, name: 'Local MCP' },
        details: {
          ...(auth ? { tenant_id: auth.tenantId, token_id: auth.tokenId } : {}),
          reason_code: 'rate_limited',
        },
        events: null,
      });
    }
    res
      .status(429)
      .json(jsonRpcError(null, JSON_RPC_ERRORS.INVALID_REQUEST, 'MCP rate limit exceeded'));
  },
});

export function resetAiMcpRateLimitersForTests(overrides?: AiMcpRateLimitOverrides): void {
  mcpOuterLimit = overrides?.outerLimit ?? DEFAULT_MCP_OUTER_LIMIT;
  mcpAuthFailureLimit = overrides?.authFailureLimit ?? DEFAULT_MCP_AUTH_FAIL_LIMIT;
  mcpCallLimit = overrides?.callLimit ?? DEFAULT_MCP_CALL_LIMIT;
  authFailureWindow = { count: 0, resetAt: 0 };
  rateLimitAuditedUntil.clear();
  resetAiMcpToolCallBudgetForTests(mcpCallLimit);
  void mcpOuterStore.resetAll();
  void mcpCallStore.resetAll();
}

function assertStrictLoopback(req: Request, res: Response, next: NextFunction): void {
  if (!isStrictLoopbackAddress(req.socket?.remoteAddress)) {
    res.status(403).json({ error: 'Local 127.0.0.1 access only' });
    return;
  }
  if (!isValidLoopbackHostHeader(req.headers.host)) {
    res.status(403).json({ error: 'Invalid Host header for local MCP endpoint' });
    return;
  }
  if (!isValidLoopbackOriginHeader(req.headers.origin)) {
    res.status(403).json({ error: 'Non-127.0.0.1 Origin header rejected' });
    return;
  }
  next();
}

function requireAiMcpEnabled(_req: Request, res: Response, next: NextFunction): void {
  if (!isAiMcpEnabled()) {
    res.status(404).json({ error: 'Not found' });
    return;
  }
  next();
}

function authenticateMcp(req: Request, res: Response, next: NextFunction): void {
  const tenantHeaderRaw = req.headers[AI_MCP_TENANT_HEADER];
  const tenantHeader = typeof tenantHeaderRaw === 'string' ? tenantHeaderRaw : undefined;
  const authResult = authenticateAiMcpBearerToken(req.headers.authorization, tenantHeader);
  if (authResult.ok) {
    (req as RateLimitedRequest).mcpAuth = authResult.auth;
    next();
    return;
  }

  // Enforce strict failure-only lockout so invalid attempts throttle after 20/min
  // without blocking valid 256-bit bearer tokens from legitimate local clients.
  const nowMs = Date.now();
  if (nowMs >= authFailureWindow.resetAt) {
    authFailureWindow = { count: 0, resetAt: nowMs + MCP_RATE_LIMIT_WINDOW_MS };
  }
  authFailureWindow.count += 1;

  if (authFailureWindow.count > mcpAuthFailureLimit) {
    if (shouldAuditRateLimitWindow('auth-fail', authFailureWindow.resetAt)) {
      recordStandaloneAudit({
        action: 'ai_mcp.tool_called',
        entityId: 'auth',
        outcome: 'rate_limited',
        source: 'ai',
        actor: { type: 'system', id: null, name: 'Local MCP' },
        details: { reason_code: 'auth_rate_limited' },
        events: null,
      });
    }
    const retryAfterSec = Math.max(1, Math.ceil((authFailureWindow.resetAt - nowMs) / 1000));
    res.setHeader('Retry-After', String(retryAfterSec));
    res
      .status(429)
      .json(
        jsonRpcError(
          null,
          JSON_RPC_ERRORS.INVALID_REQUEST,
          'Too many failed authentication attempts',
        ),
      );
    return;
  }

  recordStandaloneAudit({
    action: 'ai_mcp.tool_called',
    entityId: 'auth',
    outcome: 'denied',
    source: 'ai',
    actor: { type: 'system', id: null, name: 'Local MCP' },
    details: { reason_code: authResult.reasonCode },
    events: null,
  });
  if (authResult.statusCode === 401) {
    res.setHeader('WWW-Authenticate', 'Bearer realm="flocafe-local-mcp"');
  }
  res.status(authResult.statusCode).json({ error: authResult.error });
}

function isDatabaseUnavailableError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const record = err as { code?: unknown; message?: unknown };
  if (record.code === 'ERR_SHUTDOWN_ABORTED' || record.code === 'ERR_SHUTDOWN_TIMEOUT') {
    return true;
  }
  const msg = typeof record.message === 'string' ? record.message : '';
  return (
    msg.includes('Database not initialized') ||
    msg.includes('Database access is closed') ||
    msg.includes('database connection is not open')
  );
}

function handleMcpError(
  err: { type?: string; code?: string; message?: string } | null | undefined,
  _req: Request,
  res: Response,
  next: NextFunction,
): void {
  if (!err) {
    next();
    return;
  }
  if (res.headersSent) {
    next(err);
    return;
  }
  if (err.type === 'entity.too.large') {
    res
      .status(413)
      .json(jsonRpcError(null, JSON_RPC_ERRORS.INVALID_REQUEST, 'Request body too large'));
    return;
  }
  if (err.type === 'entity.parse.failed') {
    res.status(400).json(jsonRpcError(null, JSON_RPC_ERRORS.PARSE_ERROR, 'Parse error'));
    return;
  }
  if (isDatabaseUnavailableError(err) || isDatabaseMaintenanceActive()) {
    res.status(503).json({ error: 'Database unavailable' });
    return;
  }
  res.status(500).json(jsonRpcError(null, JSON_RPC_ERRORS.INTERNAL_ERROR, 'Internal error'));
}

function createAiMcpApp(): express.Express {
  const app = express();
  app.disable('x-powered-by');
  app.use(assertStrictLoopback);

  // Cap traffic before body parsing (DB-free), then buffer JSON before admitting a DB slot
  // so malformed/oversized bodies cannot bypass throttling and slow uploads cannot stall restore drains.
  app.post(
    '/mcp',
    mcpOuterRateLimiter,
    express.json({ limit: AI_MCP_BODY_LIMIT }),
    (req, res, next) => admitDatabaseHttpRequest(req, res, next),
    requireAiMcpEnabled,
    authenticateMcp,
    mcpCallLimiter,
    async (req, res) => {
      const { mcpAuth, databaseAdmissionReservation } = req as RateLimitedRequest;
      const response = await handleAiMcpJsonRpc(req.body, mcpAuth!, databaseAdmissionReservation);
      if (response.body === null) {
        res.status(response.statusCode).end();
        return;
      }
      res.status(response.statusCode).json(response.body);
    },
  );

  app.all(
    '/mcp',
    (req, res, next) => admitDatabaseHttpRequest(req, res, next),
    requireAiMcpEnabled,
    (_req, res) => {
      res.setHeader('Allow', 'POST');
      res.status(405).json({ error: 'Method Not Allowed. Use POST with JSON-RPC 2.0.' });
    },
  );

  app.use((_req, res) => {
    res.status(404).json({ error: 'Not found' });
  });

  app.use(handleMcpError);

  return app;
}

let mcpServer: http.Server | null = null;
let lifecycleQueue: Promise<void> = Promise.resolve();

function enqueueLifecycle<T>(task: () => Promise<T>): Promise<T> {
  const result = lifecycleQueue.then(task, task);
  lifecycleQueue = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

function listenOnLoopback(server: http.Server, port: number): Promise<AddressInfo> {
  return new Promise<AddressInfo>((resolve, reject) => {
    const onError = (err: NodeJS.ErrnoException) => {
      server.off('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      server.off('error', onError);
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        reject(new Error('Local MCP server failed to resolve listening address'));
        return;
      }
      resolve(addr);
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, AI_MCP_BIND_HOST);
  });
}

async function startAiMcpServerInternal(): Promise<number> {
  if (mcpServer && mcpServer.listening) {
    const addr = mcpServer.address();
    if (addr && typeof addr !== 'string') {
      setAiMcpPort(addr.port);
      setAiMcpBindError(null);
      return addr.port;
    }
  }

  const persistedPort = getPersistedAiMcpPort();
  const candidatePorts =
    persistedPort !== null
      ? [persistedPort]
      : Array.from({ length: PORT_FALLBACK_ATTEMPTS }, (_, idx) => DEFAULT_AI_MCP_PORT + idx);

  const app = createAiMcpApp();
  let lastError: unknown;
  for (const port of candidatePorts) {
    const server = http.createServer(app);
    try {
      const addr = await listenOnLoopback(server, port);
      mcpServer = server;
      setAiMcpPort(addr.port);
      setAiMcpBindError(null);
      console.log(
        `[AI-MCP] Local MCP server listening on http://${AI_MCP_BIND_HOST}:${addr.port}/mcp`,
      );
      return addr.port;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException)?.code;
      lastError = err;
      try {
        server.close();
      } catch {
        /* ignore cleanup failure */
      }
      if (code !== 'EADDRINUSE' && code !== 'EACCES') {
        break;
      }
    }
  }

  const code = (lastError as NodeJS.ErrnoException)?.code;
  const suffix = code ? ` (${code})` : '';
  const bindErrorMessage =
    persistedPort !== null
      ? `Local MCP port ${persistedPort} on 127.0.0.1 is unavailable${suffix}`
      : `Unable to bind local MCP server on 127.0.0.1 ports ${DEFAULT_AI_MCP_PORT}-${DEFAULT_AI_MCP_PORT + PORT_FALLBACK_ATTEMPTS - 1}${suffix}`;
  setAiMcpPort(null);
  setAiMcpBindError(bindErrorMessage);
  throw new AiError(503, bindErrorMessage);
}

async function stopAiMcpServerInternal(): Promise<void> {
  const serverToClose = mcpServer;
  mcpServer = null;
  setAiMcpPort(null);
  setAiMcpBindError(null);
  if (!serverToClose) return;

  await new Promise<void>((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    const timer = setTimeout(() => {
      serverToClose.closeAllConnections();
      finish();
    }, 2000);
    timer.unref?.();
    serverToClose.close(() => {
      clearTimeout(timer);
      finish();
    });
    serverToClose.closeIdleConnections();
  });
  console.log('[AI-MCP] Local MCP server stopped');
}

export function applyAiMcpConfig(
  actorId: string,
  input: { enabled: unknown },
  existingReservation?: DatabaseAdmissionReservation,
): Promise<{ status: AiMcpStatus; token: string | null }> {
  const reservation =
    existingReservation && existingReservation.retain()
      ? existingReservation
      : acquireDatabaseRequestReservation();
  if (!reservation) {
    return Promise.reject(new AiError(503, 'Database maintenance in progress'));
  }

  return enqueueLifecycle(async () => {
    try {
      const enable = validateAiMcpConfigInput(actorId, input.enabled);
      if (enable) {
        const wasRunning = isAiMcpServerRunning();
        const boundPort = await startAiMcpServerInternal();
        try {
          const { token } = configureAiMcp(actorId, { enabled: true, port: boundPort });
          return { status: getAiMcpStatus(), token };
        } catch (commitErr) {
          if (!wasRunning) {
            await stopAiMcpServerInternal();
          }
          throw commitErr;
        }
      }

      configureAiMcp(actorId, { enabled: false });
      await stopAiMcpServerInternal();
      return { status: getAiMcpStatus(), token: null };
    } finally {
      reservation.release();
    }
  });
}

export function stopAiMcpServer(): Promise<void> {
  return enqueueLifecycle(() => stopAiMcpServerInternal());
}

export function syncAiMcpServerState(): Promise<void> {
  return enqueueLifecycle(async () => {
    if (isAiMcpEnabled()) {
      const boundPort = await startAiMcpServerInternal();
      if (getPersistedAiMcpPort() === null) {
        upsertSettings({ ai_mcp_port: String(boundPort) });
      }
    } else {
      await stopAiMcpServerInternal();
    }
  });
}

export function isAiMcpServerRunning(): boolean {
  return Boolean(mcpServer && mcpServer.listening);
}

export function getAiMcpServerAddress(): { address: string; port: number } | null {
  if (!mcpServer || !mcpServer.listening) return null;
  const addr = mcpServer.address();
  if (!addr || typeof addr === 'string') return null;
  return { address: addr.address, port: addr.port };
}
