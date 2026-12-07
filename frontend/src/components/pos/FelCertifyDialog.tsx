'use client';

import { useCallback, useEffect, useId, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import { useTranslations } from 'use-intl';
import toast from 'react-hot-toast';
import { AlertTriangle, FileCheck2, Loader2 } from 'lucide-react';
import api from '@/lib/api';
import { Button } from '@/components/ui/button';
import {
  FEL_CF_LIMIT,
  FEL_RECEIVER_HOLDS,
  felErrorCode,
  felNeedsCertification,
  felReceptorFromInput,
  useFelErrorText,
  useFelPromptStore,
  type FelErrorCode,
  type FelPromptSeed,
} from '@/lib/fel';
import type { Bill, FelBillView } from '@/lib/types';

type Phase =
  | 'certifying'
  | 'contingency'
  | 'pending'
  | 'rejected'
  | 'review'
  | 'voiding'
  | 'markFailed'
  | 'marking';

const RECEIVER_ERRORS = new Set<FelErrorCode>([
  'fel_nit_required',
  'fel_invalid_nit',
  'fel_invalid_cui',
  'invalid_receptor',
]);

/** Mounted once in the dashboard layout; shows the oldest bill waiting for certification. */
export default function FelCertifyDialog() {
  const prompt = useFelPromptStore((state) => state.queue[0] ?? null);
  const attachHost = useFelPromptStore((state) => state.attachHost);
  const notice = useFelPromptStore((state) => state.notice);
  const errorText = useFelErrorText();
  useEffect(() => attachHost(), [attachHost]);
  useEffect(() => {
    if (notice) toast.error(errorText(notice.code), { id: `fel-notice-${notice.id}` });
  }, [notice, errorText]);
  if (!prompt) return null;
  return (
    <FelCertifyPrompt
      key={prompt.id}
      id={prompt.id}
      bill={prompt.bill}
      receptor={prompt.receptor}
      seed={prompt.seed}
    />
  );
}

/** Ainnova answers a CUI that SAT does not know with a generic "XML INVALIDO" error. */
function isCuiNotFound(nit: string, message: string | null): boolean {
  return /^\d{13}$/.test(nit.trim()) && Boolean(message?.includes('XML INVALIDO'));
}

function initialNit(view: FelBillView, receptor: string | null): string {
  const nit = receptor ?? view.receptorNit ?? '';
  return nit.toUpperCase() === 'CF' ? '' : nit;
}

type ErrorText = (code: FelErrorCode | null) => string;

/** A missing or invalid NIT is fixed here; any other internal hold needs a manager. */
interface DialogState {
  phase: Phase;
  message: string | null;
  /** The NIT was refused by FloCafe before anything reached the certifier. */
  localNit: boolean;
}

function stoppedState(view: FelBillView, errorText: ErrorText): DialogState {
  if (view.status === 'voiding') return { phase: 'voiding', message: null, localNit: false };
  const lastError = view.lastError ?? '';
  const receiverHold = FEL_RECEIVER_HOLDS[lastError];
  if (receiverHold) return { phase: 'rejected', message: errorText(receiverHold), localNit: true };
  return lastError.startsWith('internal:')
    ? { phase: 'review', message: null, localNit: false }
    : { phase: 'rejected', message: view.lastError, localNit: false };
}

function initialState(view: FelBillView, seed: FelPromptSeed, errorText: ErrorText): DialogState {
  if (seed.kind === 'markFailed') return { phase: 'markFailed', message: null, localNit: false };
  if (seed.kind === 'failed') {
    const code = felErrorCode(seed.error);
    const receiver = Boolean(code && RECEIVER_ERRORS.has(code));
    return {
      phase: receiver ? 'rejected' : 'pending',
      message: errorText(code),
      localNit: receiver,
    };
  }
  if (view.status === 'rejected' || view.status === 'voiding') return stoppedState(view, errorText);
  return {
    phase: seed.kind === 'certified' ? 'pending' : 'certifying',
    message: null,
    localNit: false,
  };
}

function FelCertifyPrompt({
  id,
  bill,
  receptor,
  seed,
}: {
  id: number;
  bill: Bill & { fel: FelBillView };
  receptor: string | null;
  seed: FelPromptSeed;
}) {
  const tFel = useTranslations('fel');
  const settle = useFelPromptStore((state) => state.settle);
  const titleId = useId();
  const nitId = useId();
  const errorText = useFelErrorText();
  const [initial] = useState(() => initialState(bill.fel, seed, errorText));
  const [phase, setPhase] = useState<Phase>(initial.phase);
  const [message, setMessage] = useState<string | null>(initial.message);
  const [localNit, setLocalNit] = useState(initial.localNit);
  const [nit, setNit] = useState(() => initialNit(bill.fel, receptor));
  // `undefined` keeps the receiver already stored on the document.
  const receptorArg = useRef<string | null | undefined>(receptor ?? undefined);
  // Only a prompt that opens in `certifying` sends on its own; later sends are clicks.
  const started = useRef(initial.phase !== 'certifying');
  const dialogRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    dialogRef.current?.focus();
  }, []);

  const finish = useCallback(
    (proceed: boolean, view?: FelBillView) => {
      settle(id, { bill: view ? { ...bill, fel: view } : bill, proceed });
    },
    [bill, id, settle],
  );

  const applyView = useCallback(
    (view: FelBillView) => {
      if (!felNeedsCertification(view)) {
        finish(true, view);
        return;
      }
      if (view.status === 'rejected' || view.status === 'voiding') {
        const next = stoppedState(view, errorText);
        setPhase(next.phase);
        setMessage(next.message);
        setLocalNit(next.localNit);
        return;
      }
      setPhase('pending');
      setMessage(null);
      setLocalNit(false);
    },
    [errorText, finish],
  );

  const send = useCallback(
    async (action: 'certify' | 'contingency') => {
      setPhase(action === 'certify' ? 'certifying' : 'contingency');
      setMessage(null);
      const body = receptorArg.current === undefined ? {} : { receptor: receptorArg.current };
      try {
        const { data } = await api.post(`/fel/bills/${bill.id}/${action}`, body);
        const view = data as FelBillView;
        // An earlier mark that looked failed went through; the ticket will be non-fiscal.
        if (view?.status === 'external') toast(tFel('alreadyMarkedExternal'));
        applyView(view);
      } catch (error) {
        const code = felErrorCode(error);
        const receiver = Boolean(code && RECEIVER_ERRORS.has(code));
        setPhase(receiver ? 'rejected' : 'pending');
        setMessage(errorText(code));
        setLocalNit(receiver);
      }
    },
    [applyView, bill.id, errorText, tFel],
  );

  // Retries only the outside mark; a refusal or failure leaves the choice to the cashier.
  const markAgain = useCallback(async () => {
    setPhase('marking');
    setMessage(null);
    try {
      const { data } = await api.post(`/fel/bills/${bill.id}/external`);
      const view = data as FelBillView;
      if (view?.status === 'external') {
        finish(true, view);
        return;
      }
    } catch (error) {
      const code = felErrorCode(error);
      setMessage(code ? errorText(code) : null);
    }
    setPhase('markFailed');
  }, [bill.id, errorText, finish]);

  useEffect(() => {
    if (started.current || phase !== 'certifying') return;
    started.current = true;
    void send('certify');
  }, [phase, send]);

  const busy = phase === 'certifying' || phase === 'contingency' || phase === 'marking';
  const total = Number(bill.total) || 0;

  const retryWithNit = () => {
    receptorArg.current = felReceptorFromInput(nit);
    void send('certify');
  };

  // Keys stay inside the dialog so the checkout underneath never reacts to them.
  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    event.stopPropagation();
    if (event.key === 'Escape' && !busy) {
      event.preventDefault();
      finish(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/60 p-4"
      onKeyDown={handleKeyDown}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-testid="fel-certify-dialog"
        data-phase={phase}
        className="w-full max-w-md space-y-4 rounded-2xl border border-border bg-card p-5 shadow-xl outline-none"
      >
        <div className="flex items-center gap-2">
          <FileCheck2 size={20} className="shrink-0 text-muted-foreground" />
          <h2 id={titleId} className="text-base font-semibold text-foreground">
            {tFel('dialogTitle', { number: bill.bill_number })}
          </h2>
        </div>

        {busy && (
          <div
            role="status"
            className="flex items-center justify-center gap-2 py-6 text-sm text-muted-foreground"
          >
            <Loader2 size={18} className="animate-spin" />
            {phase === 'certifying'
              ? tFel('certifying')
              : phase === 'marking'
                ? tFel('marking')
                : tFel('issuingContingency')}
          </div>
        )}

        {phase === 'pending' && (
          <div className="space-y-2">
            <p className="font-medium text-foreground">{tFel('pendingTitle')}</p>
            <p className="text-sm text-muted-foreground">{tFel('pendingBody')}</p>
          </div>
        )}

        {phase === 'rejected' && (
          <div className="space-y-2">
            <p className="font-medium text-foreground">
              {tFel(localNit ? 'nitNeededTitle' : 'rejectedTitle')}
            </p>
            <p className="text-sm text-muted-foreground">
              {tFel(localNit ? 'nitNeededBody' : 'rejectedBody')}
            </p>
            {!localNit && isCuiNotFound(nit, message) && (
              <p data-testid="fel-cui-not-found" className="text-sm font-medium text-foreground">
                {tFel('cuiNotFoundHint')}
              </p>
            )}
          </div>
        )}

        {phase === 'markFailed' && (
          <div className="space-y-2">
            <p className="font-medium text-foreground">{tFel('markFailedTitle')}</p>
            <p className="text-sm text-muted-foreground">{tFel('markFailedBody')}</p>
          </div>
        )}

        {phase === 'review' && (
          <div className="space-y-2">
            <p className="font-medium text-foreground">{tFel('reviewTitle')}</p>
            <p className="text-sm text-muted-foreground">{tFel('reviewBody')}</p>
          </div>
        )}

        {phase === 'voiding' && (
          <div className="space-y-2">
            <p className="font-medium text-foreground">{tFel('voidingTitle')}</p>
            <p className="text-sm text-muted-foreground">{tFel('voidingBody')}</p>
          </div>
        )}

        {message && !busy && (
          <div
            data-testid="fel-error"
            className="flex items-start gap-2 rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-700 dark:border-red-800 dark:bg-red-950/40 dark:text-red-300"
          >
            <AlertTriangle size={16} className="mt-0.5 shrink-0" />
            <span>{message}</span>
          </div>
        )}

        {phase === 'rejected' && (
          <div className="space-y-1">
            <label htmlFor={nitId} className="block text-sm font-medium text-foreground">
              {tFel('nitLabel')}
            </label>
            <input
              id={nitId}
              data-testid="fel-dialog-nit"
              value={nit}
              maxLength={20}
              autoComplete="off"
              placeholder="CF"
              onChange={(event) => setNit(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  retryWithNit();
                }
              }}
              className="min-h-11 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground outline-none focus:border-brand focus:ring-2 focus:ring-brand/20"
            />
            {total >= FEL_CF_LIMIT && !nit.trim() && (
              <p className="text-xs text-amber-700 dark:text-amber-300">
                {tFel('nitRequiredHint')}
              </p>
            )}
          </div>
        )}

        {!busy && (
          <div className="flex flex-col gap-2 sm:flex-row-reverse">
            {phase === 'rejected' && (
              <Button
                data-testid="fel-retry"
                className="min-h-11 flex-1 rounded-xl font-semibold"
                onClick={retryWithNit}
              >
                {tFel('retry')}
              </Button>
            )}
            {phase === 'markFailed' && (
              <>
                <Button
                  data-testid="fel-retry-mark"
                  className="min-h-11 flex-1 rounded-xl font-semibold"
                  onClick={() => void markAgain()}
                >
                  {tFel('retryMark')}
                </Button>
                <Button
                  data-testid="fel-invoice-here-instead"
                  variant="outline"
                  className="min-h-11 flex-1 rounded-xl font-semibold"
                  onClick={() => void send('certify')}
                >
                  {tFel('invoiceInFloCafe')}
                </Button>
              </>
            )}
            {phase === 'pending' && (
              <>
                <Button
                  data-testid="fel-retry"
                  className="min-h-11 flex-1 rounded-xl font-semibold"
                  onClick={() => void send('certify')}
                >
                  {tFel('retry')}
                </Button>
                <Button
                  data-testid="fel-contingency"
                  variant="outline"
                  className="min-h-11 flex-1 rounded-xl font-semibold"
                  onClick={() => void send('contingency')}
                >
                  {tFel('issueContingency')}
                </Button>
              </>
            )}
            <Button
              data-testid="fel-cancel"
              variant="ghost"
              className="min-h-11 flex-1 rounded-xl"
              onClick={() => finish(false)}
            >
              {tFel('closeWithoutPrinting')}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
