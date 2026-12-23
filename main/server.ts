import express, { Express, Request, Response, NextFunction } from 'express';
import cors from 'cors';
import { WebSocketServer } from 'ws';
import * as http from 'http';
import {
  closeServerResources,
  createShutdownCancellationError,
  installHttpShutdownTracking,
} from './shutdown';
import * as path from 'path';
import * as fs from 'fs';
import jwt from 'jsonwebtoken';
import { registerRoutes } from './routes';
import { stopAiMcpServer, syncAiMcpServerState } from './ai-mcp-http-server';
import { integrationErrorHandler, isIntegrationApiRoute } from './routes/integration-api';
import { malformedOrderBodyPayload } from './routes/orders';
import { getJWTSecret } from './security/jwt-secret';
import {
  databaseMaintenanceMiddleware,
  getDbHealth,
  isDatabaseMaintenanceActive,
  isKdsEnabled,
  onDatabaseReplaced,
} from './db';
import { checkKdsWebSocketAdmission, setupKdsWebSocket } from './services/kds';
import expressRateLimit from 'express-rate-limit';
import {
  staticRouteRateLimit,
  corsOptions,
  getUserAuthStatus,
  isAllowedPrivateIp,
  isTokenRevoked,
  isTokenStale,
} from './middleware/security';
import { initFromDb as initWhatsAppFromDb } from './services/whatsapp';
import { startScheduledOrderSweep, stopScheduledOrderSweep } from './services/scheduled-orders';
import { startKotRetrySweep, stopKotRetrySweep } from './services/kot-retry';
import { startDailySummaryScheduler, stopDailySummaryScheduler } from './services/ai/daily-summary';
import { postHogApiFailureMiddleware, apiSlowRequestMiddleware } from './services/posthog';
import {
  billPrintCounterMiddleware,
  exportCounterMiddleware,
  importCounterMiddleware,
} from './services/usage-counters';
import { API_JSON_BODY_LIMIT } from './http-limits';
import { buildCspHeader } from './csp';
import { resolveContainedPath } from './lib/path-containment';
import { getAppVersion, setServerPort } from './server-state';
import { recordReviewLaunch } from './services/review-prompt';
import { claimAgentCall } from './services/mcp/agent-call';
import { withPermissionCeiling } from './services/permission-ceiling';
import { changeContextMiddleware, setRefusalObserver } from './services/change-context';
import { observeApprovalRefusal } from './services/approval-audit';
import { isDemoMode } from './demo/runtime';
import { isStoreBuild } from './build-flavor';
import { isOfflineMode } from './services/offline-mode';
export { getServerPort, getLocalIP, getAllLocalIPs } from './server-state';

let server: http.Server | null = null;
let app: Express;
let wss: WebSocketServer | null = null;
let stopPromise: Promise<void> | null = null;
let startReject: ((error: Error) => void) | null = null;
let unsubscribeAiMcpDbReplaced: (() => void) | null = null;
let stopping = false;

