import { Router, type Request, type Response } from 'express';
import expressRateLimit from 'express-rate-limit';
import { applyAiMcpConfig } from '../ai-mcp-http-server';
import type { DatabaseAdmissionReservation } from '../db';
import { AiError } from '../services/ai-error';
import { requirePermission } from '../services/authorization';
import {
  ApprovalError,
  approveRequest,
  closeRequest,
  listApprovals,
} from '../services/mcp/approvals';
import { canReceiveRequests } from '../services/mcp/requesters';
import {
  createMcpToken,
  getAiMcpStatus,
  revokeMcpToken,
  updateMcpToken,
  type McpTokenInput,
} from '../services/mcp/tokens';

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
  if (err instanceof ApprovalError) {
    res.status(err.statusCode).json({ error: err.message, code: err.code });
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
      { enabled: body.enabled },
      (req as StaffRequest).databaseAdmissionReservation,
    );
    res.json({ ...status, ...(token ? { token } : {}) });
  } catch (err) {
    handleManagementError(res, err);
  }
});

const manageTokens = [requirePermission('ai.manage'), managementLimiter] as const;

function tokenInput(req: Request): McpTokenInput {
  if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
    throw new AiError(400, 'Invalid token details');
  }
  return req.body as McpTokenInput;
}

/** The secret is in this reply only. */
router.post('/tokens', ...manageTokens, (req, res) => {
  try {
    const { summary, token } = createMcpToken(staffUserId(req), tokenInput(req));
    res.status(201).json({ created: summary, token, ...getAiMcpStatus() });
  } catch (err) {
    handleManagementError(res, err);
  }
});

router.patch('/tokens/:id', ...manageTokens, (req, res) => {
  try {
    updateMcpToken(staffUserId(req), String(req.params.id), tokenInput(req));
    res.json(getAiMcpStatus());
  } catch (err) {
    handleManagementError(res, err);
  }
});

router.delete('/tokens/:id', ...manageTokens, (req, res) => {
  try {
    revokeMcpToken(staffUserId(req), String(req.params.id));
    res.json(getAiMcpStatus());
  } catch (err) {
    handleManagementError(res, err);
  }
});

// ── Requests an agent left for the signed-in person ─────────────────────────

const decide = [requirePermission('ai.use'), managementLimiter] as const;

router.get('/approvals', requirePermission('ai.use'), (req, res) => {
  try {
    res.json({ enabled: canReceiveRequests(), approvals: listApprovals(staffUserId(req)) });
  } catch (err) {
    handleManagementError(res, err);
  }
});

/** `reply` may hold a new key or secret: it is in this answer only. */
router.post('/approvals/:id/approve', ...decide, async (req, res) => {
  try {
    res.setHeader('Cache-Control', 'no-store');
    const { secret, fields } = (req.body ?? {}) as Record<string, unknown>;
    res.json(
      await approveRequest(
        staffUserId(req),
        String(req.params.id),
        { secret, fields },
        (req as StaffRequest).databaseAdmissionReservation,
      ),
    );
  } catch (err) {
    handleManagementError(res, err);
  }
});

for (const [action, how] of [
  ['decline', 'declined'],
  ['finish', 'finished'],
] as const) {
  router.post(`/approvals/:id/${action}`, ...decide, (req, res) => {
    try {
      res.json({ approval: closeRequest(staffUserId(req), String(req.params.id), how) });
    } catch (err) {
      handleManagementError(res, err);
    }
  });
}

export const aiMcpRoutes = router;
