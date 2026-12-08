import { Router, Request, Response } from 'express';
import { getDatabase, now, withTxn } from '../db';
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
  DEFAULT_CONTINGENCY_MOTIVO,
  FEL_STATUSES,
  FelServiceError,
  assertEnvironmentSwitchAllowed,
  certifyBill,
  contingencyAgeHours,
  correctReceiver,
  felRequestTimeoutMs,
  getBillFelView,
  isNearContingencyDeadline,
  issueContingency,
  markBillExternal,
  unmarkBillExternal,
} from '../services/fel/fel-service';
import {
  accessRangeNeedsReview,
  accessRangeStatus,
  felServiceUrl,
  getAccessRange,
  getFelSettings,
  setAccessRange,
  updateFelSettings,
  type FelSettings,
} from '../services/fel/fel-settings';
import type { FelDocStatus } from '../services/fel/types';

const router = Router();

const TEXT_LIMITS = {
  maquina: 10,
  nombreComercial: 200,
  razonSocial: 200,
  direccionEmisor: 300,
  contingencyLegend: 500,
} as const;
const RECEPTOR_MAX = 20;
const MOTIVO_MAX = 200;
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

function parseReceptor(raw: unknown): { receptor?: string | null } {
  if (raw === undefined) return {};
  if (raw !== null && (typeof raw !== 'string' || raw.length > RECEPTOR_MAX))
    throw new InputError('invalid_receptor', 'receptor must be a NIT or CF');
  return { receptor: raw as string | null };
}

function positiveIdParam(value: unknown): number {
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) throw new InputError('invalid_id', 'Invalid id');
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
        if (value !== 'pruebas' && value !== 'produccion')
          throw new InputError('invalid_settings', 'environment must be pruebas or produccion');
        patch.environment = value;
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
    res.json(await certifyBill(billId, parseReceptor(raw.receptor), actorOf(req)));
  } catch (error) {
    sendError(res, error);
  }
});

router.post('/bills/:billId/contingency', requirePermission('payments.take'), async (req, res) => {
  try {
    const billId = billIdParam(req);
    const raw = (req.body ?? {}) as { receptor?: unknown; motivo?: unknown };
    let motivo = DEFAULT_CONTINGENCY_MOTIVO;
    if (raw.motivo !== undefined && raw.motivo !== null) {
      if (typeof raw.motivo !== 'string' || raw.motivo.trim().length > MOTIVO_MAX)
        throw new InputError(
          'invalid_motivo',
          `motivo must be text up to ${MOTIVO_MAX} characters`,
        );
      motivo = raw.motivo.trim() || DEFAULT_CONTINGENCY_MOTIVO;
    }
    res.json(
      await issueContingency(billId, { ...parseReceptor(raw.receptor), motivo }, actorOf(req)),
    );
  } catch (error) {
    sendError(res, error);
  }
});

router.post('/bills/:billId/external', requirePermission('payments.take'), async (req, res) => {
  try {
    res.json(await markBillExternal(billIdParam(req), actorOf(req)));
  } catch (error) {
    sendError(res, error);
  }
});

router.delete('/bills/:billId/external', requirePermission('payments.take'), async (req, res) => {
  try {
    res.json(await unmarkBillExternal(billIdParam(req), actorOf(req)));
  } catch (error) {
    sendError(res, error);
  }
});

function externalSalesResponse() {
  const rows = getDatabase()
    .prepare(
      `SELECT e.bill_id, b.bill_number, b.total, e.marked_by, u.name AS marked_by_name, e.marked_at
       FROM fel_external_sales e
       JOIN bills b ON b.id = e.bill_id
       LEFT JOIN users u ON u.id = e.marked_by
       ORDER BY e.marked_at DESC, e.bill_id DESC LIMIT 500`,
    )
    .all() as Record<string, unknown>[];
  return {
    documents: [],
    externalSales: rows.map((row) => ({
      billId: row.bill_id,
      billNumber: row.bill_number,
      total: row.total,
      markedBy: row.marked_by,
      markedByName: row.marked_by_name ?? null,
      markedAt: row.marked_at,
    })),
  };
}