/** JWT verification middleware protecting API routes from unauthenticated LAN access. Exported so tests can assert its path exemptions. */
export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  // Express matches routes case-insensitively by default, so /API/pos-info
  // reaches the same handler as /api/pos-info. Every path decision below must
  // use one canonical lowercase form, otherwise a case-variant path skips this
  // middleware while still routing to the protected handler behind it.
  const reqPath = req.path.toLowerCase();
  // Only protect API routes — static files and SPA fallback must pass through
  if (!reqPath.startsWith('/api')) {
    next();
    return;
  }
  // Health check — unauthenticated
  if (reqPath === '/api/health') {
    next();
    return;
  }
  // Auth routes handle their own token verification. Matched with a trailing
  // slash so this doesn't also swallow /api/authorization, which relies on
  // this middleware to populate req.user before its own permission gate runs.
  if (reqPath === '/api/auth' || reqPath.startsWith('/api/auth/')) {
    next();
    return;
  }
  // Allow unauthenticated GET requests for product images (so <img> tags work)
  if (reqPath.startsWith('/api/products/') && reqPath.endsWith('/image') && req.method === 'GET') {
    next();
    return;
  }
  // Paired display devices authenticate with their own scoped token in the handler.
  // Exact path and method, so no lookalike path can skip auth.
  if (req.method === 'GET' && reqPath === '/api/customer-display/feed') {
    next();
    return;
  }
  // Outside systems present an API key, which the integration router checks.
  if (isIntegrationApiRoute(req.method, reqPath)) {
    next();
    return;
  }
  // Public CA certificate for device trust onboarding. Exact paths and GET only; nothing here is secret.
  if (
    req.method === 'GET' &&
    (reqPath === '/api/secure-network/ca.cer' ||
      reqPath === '/api/secure-network/ca.pem' ||
      reqPath === '/api/secure-network/trust-info')
  ) {
    next();
    return;
  }
  // Login-screen support-ticket paths, rate-limited in support-ticket.ts.
  // Matched exactly (not by prefix) so a lookalike path can't skip auth.
  if (req.method === 'POST' && reqPath === '/api/support-ticket/pre-login') {
    next();
    return;
  }
  if (req.method === 'GET' && reqPath === '/api/support-ticket/pre-login/profile') {
    next();
    return;
  }
  if (
    req.method === 'GET' &&
    /^\/api\/support-ticket\/pre-login\/[0-9a-f-]{36}\/status$/i.test(reqPath)
  ) {
    next();
    return;
  }

  const agentCall = claimAgentCall(req);
  if (agentCall !== undefined) {
    const status = agentCall && getUserAuthStatus(agentCall.userId, { fresh: true });
    if (!agentCall || !status?.isActive) {
      res.status(401).json({ error: 'Authentication required' });
      return;
    }
    Object.assign(req, { user: { userId: agentCall.userId, role: status.role }, agentCall });
    withPermissionCeiling(agentCall.userId, agentCall.permissions, next);
    return;
  }

  const authHeader = req.headers.authorization;
  if (!authHeader?.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }
  try {
    const token = authHeader.split(' ')[1];
    if (isTokenRevoked(token)) {
      res.status(401).json({ error: 'Invalid or expired token' });
      return;
    }
    const decoded = jwt.verify(token, getJWTSecret()) as any;

    // Reject tokens for users deactivated (or deleted) since token was issued.
    const freshKdsAuth =
      reqPath.startsWith('/api/kds') ||
      reqPath.startsWith('/api/kitchen') ||
      reqPath.startsWith('/api/order-items');
    const status = getUserAuthStatus(decoded.userId, { fresh: freshKdsAuth });
    if (!status || !status.isActive) {
      res.status(401).json({ error: 'Invalid or expired token' });
      return;
    }

    // Reject tokens issued before user password/PIN was last changed.
    if (isTokenStale(decoded.iat, status.tokensValidAfter)) {
      res.status(401).json({ error: 'Invalid or expired token' });
      return;
    }

    // Use current DB role rather than JWT role claim for immediate updates.
    (req as any).user = { ...decoded, role: status.role };
    next();
  } catch {
    res.status(401).json({ error: 'Invalid or expired token' });
  }
}

/** The live HTTP listener, so the HTTPS front can reuse its request and upgrade handlers. */
export function getHttpServer(): http.Server | null {
  return server;
}

export function isServerRunning(): boolean {
  return server !== null;
}

/** Locate Next.js static export directory for dev or packaged builds. */
function getFrontendDir(): string | null {
  const candidates = [
    // Development / unpackaged: relative to dist/main/ (compiled output of
    // main/, see tsconfig rootDir covering shared/ since #441)
    path.join(__dirname, '../../frontend/out'),
    // Packaged: electron-builder copies it to resources/frontend-out
    path.join(process.resourcesPath || '', 'frontend-out'),
  ];

  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'index.html'))) {
      return dir;
    }
  }
  return null;
}

