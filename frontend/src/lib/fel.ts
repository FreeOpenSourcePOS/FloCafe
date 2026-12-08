import { receiverIdProblem } from '@shared/fel-receiver';
import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'use-intl';
import { create } from 'zustand';
import api from '@/lib/api';
import type { Bill, FelBillView } from '@/lib/types';

/** Error codes the FEL routes, refunds and locked bill edits answer with. */
export const FEL_ERROR_CODES = [
  'fel_nit_required',
  'fel_invalid_nit',
  'fel_invalid_cui',
  'invalid_receptor',
  'fel_send_unresolved',
  'fel_access_range_missing',
  'fel_access_range_exhausted',
  'fel_access_range_needs_review',
  'fel_contingency_not_allowed',
  'fel_contingency_receiver_locked',
  'fel_contingency_pending',
  'fel_void_failed',
  'fel_void_month_closed',
  'fel_bill_locked',
  'fel_not_certified',
  'fel_reissue_unavailable',
  'fel_external_not_allowed',
  'fel_bill_external',
  'fel_environment_mismatch',
  'fel_environment_unresolved',
] as const;
export type FelErrorCode = (typeof FEL_ERROR_CODES)[number];

const FEL_ERROR_KEYS = {
  fel_nit_required: 'errors.fel_nit_required',
  fel_invalid_nit: 'errors.fel_invalid_nit',
  fel_invalid_cui: 'errors.fel_invalid_cui',
  invalid_receptor: 'errors.invalid_receptor',
  fel_send_unresolved: 'errors.fel_send_unresolved',
  fel_access_range_missing: 'errors.fel_access_range_missing',
  fel_access_range_exhausted: 'errors.fel_access_range_exhausted',
  fel_access_range_needs_review: 'errors.fel_access_range_needs_review',
  fel_contingency_not_allowed: 'errors.fel_contingency_not_allowed',
  fel_contingency_receiver_locked: 'errors.fel_contingency_receiver_locked',
  fel_contingency_pending: 'errors.fel_contingency_pending',
  fel_void_failed: 'errors.fel_void_failed',
  fel_void_month_closed: 'errors.fel_void_month_closed',
  fel_bill_locked: 'errors.fel_bill_locked',
  fel_not_certified: 'errors.fel_not_certified',
  fel_reissue_unavailable: 'errors.fel_reissue_unavailable',
  fel_external_not_allowed: 'errors.fel_external_not_allowed',
  fel_bill_external: 'errors.fel_bill_external',
  fel_environment_mismatch: 'errors.fel_environment_mismatch',
  fel_environment_unresolved: 'errors.fel_environment_unresolved',
} as const satisfies Record<FelErrorCode, string>;

/** Above this total a customer must be identified by NIT (Consumidor Final is refused). */
export const FEL_CF_LIMIT = 2500;

const INVOICED_PAYMENT_STATUSES = new Set(['paid', 'partially_refunded']);
const PRINTABLE_STATUSES = new Set<FelBillView['status']>([
  'not_required',
  'external',
  'certified',
  'voided',
  'void_rejected',
]);

function responseData(error: unknown): { code?: unknown; error?: unknown } | null {
  const data = (error as { response?: { data?: unknown } } | null)?.response?.data;
  return data && typeof data === 'object' ? (data as { code?: unknown; error?: unknown }) : null;
}

export function felErrorCode(error: unknown): FelErrorCode | null {
  const code = responseData(error)?.code;
  return typeof code === 'string' && (FEL_ERROR_CODES as readonly string[]).includes(code)
    ? (code as FelErrorCode)
    : null;
}

/** The backend's own message (Spanish, Ainnova detail included) for a FEL error. */
export function felServerMessage(error: unknown): string | null {
  const message = responseData(error)?.error;
  return typeof message === 'string' && message.trim() ? message.trim() : null;
}

/**
 * A ticket may be handed over once the document is certified, issued in contingency
 * (it carries an access number), or no invoice is required; never while a void may
 * still be annulling the invoice it would print.
 */
export function felNeedsCertification(view: FelBillView): boolean {
  if (view.status === 'voiding') return true;
  return !PRINTABLE_STATUSES.has(view.status) && view.numeroAcceso === null;
}

/** Holds raised while building a document that the cashier fixes by entering a NIT. */
export const FEL_RECEIVER_HOLDS: Record<string, FelErrorCode> = {
  'internal:fel_nit_required': 'fel_nit_required',
  'internal:fel_invalid_nit': 'fel_invalid_nit',
  'internal:fel_invalid_cui': 'fel_invalid_cui',
};

