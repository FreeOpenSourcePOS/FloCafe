/** Table QR codes: tokens, the ordering page's behaviour, and how a printed code looks. */
import { Router, type Request, type Response } from 'express';
import expressRateLimit from 'express-rate-limit';
import { TABLE_QR_LIMITS, normalizeTableQrDesign, type TableQrCode } from '../../shared/table-qr';
import { getDatabase, getSettingValue } from '../db';
import { asyncHandler } from '../middleware/async-handler';
import { printTableQrDocument } from '../printers/thermal';
import { hasPermission, requireAnyPermission, requirePermission } from '../services/authorization';
import { readGatewaySettings } from '../services/gateway/settings';
import {
  TableQrError,
  listTableQrCodes,
  readOrderingSite,
  readTableQrDesign,
  resetTableQrDesign,
  rotateTableQr,
  saveTableQrDesign,
  setTableQrEnabled,
  updateOrderingSite,
} from '../services/table-qr';
import { renderCardSvg } from '../services/table-qr-render';
import { printLabel } from '../print/print-labels.generated';
import { getHttpRequestSignal } from '../shutdown';

const router = Router();

const limit = expressRateLimit({
  windowMs: 60 * 1000,
  limit: 120,
  standardHeaders: true,
  legacyHeaders: false,
});
const view = [limit, requireAnyPermission('settings.view', 'settings.manage')];
const manage = [limit, requirePermission('settings.manage')];

/** A link to show before a domain is connected. It never scans to a real page. */
const PREVIEW_DOMAIN = 'order.example.com';