/** Helper to rewrite dotted Next.js static segment file requests on Windows. */
function rewriteNextExportPath(reqPath: string): string {
  const nextIndex = reqPath.indexOf('__next.');
  if (nextIndex === -1) return reqPath;

  const prefix = reqPath.substring(0, nextIndex + '__next.'.length);
  const rest = reqPath.substring(nextIndex + '__next.'.length);

  const lastDotIndex = rest.lastIndexOf('.');
  if (lastDotIndex === -1) return reqPath;

  const namePart = rest.substring(0, lastDotIndex);
  const extPart = rest.substring(lastDotIndex);

  const rewrittenName = namePart.replace(/\./g, '/');
  return prefix + rewrittenName + extPart;
}

/** Resolve a clean application route to its own Next.js static-export page. */
export function resolveStaticPage(frontendDir: string, reqPath: string): string {
  const route = reqPath.replace(/^\/+|\/+$/g, '');
  if (!route) return path.join(frontendDir, 'index.html');
  // Static app routes contain only path-safe segments. Unknown or suspicious
  // paths fall back to the root page without ever escaping frontendDir.
  if (!/^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/.test(route)) {
    return path.join(frontendDir, 'index.html');
  }
  const candidate = resolveContainedPath(frontendDir, route, 'index.html');
  if (!candidate) return path.join(frontendDir, 'index.html');
  return fs.existsSync(candidate) ? candidate : path.join(frontendDir, 'index.html');
}

setRefusalObserver(observeApprovalRefusal);

