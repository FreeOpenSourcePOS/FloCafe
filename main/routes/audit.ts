/**
 * Audit log read API. There is deliberately no route that edits or deletes an
 * entry; the only removal is the owner's archive-then-prune action.
 */
import { Router, type Request, type Response } from 'express';
import expressRateLimit from 'express-rate-limit';
import { AUDIT_PRUNE_MIN_MONTHS } from '../../shared/audit';
import { getSettingValue } from '../db';
import { asyncHandler } from '../middleware/async-handler';
import { requireMasterPin } from '../middleware/master-pin';
import { hasPermission, requirePermission } from '../services/authorization';
import {
  archiveAndPruneAudit,
  collectAuditRows,
  renderAuditExport,
} from '../services/audit-export';
import { recordStandaloneAudit } from '../services/audit-log';
import {
  AuditQueryError,
  auditFacets,
  getAuditEntry,
  parseAuditFilters,
  queryAudit,
  type AuditViewer,
} from '../services/audit-query';

const router = Router();

// Not bypassed for LAN addresses: a filtered scan is the expensive request here.
const readRateLimit = expressRateLimit({
  windowMs: 60 * 1000,
  limit: 240,
  standardHeaders: true,
  legacyHeaders: false,
});
const exportRateLimit = expressRateLimit({
  windowMs: 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
});

type AuditRequest = Request & { user?: { userId?: string; role?: string } };

function userId(req: Request): string {
  return String((req as AuditRequest).user?.userId || '');
}

function viewer(req: Request): AuditViewer {
  return { canViewSecurity: hasPermission(userId(req), 'audit.security.view') };
}

function sendError(res: Response, error: unknown): void {
  if (error instanceof AuditQueryError) {
    res.status(error.statusCode).json({ error: error.message, code: error.code });
    return;
  }
  res.locals.postHogError = error;
  console.error('[API] Audit request failed:', error);
  res.status(500).json({ error: 'Internal server error' });
}

router.get('/', readRateLimit, requirePermission('audit.view'), (req, res) => {
  try {
    const filters = parseAuditFilters(req.query, userId(req));
    const limit = req.query.limit === undefined ? undefined : Number(req.query.limit);
    const cursor = typeof req.query.cursor === 'string' ? req.query.cursor : null;
    res.json({
      ...queryAudit(filters, viewer(req), { limit, cursor }),
      timezone: getSettingValue('timezone'),
      can_view_security: viewer(req).canViewSecurity,
    });
  } catch (error) {
    sendError(res, error);
  }
});

router.get('/facets', readRateLimit, requirePermission('audit.view'), (req, res) => {
  try {
    res.json(auditFacets(parseAuditFilters(req.query, userId(req)), viewer(req)));
  } catch (error) {
    sendError(res, error);
  }
});

router.get(
  '/export',
  exportRateLimit,
  requirePermission('audit.view'),
  requirePermission('audit.export'),
  asyncHandler(async (req: Request, res: Response) => {
    try {
      const format = req.query.format === 'xlsx' ? 'xlsx' : 'csv';
      const filters = parseAuditFilters(req.query, userId(req));
      const { entries, truncated } = collectAuditRows(filters, viewer(req));
      const file = await renderAuditExport(entries, format);
      recordStandaloneAudit({
        action: 'audit.exported',
        details: { format, rows: entries.length, truncated, filters: { ...filters } },
      });
      res.setHeader('Content-Type', file.contentType);
      res.setHeader('Content-Disposition', `attachment; filename="${file.fileName}"`);
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Flo-Audit-Truncated', truncated ? '1' : '0');
      res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition, X-Flo-Audit-Truncated');
      res.send(file.body);
    } catch (error) {
      sendError(res, error);
    }
  }),
);

router.post(
  '/prune',
  exportRateLimit,
  requirePermission('audit.export'),
  (req, res, next) => {
    // Context policy: removing history stays with the owner even if export is delegated.
    if ((req as AuditRequest).user?.role !== 'owner') {
      res.status(403).json({ error: 'Only the store owner can prune the audit log' });
      return;
    }
    next();
  },
  requireMasterPin,
  (req: Request, res: Response) => {
    const months = Number(req.body?.older_than_months);
    if (!Number.isInteger(months) || months < AUDIT_PRUNE_MIN_MONTHS || months > 1200) {
      res.status(400).json({ error: 'older_than_months must be a whole number of 1 or more' });
      return;
    }
    try {
      res.json(archiveAndPruneAudit(months));
    } catch (error) {
      sendError(res, error);
    }
  },
);

router.get('/:id', readRateLimit, requirePermission('audit.view'), (req, res) => {
  try {
    const entry = getAuditEntry(String(req.params.id), viewer(req));
    if (!entry) {
      res.status(404).json({ error: 'Audit entry not found' });
      return;
    }
    res.json({ entry });
  } catch (error) {
    sendError(res, error);
  }
});

export const auditRoutes = router;
