import Decimal from 'decimal.js';
import type Database from 'better-sqlite3';
import { getDatabase, now, withTxn } from '../../db';
import { businessDateForInstant, dayBoundsInTimezone } from '../../../shared/business-date';
import type { FelPrintSnapshot } from '../../../shared/print/document';
import { recordAudit, type AuditActor } from '../audit-log';
import { isOfflineMode } from '../offline-mode';
import { resolveStoreTimezone } from '../scheduled-orders';
import { anulaDte, generaDte, type AinnovaResult, type GeneraOk } from './ainnova-client';
import { loadFelSourceBill } from './bill-source';
import { readFelCredentials } from './credentials';
import { buildDocElectronico, tipoDocFor } from './document-builder';
import {
  accessRangeNeedsReview,
  felServiceUrl,
  getFelSettings,
  getInstallationId,
  type FelSettings,
} from './fel-settings';
import { isCui, normalizeReceiverInput } from './receiver';
import {
  FelBuildError,
  type DocElectronico,
  type FelDocStatus,
  type FelEnvironment,
} from './types';

type Db = Database.Database;

export interface FelBillView {
  status: FelDocStatus | 'none' | 'not_required' | 'external';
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
  contingencyAgeHours: number | null;
  print: FelPrintSnapshot | null;
}

export interface FelDocumentRow {
  id: number;
  environment: FelEnvironment;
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
  void_reason: string | null;
  contingency_event_id: number | null;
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
  /** 1 when the sale was invoiced on the SAT portal instead. */
  external: number;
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
const CERTIFIER_PHRASE = 'Certificador: AINNOVA, SOCIEDAD ANONIMA NIT: 56407734';
const REGIME_PHRASES: Record<number, string[]> = {
  1: ['Sujeto a pagos trimestrales ISR'],
  3: ['Sujeto a régimen de pequeño contribuyente', 'No genera derecho a crédito fiscal'],
};
const LOCKING_STATUSES = new Set<FelDocStatus>(['pending', 'certifying', 'certified', 'voiding']);
const UNCERTIFIED_STATUSES = new Set<FelDocStatus>(['pending', 'certifying', 'rejected']);
const RETRY_MINUTES = [1, 2, 5, 10, 30];
const CONTINGENCY_DEADLINE_HOURS = 96;
export const DEFAULT_CONTINGENCY_MOTIVO = 'Falla de conectividad con el certificador';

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
      `SELECT id, total, service_charge, round_off, payment_status, paid_at,
         EXISTS (SELECT 1 FROM fel_external_sales e WHERE e.bill_id = bills.id) AS external
       FROM bills WHERE id = ?`,
    )
    .get(billId) as BillRow | undefined;
}

export function currentFelDocument(db: Db, billId: number): FelDocumentRow | undefined {
  return db
    .prepare('SELECT * FROM fel_documents WHERE bill_id = ? ORDER BY sequence DESC LIMIT 1')
    .get(billId) as FelDocumentRow | undefined;
}

const EXTERNAL_SUPERSEDED_REASON = 'superseded_external';

function isSupersededExternal(row: FelDocumentRow | undefined): boolean {
  return row?.status === 'voided' && row.void_reason === EXTERNAL_SUPERSEDED_REASON;
}

/** The current document, unless an external mark retired it; a new one then takes the next sequence. */
function liveFelDocument(
  db: Db,
  billId: number,
): { existing: FelDocumentRow | undefined; nextSequence?: number } {
  const row = currentFelDocument(db, billId);
  return row && isSupersededExternal(row)
    ? { existing: undefined, nextSequence: row.sequence + 1 }
    : { existing: row };
}

function externalNotAllowed(message: string): FelServiceError {
  return new FelServiceError(409, 'fel_external_not_allowed', message);
}

function billExternal(): FelServiceError {
  return new FelServiceError(
    409,
    'fel_bill_external',
    'Esta venta está marcada como facturada por fuera (portal SAT).',
  );
}

const INVOICED_PAYMENT_STATUSES = new Set(['paid', 'partially_refunded']);