router.post(
  '/bills/:billId/correct-receiver',
  requirePermission('refunds.initiate'),
  async (req, res) => {
    try {
      const billId = billIdParam(req);
      const { receptor } = parseReceptor((req.body ?? {}).receptor);
      if (receptor === undefined)
        throw new InputError('invalid_receptor', 'receptor must be a NIT or CF');
      res.json(await correctReceiver(billId, receptor, actorOf(req)));
    } catch (error) {
      sendError(res, error);
    }
  },
);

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
    if (status === 'external') {
      res.json(externalSalesResponse());
      return;
    }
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
           next_attempt_at, created_at, updated_at, payload_json
         FROM fel_documents ${where} ORDER BY id DESC LIMIT 500`,
      )
      .all(...(status && status !== 'needs_review' ? [status] : [])) as Record<string, unknown>[];
    const timezone = resolveStoreTimezone();
    res.json({
      documents: rows.map((row) => {
        const ageHours = contingencyAgeHours(
          {
            payload_json: row.payload_json as string | null,
            numero_acceso: row.numero_acceso as number | null,
            status: row.status as FelDocStatus,
          },
          timezone,
        );
        return {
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
          contingencyAgeHours: ageHours,
          nearDeadline: isNearContingencyDeadline(ageHours),
        };
      }),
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
      if (merged.environment !== before.environment) assertEnvironmentSwitchAllowed(db);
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

function contingencyEventJson(row: Record<string, unknown>) {
  return {
    id: row.id,
    establecimiento: row.establecimiento,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    motivo: row.motivo,
    documentCount: row.document_count,
    reportedAt: row.reported_at,
    reportedBy: row.reported_by,
  };
}

router.get('/contingency-events', requirePermission('settings.manage'), (_req, res) => {
  try {
    const rows = getDatabase()
      .prepare('SELECT * FROM fel_contingency_events ORDER BY id DESC LIMIT 500')
      .all() as Record<string, unknown>[];
    res.json({ events: rows.map(contingencyEventJson) });
  } catch (error) {
    sendError(res, error);
  }
});

router.post(
  '/contingency-events/:id/reported',
  requirePermission('settings.manage'),
  (req, res) => {
    try {
      const id = positiveIdParam(req.params.id);
      const db = getDatabase();
      const read = () =>
        db.prepare('SELECT * FROM fel_contingency_events WHERE id = ?').get(id) as
          | Record<string, unknown>
          | undefined;
      const event = read();
      if (!event) throw new FelServiceError(404, 'not_found', 'Contingency event not found');
      if (!event.reported_at) {
        const actor = actorOf(req);
        withTxn(() => {
          db.prepare(
            'UPDATE fel_contingency_events SET reported_at = ?, reported_by = ? WHERE id = ?',
          ).run(now(), actor.id, id);
          recordAudit({
            action: 'fel.contingency_reported',
            entityId: id,
            details: {
              establecimiento: event.establecimiento,
              started_at: event.started_at,
              ended_at: event.ended_at,
              document_count: event.document_count,
            },
            actor,
            db,
          });
        });
      }
      res.json({ event: contingencyEventJson(read()!) });
    } catch (error) {
      sendError(res, error);
    }
  },
);

function accessRangeResponse() {
  const db = getDatabase();
  const { establecimiento } = getFelSettings(db);
  const range = getAccessRange(db, establecimiento);
  return {
    range: range ? { ...range, ...accessRangeStatus(db, establecimiento) } : null,
    needsReview: accessRangeNeedsReview(db),
  };
}

router.get('/access-range', requirePermission('settings.manage'), (_req, res) => {
  try {
    res.json(accessRangeResponse());
  } catch (error) {
    sendError(res, error);
  }
});

router.put('/access-range', requirePermission('settings.manage'), (req, res) => {
  try {
    const body = (req.body ?? {}) as { from?: unknown; to?: unknown };
    if (typeof body.from !== 'number' || typeof body.to !== 'number')
      throw new InputError('invalid_access_range', 'from and to must be numbers');
    const db = getDatabase();
    const { establecimiento } = getFelSettings(db);
    const before = getAccessRange(db, establecimiento);
    withTxn(() => {
      try {
        setAccessRange(establecimiento, body.from as number, body.to as number, db);
      } catch (error) {
        throw new InputError('invalid_access_range', (error as Error).message);
      }
      recordAudit({
        action: 'fel.settings_updated',
        before: before ? { access_range: before } : null,
        after: { access_range: getAccessRange(db, establecimiento) },
        actor: actorOf(req),
        db,
      });
    });
    res.json(accessRangeResponse());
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
