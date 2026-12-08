'use client';

import { useCallback, useEffect, useState } from 'react';
import { useTranslations } from 'use-intl';
import toast from 'react-hot-toast';
import { AlertTriangle, FileCheck2, KeyRound, Loader2, PlugZap } from 'lucide-react';
import api from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Toggle } from './Toggle';
import { SettingsTabShell } from './SettingsTabShell';
import { felErrorCode, felReceptorFromInput, felServerMessage, useFelErrorText } from '@/lib/fel';
import { tenantCan } from '@/lib/permissions';
import { useAuthStore } from '@/store/auth';
import { useConfirm } from '@/hooks/use-confirm';
import { useFormatDate } from '@/hooks/useFormatDate';
import { useFormatCurrency } from '@/hooks/useFormatCurrency';
import type { FelBillView } from '@/lib/types';

type FelEnvironment = 'pruebas' | 'produccion';

interface FelSettingsForm {
  enabled: boolean;
  environment: FelEnvironment;
  regime: 'general' | 'pequeno';
  nitEmisor: string;
  establecimiento: string;
  maquina: string;
  nombreComercial: string;
  razonSocial: string;
  direccionEmisor: string;
  contingencyLegend: string;
}

interface CredentialHints {
  basicUser: string;
  wsUser: string;
  wsPassLast4: string;
}

interface AccessRange {
  from: number;
  to: number;
  nextValue: number;
  remaining: number;
  total: number;
  lowWarning: boolean;
}

interface FelDocumentRow {
  id: number;
  billId: number;
  status: Exclude<FelBillView['status'], 'none' | 'not_required' | 'external'>;
  receptorNit: string;
  receptorNombre: string | null;
  total: string;
  numeroAcceso: number | null;
  needsReview: boolean;
  lastError: string | null;
  nearDeadline: boolean;
}

interface ContingencyEvent {
  id: number;
  establecimiento: number;
  startedAt: string;
  endedAt: string | null;
  motivo: string;
  documentCount: number;
  reportedAt: string | null;
}

interface ExternalSaleRow {
  billId: number;
  billNumber: string;
  total: string | number;
  markedByName: string | null;
  markedAt: string;
}

type DocumentFilter = 'pending' | 'rejected' | 'needs_review' | 'external';

const EMPTY_FORM: FelSettingsForm = {
  enabled: false,
  environment: 'pruebas',
  regime: 'general',
  nitEmisor: '',
  establecimiento: '1',
  maquina: '1',
  nombreComercial: '',
  razonSocial: '',
  direccionEmisor: '',
  contingencyLegend: '',
};

const EMPTY_CREDENTIALS = { basicUser: '', basicPass: '', wsUser: '', wsPass: '' };

const STATUS_KEYS = {
  pending: 'status.pending',
  certifying: 'status.certifying',
  certified: 'status.certified',
  rejected: 'status.rejected',
  voiding: 'status.voiding',
  voided: 'status.voided',
  void_rejected: 'status.void_rejected',
} as const satisfies Record<FelDocumentRow['status'], string>;

const FILTER_KEYS = {
  pending: 'settings.filterPending',
  rejected: 'settings.filterRejected',
  needs_review: 'settings.filterReview',
  external: 'settings.filterExternal',
} as const satisfies Record<DocumentFilter, string>;

const INPUT_CLASS =
  'w-full rounded-lg border border-border bg-background px-3 py-2 text-sm text-foreground outline-none focus:border-brand focus:ring-2 focus:ring-brand/20';

function failureToast(fallback: string, error: unknown) {
  const detail = felServerMessage(error);
  toast.error(detail ? `${fallback} ${detail}` : fallback);
}

