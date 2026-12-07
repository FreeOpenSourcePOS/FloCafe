'use client';

import { isCui } from '@shared/fel-receiver';
import { useEffect, useState } from 'react';
import { useTranslations } from 'use-intl';
import toast from 'react-hot-toast';
import { FileCheck2, Loader2 } from 'lucide-react';
import api from '@/lib/api';
import { Button } from '@/components/ui/button';
import { felErrorCode, felReceptorFromInput, useFelEnabled, useFelErrorText } from '@/lib/fel';
import { tenantCan } from '@/lib/permissions';
import { useAuthStore } from '@/store/auth';
import type { Bill, FelBillView } from '@/lib/types';

const STATUS_KEYS = {
  none: 'status.none',
  not_required: 'status.not_required',
  pending: 'status.pending',
  certifying: 'status.certifying',
  certified: 'status.certified',
  rejected: 'status.rejected',
  voiding: 'status.voiding',
  voided: 'status.voided',
  void_rejected: 'status.void_rejected',
  external: 'status.external',
} as const satisfies Record<FelBillView['status'], string>;

/**
 * FEL state of an order's paid bills, with receiver correction (certified), resend (rejected),
 * and the outside-invoice mark (set on an uncertified bill, removed to certify it here).
 */
export function FelBillPanel({ bills, canCorrect }: { bills: Bill[]; canCorrect: boolean }) {
  const enabled = useFelEnabled();
  if (!enabled || bills.length === 0) return null;
  return (
    <div className="mb-2 space-y-2" data-testid="fel-bill-panel">
      {bills.map((bill) => (
        <FelBillRow key={bill.id} bill={bill} canCorrect={canCorrect} />
      ))}
    </div>
  );
}

type EditMode = 'correct' | 'resend' | 'invoice';

const EDIT_TEXT = {
  correct: { hint: 'correctReceiverHint', submit: 'correctReceiverSubmit' },
  resend: { hint: 'resendHint', submit: 'resendSubmit' },
  invoice: { hint: 'invoiceInFloCafeHint', submit: 'invoiceInFloCafe' },
} as const satisfies Record<EditMode, { hint: string; submit: string }>;

