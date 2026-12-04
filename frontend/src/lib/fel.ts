import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'use-intl';
import { create } from 'zustand';
import api from '@/lib/api';
import type { Bill, FelBillView } from '@/lib/types';

/** Error codes the FEL routes, refunds and locked bill edits answer with. */
export const FEL_ERROR_CODES = [
  'fel_nit_required',
  'fel_invalid_nit',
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
] as const;
export type FelErrorCode = (typeof FEL_ERROR_CODES)[number];

const FEL_ERROR_KEYS = {
  fel_nit_required: 'errors.fel_nit_required',
  fel_invalid_nit: 'errors.fel_invalid_nit',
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
};

/** Empty input means Consumidor Final. */
export function felReceptorFromInput(value: string): string | null {
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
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
  | { kind: 'failed'; error: unknown };

interface FelPrompt {
  id: number;
  bill: Bill & { fel: FelBillView };
  receptor: string | null;
  seed: FelPromptSeed;
  resolve: (result: FelPrintCheck) => void;
}

interface FelPromptState {
  queue: FelPrompt[];
  /** Mounted FelCertifyDialog hosts; with none, a prompt could never be answered. */
  hosts: number;
  attachHost: () => () => void;
  enqueue: (prompt: FelPrompt) => void;
  settle: (id: number, result: FelPrintCheck) => void;
}

export const useFelPromptStore = create<FelPromptState>()((set, get) => ({
  queue: [],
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

let nextPromptId = 1;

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

function prompt(bill: Bill, view: FelBillView, receptor: string | null, seed: FelPromptSeed) {
  // Without a dialog host the bill cannot be certified here, so nothing is printed.
  if (useFelPromptStore.getState().hosts === 0) {
    console.warn('[FEL] No certification dialog is mounted; nothing was printed or sent.');
    return Promise.resolve<FelPrintCheck>({ bill: { ...bill, fel: view }, proceed: false });
  }
  return new Promise<FelPrintCheck>((resolve) => {
    useFelPromptStore
      .getState()
      .enqueue({ id: nextPromptId++, bill: { ...bill, fel: view }, receptor, seed, resolve });
  });
}

/**
 * Certifies a paid bill before its ticket is printed. Certified, contingency and
 * not-required bills return at once; otherwise FelCertifyDialog takes over and
 * `proceed` is false when the cashier closes it. A paid bill whose FEL state cannot
 * be read asks the certify endpoint, which is authoritative, and never prints plain.
 */
export async function ensureFelBeforePrint(
  bill: Bill,
  receptor: string | null,
): Promise<FelPrintCheck> {
  if (bill.payment_status && !INVOICED_PAYMENT_STATUSES.has(bill.payment_status)) {
    return { bill, proceed: true };
  }
  const lookup = await readFelView(bill);
  if (lookup.kind === 'absent') return { bill, proceed: true };
  if (lookup.kind === 'view') {
    if (!felNeedsCertification(lookup.view)) {
      return { bill: { ...bill, fel: lookup.view }, proceed: true };
    }
    return prompt(bill, lookup.view, receptor, { kind: 'lookup' });
  }
  let view: FelBillView | null = null;
  try {
    const { data } = await api.post(
      `/fel/bills/${bill.id}/certify`,
      receptor === null ? {} : { receptor },
    );
    view = asFelView(data);
  } catch (error) {
    return prompt(bill, unknownFelView(), receptor, { kind: 'failed', error });
  }
  if (!view) return prompt(bill, unknownFelView(), receptor, { kind: 'failed', error: null });
  if (!felNeedsCertification(view)) return { bill: { ...bill, fel: view }, proceed: true };
  return prompt(bill, view, receptor, { kind: 'certified' });
}

/** Runs ensureFelBeforePrint over one bill or a batch; any cancelled bill stops the print. */
export async function ensureFelForPrint<T extends Bill | Bill[]>(
  target: T,
  receptor: string | null,
): Promise<{ bill: T; proceed: boolean }> {
  if (!Array.isArray(target)) {
    const result = await ensureFelBeforePrint(target, receptor);
    return { bill: result.bill as T, proceed: result.proceed };
  }
  const checked: Bill[] = [];
  for (const bill of target) {
    const result = await ensureFelBeforePrint(bill, null);
    if (!result.proceed) return { bill: target, proceed: false };
    checked.push(result.bill);
  }
  return { bill: checked as T, proceed: true };
}

/** Certification belongs to the checkout even when no ticket is printed afterwards. */
export async function certifyPaidBill(billId: number, receptor: string | null): Promise<void> {
  try {
    const { data } = await api.get(`/bills/${billId}`);
    if (data?.bill) await ensureFelBeforePrint(data.bill as Bill, receptor);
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
