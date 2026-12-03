import Decimal from 'decimal.js';
import type Database from 'better-sqlite3';
import { getDatabase, now, withTxn } from '../../db';
import { businessDateForInstant } from '../../../shared/business-date';
import type { FelPrintSnapshot } from '../../../shared/print/document';
import { recordAudit, type AuditActor } from '../audit-log';
import { isOfflineMode } from '../offline-mode';
import { resolveStoreTimezone } from '../scheduled-orders';
import { generaDte, type AinnovaResult, type GeneraOk } from './ainnova-client';
import { loadFelSourceBill } from './bill-source';
import { readFelCredentials } from './credentials';
import { buildDocElectronico, tipoDocFor } from './document-builder';
import { felServiceUrl, getFelSettings, getInstallationId, type FelSettings } from './fel-settings';
import { normalizeReceiverInput } from './receiver';
import { FelBuildError, type DocElectronico, type FelDocStatus } from './types';

type Db = Database.Database;

export interface FelBillView {
  status: FelDocStatus | 'none' | 'not_required';
  documentId: number | null;
  serie: string | null;
  preimpreso: string | null;
  autorizacion: string | null;
  certifiedAt: string | null;
  numeroAcceso: number | null;
  receptorNit: string | null;
  receptorNombre: string | null;
  lastError: string | null;
  needsReview: boolean;
  print: FelPrintSnapshot | null;
}

export interface FelDocumentRow {
  id: number;
  bill_id: number;
  sequence: number;
  referencia: string;
  nit_emisor: string;
  tipo_doc: number;
  establecimiento: number;
  maquina: string;
  receptor_nit: string;
  receptor_nombre: string | null;
  receptor_direccion: string | null;
  payload_json: string | null;
  total: string;
  status: FelDocStatus;
  serie: string | null;
  preimpreso: string | null;
  autorizacion: string | null;
  certified_at: string | null;
  numero_acceso: number | null;
  needs_review: number;
  last_error: string | null;
  attempts: number;
  next_attempt_at: string | null;
}

interface BillRow {
  id: number;
  total: number;
  service_charge: number | null;
  round_off: number | null;
  payment_status: string | null;
  paid_at: string | null;
}

export const FEL_STATUSES: readonly FelDocStatus[] = [
  'pending',
  'certifying',
  'certified',
  'rejected',
  'voiding',
  'voided',
  'void_rejected',
];

const CF_NAME = 'Consumidor Final';
const CF_ADDRESS = 'Ciudad';
const CERTIFIER_PHRASE = 'Certificador: Ainnova / GuateFacturas';
const REGIME_PHRASES: Record<number, string[]> = {
  1: ['Sujeto a pagos trimestrales ISR'],
  3: ['Sujeto a régimen de pequeño contribuyente', 'No genera derecho a crédito fiscal'],
};
const LOCKING_STATUSES = new Set<FelDocStatus>(['pending', 'certifying', 'certified', 'voiding']);
const RETRY_BASE_SECONDS = 60;
const RETRY_MAX_SECONDS = 60 * 60;

export function felRequestTimeoutMs(): number {
  const override = Number(process.env.FLO_FEL_TIMEOUT_MS);
  if (process.env.NODE_ENV === 'test' && Number.isInteger(override) && override > 0)
    return override;
  return 8000;
}

export class FelServiceError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'FelServiceError';
  }
}

function cents(value: unknown): number {
  return new Decimal(String(value ?? 0))
    .times(100)
    .toDecimalPlaces(0, Decimal.ROUND_HALF_UP)
    .toNumber();
}

function quetzales(totalCents: number): string {
  return new Decimal(totalCents).div(100).toFixed(2);
}

function loadBill(db: Db, billId: number): BillRow | undefined {
  return db
    .prepare(
      'SELECT id, total, service_charge, round_off, payment_status, paid_at FROM bills WHERE id = ?',
    )
    .get(billId) as BillRow | undefined;
}

export function currentFelDocument(db: Db, billId: number): FelDocumentRow | undefined {
  return db
    .prepare('SELECT * FROM fel_documents WHERE bill_id = ? ORDER BY sequence DESC LIMIT 1')
    .get(billId) as FelDocumentRow | undefined;
}

/** Paid after activation with something to invoice; the tip and rounding stay off the document. */
function requiresFel(bill: BillRow, settings: FelSettings): boolean {
  if (!settings.enabled || bill.payment_status !== 'paid' || !bill.paid_at) return false;
  if (settings.enabledAt && bill.paid_at < settings.enabledAt) return false;
  return cents(bill.total) - cents(bill.service_charge) - cents(bill.round_off) > 0;
}

function localDate(timezone: string): string {
  const [year, month, day] = businessDateForInstant({
    instant: new Date(),
    timezone,
  }).split('-');
  return `${day}/${month}/${year}`;
}