export default function FelSettings({ isActive }: { isActive: boolean }) {
  const tFel = useTranslations('fel');
  const { formatDateTime } = useFormatDate();
  const fmt = useFormatCurrency();
  const [form, setForm] = useState<FelSettingsForm>(EMPTY_FORM);
  const [savedEnvironment, setSavedEnvironment] = useState<FelEnvironment>('pruebas');
  const { confirm, ConfirmDialog } = useConfirm();
  const [hints, setHints] = useState<CredentialHints | null>(null);
  const [credentials, setCredentials] = useState(EMPTY_CREDENTIALS);
  const [range, setRange] = useState<AccessRange | null>(null);
  const [rangeNeedsReview, setRangeNeedsReview] = useState(false);
  const canResend = tenantCan(
    useAuthStore((state) => state.currentTenant),
    'payments.take',
  );
  const errorText = useFelErrorText();
  const [resend, setResend] = useState<{ docId: number; nit: string } | null>(null);
  const [documentsVersion, setDocumentsVersion] = useState(0);
  const [rangeForm, setRangeForm] = useState({ from: '', to: '' });
  const [filter, setFilter] = useState<DocumentFilter>('pending');
  const [documents, setDocuments] = useState<FelDocumentRow[] | null>(null);
  const [externalSales, setExternalSales] = useState<ExternalSaleRow[]>([]);
  const [events, setEvents] = useState<ContingencyEvent[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const applyRange = (next: AccessRange | null, needsReview: boolean) => {
    setRange(next);
    setRangeNeedsReview(needsReview);
    setRangeForm(next ? { from: String(next.from), to: String(next.to) } : { from: '', to: '' });
  };

  const applySettings = (data: {
    settings: Omit<FelSettingsForm, 'establecimiento'> & { establecimiento: number };
    credentials: CredentialHints | null;
  }) => {
    const s = data.settings;
    setForm({
      enabled: s.enabled,
      environment: s.environment,
      regime: s.regime,
      nitEmisor: s.nitEmisor,
      establecimiento: String(s.establecimiento),
      maquina: s.maquina,
      nombreComercial: s.nombreComercial,
      razonSocial: s.razonSocial,
      direccionEmisor: s.direccionEmisor,
      contingencyLegend: s.contingencyLegend,
    });
    setSavedEnvironment(s.environment);
    setHints(data.credentials);
  };

  const loadEvents = useCallback(async () => {
    try {
      const { data } = await api.get('/fel/contingency-events');
      setEvents(data.events as ContingencyEvent[]);
    } catch {
      setEvents([]);
    }
  }, []);

  useEffect(() => {
    if (!isActive) return;
    let active = true;
    void Promise.all([api.get('/fel/settings'), api.get('/fel/access-range')])
      .then(([settingsRes, rangeRes]) => {
        if (!active) return;
        applySettings(settingsRes.data);
        applyRange(rangeRes.data.range as AccessRange | null, rangeRes.data.needsReview === true);
      })
      .catch(() => {
        if (active) toast.error(tFel('settings.actionFailed'));
      });
    api
      .get('/fel/contingency-events')
      .then(({ data }) => {
        if (active) setEvents(data.events as ContingencyEvent[]);
      })
      .catch(() => {
        if (active) setEvents([]);
      });
    return () => {
      active = false;
    };
  }, [isActive, tFel]);

  useEffect(() => {
    if (!isActive) return;
    let active = true;
    api
      .get('/fel/documents', { params: { status: filter } })
      .then(({ data }) => {
        if (!active) return;
        setExternalSales((data.externalSales as ExternalSaleRow[] | undefined) ?? []);
        setDocuments(data.documents as FelDocumentRow[]);
      })
      .catch(() => {
        if (!active) return;
        setExternalSales([]);
        setDocuments([]);
      });
    return () => {
      active = false;
    };
  }, [isActive, filter, documentsVersion]);

  const run = async (key: string, action: () => Promise<void>) => {
    if (busy) return;
    setBusy(key);
    try {
      await action();
    } finally {
      setBusy(null);
    }
  };

  const saveSettings = () =>
    run('settings', async () => {
      if (form.environment !== savedEnvironment) {
        const toProduction = form.environment === 'produccion';
        const accepted = await confirm(
          tFel(toProduction ? 'settings.environmentToProduction' : 'settings.environmentToTest'),
          { title: tFel('settings.environmentSwitchTitle'), destructive: true },
        );
        if (!accepted) return;
      }
      try {
        const { data } = await api.put('/fel/settings', {
          ...form,
          establecimiento: Number(form.establecimiento),
        });
        applySettings(data);
        toast.success(tFel('settings.saved'));
      } catch (error) {
        const code = felErrorCode(error);
        if (code) toast.error(errorText(code));
        else failureToast(tFel('settings.actionFailed'), error);
      }
    });

  const saveCredentials = () =>
    run('credentials', async () => {
      try {
        const { data } = await api.put('/fel/credentials', credentials);
        setHints(data.credentials);
        setCredentials(EMPTY_CREDENTIALS);
        toast.success(tFel('settings.credentialsSaved'));
      } catch (error) {
        failureToast(tFel('settings.actionFailed'), error);
      }
    });

  const saveRange = () =>
    run('range', async () => {
      try {
        const { data } = await api.put('/fel/access-range', {
          from: Number(rangeForm.from),
          to: Number(rangeForm.to),
        });
        applyRange(data.range as AccessRange | null, data.needsReview === true);
        toast.success(tFel('settings.accessRangeSaved'));
      } catch (error) {
        failureToast(tFel('settings.actionFailed'), error);
      }
    });

  const testConnection = () =>
    run('test', async () => {
      try {
        const { data } = await api.post('/fel/settings/test');
        if (data.ok) toast.success(tFel('settings.testOk'));
        else if (data.reason === 'offline') toast.error(tFel('settings.testOffline'));
        else if (data.reason === 'credentials_missing')
          toast.error(tFel('settings.testMissingCredentials'));
        else
          toast.error(
            data.message
              ? `${tFel('settings.testFailed')} ${data.message}`
              : tFel('settings.testFailed'),
          );
      } catch (error) {
        failureToast(tFel('settings.testFailed'), error);
      }
    });

  const resendDocument = (billId: number) =>
    run(`resend-${billId}`, async () => {
      if (!resend) return;
      try {
        const { data } = await api.post(`/fel/bills/${billId}/certify`, {
          receptor: felReceptorFromInput(resend.nit),
        });
        setResend(null);
        if ((data as FelBillView).status === 'certified') toast.success(tFel('resendCertified'));
        else toast.error(tFel('resendNotCertified'));
        setDocumentsVersion((version) => version + 1);
      } catch (error) {
        toast.error(errorText(felErrorCode(error)));
      }
    });

  const markReported = (id: number) =>
    run(`event-${id}`, async () => {
      try {
        await api.post(`/fel/contingency-events/${id}/reported`);
        await loadEvents();
      } catch (error) {
        failureToast(tFel('settings.actionFailed'), error);
      }
    });

  const textField = (key: keyof FelSettingsForm, label: string, inputMode?: 'numeric') => (
    <label className="block text-sm">
      <span className="mb-1 block font-medium text-foreground">{label}</span>
      <input
        className={INPUT_CLASS}
        inputMode={inputMode}
        data-testid={`fel-setting-${key}`}
        value={String(form[key])}
        onChange={(event) => setForm({ ...form, [key]: event.target.value })}
      />
    </label>
  );

  const credentialField = (key: keyof typeof EMPTY_CREDENTIALS, label: string, secret: boolean) => (
    <label className="block text-sm">
      <span className="mb-1 block font-medium text-foreground">{label}</span>
      <input
        type={secret ? 'password' : 'text'}
        autoComplete="off"
        className={INPUT_CLASS}
        data-testid={`fel-credential-${key}`}
        value={credentials[key]}
        onChange={(event) => setCredentials({ ...credentials, [key]: event.target.value })}
      />
    </label>
  );

  const credentialsComplete = Object.values(credentials).every((value) => value.trim().length > 0);

  return (
    <SettingsTabShell maxWidth="wide">
      {ConfirmDialog}
      <section
        data-setting-section="fel"
        className="space-y-4 rounded-xl border border-border bg-card p-6"
      >
        <div className="flex items-start gap-2">
          <FileCheck2 size={20} className="mt-0.5 shrink-0 text-muted-foreground" />
          <div className="min-w-0 flex-1">
            <h2 className="font-semibold text-foreground">{tFel('settings.title')}</h2>
            <p className="text-sm text-muted-foreground">{tFel('settings.hint')}</p>
          </div>
        </div>
        <div className="flex items-center justify-between gap-3">
          <span className="text-sm font-medium text-foreground">{tFel('settings.enabled')}</span>
          <Toggle
            value={form.enabled}
            onChange={(enabled) => setForm({ ...form, enabled })}
            label={tFel('settings.enabled')}
            dataTestId="fel-enabled-toggle"
          />
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block text-sm">
            <span className="mb-1 block font-medium text-foreground">
              {tFel('settings.environment')}
            </span>
            <select
              className={INPUT_CLASS}
              data-testid="fel-setting-environment"
              value={form.environment}
              onChange={(event) =>
                setForm({ ...form, environment: event.target.value as FelEnvironment })
              }
            >
              <option value="pruebas">{tFel('settings.environmentTest')}</option>
              <option value="produccion">{tFel('settings.environmentProduction')}</option>
            </select>
          </label>
          <label className="block text-sm">
            <span className="mb-1 block font-medium text-foreground">
              {tFel('settings.regime')}
            </span>
            <select
              className={INPUT_CLASS}
              value={form.regime}
              onChange={(event) =>
                setForm({ ...form, regime: event.target.value as FelSettingsForm['regime'] })
              }
            >
              <option value="general">{tFel('settings.regimeGeneral')}</option>
              <option value="pequeno">{tFel('settings.regimeSmall')}</option>
            </select>
          </label>
          {textField('nitEmisor', tFel('settings.nitEmisor'))}
          {textField('establecimiento', tFel('settings.establecimiento'), 'numeric')}
          {textField('maquina', tFel('settings.maquina'), 'numeric')}
          {textField('nombreComercial', tFel('settings.nombreComercial'))}
          {textField('razonSocial', tFel('settings.razonSocial'))}
          {textField('direccionEmisor', tFel('settings.direccionEmisor'))}
        </div>
        <label className="block text-sm">
          <span className="mb-1 block font-medium text-foreground">
            {tFel('settings.contingencyLegend')}
          </span>
          <textarea
            className={INPUT_CLASS}
            rows={2}
            value={form.contingencyLegend}
            onChange={(event) => setForm({ ...form, contingencyLegend: event.target.value })}
          />
        </label>
        <div className="flex flex-wrap gap-2">
          <Button
            data-testid="fel-save-settings"
            disabled={busy !== null}
            onClick={() => void saveSettings()}
          >
            {busy === 'settings' && <Loader2 size={14} className="me-1.5 animate-spin" />}
            {tFel('settings.save')}
          </Button>
          <Button
            variant="outline"
            data-testid="fel-test-connection"
            disabled={busy !== null}
            onClick={() => void testConnection()}
          >
            {busy === 'test' ? (
              <Loader2 size={14} className="me-1.5 animate-spin" />
            ) : (
              <PlugZap size={14} className="me-1.5" />
            )}
            {tFel('settings.testConnection')}
          </Button>
        </div>
      </section>

      <section className="space-y-4 rounded-xl border border-border bg-card p-6">
        <div className="flex items-start gap-2">
          <KeyRound size={20} className="mt-0.5 shrink-0 text-muted-foreground" />
          <div className="min-w-0 flex-1">
            <h2 className="font-semibold text-foreground">{tFel('settings.credentialsTitle')}</h2>
            <p className="text-sm text-muted-foreground">{tFel('settings.credentialsHint')}</p>
          </div>
        </div>
        <p data-testid="fel-credential-hints" className="text-sm text-foreground">
          {hints
            ? tFel('settings.credentialsStored', {
                basicUser: hints.basicUser,
                wsUser: hints.wsUser,
                last4: hints.wsPassLast4,
              })
            : tFel('settings.credentialsMissing')}
        </p>
        <div className="grid gap-3 sm:grid-cols-2">
          {credentialField('basicUser', tFel('settings.basicUser'), false)}
          {credentialField('basicPass', tFel('settings.basicPass'), true)}
          {credentialField('wsUser', tFel('settings.wsUser'), false)}
          {credentialField('wsPass', tFel('settings.wsPass'), true)}
        </div>
        <Button
          data-testid="fel-save-credentials"
          disabled={busy !== null || !credentialsComplete}
          onClick={() => void saveCredentials()}
        >
          {tFel('settings.saveCredentials')}
        </Button>
      </section>

      <section className="space-y-4 rounded-xl border border-border bg-card p-6">
        <div>
          <h2 className="font-semibold text-foreground">{tFel('settings.accessRangeTitle')}</h2>
          <p className="text-sm text-muted-foreground">{tFel('settings.accessRangeHint')}</p>
        </div>
        {rangeNeedsReview && (
          <div
            data-testid="fel-access-review"
            className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200"
          >
            <AlertTriangle size={16} className="mt-0.5 shrink-0" />
            <span>{tFel('settings.accessRangeNeedsReview')}</span>
          </div>
        )}
        {range?.lowWarning && (
          <div
            data-testid="fel-access-low"
            className="flex items-start gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-800 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200"
          >
            <AlertTriangle size={16} className="mt-0.5 shrink-0" />
            <span>{tFel('settings.accessRangeLow')}</span>
          </div>
        )}
        <p className="text-sm text-muted-foreground">
          {range
            ? tFel('settings.accessRemaining', { remaining: range.remaining, total: range.total })
            : tFel('settings.accessRangeNone')}
        </p>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block text-sm">
            <span className="mb-1 block font-medium text-foreground">
              {tFel('settings.accessFrom')}
            </span>
            <input
              className={INPUT_CLASS}
              inputMode="numeric"
              value={rangeForm.from}
              onChange={(event) => setRangeForm({ ...rangeForm, from: event.target.value })}
            />
          </label>
          <label className="block text-sm">
            <span className="mb-1 block font-medium text-foreground">
              {tFel('settings.accessTo')}
            </span>
            <input
              className={INPUT_CLASS}
              inputMode="numeric"
              value={rangeForm.to}
              onChange={(event) => setRangeForm({ ...rangeForm, to: event.target.value })}
            />
          </label>
        </div>
        <Button
          variant="outline"
          disabled={busy !== null || !rangeForm.from || !rangeForm.to}
          onClick={() => void saveRange()}
        >
          {tFel('settings.saveAccessRange')}
        </Button>
      </section>

      <section
        data-testid="fel-documents"
        className="space-y-4 rounded-xl border border-border bg-card p-6"
      >
        <div>
          <h2 className="font-semibold text-foreground">{tFel('settings.documentsTitle')}</h2>
          <p className="text-sm text-muted-foreground">{tFel('settings.documentsHint')}</p>
        </div>
        <div className="flex flex-wrap gap-2" role="tablist">
          {(Object.keys(FILTER_KEYS) as DocumentFilter[]).map((key) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={filter === key}
              onClick={() => {
                if (key === filter) return;
                setDocuments(null);
                setFilter(key);
              }}
              className={`rounded-lg border px-3 py-1.5 text-sm font-medium ${filter === key ? 'border-brand bg-brand/10 text-brand' : 'border-border text-muted-foreground'}`}
            >
              {tFel(FILTER_KEYS[key])}
            </button>
          ))}
        </div>
        {documents === null ? (
          <Loader2 size={16} className="animate-spin text-muted-foreground" />
        ) : filter === 'external' ? (
          externalSales.length === 0 ? (
            <p className="text-sm text-muted-foreground">{tFel('settings.noDocuments')}</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-start text-sm">
                <thead className="text-xs text-muted-foreground">
                  <tr>
                    <th className="p-2 text-start">{tFel('settings.colBill')}</th>
                    <th className="p-2 text-end">{tFel('settings.colTotal')}</th>
                    <th className="p-2 text-start">{tFel('settings.colMarkedBy')}</th>
                    <th className="p-2 text-start">{tFel('settings.colMarkedAt')}</th>
                  </tr>
                </thead>
                <tbody>
                  {externalSales.map((sale) => (
                    <tr
                      key={sale.billId}
                      data-testid="fel-external-sale-row"
                      className="border-t border-border"
                    >
                      <td className="p-2">#{sale.billNumber}</td>
                      <td className="p-2 text-end tabular-nums">{fmt(Number(sale.total))}</td>
                      <td className="p-2">{sale.markedByName ?? ''}</td>
                      <td className="p-2">{formatDateTime(sale.markedAt)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        ) : documents.length === 0 ? (
          <p className="text-sm text-muted-foreground">{tFel('settings.noDocuments')}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-start text-sm">
              <thead className="text-xs text-muted-foreground">
                <tr>
                  <th className="p-2 text-start">{tFel('settings.colBill')}</th>
                  <th className="p-2 text-start">{tFel('settings.colReceiver')}</th>
                  <th className="p-2 text-end">{tFel('settings.colTotal')}</th>
                  <th className="p-2 text-start">{tFel('settings.colStatus')}</th>
                  <th className="p-2 text-start">{tFel('settings.colDetail')}</th>
                </tr>
              </thead>
              <tbody>
                {documents.map((doc) => (
                  <tr
                    key={doc.id}
                    data-testid="fel-document-row"
                    className={`border-t border-border ${doc.nearDeadline ? 'bg-amber-50 dark:bg-amber-950/30' : ''}`}
                  >
                    <td className="p-2">#{doc.billId}</td>
                    <td className="p-2">
                      {doc.receptorNit}
                      {doc.receptorNombre ? ` · ${doc.receptorNombre}` : ''}
                    </td>
                    <td className="p-2 text-end tabular-nums">{fmt(Number(doc.total))}</td>
                    <td className="space-y-1 p-2">
                      <span className="block">
                        {doc.numeroAcceso !== null
                          ? `${tFel(STATUS_KEYS[doc.status])} · ${tFel('status.contingency')}`
                          : tFel(STATUS_KEYS[doc.status])}
                      </span>
                      {doc.nearDeadline && (
                        <span className="block text-xs font-semibold text-amber-700 dark:text-amber-300">
                          {tFel('settings.nearDeadline')}
                        </span>
                      )}
                      {doc.needsReview && (
                        <span className="block text-xs font-semibold text-red-600 dark:text-red-400">
                          {tFel('settings.needsReview')}
                        </span>
                      )}
                    </td>
                    <td className="space-y-2 p-2 text-xs text-muted-foreground">
                      <span className="block">{doc.lastError ?? ''}</span>
                      {canResend && doc.status === 'rejected' && resend?.docId !== doc.id && (
                        <Button
                          size="sm"
                          variant="outline"
                          data-testid="fel-document-resend"
                          disabled={busy !== null}
                          onClick={() => setResend({ docId: doc.id, nit: '' })}
                        >
                          {tFel('resendWithNit')}
                        </Button>
                      )}
                      {resend?.docId === doc.id && (
                        <div className="space-y-2">
                          <p>{tFel('resendHint')}</p>
                          <input
                            aria-label={tFel('nitLabel')}
                            data-testid="fel-document-resend-nit"
                            className={INPUT_CLASS}
                            value={resend.nit}
                            maxLength={20}
                            autoComplete="off"
                            placeholder="CF"
                            onChange={(event) =>
                              setResend({ docId: doc.id, nit: event.target.value })
                            }
                          />
                          <div className="flex gap-2">
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={busy !== null}
                              onClick={() => setResend(null)}
                            >
                              {tFel('cancel')}
                            </Button>
                            <Button
                              size="sm"
                              disabled={busy !== null}
                              onClick={() => void resendDocument(doc.billId)}
                            >
                              {busy === `resend-${doc.billId}` && (
                                <Loader2 size={14} className="me-1.5 animate-spin" />
                              )}
                              {tFel('resendSubmit')}
                            </Button>
                          </div>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="space-y-4 rounded-xl border border-border bg-card p-6">
        <div>
          <h2 className="font-semibold text-foreground">{tFel('settings.eventsTitle')}</h2>
          <p className="text-sm text-muted-foreground">{tFel('settings.eventsHint')}</p>
        </div>
        {events === null ? (
          <Loader2 size={16} className="animate-spin text-muted-foreground" />
        ) : events.length === 0 ? (
          <p className="text-sm text-muted-foreground">{tFel('settings.noEvents')}</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead className="text-xs text-muted-foreground">
                <tr>
                  <th className="p-2 text-start">{tFel('settings.colStarted')}</th>
                  <th className="p-2 text-start">{tFel('settings.colEnded')}</th>
                  <th className="p-2 text-start">{tFel('settings.establecimiento')}</th>
                  <th className="p-2 text-start">{tFel('settings.colReason')}</th>
                  <th className="p-2 text-end">{tFel('settings.colDocuments')}</th>
                  <th className="p-2" />
                </tr>
              </thead>
              <tbody>
                {events.map((event) => (
                  <tr key={event.id} className="border-t border-border">
                    <td className="p-2">{formatDateTime(event.startedAt)}</td>
                    <td className="p-2">
                      {event.endedAt ? formatDateTime(event.endedAt) : tFel('settings.eventOpen')}
                    </td>
                    <td className="p-2">{event.establecimiento}</td>
                    <td className="p-2">{event.motivo}</td>
                    <td className="p-2 text-end tabular-nums">{event.documentCount}</td>
                    <td className="p-2 text-end">
                      {event.reportedAt ? (
                        <span className="text-xs text-muted-foreground">
                          {tFel('settings.reportedOn', { date: formatDateTime(event.reportedAt) })}
                        </span>
                      ) : (
                        <Button
                          size="sm"
                          variant="outline"
                          disabled={busy !== null}
                          onClick={() => void markReported(event.id)}
                        >
                          {tFel('settings.markReported')}
                        </Button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </SettingsTabShell>
  );
}