function handle(work: (req: Request, res: Response) => unknown) {
  return asyncHandler(async (req: Request, res: Response) => {
    try {
      const body = await work(req, res);
      if (!res.headersSent) res.json(body);
    } catch (error) {
      if (error instanceof TableQrError) {
        res.status(error.statusCode).json({ error: error.message, code: error.code });
        return;
      }
      res.locals.postHogError = error;
      console.error('[API] Table code request failed:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  });
}

function overview() {
  return {
    codes: listTableQrCodes(),
    site: readOrderingSite(),
    design: readTableQrDesign(),
    domain: readGatewaySettings().domain,
    store_name: getSettingValue('business_name') ?? '',
    language: getSettingValue('language') || 'en',
  };
}

function selected(ids: unknown): TableQrCode[] {
  const codes = listTableQrCodes();
  if (ids === undefined) return codes.slice(0, TABLE_QR_LIMITS.batch);
  if (
    !Array.isArray(ids) ||
    ids.length === 0 ||
    ids.length > TABLE_QR_LIMITS.batch ||
    !ids.every((id) => typeof id === 'string')
  ) {
    throw new TableQrError(400, 'invalid_request', 'ids must list 1 to 200 codes');
  }
  const wanted = new Set(ids as string[]);
  return codes.filter((code) => wanted.has(code.id));
}

/** Whoever may only view settings sees the codes without their tokens or links. */
router.get(
  '/',
  ...view,
  handle((req) => {
    const state = overview();
    const userId = String((req as Request & { user?: { userId?: string } }).user?.userId ?? '');
    if (hasPermission(userId, 'settings.manage')) return state;
    return { ...state, codes: state.codes.map((code) => ({ ...code, token: '', link: null })) };
  }),
);

router.put(
  '/site',
  ...manage,
  handle((req) => ({ site: updateOrderingSite(req.body ?? {}) })),
);

router.put(
  '/design',
  ...manage,
  handle((req) => ({ design: saveTableQrDesign(req.body) })),
);

router.delete(
  '/design',
  ...manage,
  handle(() => ({ design: resetTableQrDesign() })),
);

router.post(
  '/rotate',
  ...manage,
  handle((req) => {
    const target = req.body?.target;
    if (typeof target !== 'string' || target.length === 0 || target.length > 100) {
      throw new TableQrError(400, 'invalid_request', 'target must be "all" or a code id');
    }
    return { ...rotateTableQr(target), codes: listTableQrCodes() };
  }),
);

router.put(
  '/:id/enabled',
  ...manage,
  handle((req) => ({ code: setTableQrEnabled(String(req.params.id), req.body?.enabled) })),
);

/** The cards as SVG. A design in the body previews unsaved changes. */
router.post(
  '/render',
  ...manage,
  handle((req) => {
    const state = overview();
    const design = req.body?.design ? normalizeTableQrDesign(req.body.design) : state.design;
    const cards = selected(req.body?.ids).map((code) => {
      const url = code.link ?? `https://${PREVIEW_DOMAIN}/t/${code.token}`;
      const label = code.kind === 'counter' ? '' : code.label;
      return {
        id: code.id,
        kind: code.kind,
        label,
        enabled: code.enabled,
        svg: renderCardSvg({
          design,
          storeName: state.store_name,
          tableName: label,
          url,
          language: state.language,
          defaultHeader: printLabel(design.language || state.language, 'print.tableQr.scanToOrder'),
        }),
      };
    });
    return { cards, preview: state.domain === null };
  }),
);

function pickPrinter(printerId: unknown) {
  const db = getDatabase();
  if (printerId !== undefined) {
    if (typeof printerId !== 'string') {
      throw new TableQrError(400, 'invalid_request', 'printer_id must be a string');
    }
    const printer = db.prepare('SELECT * FROM printers WHERE id = ?').get(printerId);
    if (!printer) throw new TableQrError(404, 'printer_not_found', 'Printer not found');
    return printer as { name?: string; paper_width?: string; connection_type?: string };
  }
  const printer = (db.prepare('SELECT * FROM printers WHERE is_default = 1 LIMIT 1').get() ||
    db
      .prepare(`SELECT * FROM printers WHERE connection_type != 'webusb' ORDER BY name LIMIT 1`)
      .get() ||
    db
      .prepare(`SELECT * FROM printers WHERE connection_type = 'webusb' ORDER BY name LIMIT 1`)
      .get()) as { name?: string; paper_width?: string; connection_type?: string } | undefined;
  if (!printer) throw new TableQrError(400, 'printer_not_configured', 'No printer is set up');
  return printer;
}

router.post(
  '/print',
  limit,
  requirePermission('settings.manage'),
  requirePermission('printing.execute'),
  asyncHandler(async (req: Request, res: Response) => {
    try {
      const state = overview();
      if (!state.domain) {
        throw new TableQrError(409, 'domain_required', 'Connect a domain before printing codes');
      }
      const width = req.body?.paper_width;
      if (width !== undefined && width !== 58 && width !== 80) {
        throw new TableQrError(400, 'invalid_request', 'paper_width must be 58 or 80');
      }
      const printer = pickPrinter(req.body?.printer_id);
      const target =
        width === undefined
          ? printer
          : { ...printer, paper_width: width === 58 ? 'cols-32' : 'cols-42' };
      const design = req.body?.design ? normalizeTableQrDesign(req.body.design) : state.design;
      const codes = selected(req.body?.ids).filter((code) => code.enabled && code.link);
      if (codes.length === 0) {
        throw new TableQrError(422, 'no_codes', 'There is no enabled code to print');
      }
      const result = await printTableQrDocument(
        codes.map((code) => ({
          design,
          storeName: state.store_name,
          tableName: code.kind === 'counter' ? '' : code.label,
          url: code.link!,
          language: design.language || state.language,
        })),
        getHttpRequestSignal(req),
        target,
      );
      if (!result.ok) {
        res.status(502).json({
          error: result.detail || 'Table code print failed',
          detail: result.detail,
          warnings: result.warnings,
        });
        return;
      }
      res.json({
        success: true,
        printed: codes.length,
        printerName: printer.name,
        ...(result.connection_type === 'webusb'
          ? { webusb: true, bytes: Array.from(result.bytes || []) }
          : {}),
      });
    } catch (error) {
      if (error instanceof TableQrError) {
        res.status(error.statusCode).json({ error: error.message, code: error.code });
        return;
      }
      res.locals.postHogError = error;
      console.error('[API] Table code print failed:', error);
      res.status(500).json({ error: 'Internal server error' });
    }
  }),
);

export const tableQrRoutes = router;