function FelBillRow({ bill, canCorrect }: { bill: Bill; canCorrect: boolean }) {
  const tFel = useTranslations('fel');
  const errorText = useFelErrorText();
  const canResend = tenantCan(
    useAuthStore((state) => state.currentTenant),
    'payments.take',
  );
  const [view, setView] = useState<FelBillView | null>(null);
  const [editing, setEditing] = useState<EditMode | null>(null);
  const [nit, setNit] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let active = true;
    api
      .get(`/fel/bills/${bill.id}`)
      .then(({ data }) => {
        if (active) setView(data as FelBillView);
      })
      .catch(() => {
        if (active) setView(null);
      });
    return () => {
      active = false;
    };
  }, [bill.id]);

  if (!view || view.status === 'not_required') return null;

  const canMarkExternal =
    canResend &&
    view.numeroAcceso === null &&
    (view.status === 'none' || view.status === 'pending' || view.status === 'rejected');

  const markExternal = async () => {
    if (saving) return;
    setSaving(true);
    try {
      const { data } = await api.post(`/fel/bills/${bill.id}/external`);
      setView(data as FelBillView);
      toast.success(tFel('markExternalDone'));
    } catch (error) {
      toast.error(errorText(felErrorCode(error)));
    } finally {
      setSaving(false);
    }
  };

  const submit = async () => {
    if (saving || !editing) return;
    setSaving(true);
    let unmarked = false;
    try {
      if (editing === 'invoice') {
        const { data } = await api.delete(`/fel/bills/${bill.id}/external`);
        setView(data as FelBillView);
        unmarked = true;
      }
      const action = editing === 'correct' ? 'correct-receiver' : 'certify';
      const { data } = await api.post(`/fel/bills/${bill.id}/${action}`, {
        receptor: felReceptorFromInput(nit),
      });
      const next = data as FelBillView;
      setView(next);
      setEditing(null);
      setNit('');
      if (editing === 'correct') toast.success(tFel('correctReceiverDone'));
      else if (next.status === 'certified') toast.success(tFel('resendCertified'));
      else toast.error(tFel('resendNotCertified'));
    } catch (error) {
      if (unmarked) {
        setEditing(null);
        const code = felErrorCode(error);
        const unmarkedText = tFel('unmarkedCertifyFailed');
        toast.error(code ? `${unmarkedText} ${errorText(code)}` : unmarkedText);
      } else {
        toast.error(errorText(felErrorCode(error)));
      }
    } finally {
      setSaving(false);
    }
  };

  const summary =
    view.status === 'certified' && view.serie
      ? tFel('billSummaryCertified', { serie: view.serie, numero: view.preimpreso ?? '' })
      : view.numeroAcceso !== null
        ? tFel('billSummaryContingency', { numero: view.numeroAcceso })
        : null;

  return (
    <div className="rounded-lg border border-border p-2.5 text-xs" data-testid="fel-bill-row">
      <div className="flex items-start gap-2">
        <FileCheck2 size={14} className="mt-0.5 shrink-0 text-muted-foreground" />
        <div className="min-w-0 flex-1 space-y-0.5">
          <p className="font-medium text-foreground">
            {tFel('statusLabel')}: {tFel(STATUS_KEYS[view.status])}
          </p>
          {summary && <p className="text-muted-foreground">{summary}</p>}
          {view.receptorNit && (
            <p className="text-muted-foreground">
              {tFel('receiverLine', {
                idType: isCui(view.receptorNit ?? '') ? 'CUI' : 'NIT',
                nit: view.receptorNit,
                name: view.receptorNombre ?? '',
              })}
            </p>
          )}
          {view.lastError && view.status !== 'certified' && (
            <p className="text-red-600 dark:text-red-400">{view.lastError}</p>
          )}
        </div>
        {canCorrect && view.status === 'certified' && !editing && (
          <Button
            size="sm"
            variant="outline"
            className="h-8 shrink-0 text-xs"
            data-testid="fel-correct-receiver"
            onClick={() => setEditing('correct')}
          >
            {tFel('correctReceiver')}
          </Button>
        )}
        {canResend && view.status === 'external' && !editing && (
          <Button
            size="sm"
            variant="outline"
            className="h-8 shrink-0 text-xs"
            data-testid="fel-invoice-in-flocafe"
            onClick={() => setEditing('invoice')}
          >
            {tFel('invoiceInFloCafe')}
          </Button>
        )}
        {canMarkExternal && !editing && (
          <Button
            size="sm"
            variant="outline"
            className="h-8 shrink-0 text-xs"
            data-testid="fel-mark-external"
            disabled={saving}
            onClick={() => void markExternal()}
          >
            {tFel('markExternal')}
          </Button>
        )}
        {canResend && view.status === 'rejected' && !editing && (
          <Button
            size="sm"
            variant="outline"
            className="h-8 shrink-0 text-xs"
            data-testid="fel-resend-receiver"
            onClick={() => setEditing('resend')}
          >
            {tFel('resendWithNit')}
          </Button>
        )}
      </div>
      {editing && (
        <div className="mt-2 space-y-2">
          <p className="text-muted-foreground">{tFel(EDIT_TEXT[editing].hint)}</p>
          <input
            aria-label={tFel('nitLabel')}
            data-testid="fel-correct-receiver-nit"
            value={nit}
            maxLength={20}
            autoComplete="off"
            placeholder="CF"
            onChange={(event) => setNit(event.target.value)}
            className="min-h-9 w-full rounded-lg border border-border bg-background px-3 py-1.5 text-sm text-foreground outline-none focus:border-brand focus:ring-2 focus:ring-brand/20"
          />
          <div className="flex gap-2">
            <Button
              size="sm"
              variant="outline"
              className="flex-1"
              disabled={saving}
              onClick={() => setEditing(null)}
            >
              {tFel('cancel')}
            </Button>
            <Button
              size="sm"
              className="flex-1"
              data-testid="fel-edit-submit"
              disabled={saving}
              onClick={() => void submit()}
            >
              {saving && <Loader2 size={14} className="me-1.5 animate-spin" />}
              {tFel(EDIT_TEXT[editing].submit)}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
