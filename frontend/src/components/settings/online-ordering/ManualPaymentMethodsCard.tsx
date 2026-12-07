'use client';

import { useCallback, useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { MANUAL_QR_KINDS, type ManualQrKind } from '@shared/channel-orders';
import {
  SettingsSectionCard,
  SettingsSectionHeader,
} from '@/components/settings/SettingsSectionCard';
import { Toggle } from '@/components/settings/Toggle';
import { INPUT_CLASS, errorMessage } from '@/components/settings/integrations/shared';
import { Button } from '@/components/ui/button';
import api from '@/lib/api';

type Method = {
  id: string;
  name: string;
  instructions: string;
  paymentUrl: string | null;
  enabled: boolean;
  qrKind: ManualQrKind;
  qrAccount: string | null;
  qrPayeeName: string | null;
};

type Draft = {
  name: string;
  instructions: string;
  paymentUrl: string;
  enabled: boolean;
  qrKind: ManualQrKind;
  qrAccount: string;
  qrPayeeName: string;
};

const EMPTY: Draft = {
  name: '',
  instructions: '',
  paymentUrl: '',
  enabled: true,
  qrKind: 'none',
  qrAccount: '',
  qrPayeeName: '',
};

const QR_LABELS: Record<ManualQrKind, string> = {
  none: '',
  upi: 'UPI (INR)',
  pix: 'PIX (BRL)',
  promptpay: 'PromptPay (THB)',
};

const toDraft = (method: Method): Draft => ({
  name: method.name,
  instructions: method.instructions,
  paymentUrl: method.paymentUrl ?? '',
  enabled: method.enabled,
  qrKind: method.qrKind,
  qrAccount: method.qrAccount ?? '',
  qrPayeeName: method.qrPayeeName ?? '',
});

export function ManualPaymentMethodsCard({ isActive }: { isActive: boolean }) {
  const t = useTranslations('onlinePayments');
  const tCommon = useTranslations('common');
  const [methods, setMethods] = useState<Method[] | null>(null);
  const [editing, setEditing] = useState<string | 'new' | null>(null);
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [busy, setBusy] = useState(false);

  const load = useCallback(
    () =>
      api
        .get('/online-payments/manual-methods')
        .then(({ data }) => setMethods(data.methods))
        .catch(() => undefined),
    [],
  );
  useEffect(() => {
    if (isActive) void load();
  }, [isActive, load]);
  if (!methods) return null;

  const open = (method?: Method) => {
    setEditing(method ? method.id : 'new');
    setDraft(method ? toDraft(method) : EMPTY);
  };

  const save = async () => {
    setBusy(true);
    try {
      if (editing === 'new') await api.post('/online-payments/manual-methods', draft);
      else await api.put(`/online-payments/manual-methods/${editing}`, draft);
      toast.success(t('saved'));
      setEditing(null);
      await load();
    } catch (error) {
      toast.error(errorMessage(error, t('hint')));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (method: Method) => {
    try {
      await api.delete(`/online-payments/manual-methods/${method.id}`);
      toast.success(t('manualDeleted'));
      await load();
    } catch (error) {
      toast.error(errorMessage(error, t('hint')));
    }
  };

  const field = 'block space-y-1';
  return (
    <SettingsSectionCard
      as="section"
      data-tour="settings-manual-payments"
      className="space-y-4 text-sm"
    >
      <SettingsSectionHeader title={t('manualTitle')} description={t('manualHint')} />

      {methods.length === 0 && editing === null && (
        <p className="text-muted-foreground">{t('manualEmpty')}</p>
      )}
      <ul className="space-y-2">
        {methods.map((method) => (
          <li
            key={method.id}
            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border p-3"
            data-testid="manual-payment-method"
          >
            <span className="font-medium">
              {method.name}
              {method.qrKind !== 'none' && ` · ${QR_LABELS[method.qrKind]}`}
              {!method.enabled && ` · ${t('manualOff')}`}
            </span>
            <span className="flex gap-2">
              <Button variant="outline" onClick={() => open(method)}>
                {tCommon('edit')}
              </Button>
              <Button variant="destructive" onClick={() => void remove(method)}>
                {tCommon('delete')}
              </Button>
            </span>
          </li>
        ))}
      </ul>

      {editing === null ? (
        <Button onClick={() => open()}>{t('manualAdd')}</Button>
      ) : (
        <div className="space-y-3 rounded-lg border border-border p-4">
          <label className={field}>
            <span className="font-medium">{t('manualName')}</span>
            <input
              className={INPUT_CLASS}
              maxLength={60}
              value={draft.name}
              onChange={(event) => setDraft({ ...draft, name: event.target.value })}
            />
          </label>
          <label className={field}>
            <span>{t('manualInstructions')}</span>
            <textarea
              className={INPUT_CLASS}
              rows={3}
              maxLength={1000}
              value={draft.instructions}
              onChange={(event) => setDraft({ ...draft, instructions: event.target.value })}
            />
          </label>
          <label className={field}>
            <span>{t('manualLink')}</span>
            <input
              className={INPUT_CLASS}
              dir="ltr"
              inputMode="url"
              maxLength={500}
              value={draft.paymentUrl}
              onChange={(event) => setDraft({ ...draft, paymentUrl: event.target.value })}
            />
          </label>
          <label className={field}>
            <span>{t('manualQr')}</span>
            <select
              className={INPUT_CLASS}
              value={draft.qrKind}
              onChange={(event) =>
                setDraft({ ...draft, qrKind: event.target.value as ManualQrKind })
              }
            >
              {MANUAL_QR_KINDS.map((kind) => (
                <option key={kind} value={kind}>
                  {kind === 'none' ? t('manualQrNone') : QR_LABELS[kind]}
                </option>
              ))}
            </select>
          </label>
          {draft.qrKind !== 'none' && (
            <>
              <label className={field}>
                <span>{t('manualQrAccount')}</span>
                <input
                  className={INPUT_CLASS}
                  dir="ltr"
                  maxLength={100}
                  value={draft.qrAccount}
                  onChange={(event) => setDraft({ ...draft, qrAccount: event.target.value })}
                />
              </label>
              {draft.qrKind !== 'promptpay' && (
                <label className={field}>
                  <span>{t('manualQrPayee')}</span>
                  <input
                    className={INPUT_CLASS}
                    maxLength={60}
                    value={draft.qrPayeeName}
                    onChange={(event) => setDraft({ ...draft, qrPayeeName: event.target.value })}
                  />
                </label>
              )}
            </>
          )}
          <label className="flex items-center justify-between gap-4">
            <span>{t('manualEnabled')}</span>
            <Toggle
              value={draft.enabled}
              label={t('manualEnabled')}
              onChange={(enabled) => setDraft({ ...draft, enabled })}
            />
          </label>
          <div className="flex gap-2">
            <Button disabled={busy} onClick={() => void save()}>
              {tCommon('save')}
            </Button>
            <Button variant="outline" onClick={() => setEditing(null)}>
              {tCommon('cancel')}
            </Button>
          </div>
        </div>
      )}
    </SettingsSectionCard>
  );
}
