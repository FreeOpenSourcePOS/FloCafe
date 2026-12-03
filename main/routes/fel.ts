import { Router, Request, Response } from 'express';
import { getDatabase, withTxn } from '../db';
import { requirePermission } from '../services/authorization';
import { recordAudit, type AuditActor } from '../services/audit-log';
import { isOfflineMode } from '../services/offline-mode';
import { resolveStoreTimezone } from '../services/scheduled-orders';
import { businessDateForInstant } from '../../shared/business-date';
import { anulaDte } from '../services/fel/ainnova-client';
import {
  felCredentialHints,
  readFelCredentials,
  saveFelCredentials,
} from '../services/fel/credentials';
import {
  FEL_STATUSES,
  FelServiceError,
  certifyBill,
  felRequestTimeoutMs,
  getBillFelView,
} from '../services/fel/fel-service';
import {
  felServiceUrl,
  getFelSettings,
  updateFelSettings,
  type FelSettings,
} from '../services/fel/fel-settings';

const router = Router();

const TEXT_LIMITS = {
  maquina: 10,
  nombreComercial: 200,
  razonSocial: 200,
  direccionEmisor: 300,
  contingencyLegend: 500,
} as const;
const RECEPTOR_MAX = 20;
const TEST_SERIE = 'FLOTEST0';
const MISSING_DOCUMENT = 'NO EXISTE EL DOCUMENTO';

class InputError extends Error {
  readonly statusCode = 400;
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

function actorOf(req: Request): AuditActor {
  return {
    type: 'staff',
    id: String((req as Request & { user?: { userId?: string } }).user?.userId),
  };
}

function billIdParam(req: Request): number {
  const id = Number(req.params.billId);
  if (!Number.isInteger(id) || id <= 0) throw new InputError('invalid_bill_id', 'Invalid bill id');
  return id;
}

function sendError(res: Response, error: unknown): void {
  if (error instanceof FelServiceError || error instanceof InputError) {
    res.status(error.statusCode).json({ error: error.message, code: error.code });
    return;
  }
  console.error('[FEL] Request failed:', error instanceof Error ? error.message : 'unknown error');
  res.status(500).json({ error: 'Internal server error' });
}

/** Strict parse of a settings patch; updateFelSettings stores whatever it is given. */
function parseSettingsPatch(body: unknown): Partial<FelSettings> {
  if (!body || typeof body !== 'object' || Array.isArray(body))
    throw new InputError('invalid_settings', 'Settings must be an object');
  const patch: Partial<FelSettings> = {};
  for (const [key, value] of Object.entries(body as Record<string, unknown>)) {
    switch (key) {
      case 'enabled':
        if (typeof value !== 'boolean')
          throw new InputError('invalid_settings', 'enabled must be a boolean');
        patch.enabled = value;
        break;
      case 'environment':
        if (value !== 'pruebas')
          throw new InputError('invalid_settings', 'Only the test environment is available');
        break;
      case 'regime':
        if (value !== 'general' && value !== 'pequeno')
          throw new InputError('invalid_settings', 'regime must be general or pequeno');
        patch.regime = value;
        break;
      case 'nitEmisor': {
        const nit = typeof value === 'string' ? value.toUpperCase().replace(/[\s-]/g, '') : '';
        if (!/^[0-9]{1,15}K?$/.test(nit))
          throw new InputError('invalid_settings', 'nitEmisor is not a valid NIT');
        patch.nitEmisor = nit;
        break;
      }
      case 'establecimiento':
        if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0 || value > 9999)
          throw new InputError('invalid_settings', 'establecimiento must be a positive integer');
        patch.establecimiento = value;
        break;
      case 'maquina':
      case 'nombreComercial':
      case 'razonSocial':
      case 'direccionEmisor':
      case 'contingencyLegend': {
        if (typeof value !== 'string' || value.trim().length > TEXT_LIMITS[key])
          throw new InputError(
            'invalid_settings',
            `${key} must be text up to ${TEXT_LIMITS[key]} characters`,
          );
        const text = value.trim();
        if (key === 'maquina' && !/^[0-9]+$/.test(text))
          throw new InputError('invalid_settings', 'maquina must be a number');
        patch[key] = text;
        break;
      }
      default:
        throw new InputError('invalid_settings', `Unknown setting: ${key}`);
    }
  }
  return patch;
}

function settingsResponse() {
  return { settings: getFelSettings(), credentials: felCredentialHints() };
}

router.post('/bills/:billId/certify', requirePermission('payments.take'), async (req, res) => {
  try {
    const billId = billIdParam(req);
    const raw = (req.body ?? {}) as { receptor?: unknown };
    if (
      raw.receptor !== undefined &&
      raw.receptor !== null &&
      (typeof raw.receptor !== 'string' || raw.receptor.length > RECEPTOR_MAX)
    ) {
      throw new InputError('invalid_receptor', 'receptor must be a NIT or CF');
    }
    const view = await certifyBill(
      billId,
      raw.receptor === undefined ? {} : { receptor: raw.receptor as string | null },
      actorOf(req),
    );
    res.json(view);
  } catch (error) {
    sendError(res, error);
  }
});