function localDateTime(stored: string, timezone: string): string {
  const instant = new Date(`${stored.replace(' ', 'T')}Z`);
  if (Number.isNaN(instant.getTime())) return stored;
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(instant);
    const get = (type: string) => parts.find((part) => part.type === type)?.value ?? '';
    return `${get('day')}/${get('month')}/${get('year')} ${get('hour')}:${get('minute')}`;
  } catch {
    return stored;
  }
}

function certifiedPrint(db: Db, row: FelDocumentRow, bill: BillRow | undefined): FelPrintSnapshot {
  const settings = getFelSettings(db);
  const timezone = resolveStoreTimezone(db);
  const tipCents = cents(bill?.service_charge);
  return {
    mode: 'certified',
    title: row.tipo_doc === 3 ? 'FACTURA PEQUEÑO CONTRIBUYENTE' : 'FACTURA',
    emitter: {
      nombreComercial: settings.nombreComercial,
      razonSocial: settings.razonSocial,
      nit: row.nit_emisor,
      direccion: settings.direccionEmisor,
    },
    rows: [
      { label: 'Serie', value: row.serie ?? '' },
      { label: 'Número', value: row.preimpreso ?? '' },
      { label: 'Autorización', value: row.autorizacion ?? '' },
      {
        label: 'Fecha certificación',
        value: row.certified_at ? localDateTime(row.certified_at, timezone) : '',
      },
      { label: 'NIT receptor', value: row.receptor_nit },
      { label: 'Nombre receptor', value: row.receptor_nombre ?? '' },
    ],
    phrases: [...(REGIME_PHRASES[row.tipo_doc] ?? REGIME_PHRASES[1]), CERTIFIER_PHRASE],
    legend: null,
    tipNote: tipCents > 0 ? `Propina (no incluida en la factura): Q ${quetzales(tipCents)}` : null,
  };
}

export function getBillFelView(db: Db, billId: number): FelBillView {
  const bill = loadBill(db, billId);
  const row = currentFelDocument(db, billId);
  if (!row) {
    const required = bill ? requiresFel(bill, getFelSettings(db)) : false;
    return {
      status: required ? 'none' : 'not_required',
      documentId: null,
      serie: null,
      preimpreso: null,
      autorizacion: null,
      certifiedAt: null,
      numeroAcceso: null,
      receptorNit: null,
      receptorNombre: null,
      lastError: null,
      needsReview: false,
      print: null,
    };
  }
  return {
    status: row.status,
    documentId: row.id,
    serie: row.serie,
    preimpreso: row.preimpreso,
    autorizacion: row.autorizacion,
    certifiedAt: row.certified_at,
    numeroAcceso: row.numero_acceso,
    receptorNit: row.receptor_nit,
    receptorNombre: row.receptor_nombre,
    lastError: row.last_error,
    needsReview: row.needs_review === 1,
    print: row.status === 'certified' ? certifiedPrint(db, row, bill) : null,
  };
}

/** Discounts and charges cannot change while a document is certified or on its way. */
export function assertBillFelMutable(db: Db, billId: number): void {
  const row = currentFelDocument(db, billId);
  if (row && LOCKING_STATUSES.has(row.status)) {
    throw new FelServiceError(
      409,
      'fel_bill_locked',
      'This bill has an electronic invoice; use a refund instead',
    );
  }
}

const inflight = new Map<number, Promise<FelBillView>>();

/** One certification per bill at a time; a concurrent caller shares the running result. */
function withBillLock(billId: number, run: () => Promise<FelBillView>): Promise<FelBillView> {
  const running = inflight.get(billId);
  if (running) return running;
  const promise = run().finally(() => inflight.delete(billId));
  inflight.set(billId, promise);
  return promise;
}

export function certifyBill(
  billId: number,
  input: { receptor?: string | null },
  actor: AuditActor,
): Promise<FelBillView> {
  return withBillLock(billId, () => certifyBillUnlocked(billId, input, actor));
}

/** Sends a stored document again with its own payload and referencia. */
export function attemptCertification(docId: number, actor: AuditActor): Promise<FelBillView> {
  const db = getDatabase();
  const row = db.prepare('SELECT * FROM fel_documents WHERE id = ?').get(docId) as
    | FelDocumentRow
    | undefined;
  if (!row) return Promise.reject(new FelServiceError(404, 'not_found', 'FEL document not found'));
  return withBillLock(row.bill_id, () => sendStoredDocument(row.id, actor));
}

function retryAt(attempts: number): string {
  const seconds = Math.min(RETRY_MAX_SECONDS, RETRY_BASE_SECONDS * 2 ** Math.max(0, attempts - 1));
  return new Date(Date.now() + seconds * 1000).toISOString().replace('T', ' ').replace(/\..*$/, '');
}

