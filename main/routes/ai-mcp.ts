import { Router, type Request, type Response } from 'express';
import expressRateLimit from 'express-rate-limit';
import { applyAiMcpConfig } from '../ai-mcp-http-server';
import type { DatabaseAdmissionReservation } from '../db';
import { AiError } from '../services/ai-error';
import { getAiMcpStatus, rotateAiMcpToken } from '../services/ai-mcp-server';
import { requirePermission } from '../services/authorization';

type StaffRequest = Request & {
  user?: { userId?: string };
  databaseAdmissionReservation?: DatabaseAdmissionReservation;
};

const router = Router();

function staffUserId(req: Request): string {
  return String((req as StaffRequest).user?.userId || '');
}

function handleManagementError(res: Response, err: unknown): void {
  if (err instanceof AiError) {
    res.status(err.statusCode).json({ error: err.message });
    return;
  }
  res.locals.postHogError = err;
  res.status(500).json({ error: 'Internal server error' });
}

const managementLimiter = expressRateLimit({
  windowMs: 60_000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => `mcp-mgmt:${staffUserId(req) || 'unknown'}`,
});

// ── Management endpoints (staff JWT + owner-only ai.manage required) ────────

router.get('/status', requirePermission('ai.manage'), (_req, res) => {
  try {
    res.json(getAiMcpStatus());
  } catch (err) {
    handleManagementError(res, err);
  }
});

router.put('/config', requirePermission('ai.manage'), managementLimiter, async (req, res) => {
  try {
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
      throw new AiError(400, 'Invalid MCP configuration payload');
    }
    const body = req.body as Record<string, unknown>;
    const { status, token } = await applyAiMcpConfig(
      staffUserId(req),
      {
        enabled: body.enabled,
        permissions: body.permissions,
      },
      (req as StaffRequest).databaseAdmissionReservation,
    );
    res.json({ ...status, ...(token ? { token } : {}) });
  } catch (err) {
    handleManagementError(res, err);
  }
});

router.post('/rotate', requirePermission('ai.manage'), managementLimiter, (req, res) => {
  try {
    const body =
      req.body && typeof req.body === 'object' && !Array.isArray(req.body)
        ? (req.body as Record<string, unknown>)
        : {};
    const { status, token } = rotateAiMcpToken(staffUserId(req), {
      permissions: body.permissions,
    });
    res.json({ ...status, token });
  } catch (err) {
    handleManagementError(res, err);
  }
});

export const aiMcpRoutes = router;