/**
 * The cashier's FEL choice at checkout: certify here for `receptor` (null = Consumidor
 * Final), or `external` when the sale was invoiced on the SAT portal.
 */
export interface FelIntent {
  receptor: string | null;
  external: boolean;
}

export const FEL_INVOICE_HERE: FelIntent = { receptor: null, external: false };

/** Empty input means Consumidor Final. */
export function felReceptorFromInput(value: string): string | null {
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

export type FelCheckoutProblem = 'nit_required' | 'invalid_nit' | 'invalid_cui';

/** Why checkout cannot charge yet: a mistyped NIT/CUI, or no NIT from Q2,500 (tip excluded). */
export function felCheckoutProblem(
  enabled: boolean,
  external: boolean,
  nit: string,
  invoiceableAmount: number,
): FelCheckoutProblem | null {
  if (!enabled || external) return null;
  const problem = receiverIdProblem(nit);
  if (problem) return problem;
  return felNitMissing(enabled, external, nit, invoiceableAmount) ? 'nit_required' : null;
}

/** True when the typed NIT means Consumidor Final (empty, "CF" or "C/F"). */
export function isConsumidorFinalInput(value: string): boolean {
  return /^\s*(c\s*\/?\s*f)?\s*$/i.test(value);
}

/** Amount the invoice covers: the tip (service charge) is never invoiced. */
export function felInvoiceableAmount(total: unknown, serviceCharge: unknown): number {
  return (Number(total) || 0) - (Number(serviceCharge) || 0);
}

/** Checkout must not proceed: invoicing here, at or above the CF limit, with no NIT. */
export function felNitMissing(
  enabled: boolean,
  external: boolean,
  nit: string,
  invoiceableAmount: number,
): boolean {
  return enabled && !external && invoiceableAmount >= FEL_CF_LIMIT && isConsumidorFinalInput(nit);
}

/** The intent behind the checkout's FEL fields; with FEL off nothing is chosen. */
export function felCheckoutIntent(enabled: boolean, external: boolean, nit: string): FelIntent {
  if (!enabled) return FEL_INVOICE_HERE;
  return external
    ? { receptor: null, external: true }
    : { receptor: felReceptorFromInput(nit), external: false };
}

export interface FelPrintCheck {
  bill: Bill;
  proceed: boolean;
}

/**
 * How the dialog starts: `lookup` certifies (or shows a stored rejection) itself;
 * `certified` and `failed` carry the outcome of a certify call already made.
 */
export type FelPromptSeed =
  | { kind: 'lookup' }
  | { kind: 'certified' }
  | { kind: 'failed'; error: unknown }
  | { kind: 'markFailed' };

interface FelPrompt {
  id: number;
  bill: Bill & { fel: FelBillView };
  receptor: string | null;
  seed: FelPromptSeed;
  resolve: (result: FelPrintCheck) => void;
}

interface FelPromptState {
  queue: FelPrompt[];
  /** A refused outside mark for the mounted host to show; certification then goes on. */
  notice: { id: number; code: FelErrorCode } | null;
  notify: (code: FelErrorCode) => void;
  /** Mounted FelCertifyDialog hosts; with none, a prompt could never be answered. */
  hosts: number;
  attachHost: () => () => void;
  enqueue: (prompt: FelPrompt) => void;
  settle: (id: number, result: FelPrintCheck) => void;
}

let nextPromptId = 1;

export const useFelPromptStore = create<FelPromptState>()((set, get) => ({
  queue: [],
  notice: null,
  notify: (code) => set({ notice: { id: nextPromptId++, code } }),
  hosts: 0,
  attachHost: () => {
    set({ hosts: get().hosts + 1 });
    return () => set({ hosts: Math.max(0, get().hosts - 1) });
  },
  enqueue: (prompt) => set({ queue: [...get().queue, prompt] }),
  settle: (id, result) => {
    const prompt = get().queue.find((entry) => entry.id === id);
    set({ queue: get().queue.filter((entry) => entry.id !== id) });
    prompt?.resolve(result);
  },
}));

/** A placeholder for a paid bill whose FEL state could not be read. */
export function unknownFelView(): FelBillView {
  return {
    status: 'none',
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

function asFelView(data: unknown): FelBillView | null {
  return data && typeof (data as FelBillView).status === 'string' ? (data as FelBillView) : null;
}

function httpStatus(error: unknown): number | null {
  const status = (error as { response?: { status?: unknown } } | null)?.response?.status;
  return typeof status === 'number' ? status : null;
}

type FelLookup = { kind: 'view'; view: FelBillView } | { kind: 'absent' } | { kind: 'unknown' };

async function readFelView(bill: Bill): Promise<FelLookup> {
  if (bill.fel) return { kind: 'view', view: bill.fel };
  if (bill.fel === undefined) {
    try {
      const { data } = await api.get(`/fel/bills/${bill.id}`);
      const view = asFelView(data);
      if (view) return { kind: 'view', view };
    } catch (error) {
      // A bill the backend does not know cannot carry an invoice.
      if (httpStatus(error) === 404) return { kind: 'absent' };
    }
  }
  return { kind: 'unknown' };
}

const promptListeners = new Set<() => void>();

/**
 * Runs `check` holding a print window reserved on the click. If a certification dialog opens, the
 * empty window is closed so it does not cover the dialog; the result says which window to print in
 * (`undefined` lets the printer open a fresh one).
 */
export async function withReservedPrintWindow<T>(
  reserved: Window | null | undefined,
  check: () => Promise<T>,
): Promise<{ result: T; printWindow: Window | null | undefined }> {
  if (!reserved) return { result: await check(), printWindow: reserved };
  const closeReserved = () => {
    if (!reserved.closed) reserved.close();
  };
  promptListeners.add(closeReserved);
  try {
    const result = await check();
    return { result, printWindow: reserved.closed ? undefined : reserved };
  } finally {
    promptListeners.delete(closeReserved);
  }
}

function prompt(bill: Bill, view: FelBillView, receptor: string | null, seed: FelPromptSeed) {
  // Without a dialog host the bill cannot be certified here, so nothing is printed.
  if (useFelPromptStore.getState().hosts === 0) {
    console.warn('[FEL] No certification dialog is mounted; nothing was printed or sent.');
    return Promise.resolve<FelPrintCheck>({ bill: { ...bill, fel: view }, proceed: false });
  }
  for (const listener of [...promptListeners]) listener();
  return new Promise<FelPrintCheck>((resolve) => {
    useFelPromptStore
      .getState()
      .enqueue({ id: nextPromptId++, bill: { ...bill, fel: view }, receptor, seed, resolve });
  });
}

type ExternalMark = { kind: 'marked'; view: FelBillView } | { kind: 'refused' | 'failed' };

/**
 * Marks the bill as invoiced on the SAT portal. A refusal is shown and the bill is certified
 * as usual; any other failure is left to the cashier, since certifying could duplicate the
 * portal invoice.
 */
async function markExternal(bill: Bill): Promise<ExternalMark> {
  try {
    const { data } = await api.post(`/fel/bills/${bill.id}/external`);
    const view = asFelView(data);
    if (view && !felNeedsCertification(view)) return { kind: 'marked', view };
  } catch (error) {
    if (felErrorCode(error) === 'fel_external_not_allowed') {
      useFelPromptStore.getState().notify('fel_external_not_allowed');
      return { kind: 'refused' };
    }
  }
  return { kind: 'failed' };
}

interface FelSettlement {
  check: FelPrintCheck;
  /** Set when the cashier chose "invoiced outside": what the mark call returned. */
  mark: ExternalMark['kind'] | null;
}

/**
 * Settlements of paid bills the cashier chose to invoice outside, kept so later prints and
 * shares of the same checkout reuse the first answer instead of posting the mark again.
 */
const externalSettlements = new Map<
  number,
  { settlement: Promise<FelSettlement>; done: boolean }
>();

async function settleFel(bill: Bill, intent: FelIntent): Promise<FelSettlement> {
  const { receptor } = intent;
  const lookup = await readFelView(bill);
  if (lookup.kind === 'absent') return { check: { bill, proceed: true }, mark: null };
  if (lookup.kind === 'view' && !felNeedsCertification(lookup.view)) {
    return { check: { bill: { ...bill, fel: lookup.view }, proceed: true }, mark: null };
  }
  let mark: ExternalMark['kind'] | null = null;
  if (intent.external) {
    const result = await markExternal(bill);
    mark = result.kind;
    if (result.kind === 'marked') {
      return { check: { bill: { ...bill, fel: result.view }, proceed: true }, mark };
    }
    if (result.kind === 'failed') {
      const view = lookup.kind === 'view' ? lookup.view : unknownFelView();
      return { check: await prompt(bill, view, receptor, { kind: 'markFailed' }), mark };
    }
  }
  if (lookup.kind === 'view') {
    return { check: await prompt(bill, lookup.view, receptor, { kind: 'lookup' }), mark };
  }
  let view: FelBillView | null = null;
  try {
    const { data } = await api.post(
      `/fel/bills/${bill.id}/certify`,
      receptor === null ? {} : { receptor },
    );
    view = asFelView(data);
  } catch (error) {
    return {
      check: await prompt(bill, unknownFelView(), receptor, { kind: 'failed', error }),
      mark,
    };
  }
  if (!view) {
    return {
      check: await prompt(bill, unknownFelView(), receptor, { kind: 'failed', error: null }),
      mark,
    };
  }
  if (!felNeedsCertification(view)) {
    return { check: { bill: { ...bill, fel: view }, proceed: true }, mark };
  }
  return { check: await prompt(bill, view, receptor, { kind: 'certified' }), mark };
}

/**
 * A checkout settled earlier is reused, and one still open is joined. A closed dialog asks
 * again on the next print without posting the mark again.
 */
async function settleExternal(bill: Bill, intent: FelIntent): Promise<FelSettlement> {
  const earlier = externalSettlements.get(bill.id);
  if (!earlier) return settleFel(bill, intent);
  const joined = !earlier.done;
  const previous = await earlier.settlement;
  if (previous.check.proceed || joined) {
    const fel = previous.check.bill.fel;
    return {
      check: { bill: fel ? { ...bill, fel } : bill, proceed: previous.check.proceed },
      mark: previous.mark,
    };
  }
  if (previous.mark === 'failed') {
    const view = previous.check.bill.fel ?? unknownFelView();
    return {
      check: await prompt(bill, view, intent.receptor, { kind: 'markFailed' }),
      mark: 'failed',
    };
  }
  return settleFel(bill, { receptor: intent.receptor, external: false });
}

/**
 * Certifies a paid bill before its ticket is printed (or marks it as invoiced outside
 * when the cashier chose so). Certified, contingency, external and not-required bills
 * return at once; otherwise FelCertifyDialog takes over and `proceed` is false when the
 * cashier closes it. A paid bill whose FEL state cannot be read asks the certify
 * endpoint, which is authoritative, and never prints plain.
 */
export async function ensureFelBeforePrint(
  bill: Bill,
  intent: FelIntent = FEL_INVOICE_HERE,
): Promise<FelPrintCheck> {
  if (bill.payment_status && !INVOICED_PAYMENT_STATUSES.has(bill.payment_status)) {
    return { bill, proceed: true };
  }
  if (!intent.external) return (await settleFel(bill, intent)).check;
  const entry = { settlement: settleExternal(bill, intent), done: false };
  externalSettlements.set(bill.id, entry);
  void entry.settlement.then(() => {
    entry.done = true;
  });
  return (await entry.settlement).check;
}

/** Runs ensureFelBeforePrint over one bill or a batch; any cancelled bill stops the print. */
export async function ensureFelForPrint<T extends Bill | Bill[]>(
  target: T,
  intent: FelIntent = FEL_INVOICE_HERE,
): Promise<{ bill: T; proceed: boolean }> {
  if (!Array.isArray(target)) {
    const result = await ensureFelBeforePrint(target, intent);
    return { bill: result.bill as T, proceed: result.proceed };
  }
  const checked: Bill[] = [];
  for (const bill of target) {
    const result = await ensureFelBeforePrint(bill);
    if (!result.proceed) return { bill: target, proceed: false };
    checked.push(result.bill);
  }
  return { bill: checked as T, proceed: true };
}

/** Certification belongs to the checkout even when no ticket is printed afterwards. */
export async function certifyPaidBill(billId: number, intent: FelIntent): Promise<void> {
  try {
    const { data } = await api.get(`/bills/${billId}`);
    if (data?.bill) await ensureFelBeforePrint(data.bill as Bill, intent);
  } catch {
    // The background sweep certifies anything left behind.
  }
}

/** Reads `fel_enabled`; a missing or unreadable setting means FEL is off. */
export function useFelEnabled(): boolean {
  const [enabled, setEnabled] = useState(false);
  useEffect(() => {
    let active = true;
    api
      .get('/settings/fel_enabled')
      .then((res) => {
        if (active) setEnabled(res.data?.setting?.value === 'true');
      })
      .catch(() => {
        if (active) setEnabled(false);
      });
    return () => {
      active = false;
    };
  }, []);
  return enabled;
}

/** Translates a FEL error code; `null` gives the generic FEL failure text. */
export function useFelErrorText(): (code: FelErrorCode | null) => string {
  const tFel = useTranslations('fel');
  return useCallback(
    (code: FelErrorCode | null) => (code ? tFel(FEL_ERROR_KEYS[code]) : tFel('errors.generic')),
    [tFel],
  );
}

/** The translated text for a FEL error response, or null when it is not a FEL error. */
export function useFelErrorMessage(): (error: unknown) => string | null {
  const text = useFelErrorText();
  return useCallback(
    (error: unknown) => {
      const code = felErrorCode(error);
      return code ? text(code) : null;
    },
    [text],
  );
}