function readDocument(db: Db, docId: number): FelDocumentRow {
  return db.prepare('SELECT * FROM fel_documents WHERE id = ?').get(docId) as FelDocumentRow;
}

/** Marks a document for review when the bill itself cannot be turned into a valid invoice. */
function holdForReview(
  db: Db,
  billId: number,
  bill: BillRow,
  settings: FelSettings,
  referencia: string,
  sequence: number,
  receptorNit: string,
  error: FelBuildError,
  actor: AuditActor,
): void {
  const documentTotal = cents(bill.total) - cents(bill.service_charge) - cents(bill.round_off);
  withTxn(() => {
    const stamp = now();
    db.prepare(
      `INSERT INTO fel_documents (bill_id, sequence, referencia, nit_emisor, tipo_doc, establecimiento,
         maquina, receptor_nit, total, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)
       ON CONFLICT(bill_id, sequence) DO NOTHING`,
    ).run(
      billId,
      sequence,
      referencia,
      settings.nitEmisor,
      tipoDocFor(settings.regime),
      settings.establecimiento,
      settings.maquina,
      receptorNit,
      quetzales(documentTotal),
      stamp,
      stamp,
    );
    const row = currentFelDocument(db, billId)!;
    db.prepare(
      `UPDATE fel_documents SET status = 'rejected', last_error = ?, needs_review = 1,
         next_attempt_at = NULL, updated_at = ? WHERE id = ?`,
    ).run(`internal:${error.code}`, stamp, row.id);
    recordAudit({
      action: 'fel.rejected',
      entityId: row.id,
      entityName: row.referencia,
      details: {
        bill_id: billId,
        referencia: row.referencia,
        code: `internal:${error.code}`,
      },
      outcome: 'failure',
      actor,
      db,
    });
  });
}

async function certifyBillUnlocked(
  billId: number,
  input: { receptor?: string | null },
  actor: AuditActor,
): Promise<FelBillView> {
  const db = getDatabase();
  const bill = loadBill(db, billId);
  if (!bill) throw new FelServiceError(404, 'not_found', 'Bill not found');
  const settings = getFelSettings(db);
  const existing = currentFelDocument(db, billId);
  if (
    !requiresFel(bill, settings) ||
    (existing && !['pending', 'certifying', 'rejected'].includes(existing.status))
  ) {
    return getBillFelView(db, billId);
  }

  const receiver = normalizeReceiverInput(
    input.receptor === undefined ? (existing?.receptor_nit ?? null) : input.receptor,
  );
  const sequence = existing?.sequence ?? 0;
  const referencia = existing?.referencia ?? `FC-${getInstallationId(db)}-${billId}-${sequence}`;
  const unresolved =
    existing && existing.status !== 'rejected' && existing.attempts > 0 && existing.payload_json;
  if (unresolved && existing.receptor_nit !== receiver.nit) {
    // Ainnova may already hold a certified document under this referencia for the stored receiver.
    throw new FelServiceError(
      409,
      'fel_send_unresolved',
      'El envío anterior de esta factura aún no está confirmado. Reintente sin cambiar el NIT o espere a que se confirme.',
    );
  }
  const reuseStored =
    existing &&
    existing.status !== 'rejected' &&
    existing.payload_json &&
    existing.receptor_nit === receiver.nit;

  if (!reuseStored) {
    let built: { doc: DocElectronico; totalCents: number };
    try {
      const source = loadFelSourceBill(db, billId);
      built = buildDocElectronico(
        source,
        {
          nit: receiver.nit,
          name: receiver.isCf ? CF_NAME : '',
          address: CF_ADDRESS,
          isCf: receiver.isCf,
        },
        {
          regime: settings.regime,
          nitEmisor: settings.nitEmisor,
          establecimiento: settings.establecimiento,
          maquina: settings.maquina,
        },
        {
          referencia,
          fecha: localDate(resolveStoreTimezone(db)),
          numeroAcceso: existing?.numero_acceso ?? null,
        },
      );
    } catch (error) {
      if (error instanceof FelBuildError) {
        if (error.code === 'fel_nit_required' || error.code === 'fel_invalid_nit') {
          throw new FelServiceError(400, error.code, error.message);
        }
        holdForReview(db, billId, bill, settings, referencia, sequence, receiver.nit, error, actor);
        return getBillFelView(db, billId);
      }
      if ((error as { statusCode?: number }).statusCode === 404) {
        throw new FelServiceError(404, 'not_found', 'Bill not found');
      }
      throw error;
    }

    withTxn(() => {
      const stamp = now();
      const values = [
        settings.nitEmisor,
        tipoDocFor(settings.regime),
        settings.establecimiento,
        settings.maquina,
        receiver.nit,
        receiver.isCf ? CF_NAME : null,
        CF_ADDRESS,
        JSON.stringify(built.doc.DocElectronico),
        quetzales(built.totalCents),
      ];
      db.prepare(
        `INSERT INTO fel_documents (bill_id, sequence, referencia, nit_emisor, tipo_doc, establecimiento,
           maquina, receptor_nit, receptor_nombre, receptor_direccion, payload_json, total, status,
           created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)
         ON CONFLICT(bill_id, sequence) DO NOTHING`,
      ).run(billId, sequence, referencia, ...values, stamp, stamp);
      db.prepare(
        `UPDATE fel_documents SET nit_emisor = ?, tipo_doc = ?, establecimiento = ?, maquina = ?,
           receptor_nit = ?, receptor_nombre = ?, receptor_direccion = ?, payload_json = ?, total = ?,
           status = 'pending', last_error = NULL, needs_review = 0, attempts = 0, updated_at = ?
         WHERE bill_id = ? AND sequence = ? AND status IN ('pending', 'certifying', 'rejected')`,
      ).run(...values, stamp, billId, sequence);
    });
  }

  return sendStoredDocument(currentFelDocument(db, billId)!.id, actor);
}