export function startServer(): Promise<void> {
  stopPromise = null;
  stopping = false;
  return new Promise((resolve, reject) => {
    startReject = reject;
    app = express();

    app.use(cors(corsOptions));
    app.use(apiSlowRequestMiddleware);
    app.use(exportCounterMiddleware);
    app.use(importCounterMiddleware);
    app.use(billPrintCounterMiddleware);
    app.use(postHogApiFailureMiddleware);
    // Scope the anonymous pre-login route to a body limit far below the
    // general API import limit, so it can't force a large allocation.
    app.use('/api/support-ticket/pre-login', express.json({ limit: '300kb' }));
    // A 1 MB sound is about 1.37 MB as base64.
    app.use('/api/sounds', express.json({ limit: '1500kb' }));
    app.use('/api/demo/virtual-prints', express.json({ limit: '1500kb' }));
    app.use('/api/integrations', express.json({ limit: '200kb' }), integrationErrorHandler);
    app.use(express.json({ limit: API_JSON_BODY_LIMIT }));
    app.use((error: any, req: Request, res: Response, next: NextFunction) => {
      if (error?.type === 'entity.too.large') {
        res.status(413).json({
          error:
            req.path === '/api/support-ticket/pre-login' ||
            req.path.startsWith('/api/sounds') ||
            req.path.startsWith('/api/demo/virtual-prints')
              ? 'Request body is too large.'
              : `Request body is too large. JSON imports are limited to ${API_JSON_BODY_LIMIT}; use Backup/Restore for full database migration.`,
        });
        return;
      }
      next(error);
    });
    // Restore empty body default for Express 5 compatibility.
    app.use((req: Request, _res: Response, next: NextFunction) => {
      if (req.body === undefined) req.body = {};
      next();
    });
    app.use('/api', databaseMaintenanceMiddleware);

    // ── Global API rate limiting ───────────────────────────────────────
    // Protect all API routes with express-rate-limit and LAN bypass.
    app.use(
      '/api',
      expressRateLimit({
        windowMs: 60 * 1000,
        limit: 100,
        standardHeaders: true,
        legacyHeaders: false,
        skip: (req: Request) => isAllowedPrivateIp(req.ip || req.socket.remoteAddress || ''),
      }),
    );

    // ── Content Security Policy ────────────────────────────────────────
    // Blocks eval() and remote code; unsafe-inline allowed for Next.js and Tailwind.
    app.use((req: Request, res: Response, next: NextFunction) => {
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Security-Policy', buildCspHeader(req));
      next();
    });

    // ── Auth middleware (skips /api/health and /api/auth) ─────────────
    app.use(requireAuth);
    app.use(changeContextMiddleware('pos'));

    // ── API health check ───────────────────────────────────────────────
    app.get('/api/health', (_req: Request, res: Response) => {
      const db = getDbHealth();
      res.status(db.ok ? 200 : 503).json({
        status: db.ok ? 'ok' : 'error',
        db: db.ok ? 'ok' : db.error,
        service: 'Flo Local API',
        demo: isDemoMode(),
        store_build: isStoreBuild(),
        offline: isOfflineMode(),
        version: getAppVersion(),
        timestamp: new Date().toISOString(),
      });
    });

    // ── All API routes ─────────────────────────────────────────────────
    registerRoutes(app);

    // Ensure unknown /api/* paths always return structured JSON 404 rather than HTML.
    app.use('/api', (_req: Request, res: Response) => {
      res.status(404).json({ error: 'Not found' });
    });

    // ── Serve Next.js static export ────────────────────────────────────
    // Must come AFTER API routes so /api/* is not caught by the SPA fallback.
    const frontendDir = getFrontendDir();
    if (frontendDir) {
      console.log(`[Server] Serving frontend from: ${frontendDir}`);

      // Middleware to patch Windows-specific Next.js static export path nesting.
      if (process.platform === 'win32') {
        app.use(staticRouteRateLimit(), (req: Request, res: Response, next: NextFunction) => {
          if (req.path.includes('__next.')) {
            const originalPath = req.path;
            const rewritten = rewriteNextExportPath(originalPath);
            if (rewritten !== originalPath) {
              const fullPath = resolveContainedPath(frontendDir, rewritten);
              if (fullPath && fs.existsSync(fullPath)) {
                req.url = rewritten;
              }
            }
          }
          next();
        });
      }

      app.use(express.static(frontendDir, { dotfiles: 'allow', index: false }));

      // Serve each Next.js static route index directly to avoid root redirects.
      // /kds is both a page and the WebSocket path; upgrades never reach Express routes.
      // Nothing is exported below it, so missing /kds/* paths stay 404.
      app.get(
        /^(?!\/api(?:\/|$)|\/kds\/.).*$/,
        staticRouteRateLimit(),
        (req: Request, res: Response) => {
          res.sendFile(resolveStaticPage(frontendDir, req.path), { dotfiles: 'allow' });
        },
      );
    } else {
      console.warn('[Server] Frontend build not found. Run `npm run build:frontend` first.');
      app.get('/', (_req: Request, res: Response) => {
        res.send(`
          <html><body style="font-family:sans-serif;padding:2rem">
            <h2>Flo – Frontend not built</h2>
            <p>Run <code>npm run build:frontend</code> then restart the app.</p>
          </body></html>
        `);
      });
    }

    // ── Global error handler ───────────────────────────────────────────
    app.use(
      (
        err: Error & { status?: number; type?: string },
        req: Request,
        res: Response,
        _next: NextFunction,
      ) => {
        if (err.type === 'entity.parse.failed') {
          return res
            .status(400)
            .json(malformedOrderBodyPayload(req) ?? { error: 'Malformed JSON request body' });
        }
        const status =
          typeof err.status === 'number' && err.status >= 400 && err.status < 500
            ? err.status
            : 500;
        if (status >= 500) {
          console.error('[Server] Error:', err);
          // The failure middleware reads it to report the thrown error with its own stack.
          res.locals.postHogError = err;
        }
        res
          .status(status)
          .json({ error: status >= 500 ? 'Internal server error' : err.message || 'Client error' });
      },
    );

    const basePort = parseInt(process.env.PORT || '3001', 10);
    let currentPort = basePort;
    let attempts = 0;

    const listeningServer = http.createServer(app);
    server = listeningServer;
    installHttpShutdownTracking(listeningServer);

    const tryListen = () => {
      const attemptedPort = currentPort;
      const onListening = () => {
        if (stopping) {
          try {
            listeningServer.close();
          } catch {
            return;
          }
          return;
        }
        startReject = null;
        listeningServer.off('error', onError);
        const address = listeningServer.address();
        const boundPort = address && typeof address !== 'string' ? address.port : attemptedPort;
        setServerPort(boundPort);
        // Local counter only; a failure must never block startup.
        try {
          recordReviewLaunch(getAppVersion());
        } catch (error) {
          console.warn('[Server] Review launch count skipped:', error);
        }
        console.log(`[Server] HTTP server running on http://localhost:${boundPort}`);

        if (listeningServer) {
          // Manual upgrade handler allows checking runtime KDS enablement dynamically per connection.
          const websocketServer = new WebSocketServer({ noServer: true });
          wss = websocketServer;
          setupKdsWebSocket(websocketServer);

          listeningServer.on('upgrade', (request, socket, head) => {
            const pathname = (request.url || '').split('?')[0];
            if (pathname !== '/kds') {
              socket.write(
                'HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n',
              );
              socket.destroy();
              return;
            }

            if (isDatabaseMaintenanceActive()) {
              socket.write(
                'HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n',
              );
              socket.destroy();
              return;
            }

            if (!isKdsEnabled()) {
              // Return 404 when disabled to avoid revealing KDS presence to LAN clients.
              socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
              socket.destroy();
              return;
            }

            const admission = checkKdsWebSocketAdmission(request);
            if (!admission.allowed) {
              socket.write(
                `HTTP/1.1 ${admission.statusCode} ${admission.statusText}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
              );
              socket.destroy();
              return;
            }

            try {
              websocketServer.handleUpgrade(request, socket, head, (ws) => {
                websocketServer.emit('connection', ws, request);
              });
            } catch (error) {
              console.error('[Server] KDS WebSocket upgrade failed:', error);
              socket.destroy();
            }
          });

          console.log(`[Server] KDS WebSocket running on ws://localhost:${boundPort}/kds`);
        }

        // This is the single startup owner for WhatsApp in every server mode.
        try {
          initWhatsAppFromDb();
        } catch (error) {
          console.error('[Server] WhatsApp startup initialization failed:', error);
        }

        startScheduledOrderSweep();
        startKotRetrySweep();
        startDailySummaryScheduler();

        unsubscribeAiMcpDbReplaced?.();
        unsubscribeAiMcpDbReplaced = onDatabaseReplaced(() => {
          void syncAiMcpServerState().catch((error) => {
            console.error('[Server] Local MCP database-replace sync failed:', error);
          });
        });
        void syncAiMcpServerState().catch((error) => {
          console.error('[Server] Local MCP startup initialization failed:', error);
        });

        resolve();
      };

      const onError = (err: NodeJS.ErrnoException) => {
        if (stopping) return;
        listeningServer.off('listening', onListening);
        if (err.code === 'EADDRINUSE' || err.code === 'EACCES') {
          attempts++;
          if (attempts >= 10) {
            const errorMsg = `[Server] Failed to bind to any port after 10 attempts starting from ${basePort}`;
            console.error(errorMsg);
            if (server === listeningServer) server = null;
            reject(new Error(errorMsg));
            return;
          }
          currentPort++;
          console.log(`[Server] Port ${attemptedPort} in use (${err.code}), trying ${currentPort}`);
          tryListen();
          return;
        }
        if (server === listeningServer) server = null;
        reject(err);
      };

      listeningServer.once('listening', onListening);
      listeningServer.once('error', onError);
      listeningServer.listen(attemptedPort, '0.0.0.0');
    };

    tryListen();
  });
}

export function stopServer(): Promise<void> {
  if (stopPromise) return stopPromise;

  stopping = true;
  stopScheduledOrderSweep();
  stopKotRetrySweep();
  stopDailySummaryScheduler();
  unsubscribeAiMcpDbReplaced?.();
  unsubscribeAiMcpDbReplaced = null;
  const rejectStart = startReject;
  startReject = null;
  rejectStart?.(createShutdownCancellationError('Main server'));
  const serverToClose = server;
  const wssToClose = wss;
  // Mark resources unavailable immediately. Repeated callers share the same
  // promise while the captured resources finish draining.
  server = null;
  wss = null;

  stopPromise = Promise.all([
    closeServerResources(serverToClose, wssToClose, 'Main server'),
    stopAiMcpServer(),
  ]).then(() => {
    console.log('[Server] HTTP/WebSocket server stopped');
  });
  return stopPromise;
}
