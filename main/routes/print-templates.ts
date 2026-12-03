/** Merchant print template CRUD and export/import transfer API. */

import { Router, Request, Response } from 'express';
import expressRateLimit from 'express-rate-limit';
import { isAllowedPrivateIp } from '../middleware/security';
import { requirePermission } from '../services/authorization';
import {
  MerchantTemplateError,
  activateMerchantPrintTemplate,
  archiveMerchantPrintTemplate,
  createMerchantPrintTemplate,
  exportMerchantPrintTemplateFile,
  importMerchantPrintTemplateFile,
  listMerchantPrintTemplates,
  loadMerchantPrintTemplateRow,
  rollbackMerchantPrintTemplate,
  updateMerchantPrintTemplate,
} from '../services/merchant-print-templates';
import type { MerchantPrintTemplateRow } from '../services/merchant-print-templates';
import { withTxn } from '../db';
import { recordAudit } from '../services/audit-log';
import type { AuditActionId } from '../../shared/audit';

const router = Router();

const merchantTemplateWriteRateLimit = expressRateLimit({
  windowMs: 60 * 1000,
  limit: 60,
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req: Request) => isAllowedPrivateIp(req.ip || req.socket.remoteAddress || ''),
});

function actorId(req: Request): string | null {
  const user = (req as Request & { user?: { userId?: string } }).user;
  return String(user?.userId || '') || null;
}

function audited(action: AuditActionId, change: () => MerchantPrintTemplateRow) {
  return withTxn(() => {
    const row = change();
    recordAudit({
      action,
      entityId: row.id,
      entityName: row.name,
      details: { status: row.status, document_type: row.document_type, checksum: row.checksum },
    });
    return row;
  });
}

/** Public row shape: provenance stays informational, payloads stay internal. */
function shape(row: MerchantPrintTemplateRow) {
  return {
    id: row.id,
    name: row.name,
    origin: row.origin,
    derivedFrom: row.derived_from ? JSON.parse(row.derived_from) : null,
    documentType: row.document_type,
    schemaVersion: row.schema_version,
    status: row.status,
    hasPreviousPayload: Boolean(row.previous_payload_json),
    checksum: row.checksum,
    createdBy: row.created_by,
    updatedBy: row.updated_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function handleError(res: Response, error: unknown): void {
  if (error instanceof MerchantTemplateError) {
    res.status(error.statusCode).json({
      error: error.message,
      ...(error.details ? { details: error.details } : {}),
    });
    return;
  }
  console.error('[Print Templates] Internal error:', error);
  res.status(500).json({ error: 'Internal server error' });
}

router.get('/', requirePermission('print-templates.view'), (_req: Request, res: Response) => {
  try {
    res.json({ templates: listMerchantPrintTemplates().map(shape) });
  } catch (error) {
    handleError(res, error);
  }
});

router.post(
  '/',
  merchantTemplateWriteRateLimit,
  requirePermission('print-templates.manage'),
  (req: Request, res: Response) => {
    try {
      const row = audited('print_template.created', () =>
        createMerchantPrintTemplate(
          {
            name: req.body?.name,
            payload: req.body?.payload,
            origin: req.body?.origin,
            derivedFrom: req.body?.derivedFrom,
          },
          actorId(req),
        ),
      );
      res.status(201).json({ template: shape(row) });
    } catch (error) {
      handleError(res, error);
    }
  },
);

router.put(
  '/:id',
  merchantTemplateWriteRateLimit,
  requirePermission('print-templates.manage'),
  (req: Request, res: Response) => {
    try {
      const row = audited('print_template.updated', () =>
        updateMerchantPrintTemplate(
          String(req.params.id),
          {
            name: req.body?.name,
            payload: req.body?.payload,
          },
          actorId(req),
        ),
      );
      res.json({ template: shape(row) });
    } catch (error) {
      handleError(res, error);
    }
  },
);

router.post(
  '/:id/activate',
  merchantTemplateWriteRateLimit,
  requirePermission('print-templates.manage'),
  (req: Request, res: Response) => {
    try {
      const row = audited('print_template.activated', () =>
        activateMerchantPrintTemplate(String(req.params.id), actorId(req)),
      );
      res.json({ template: shape(row) });
    } catch (error) {
      handleError(res, error);
    }
  },
);

router.post(
  '/:id/archive',
  merchantTemplateWriteRateLimit,
  requirePermission('print-templates.manage'),
  (req: Request, res: Response) => {
    try {
      const row = audited('print_template.archived', () =>
        archiveMerchantPrintTemplate(String(req.params.id), actorId(req)),
      );
      res.json({ template: shape(row) });
    } catch (error) {
      handleError(res, error);
    }
  },
);

router.post(
  '/:id/rollback',
  merchantTemplateWriteRateLimit,
  requirePermission('print-templates.manage'),
  (req: Request, res: Response) => {
    try {
      const row = audited('print_template.rolled_back', () =>
        rollbackMerchantPrintTemplate(String(req.params.id), actorId(req)),
      );
      res.json({ template: shape(row) });
    } catch (error) {
      handleError(res, error);
    }
  },
);

router.get(
  '/:id/payload',
  requirePermission('print-templates.view'),
  (req: Request, res: Response) => {
    try {
      const row = loadMerchantPrintTemplateRow(String(req.params.id));
      if (!row) return res.status(404).json({ error: 'Template not found' });
      res.json({
        id: row.id,
        schemaVersion: row.schema_version,
        checksum: row.checksum,
        payload: JSON.parse(row.payload_json),
      });
    } catch (error) {
      handleError(res, error);
    }
  },
);

// --- Offline transfer (#448) ----------------------------------------------

/** Download the portable transfer envelope for one template (owner only). */
router.get(
  '/:id/export',
  merchantTemplateWriteRateLimit,
  requirePermission('print-templates.manage'),
  (req: Request, res: Response) => {
    try {
      const file = exportMerchantPrintTemplateFile(String(req.params.id));
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${file.fileName}"`);
      res.send(file.json);
    } catch (error) {
      handleError(res, error);
    }
  },
);

/** Import a validated template transfer file as a new draft. */
router.post(
  '/import',
  merchantTemplateWriteRateLimit,
  requirePermission('print-templates.manage'),
  (req: Request, res: Response) => {
    try {
      const row = audited('print_template.imported', () =>
        importMerchantPrintTemplateFile(
          {
            file: req.body?.file,
            name: req.body?.name,
            fileName: req.body?.fileName,
          },
          actorId(req),
        ),
      );
      res.status(201).json({ template: shape(row) });
    } catch (error) {
      handleError(res, error);
    }
  },
);

export const printTemplateRoutes = router;