function markPending(db: Db, docId: number, error: string): void {
  const row = readDocument(db, docId);
  db.prepare(
    `UPDATE fel_documents SET status = 'pending', last_error = ?, next_attempt_at = ?,
       updated_at = ? WHERE id = ?`,
  ).run(error, retryAt(Math.max(1, row.attempts)), now(), docId);
}

/** Counted before the request leaves, so a crash mid-send still reads as sent. */
function markSending(db: Db, docId: number): void {
  db.prepare(
    `UPDATE fel_documents SET status = 'certifying', attempts = attempts + 1, updated_at = ?
     WHERE id = ?`,
  ).run(now(), docId);
}

async function sendStoredDocument(docId: number, actor: AuditActor): Promise<FelBillView> {
  const db = getDatabase();
  const row = readDocument(db, docId);
  if (!['pending', 'certifying'].includes(row.status) || !row.payload_json) {
    return getBillFelView(db, row.bill_id);
  }
  if (isOfflineMode()) {
    markPending(db, docId, 'offline');
    return getBillFelView(db, row.bill_id);
  }
  const auth = readFelCredentials();
  if (!auth) {
    markPending(db, docId, 'credentials_missing');
    return getBillFelView(db, row.bill_id);
  }

  // The client wraps its argument in { DocElectronico }, so it takes the inner object.
  const doc = JSON.parse(row.payload_json) as DocElectronico;
  const headers = {
    nitEmisor: row.nit_emisor,
    establecimiento: row.establecimiento,
    tipoDoc: row.tipo_doc,
    maquina: row.maquina,
  };
  const send = () => {
    markSending(db, docId);
    return generaDte(felServiceUrl(), auth, headers, doc, felRequestTimeoutMs());
  };
  let result: AinnovaResult<GeneraOk> = await send();
  if (result.kind === 'unavailable') result = await send();

  if (result.kind === 'unavailable') {
    markPending(db, docId, result.message);
    return getBillFelView(db, row.bill_id);
  }

  withTxn(() => {
    const stamp = now();
    if (result.kind === 'ok') {
      const ok = result.value;
      db.prepare(
        `UPDATE fel_documents SET status = 'certified', serie = ?, preimpreso = ?, autorizacion = ?,
           receptor_nombre = COALESCE(NULLIF(?, ''), receptor_nombre),
           receptor_direccion = COALESCE(NULLIF(?, ''), receptor_direccion),
           certified_at = ?, last_error = NULL, needs_review = 0, next_attempt_at = NULL,
           updated_at = ?
         WHERE id = ?`,
      ).run(ok.serie, ok.preimpreso, ok.autorizacion, ok.nombre, ok.direccion, stamp, stamp, docId);
      recordAudit({
        action: 'fel.certified',
        entityId: docId,
        entityName: row.referencia,
        amount: Number(row.total),
        details: {
          bill_id: row.bill_id,
          referencia: row.referencia,
          serie: ok.serie,
          preimpreso: ok.preimpreso,
          receptor_nit: row.receptor_nit,
        },
        actor,
        db,
      });
    } else {
      db.prepare(
        `UPDATE fel_documents SET status = 'rejected', last_error = ?, next_attempt_at = NULL,
           updated_at = ? WHERE id = ?`,
      ).run(result.message, stamp, docId);
      recordAudit({
        action: 'fel.rejected',
        entityId: docId,
        entityName: row.referencia,
        details: {
          bill_id: row.bill_id,
          referencia: row.referencia,
          code: result.code,
          message: result.message,
        },
        outcome: 'failure',
        actor,
        db,
      });
    }
  });
  return getBillFelView(db, row.bill_id);
}