/** Paid after activation with something to invoice; the tip and rounding stay off the document. */
function requiresFel(bill: BillRow, settings: FelSettings): boolean {
  if (
    bill.external ||
    !settings.enabled ||
    !INVOICED_PAYMENT_STATUSES.has(bill.payment_status ?? '') ||
    !bill.paid_at
  )
    return false;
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

function printBase(db: Db, row: FelDocumentRow, bill: BillRow | undefined) {
  const settings = getFelSettings(db);
  const tipCents = cents(bill?.service_charge);
  return {
    settings,
    emitter: {
      nombreComercial: settings.nombreComercial,
      razonSocial: settings.razonSocial,
      nit: row.nit_emisor,
      direccion: settings.direccionEmisor,
    },
    phrases: [...(REGIME_PHRASES[row.tipo_doc] ?? REGIME_PHRASES[1]), CERTIFIER_PHRASE],
    tipNote: tipCents > 0 ? `Propina (no incluida en la factura): Q ${quetzales(tipCents)}` : null,
  };
}

function certifiedPrint(db: Db, row: FelDocumentRow, bill: BillRow | undefined): FelPrintSnapshot {
  const { emitter, phrases, tipNote } = printBase(db, row, bill);
  const timezone = resolveStoreTimezone(db);
  return {
    mode: 'certified',
    title: row.tipo_doc === 3 ? 'FACTURA PEQUEÑO CONTRIBUYENTE' : 'FACTURA',
    emitter,
    rows: [
      { label: 'Serie', value: row.serie ?? '' },
      { label: 'Número', value: row.preimpreso ?? '' },
      { label: 'Autorización', value: row.autorizacion ?? '' },
      {
        label: 'Fecha certificación',
        value: row.certified_at ? localDateTime(row.certified_at, timezone) : '',
      },
      { label: receiverIdLabel(row.receptor_nit), value: row.receptor_nit },
      { label: 'Nombre receptor', value: row.receptor_nombre ?? '' },
    ],
    phrases,
    legend: null,
    tipNote,
  };
}

function externalPrint(db: Db, bill: BillRow): FelPrintSnapshot {
  const settings = getFelSettings(db);
  const tipCents = cents(bill.service_charge);
  return {
    mode: 'external',
    title: 'COMPROBANTE NO FISCAL',
    emitter: {
      nombreComercial: settings.nombreComercial,
      razonSocial: settings.razonSocial,
      nit: settings.nitEmisor,
      direccion: settings.direccionEmisor,
    },
    rows: [],
    phrases: [],
    legend: null,
    tipNote: tipCents > 0 ? `Propina (no incluida en la factura): Q ${quetzales(tipCents)}` : null,
  };
}

function contingencyPrint(
  db: Db,
  row: FelDocumentRow,
  bill: BillRow | undefined,
): FelPrintSnapshot {
  const { settings, emitter, phrases, tipNote } = printBase(db, row, bill);
  return {
    mode: 'contingency',
    title: 'DOCUMENTO EN CONTINGENCIA',
    emitter,
    rows: [
      { label: 'No. de Acceso', value: String(row.numero_acceso) },
      { label: 'Fecha emisión', value: storedFecha(row) ?? '' },
      { label: receiverIdLabel(row.receptor_nit), value: row.receptor_nit },
      { label: 'Nombre receptor', value: row.receptor_nombre ?? '' },
    ],
    phrases,
    legend: settings.contingencyLegend,
    tipNote,
  };
}

type StoredPayload = { Encabezado?: { InfoDoc?: Record<string, unknown> } };

function storedFecha(row: Pick<FelDocumentRow, 'payload_json'>): string | null {
  if (!row.payload_json) return null;
  try {
    const fecha = (JSON.parse(row.payload_json) as StoredPayload).Encabezado?.InfoDoc?.Fecha;
    return typeof fecha === 'string' ? fecha : null;
  } catch {
    return null;
  }
}

/** Hours since the start of the issue date, which is the date Ainnova's 5-day limit counts from. */
export function contingencyAgeHours(
  row: Pick<FelDocumentRow, 'payload_json' | 'numero_acceso' | 'status'>,
  timezone: string,
  nowMs = Date.now(),
): number | null {
  if (row.numero_acceso === null || !UNCERTIFIED_STATUSES.has(row.status)) return null;
  const match = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(storedFecha(row) ?? '');
  if (!match) return null;
  const [start] = dayBoundsInTimezone(`${match[3]}-${match[2]}-${match[1]}`, timezone);
  const startMs = new Date(`${start.replace(' ', 'T')}Z`).getTime();
  return Math.max(0, Math.floor((nowMs - startMs) / 3_600_000));
}

export function isNearContingencyDeadline(ageHours: number | null): boolean {
  return ageHours !== null && ageHours > CONTINGENCY_DEADLINE_HOURS;
}

/** Fail-safe for bill reads and receipts: a FEL lookup problem must never block them. */
export function getBillFelViewSafe(db: Db, billId: number): FelBillView | null {
  try {
    return getBillFelView(db, billId);
  } catch (error) {
    console.error(
      '[FEL] Could not load the FEL view for bill',
      billId,
      error instanceof Error ? error.message : 'unknown error',
    );
    return null;
  }
}

function emptyView(status: 'none' | 'not_required' | 'external'): FelBillView {
  return {
    status,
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
    contingencyAgeHours: null,
    print: null,
  };
}

export function getBillFelView(db: Db, billId: number): FelBillView {
  const bill = loadBill(db, billId);
  if (bill?.external) return { ...emptyView('external'), print: externalPrint(db, bill) };
  const { existing: row } = liveFelDocument(db, billId);
  if (!row) {
    const required = bill ? requiresFel(bill, getFelSettings(db)) : false;
    return emptyView(required ? 'none' : 'not_required');
  }
  const contingencyOpen = row.numero_acceso !== null && UNCERTIFIED_STATUSES.has(row.status);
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
    contingencyAgeHours: contingencyAgeHours(row, resolveStoreTimezone(db)),
    print:
      row.status === 'certified'
        ? certifiedPrint(db, row, bill)
        : contingencyOpen
          ? contingencyPrint(db, row, bill)
          : null,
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

/** The lock error for the first of these bills that has an invoice, for routes that answer directly. */
export function felLockError(db: Db, billIds: Array<number | string>): FelServiceError | null {
  for (const billId of billIds) {
    try {
      assertBillFelMutable(db, Number(billId));
    } catch (error) {
      if (error instanceof FelServiceError) return error;
      throw error;
    }
  }
  return null;
}

const inflight = new Map<number, Promise<FelBillView>>();

/** A document can only be sent or voided in the environment it was issued in. */
function assertSameEnvironment(db: Db, row: FelDocumentRow): void {
  if (row.environment === getFelSettings(db).environment) return;
  throw new FelServiceError(
    409,
    'fel_environment_mismatch',
    'Esta factura se hizo en el otro ambiente (pruebas o producción) y no se puede enviar ni anular en este.',
  );
}

/**
 * Nothing may be in flight when the environment changes. Leaving production also needs every sale
 * invoiced, because a sale left behind is never invoiced afterwards.
 */
export function assertEnvironmentSwitchAllowed(db: Db): void {
  const settings = getFelSettings(db);
  const leavingProduction = settings.environment === 'produccion';
  const unresolved = db
    .prepare(
      `SELECT 1 FROM fel_documents f
       WHERE f.status IN ('pending', 'certifying', 'voiding') OR (
         ? AND f.environment = 'produccion' AND (f.status = 'rejected' OR f.needs_review = 1))
       LIMIT 1`,
    )
    .get(leavingProduction ? 1 : 0);
  const uninvoiced =
    leavingProduction &&
    (
      db
        .prepare(
          `SELECT b.id FROM bills b WHERE b.paid_at >= ? AND NOT EXISTS (
             SELECT 1 FROM fel_documents f WHERE f.bill_id = b.id
               AND NOT (f.status = 'voided' AND f.void_reason = 'superseded_external'))`,
        )
        .all(settings.enabledAt ?? '') as { id: number }[]
    ).some(({ id }) => {
      const bill = loadBill(db, id);
      return !!bill && requiresFel(bill, settings);
    });
  if (inflight.size > 0 || unresolved || uninvoiced) {
    throw new FelServiceError(
      409,
      'fel_environment_unresolved',
      'Hay facturas sin resolver. Espere a que se certifiquen o resuélvalas antes de cambiar de ambiente.',
    );
  }
  closeFinishedContingencyEvents(db);
}

export function isBillFelBusy(billId: number): boolean {
  return inflight.has(billId);
}

/** Resolves once no FEL operation is running on the bill. */
export async function waitForBillFel(billId: number): Promise<void> {
  for (let running = inflight.get(billId); running; running = inflight.get(billId)) {
    await running.catch(() => undefined);
  }
}

/**
 * Runs `run` alone on the bill: waits for any operation in flight, then makes concurrent
 * certify and sweep calls wait for it and share the final view.
 */
async function withExclusiveBillLock<T>(billId: number, run: () => Promise<T>): Promise<T> {
  for (let running = inflight.get(billId); running; running = inflight.get(billId)) {
    await running.catch(() => undefined);
  }
  const outcome = run();
  const finalView = () => getBillFelView(getDatabase(), billId);
  const shared = outcome.then(finalView, finalView).finally(() => inflight.delete(billId));
  shared.catch(() => undefined);
  inflight.set(billId, shared);
  return outcome;
}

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
export function attemptCertification(
  docId: number,
  actor: AuditActor,
  signal?: AbortSignal,
): Promise<FelBillView> {
  const db = getDatabase();
  const row = db.prepare('SELECT * FROM fel_documents WHERE id = ?').get(docId) as
    | FelDocumentRow
    | undefined;
  if (!row) return Promise.reject(new FelServiceError(404, 'not_found', 'FEL document not found'));
  return withBillLock(row.bill_id, () => sendStoredDocument(row.id, actor, signal));
}

/** Each round sends twice (one immediate retry), so callers pass the number of rounds. */
function retryAt(rounds: number): string {
  const minutes = RETRY_MINUTES[Math.min(Math.max(0, rounds - 1), RETRY_MINUTES.length - 1)];
  return new Date(Date.now() + minutes * 60_000)
    .toISOString()
    .replace('T', ' ')
    .replace(/\..*$/, '');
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
  code: string,
  actor: AuditActor,
): void {
  const documentTotal = cents(bill.total) - cents(bill.service_charge) - cents(bill.round_off);
  withTxn(() => {
    const stamp = now();
    db.prepare(
      `INSERT INTO fel_documents (bill_id, sequence, referencia, nit_emisor, tipo_doc, establecimiento,
         maquina, receptor_nit, total, environment, status, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)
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
      settings.environment,
      stamp,
      stamp,
    );
    const row = currentFelDocument(db, billId)!;
    db.prepare(
      `UPDATE fel_documents SET status = 'rejected', last_error = ?, needs_review = 1,
         next_attempt_at = NULL, updated_at = ? WHERE id = ?`,
    ).run(`internal:${code}`, stamp, row.id);
    recordAudit({
      action: 'fel.rejected',
      entityId: row.id,
      entityName: row.referencia,
      details: {
        bill_id: billId,
        referencia: row.referencia,
        code: `internal:${code}`,
      },
      outcome: 'failure',
      actor,
      db,
    });
  });
}

type Receiver = ReturnType<typeof normalizeReceiverInput>;
type BuiltDocument = { doc: DocElectronico; totalCents: number };

function buildDocument(
  db: Db,
  billId: number,
  settings: FelSettings,
  existing: FelDocumentRow | undefined,
  receiver: Receiver,
  referencia: string,
): BuiltDocument {
  // Refunded lines and amounts never belong on a new document.
  const source = loadFelSourceBill(db, billId, { afterRefunds: true });
  return buildDocElectronico(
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
      // A contingency document keeps the date the customer was given.
      fecha:
        (existing?.numero_acceso != null && storedFecha(existing)) ||
        localDate(resolveStoreTimezone(db)),
      numeroAcceso: existing?.numero_acceso ?? null,
    },
  );
}

function receiverIdLabel(id: string): string {
  return isCui(id) ? 'CUI receptor' : 'NIT receptor';
}

function isReceiverError(error: FelBuildError): boolean {
  return (
    error.code === 'fel_nit_required' ||
    error.code === 'fel_invalid_nit' ||
    error.code === 'fel_invalid_cui'
  );
}

/** Builds the payload; internal bill errors are held for review and return null. */
function buildPayload(
  db: Db,
  billId: number,
  bill: BillRow,
  settings: FelSettings,
  existing: FelDocumentRow | undefined,
  receiver: Receiver,
  referencia: string,
  sequence: number,
  actor: AuditActor,
  holdReceiverErrors = false,
): BuiltDocument | null {
  try {
    return buildDocument(db, billId, settings, existing, receiver, referencia);
  } catch (error) {
    if (error instanceof FelBuildError) {
      if (isReceiverError(error) && !holdReceiverErrors) {
        throw new FelServiceError(400, error.code, error.message);
      }
      holdForReview(
        db,
        billId,
        bill,
        settings,
        referencia,
        sequence,
        receiver.nit,
        error.code,
        actor,
      );
      return null;
    }
    if ((error as { statusCode?: number }).statusCode === 404) {
      throw new FelServiceError(404, 'not_found', 'Bill not found');
    }
    throw error;
  }
}

/** Upserts the document as `pending` with a never-sent payload. Callers own the transaction. */
function storeBuilt(
  db: Db,
  billId: number,
  sequence: number,
  referencia: string,
  settings: FelSettings,
  receiver: Receiver,
  built: BuiltDocument,
): void {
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
       maquina, receptor_nit, receptor_nombre, receptor_direccion, payload_json, total,
       environment, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)
     ON CONFLICT(bill_id, sequence) DO NOTHING`,
  ).run(billId, sequence, referencia, ...values, settings.environment, stamp, stamp);
  db.prepare(
    `UPDATE fel_documents SET nit_emisor = ?, tipo_doc = ?, establecimiento = ?, maquina = ?,
       receptor_nit = ?, receptor_nombre = ?, receptor_direccion = ?, payload_json = ?, total = ?,
       status = 'pending', last_error = NULL, needs_review = 0, attempts = 0, updated_at = ?
     WHERE bill_id = ? AND sequence = ? AND status IN ('pending', 'certifying', 'rejected')`,
  ).run(...values, stamp, billId, sequence);
}

/** The stored referencia of `existing`, or a new one for `nextSequence` (default 0). */
function referenciaFor(
  db: Db,
  billId: number,
  existing: FelDocumentRow | undefined,
  nextSequence?: number,
) {
  if (existing && nextSequence === undefined) {
    return { sequence: existing.sequence, referencia: existing.referencia };
  }
  const sequence = nextSequence ?? 0;
  return { sequence, referencia: `FC-${getInstallationId(db)}-${billId}-${sequence}` };
}

/**
 * A sent but unconfirmed document may already be certified at Ainnova for its stored receiver, and
 * a contingency document was handed to the customer with its receiver; only a rejection reopens it.
 */
function assertReceiverChangeAllowed(existing: FelDocumentRow | undefined, receiver: Receiver) {
  if (
    existing &&
    existing.numero_acceso !== null &&
    existing.status !== 'rejected' &&
    existing.receptor_nit !== receiver.nit
  ) {
    throw new FelServiceError(
      409,
      'fel_contingency_receiver_locked',
      'Esta factura ya se emitió en contingencia con este NIT; no se puede cambiar hasta que el certificador la resuelva.',
    );
  }
  const unresolved =
    existing && existing.status !== 'rejected' && existing.attempts > 0 && existing.payload_json;
  if (unresolved && existing.receptor_nit !== receiver.nit) {
    throw new FelServiceError(
      409,
      'fel_send_unresolved',
      'El envío anterior de esta factura aún no está confirmado. Reintente sin cambiar el NIT o espere a que se confirme.',
    );
  }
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
  const { existing, nextSequence } = liveFelDocument(db, billId);
  if (!bill.external && existing && UNCERTIFIED_STATUSES.has(existing.status)) {
    assertSameEnvironment(db, existing);
  }
  if (
    !requiresFel(bill, settings) ||
    (existing && !['pending', 'certifying', 'rejected'].includes(existing.status))
  ) {
    return getBillFelView(db, billId);
  }

  const receiver = normalizeReceiverInput(
    input.receptor === undefined ? (existing?.receptor_nit ?? null) : input.receptor,
  );
  const { sequence, referencia } = referenciaFor(db, billId, existing, nextSequence);
  assertReceiverChangeAllowed(existing, receiver);
  const reuseStored =
    existing &&
    existing.status !== 'rejected' &&
    existing.payload_json &&
    existing.receptor_nit === receiver.nit;

  if (!reuseStored) {
    const built = buildPayload(
      db,
      billId,
      bill,
      settings,
      existing,
      receiver,
      referencia,
      sequence,
      actor,
    );
    if (!built) return getBillFelView(db, billId);
    withTxn(() => storeBuilt(db, billId, sequence, referencia, settings, receiver, built));
  }

  return sendStoredDocument(currentFelDocument(db, billId)!.id, actor);
}

/** Creates a never-sent `pending` CF document for a paid bill that has none. */
export function createPendingDocument(billId: number, actor: AuditActor): boolean {
  const db = getDatabase();
  const bill = loadBill(db, billId);
  const { existing, nextSequence } = liveFelDocument(db, billId);
  if (!bill || !requiresFel(bill, getFelSettings(db)) || existing) return false;
  const settings = getFelSettings(db);
  const receiver = normalizeReceiverInput(null);
  const { sequence, referencia } = referenciaFor(db, billId, undefined, nextSequence);
  let built: BuiltDocument | null;
  try {
    built = buildPayload(
      db,
      billId,
      bill,
      settings,
      undefined,
      receiver,
      referencia,
      sequence,
      actor,
      true,
    );
  } catch {
    // A bill that cannot be read as FEL lines goes to the review list instead of being rescanned.
    holdForReview(
      db,
      billId,
      bill,
      settings,
      referencia,
      sequence,
      receiver.nit,
      'fel_source_unreadable',
      actor,
    );
    return true;
  }
  if (built) withTxn(() => storeBuilt(db, billId, sequence, referencia, settings, receiver, built));
  return true;
}

interface AccessRangeRow {
  range_from: number;
  range_to: number;
  next_value: number;
}

export async function issueContingency(
  billId: number,
  input: { receptor?: string | null; motivo: string },
  actor: AuditActor,
): Promise<FelBillView> {
  for (let running = inflight.get(billId); running; running = inflight.get(billId)) {
    await running.catch(() => undefined);
  }
  return withBillLock(billId, async () => issueContingencyUnlocked(billId, input, actor));
}

function issueContingencyUnlocked(
  billId: number,
  input: { receptor?: string | null; motivo: string },
  actor: AuditActor,
): FelBillView {
  const db = getDatabase();
  const bill = loadBill(db, billId);
  if (!bill) throw new FelServiceError(404, 'not_found', 'Bill not found');
  if (bill.external) throw billExternal();
  const settings = getFelSettings(db);
  if (!requiresFel(bill, settings)) return getBillFelView(db, billId);
  const { existing, nextSequence } = liveFelDocument(db, billId);
  if (existing && !['pending', 'certifying'].includes(existing.status)) {
    throw new FelServiceError(
      409,
      'fel_contingency_not_allowed',
      existing.status === 'rejected'
        ? 'Ainnova rechazó los datos de esta factura; corríjalos en lugar de emitir en contingencia.'
        : 'Esta factura ya no admite emisión en contingencia.',
    );
  }
  if (existing?.numero_acceso != null) return getBillFelView(db, billId);

  const receiver = normalizeReceiverInput(
    input.receptor === undefined ? (existing?.receptor_nit ?? null) : input.receptor,
  );
  const { sequence, referencia } = referenciaFor(db, billId, existing, nextSequence);
  assertReceiverChangeAllowed(existing, receiver);
  let built: BuiltDocument | null = null;
  if (!existing?.payload_json || existing.receptor_nit !== receiver.nit) {
    built = buildPayload(
      db,
      billId,
      bill,
      settings,
      existing,
      receiver,
      referencia,
      sequence,
      actor,
    );
    if (!built) return getBillFelView(db, billId);
  }

  withTxn(() => {
    if (accessRangeNeedsReview(db)) {
      throw new FelServiceError(
        409,
        'fel_access_range_needs_review',
        'Se restauró una copia de seguridad: confirme el rango de números de acceso antes de emitir en contingencia.',
      );
    }
    const range = db
      .prepare(
        'SELECT range_from, range_to, next_value FROM fel_access_number_ranges WHERE establecimiento = ?',
      )
      .get(settings.establecimiento) as AccessRangeRow | undefined;
    if (!range) {
      throw new FelServiceError(
        409,
        'fel_access_range_missing',
        'Configure el rango de números de acceso antes de emitir en contingencia.',
      );
    }
    if (range.next_value > range.range_to) {
      throw new FelServiceError(
        409,
        'fel_access_range_exhausted',
        'Se agotó el rango de números de acceso. Configure un rango nuevo.',
      );
    }
    const numeroAcceso = range.next_value;
    const stamp = now();
    db.prepare(
      `UPDATE fel_access_number_ranges SET next_value = next_value + 1, updated_at = ?
       WHERE establecimiento = ?`,
    ).run(stamp, settings.establecimiento);
    if (built) storeBuilt(db, billId, sequence, referencia, settings, receiver, built);
    const row = currentFelDocument(db, billId)!;
    const payload = JSON.parse(row.payload_json!) as StoredPayload;
    const info = payload.Encabezado!.InfoDoc!;
    info.NumeroAcceso = String(numeroAcceso);
    info.Fecha = localDate(resolveStoreTimezone(db));

    let event = db
      .prepare(
        'SELECT id, started_at FROM fel_contingency_events WHERE establecimiento = ? AND ended_at IS NULL ORDER BY id LIMIT 1',
      )
      .get(settings.establecimiento) as { id: number; started_at: string } | undefined;
    const recoveredAt = event ? firstCertificationSince(db, event.started_at) : null;
    if (event && recoveredAt) {
      // Certification worked again since this outage began, so this is a new outage.
      db.prepare('UPDATE fel_contingency_events SET ended_at = ? WHERE id = ?').run(
        recoveredAt,
        event.id,
      );
      event = undefined;
    }
    if (!event) {
      const created = db
        .prepare(
          `INSERT INTO fel_contingency_events (establecimiento, started_at, motivo, document_count)
           VALUES (?, ?, ?, 0)`,
        )
        .run(settings.establecimiento, stamp, input.motivo);
      event = { id: Number(created.lastInsertRowid), started_at: stamp };
    }
    db.prepare(
      'UPDATE fel_contingency_events SET document_count = document_count + 1 WHERE id = ?',
    ).run(event.id);
    db.prepare(
      `UPDATE fel_documents SET numero_acceso = ?, contingency_event_id = ?, payload_json = ?,
         status = 'pending', next_attempt_at = NULL, updated_at = ? WHERE id = ?`,
    ).run(numeroAcceso, event.id, JSON.stringify(payload), stamp, row.id);
    recordAudit({
      action: 'fel.contingency_issued',
      entityId: row.id,
      entityName: row.referencia,
      amount: Number(row.total),
      details: {
        bill_id: billId,
        referencia: row.referencia,
        numero_acceso: numeroAcceso,
        contingency_event_id: event.id,
        motivo: input.motivo,
        receptor_nit: row.receptor_nit,
      },
      actor,
      db,
    });
  });
  return getBillFelView(db, billId);
}

function firstCertificationSince(db: Db, startedAt: string): string | null {
  const row = db
    .prepare('SELECT MIN(certified_at) AS t FROM fel_documents WHERE certified_at > ?')
    .get(startedAt) as { t: string | null };
  return row.t;
}

/**
 * Closes each open event once none of its documents is still waiting to be sent. The event ends at
 * the first successful certification after it began; a rejected document keeps its event id for
 * the report but does not hold the event open.
 */
export function closeFinishedContingencyEvents(db: Db = getDatabase()): number {
  const open = db
    .prepare('SELECT id, started_at FROM fel_contingency_events WHERE ended_at IS NULL')
    .all() as { id: number; started_at: string }[];
  let closed = 0;
  for (const { id, started_at } of open) {
    const waiting = db
      .prepare(
        `SELECT 1 FROM fel_documents WHERE contingency_event_id = ? AND numero_acceso IS NOT NULL
           AND status IN ('pending', 'certifying') LIMIT 1`,
      )
      .get(id);
    if (waiting) continue;
    db.prepare(
      'UPDATE fel_contingency_events SET ended_at = ? WHERE id = ? AND ended_at IS NULL',
    ).run(firstCertificationSince(db, started_at) ?? now(), id);
    closed += 1;
  }
  return closed;
}

function markPending(db: Db, docId: number, error: string): void {
  const row = readDocument(db, docId);
  db.prepare(
    `UPDATE fel_documents SET status = 'pending', last_error = ?, next_attempt_at = ?,
       updated_at = ? WHERE id = ?`,
  ).run(error, retryAt(Math.ceil(row.attempts / 2)), now(), docId);
}

/** Counted before the request leaves, so a crash mid-send still reads as sent. */
function markSending(db: Db, docId: number): void {
  db.prepare(
    `UPDATE fel_documents SET status = 'certifying', attempts = attempts + 1, updated_at = ?
     WHERE id = ?`,
  ).run(now(), docId);
}

async function sendStoredDocument(
  docId: number,
  actor: AuditActor,
  signal?: AbortSignal,
): Promise<FelBillView> {
  const db = getDatabase();
  const row = readDocument(db, docId);
  if (!['pending', 'certifying'].includes(row.status) || !row.payload_json) {
    return getBillFelView(db, row.bill_id);
  }
  if (row.environment !== getFelSettings(db).environment) return getBillFelView(db, row.bill_id);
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
  const info = (doc as StoredPayload).Encabezado?.InfoDoc;
  const today = localDate(resolveStoreTimezone(db));
  // Ainnova refuses dates older than 5 days; a contingency document keeps its issue date.
  if (row.numero_acceso === null && info && info.Fecha !== today) {
    info.Fecha = today;
    db.prepare('UPDATE fel_documents SET payload_json = ?, updated_at = ? WHERE id = ?').run(
      JSON.stringify(doc),
      now(),
      docId,
    );
  }
  const headers = {
    nitEmisor: row.nit_emisor,
    establecimiento: row.establecimiento,
    tipoDoc: row.tipo_doc,
    maquina: row.maquina,
  };
  const send = () => {
    markSending(db, docId);
    return generaDte(felServiceUrl(), auth, headers, doc, felRequestTimeoutMs(), signal);
  };
  let result: AinnovaResult<GeneraOk> = await send();
  if (result.kind === 'unavailable' && !signal?.aborted) result = await send();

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
           needs_review = CASE WHEN numero_acceso IS NOT NULL THEN 1 ELSE needs_review END,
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

export const DEFAULT_VOID_MOTIVO = 'Reembolso';
const CORRECTION_MOTIVO = 'Corrección de receptor';
const SUPERSEDED_REASON = 'superseded_before_certification';
const VOIDABLE_STATUSES = new Set<FelDocStatus>(['certified', 'voiding', 'void_rejected']);

function calendarMonth(instant: Date, timezone: string): string {
  return businessDateForInstant({ instant, timezone }).slice(0, 7);
}

function contingencyPendingError(): FelServiceError {
  return new FelServiceError(
    409,
    'fel_contingency_pending',
    'Espere a que se certifique la factura de contingencia',
  );
}

/** Voids a certified document at Ainnova; on any failure the document stays certified. */
async function voidCertified(
  db: Db,
  row: FelDocumentRow,
  motivo: string,
  actor: AuditActor,
): Promise<void> {
  assertSameEnvironment(db, row);
  const timezone = resolveStoreTimezone(db);
  const certifiedAt = row.certified_at ? new Date(`${row.certified_at.replace(' ', 'T')}Z`) : null;
  if (
    certifiedAt &&
    !Number.isNaN(certifiedAt.getTime()) &&
    calendarMonth(certifiedAt, timezone) !== calendarMonth(new Date(), timezone)
  ) {
    throw new FelServiceError(
      409,
      'fel_void_month_closed',
      'La factura es de un mes anterior y ya no se puede anular. El reembolso no se registró.',
    );
  }
  if (isOfflineMode()) {
    throw new FelServiceError(
      502,
      'fel_void_failed',
      'Sin conexión con el certificador: no se pudo anular la factura. El reembolso no se registró.',
    );
  }
  const auth = readFelCredentials();
  if (!auth) {
    throw new FelServiceError(
      502,
      'fel_void_failed',
      'Faltan las credenciales FEL: no se pudo anular la factura. El reembolso no se registró.',
    );
  }

  db.prepare(`UPDATE fel_documents SET status = 'voiding', updated_at = ? WHERE id = ?`).run(
    now(),
    row.id,
  );
  const [year, month, day] = businessDateForInstant({ instant: new Date(), timezone }).split('-');
  const request = () =>
    anulaDte(
      felServiceUrl(),
      auth,
      {
        nitEmisor: row.nit_emisor,
        serie: row.serie ?? '',
        preimpreso: row.preimpreso ?? '',
        nitComprador: row.receptor_nit,
        fechaAnulacion: `${year}${month}${day}`,
        motivo,
      },
      felRequestTimeoutMs(),
    );
  let result = await request();
  // AnulaDTE answers "already voided" as success, so a resend is safe.
  if (result.kind === 'unavailable') result = await request();

  withTxn(() => {
    const stamp = now();
    if (result.kind === 'ok') {
      db.prepare(
        `UPDATE fel_documents SET status = 'voided', voided_at = ?, void_reason = ?,
           needs_review = 0, next_attempt_at = NULL, updated_at = ? WHERE id = ?`,
      ).run(stamp, motivo, stamp, row.id);
    } else {
      db.prepare(`UPDATE fel_documents SET status = 'certified', updated_at = ? WHERE id = ?`).run(
        stamp,
        row.id,
      );
    }
    recordAudit({
      action: 'fel.voided',
      entityId: row.id,
      entityName: row.referencia,
      amount: Number(row.total),
      details: {
        bill_id: row.bill_id,
        referencia: row.referencia,
        serie: row.serie,
        preimpreso: row.preimpreso,
        motivo,
        ...(result.kind === 'ok' ? {} : { message: result.message }),
      },
      outcome: result.kind === 'ok' ? 'success' : 'failure',
      actor,
      db,
    });
  });
  if (result.kind !== 'ok') {
    throw new FelServiceError(
      502,
      'fel_void_failed',
      `No se pudo anular la factura: ${result.message}. El reembolso no se registró.`,
    );
  }
}

/** Retires an uncertified document without Ainnova; the next sequence replaces it. */
function supersede(db: Db, row: FelDocumentRow, actor: AuditActor): void {
  withTxn(() => {
    const stamp = now();
    db.prepare(
      `UPDATE fel_documents SET status = 'voided', voided_at = ?, void_reason = ?,
         needs_review = 0, next_attempt_at = NULL, updated_at = ? WHERE id = ?`,
    ).run(stamp, SUPERSEDED_REASON, stamp, row.id);
    recordAudit({
      action: 'fel.voided',
      entityId: row.id,
      entityName: row.referencia,
      details: { bill_id: row.bill_id, referencia: row.referencia, motivo: SUPERSEDED_REASON },
      actor,
      db,
    });
  });
}

async function prepareRefundVoidUnlocked(
  billId: number,
  reason: string,
  actor: AuditActor,
): Promise<{ voidedDocumentId: number | null }> {
  const db = getDatabase();
  let row = currentFelDocument(db, billId);
  if (!row || row.status === 'voided') return { voidedDocumentId: null };
  if (row.numero_acceso !== null && UNCERTIFIED_STATUSES.has(row.status)) {
    throw contingencyPendingError();
  }
  if (UNCERTIFIED_STATUSES.has(row.status)) {
    // A sent but unconfirmed document may already be a valid invoice at Ainnova.
    if (row.status !== 'rejected' && row.attempts > 0 && row.payload_json) {
      await sendStoredDocument(row.id, actor);
      row = readDocument(db, row.id);
      if (row.status !== 'certified' && row.status !== 'rejected') {
        throw new FelServiceError(
          409,
          'fel_send_unresolved',
          'El envío de la factura aún no está confirmado; intente el reembolso cuando haya conexión con el certificador.',
        );
      }
    }
    if (row.status !== 'certified') {
      supersede(db, row, actor);
      return { voidedDocumentId: row.id };
    }
  }
  await voidCertified(db, row, reason, actor);
  return { voidedDocumentId: row.id };
}

/** Issues the next sequence for what is left of the bill after refunds, with the given receiver. */
async function reissueUnlocked(
  billId: number,
  actor: AuditActor,
  receiverOverride?: Receiver,
): Promise<FelBillView> {
  const db = getDatabase();
  const voided = currentFelDocument(db, billId);
  const bill = loadBill(db, billId);
  // An external mark's retired document is not a lost invoice; the sale needs no reissue here.
  if (
    !bill ||
    bill.external ||
    !voided ||
    voided.status !== 'voided' ||
    isSupersededExternal(voided) ||
    voided.environment !== getFelSettings(db).environment
  ) {
    return getBillFelView(db, billId);
  }
  const remainingCents = (() => {
    try {
      return loadFelSourceBill(db, billId, { afterRefunds: true }).expectedTotalCents;
    } catch {
      return null;
    }
  })();
  if (remainingCents !== null && remainingCents <= 0) {
    db.prepare('UPDATE fel_documents SET needs_review = 0 WHERE id = ?').run(voided.id);
    return getBillFelView(db, billId);
  }

  const settings = getFelSettings(db);
  const receiver = receiverOverride ?? normalizeReceiverInput(voided.receptor_nit);
  const { sequence, referencia } = referenciaFor(db, billId, undefined, voided.sequence + 1);
  const built = buildPayload(
    db,
    billId,
    bill,
    settings,
    undefined,
    receiver,
    referencia,
    sequence,
    actor,
    true,
  );
  db.prepare('UPDATE fel_documents SET needs_review = 0 WHERE id = ?').run(voided.id);
  if (!built) return getBillFelView(db, billId);
  withTxn(() => {
    storeBuilt(db, billId, sequence, referencia, settings, receiver, built);
    const row = currentFelDocument(db, billId)!;
    recordAudit({
      action: 'fel.reissued',
      entityId: row.id,
      entityName: referencia,
      amount: Number(row.total),
      details: {
        bill_id: billId,
        referencia,
        sequence,
        replaces_document_id: voided.id,
        receptor_nit: receiver.nit,
      },
      actor,
      db,
    });
  });
  return sendStoredDocument(currentFelDocument(db, billId)!.id, actor);
}

/** A reissue that cannot even be stored leaves the voided document flagged for the manager. */
async function reissueOrFlag(billId: number, actor: AuditActor): Promise<FelBillView> {
  try {
    return await reissueUnlocked(billId, actor);
  } catch (error) {
    console.error(
      `[FEL] Reissue failed for bill ${billId}:`,
      error instanceof Error ? error.message : 'unknown error',
    );
    const db = getDatabase();
    const latest = currentFelDocument(db, billId);
    if (latest?.status === 'voided') {
      db.prepare(
        `UPDATE fel_documents SET needs_review = 1, last_error = 'internal:reissue_failed',
           updated_at = ? WHERE id = ?`,
      ).run(now(), latest.id);
    }
    return getBillFelView(db, billId);
  }
}

/** Voids the bill's document before a refund is recorded. */
export function prepareRefundVoid(
  billId: number,
  reason: string,
  actor: AuditActor,
): Promise<{ voidedDocumentId: number | null }> {
  return withExclusiveBillLock(billId, () => prepareRefundVoidUnlocked(billId, reason, actor));
}

/** Issues the next sequence for what is left of a bill whose document was voided. */
export function reissueAfterRefund(billId: number, actor: AuditActor): Promise<FelBillView> {
  return withExclusiveBillLock(billId, () => reissueUnlocked(billId, actor));
}

/**
 * Void, refund and reissue as one locked sequence. The void happens first so a refunded sale never
 * keeps a valid invoice; if the refund is then not recorded, the sale is reissued as it stands.
 */
export function refundWithFel<T>(
  billId: number,
  reason: string | null,
  actor: AuditActor,
  steps: { replay: () => T | null; validate: () => void; register: () => T },
): Promise<{ result: T; replayed: boolean; fel: FelBillView | null }> {
  return withExclusiveBillLock(billId, async () => {
    const replayed = steps.replay();
    if (replayed) return { result: replayed, replayed: true, fel: null };
    steps.validate();
    const existing = currentFelDocument(getDatabase(), billId);
    // Without a live document the refund registers in this same tick, as it always has.
    if (existing && existing.status !== 'voided') {
      await prepareRefundVoidUnlocked(billId, reason?.trim() || DEFAULT_VOID_MOTIVO, actor);
    }
    const voided = currentFelDocument(getDatabase(), billId)?.status === 'voided';
    let result: T;
    try {
      result = steps.register();
    } catch (error) {
      if (voided) await reissueOrFlag(billId, actor);
      throw error;
    }
    return { result, replayed: false, fel: voided ? await reissueOrFlag(billId, actor) : null };
  });
}

/** Voids the certified document and reissues the same amount to a corrected receiver. */
export function correctReceiver(
  billId: number,
  receptor: string | null,
  actor: AuditActor,
): Promise<FelBillView> {
  return withExclusiveBillLock(billId, async () => {
    const db = getDatabase();
    const bill = loadBill(db, billId);
    if (!bill) throw new FelServiceError(404, 'not_found', 'Bill not found');
    if (bill.external) throw billExternal();
    const { existing: row } = liveFelDocument(db, billId);
    if (row && row.numero_acceso !== null && UNCERTIFIED_STATUSES.has(row.status)) {
      throw contingencyPendingError();
    }
    if (!row || !(VOIDABLE_STATUSES.has(row.status) || row.status === 'voided')) {
      throw new FelServiceError(
        409,
        'fel_not_certified',
        'Esta cuenta no tiene una factura certificada; indique el NIT al certificarla.',
      );
    }
    assertSameEnvironment(db, row);
    const receiver = normalizeReceiverInput(receptor);
    if (row.status !== 'voided' && row.receptor_nit === receiver.nit) {
      return getBillFelView(db, billId);
    }
    const { referencia } = referenciaFor(db, billId, undefined, row.sequence + 1);
    try {
      buildDocument(db, billId, getFelSettings(db), undefined, receiver, referencia);
    } catch (error) {
      if (error instanceof FelBuildError) {
        if (isReceiverError(error)) throw new FelServiceError(400, error.code, error.message);
        throw new FelServiceError(409, 'fel_reissue_unavailable', error.message);
      }
      throw error;
    }
    if (row.status !== 'voided') await voidCertified(db, row, CORRECTION_MOTIVO, actor);
    return reissueUnlocked(billId, actor, receiver);
  });
}

/**
 * A document FloCafe may still have turned into an invoice blocks the mark. A never-sent pending
 * document or a rejection without an access number never can, so the mark retires it.
 */
function documentRetiredByMark(row: FelDocumentRow | undefined): FelDocumentRow | null {
  if (!row || isSupersededExternal(row)) return null;
  if (row.numero_acceso === null) {
    if (row.status === 'rejected') return row;
    if (row.status === 'pending' && row.attempts === 0) return row;
  }
  throw externalNotAllowed(
    'FloCafe ya emitió o envió una factura para esta cuenta; no se puede marcar como facturada por fuera.',
  );
}

/** Records that the sale was invoiced on the SAT portal, so FloCafe never certifies it. */
export function markBillExternal(billId: number, actor: AuditActor): Promise<FelBillView> {
  return withExclusiveBillLock(billId, async () => {
    const db = getDatabase();
    withTxn(() => {
      const bill = loadBill(db, billId);
      if (!bill) throw new FelServiceError(404, 'not_found', 'Bill not found');
      if (bill.external) return;
      if (!requiresFel(bill, getFelSettings(db))) {
        throw externalNotAllowed('Esta cuenta no requiere factura electrónica.');
      }
      const retired = documentRetiredByMark(currentFelDocument(db, billId));
      const stamp = now();
      if (retired) {
        db.prepare(
          `UPDATE fel_documents SET status = 'voided', voided_at = ?, void_reason = ?,
             needs_review = 0, next_attempt_at = NULL, updated_at = ? WHERE id = ?`,
        ).run(stamp, EXTERNAL_SUPERSEDED_REASON, stamp, retired.id);
      }
      db.prepare(
        'INSERT INTO fel_external_sales (bill_id, marked_by, marked_at) VALUES (?, ?, ?)',
      ).run(billId, actor.id ?? actor.type, stamp);
      recordAudit({
        action: 'fel.external_marked',
        entityId: billId,
        details: {
          bill_id: billId,
          superseded_document_id: retired?.id ?? null,
          superseded_referencia: retired?.referencia ?? null,
        },
        actor,
        db,
      });
    });
    return getBillFelView(db, billId);
  });
}

/** Removes the mark; the sale is then certified like any other. */
export function unmarkBillExternal(billId: number, actor: AuditActor): Promise<FelBillView> {
  return withExclusiveBillLock(billId, async () => {
    const db = getDatabase();
    withTxn(() => {
      const bill = loadBill(db, billId);
      if (!bill) throw new FelServiceError(404, 'not_found', 'Bill not found');
      if (!bill.external) return;
      db.prepare('DELETE FROM fel_external_sales WHERE bill_id = ?').run(billId);
      recordAudit({
        action: 'fel.external_unmarked',
        entityId: billId,
        details: { bill_id: billId },
        actor,
        db,
      });
    });
    return getBillFelView(db, billId);
  });
}