router.get('/bills/:billId', requirePermission('bills.read'), (req, res) => {
  try {
    const billId = billIdParam(req);
    const db = getDatabase();
    if (!db.prepare('SELECT 1 FROM bills WHERE id = ?').get(billId)) {
      throw new FelServiceError(404, 'not_found', 'Bill not found');
    }
    res.json(getBillFelView(db, billId));
  } catch (error) {
    sendError(res, error);
  }
});

router.get('/documents', requirePermission('settings.view'), (req, res) => {
  try {
    const status = typeof req.query.status === 'string' ? req.query.status : '';
    if (
      status &&
      status !== 'needs_review' &&
      !(FEL_STATUSES as readonly string[]).includes(status)
    )
      throw new InputError('invalid_status', 'Unknown FEL status');
    const where = !status
      ? ''
      : status === 'needs_review'
        ? 'WHERE needs_review = 1'
        : 'WHERE status = ?';
    const rows = getDatabase()
      .prepare(
        `SELECT id, bill_id, sequence, referencia, status, receptor_nit, receptor_nombre, total, serie,
           preimpreso, autorizacion, certified_at, numero_acceso, needs_review, last_error, attempts,
           next_attempt_at, created_at, updated_at
         FROM fel_documents ${where} ORDER BY id DESC LIMIT 500`,
      )
      .all(...(status && status !== 'needs_review' ? [status] : [])) as Record<string, unknown>[];
    res.json({
      documents: rows.map((row) => ({
        id: row.id,
        billId: row.bill_id,
        sequence: row.sequence,
        referencia: row.referencia,
        status: row.status,
        receptorNit: row.receptor_nit,
        receptorNombre: row.receptor_nombre,
        total: row.total,
        serie: row.serie,
        preimpreso: row.preimpreso,
        autorizacion: row.autorizacion,
        certifiedAt: row.certified_at,
        numeroAcceso: row.numero_acceso,
        needsReview: row.needs_review === 1,
        lastError: row.last_error,
        attempts: row.attempts,
        nextAttemptAt: row.next_attempt_at,
        createdAt: row.created_at,
        updatedAt: row.updated_at,
      })),
    });
  } catch (error) {
    sendError(res, error);
  }
});

router.get('/settings', requirePermission('settings.manage'), (_req, res) => {
  res.json(settingsResponse());
});

router.put('/settings', requirePermission('settings.manage'), (req, res) => {
  try {
    const patch = parseSettingsPatch(req.body);
    const db = getDatabase();
    const before = getFelSettings(db);
    const merged = { ...before, ...patch };
    if (merged.enabled && !merged.nitEmisor)
      throw new InputError('fel_settings_incomplete', 'Enter the emitter NIT before enabling FEL');
    withTxn(() => {
      const after = updateFelSettings(patch, db);
      recordAudit({
        action: 'fel.settings_updated',
        before: { ...before },
        after: { ...after },
        actor: actorOf(req),
        db,
      });
    });
    res.json(settingsResponse());
  } catch (error) {
    sendError(res, error);
  }
});

router.put('/credentials', requirePermission('settings.manage'), (req, res) => {
  try {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const fields = ['basicUser', 'basicPass', 'wsUser', 'wsPass'] as const;
    if (fields.some((field) => typeof body[field] !== 'string'))
      throw new InputError('invalid_credentials', 'Enter valid FEL credentials');
    try {
      saveFelCredentials({
        basicUser: body.basicUser as string,
        basicPass: body.basicPass as string,
        wsUser: body.wsUser as string,
        wsPass: body.wsPass as string,
      });
    } catch (error) {
      throw new InputError('invalid_credentials', (error as Error).message);
    }
    withTxn(() =>
      recordAudit({
        action: 'fel.settings_updated',
        details: { credentials: 'replaced' },
        actor: actorOf(req),
      }),
    );
    res.json(settingsResponse());
  } catch (error) {
    sendError(res, error);
  }
});

/** A void of a document that cannot exist proves the URL, Basic auth and ws credentials. */
router.post('/settings/test', requirePermission('settings.manage'), async (_req, res) => {
  try {
    if (isOfflineMode()) {
      res.json({ ok: false, reason: 'offline', message: null });
      return;
    }
    const auth = readFelCredentials();
    if (!auth) {
      res.json({ ok: false, reason: 'credentials_missing', message: null });
      return;
    }
    const settings = getFelSettings();
    const today = businessDateForInstant({
      instant: new Date(),
      timezone: resolveStoreTimezone(),
    }).replace(/-/g, '');
    const result = await anulaDte(
      felServiceUrl(),
      auth,
      {
        nitEmisor: settings.nitEmisor,
        serie: TEST_SERIE,
        preimpreso: '0',
        nitComprador: 'CF',
        fechaAnulacion: today,
        motivo: 'Prueba de conexion',
      },
      felRequestTimeoutMs(),
    );
    if (result.kind === 'rejected' && result.message.toUpperCase().includes(MISSING_DOCUMENT)) {
      res.json({ ok: true, reason: null, message: null });
      return;
    }
    res.json({
      ok: false,
      reason: result.kind === 'ok' ? 'unexpected' : result.kind,
      message: result.kind === 'ok' ? null : result.message,
    });
  } catch (error) {
    sendError(res, error);
  }
});

export { router as felRoutes };
