'use client';

import { useEffect, useRef, useState } from 'react';
import { CreditCard, Plus, Save, Trash2, Merge } from 'lucide-react';
import api from '@/lib/api';
import toast from 'react-hot-toast';
import { Button } from '@/components/ui/button';
import {
  SettingsSectionCard,
  SettingsSectionHeader,
} from '@/components/settings/SettingsSectionCard';
import { SettingsTabShell } from '@/components/settings/SettingsTabShell';
import { useTranslations } from 'use-intl';
import { useFormatDate } from '@/hooks/useFormatDate';
import type { CustomPaymentMethod } from '@/lib/payment-methods';
import { CashVarianceSettingsCard } from '@/components/settings/CashVarianceSettingsCard';
import { RemovalDialog, type RemovalTarget } from '@/components/removal/RemovalDialog';

interface MergeRecord {
  id: number;
  source_name: string;
  target_name: string;
  affected_payments: number;
  merged_at: string;
}

export function PaymentMethodsSettings({
  isAdmin,
  canManagePaymentMethods = isAdmin,
}: {
  isAdmin: boolean;
  canManagePaymentMethods?: boolean;
}) {
  const t = useTranslations('settings');
  const tCommon = useTranslations('common');
  const tPos = useTranslations('pos');
  const { formatDate } = useFormatDate();

  const builtInMethods = [
    { key: 'cash', labelKey: 'methodCash' },
    { key: 'card', labelKey: 'methodCard' },
    { key: 'wallet', labelKey: 'loyaltyWallet' },
  ] as const;
  const [methods, setMethods] = useState<CustomPaymentMethod[]>([]);
  const [names, setNames] = useState<Record<number, string>>({});
  const [newName, setNewName] = useState('');
  const [mergeTargets, setMergeTargets] = useState<Record<number, string>>({});
  const [merges, setMerges] = useState<MergeRecord[]>([]);
  const [splitChecksEnabled, setSplitChecksEnabled] = useState(false);
  const [requireOpenShift, setRequireOpenShift] = useState(false);
  const [oneShiftPerStaff, setOneShiftPerStaff] = useState(false);
  const [cardTransactionIdRequired, setCardTransactionIdRequired] = useState(false);
  const [cardTransactionSettingState, setCardTransactionSettingState] = useState<
    'loading' | 'ready' | 'error'
  >('loading');
  const [isSavingCardTransactionIdRequired, setIsSavingCardTransactionIdRequired] = useState(false);
  const cardTransactionSaveEpochRef = useRef(0);
  const cardTransactionSaveInFlightRef = useRef(false);

  const loadCardTransactionSetting = async () => {
    if (cardTransactionSaveInFlightRef.current) return;
    const epoch = cardTransactionSaveEpochRef.current;
    setCardTransactionSettingState('loading');
    try {
      const cardTransactionRes = await api.get('/settings/card_transaction_id_required');
      if (cardTransactionSaveInFlightRef.current || epoch !== cardTransactionSaveEpochRef.current) {
        return;
      }
      setCardTransactionIdRequired(cardTransactionRes.data?.setting?.value === 'true');
      setCardTransactionSettingState('ready');
    } catch {
      if (cardTransactionSaveInFlightRef.current || epoch !== cardTransactionSaveEpochRef.current) {
        return;
      }
      setCardTransactionSettingState('error');
    }
  };

  const [removal, setRemoval] = useState<RemovalTarget | null>(null);

  const load = async () => {
    const [methodsRes, historyRes, splitRes, requireShiftRes, perStaffShiftRes] = await Promise.all(
      [
        api.get('/payment-methods?include_inactive=true'),
        canManagePaymentMethods
          ? api.get('/payment-methods/merge-history').catch(() => ({ data: { merges: [] } }))
          : Promise.resolve({ data: { merges: [] } }),
        api
          .get('/settings/split_checks_enabled')
          .catch(() => ({ data: { setting: { value: 'false' } } })),
        api
          .get('/settings/require_open_shift')
          .catch(() => ({ data: { setting: { value: 'false' } } })),
        api
          .get('/settings/one_shift_per_staff')
          .catch(() => ({ data: { setting: { value: 'false' } } })),
        loadCardTransactionSetting(),
      ],
    );
    const rows = methodsRes.data.payment_methods || [];
    setMethods(rows);
    setNames(Object.fromEntries(rows.map((row: CustomPaymentMethod) => [row.id, row.name])));
    setMerges(historyRes.data.merges || []);
    setSplitChecksEnabled(splitRes.data?.setting?.value === 'true');
    setRequireOpenShift(requireShiftRes.data?.setting?.value === 'true');
    setOneShiftPerStaff(perStaffShiftRes.data?.setting?.value === 'true');
  };

  useEffect(() => {
    // oxlint-disable-next-line react-hooks/set-state-in-effect
    void load().catch(() => toast.error(t('loadFailed')));
  }, []); // oxlint-disable-line react-hooks/exhaustive-deps

  const add = async () => {
    if (!canManagePaymentMethods) return;
    if (!newName.trim()) return;
    try {
      await api.post('/payment-methods', { name: newName });
      setNewName('');
      await load();
    } catch {
      toast.error(t('saveFailed'));
    }
  };

  const update = async (method: CustomPaymentMethod, changes: Record<string, unknown>) => {
    if (!canManagePaymentMethods) return;
    try {
      await api.put(`/payment-methods/${method.id}`, changes);
      await load();
    } catch {
      toast.error(t('saveFailed'));
    }
  };

  const remove = (method: CustomPaymentMethod) => {
    if (canManagePaymentMethods) setRemoval({ entity: 'payment_method', id: method.id });
  };

  const merge = async (method: CustomPaymentMethod) => {
    if (!canManagePaymentMethods) return;
    const target = mergeTargets[method.id];
    if (!target) return;
    if (!window.confirm(t('mergePaymentMethodConfirm'))) return;
    try {
      await api.post(
        `/payment-methods/${method.id}/merge`,
        target === 'card'
          ? { target_type: 'card' }
          : { target_type: 'custom', target_id: Number(target) },
      );
      await load();
      toast.success(t('paymentMethodMerged'));
    } catch {
      toast.error(t('saveFailed'));
    }
  };

  return (
    <SettingsTabShell>
      <SettingsSectionCard
        data-setting-section="payment-methods"
        data-tour="settings-payment-methods"
      >
        <SettingsSectionHeader
          icon={<CreditCard size={20} />}
          title={t('paymentMethods')}
          description={t('paymentMethodsHint')}
          className="mb-5"
        />
        <div className="rounded-lg border border-border divide-y divide-border">
          {builtInMethods.map((method) => (
            <div key={method.key} className="px-3 py-2 flex justify-between text-sm">
              <span>{tPos(method.labelKey)}</span>
              <span className="text-xs text-muted-foreground">{t('builtIn')}</span>
            </div>
          ))}
        </div>
        <div className="mt-5 space-y-3">
          {methods.map((method) => (
            <div key={method.id} className="rounded-lg border border-border p-3 space-y-2">
              <div className="flex gap-2 items-center">
                <input
                  disabled={!canManagePaymentMethods}
                  value={names[method.id] ?? method.name}
                  onChange={(e) => {
                    if (!canManagePaymentMethods) return;
                    setNames((old) => ({ ...old, [method.id]: e.target.value }));
                  }}
                  className="flex-1 px-3 py-2 text-sm border border-border bg-background rounded-lg disabled:bg-muted disabled:cursor-not-allowed"
                />
                <Button
                  variant="outline"
                  size="sm"
                  disabled={!canManagePaymentMethods || names[method.id] === method.name}
                  onClick={() => update(method, { name: names[method.id] })}
                >
                  <Save size={14} />
                </Button>
                <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <input
                    type="checkbox"
                    disabled={!canManagePaymentMethods}
                    checked={method.is_active}
                    onChange={(e) => update(method, { is_active: e.target.checked })}
                  />{' '}
                  {t('active')}
                </label>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={!canManagePaymentMethods}
                  aria-label={tCommon('delete')}
                  title={tCommon('delete')}
                  onClick={() => remove(method)}
                >
                  <Trash2 size={14} />
                </Button>
              </div>
              {Boolean(method.usage_count) && canManagePaymentMethods && (
                <div className="flex gap-2 items-center">
                  <select
                    value={mergeTargets[method.id] || ''}
                    onChange={(e) =>
                      setMergeTargets((old) => ({ ...old, [method.id]: e.target.value }))
                    }
                    className="flex-1 px-2 py-1.5 text-xs border border-border rounded-md bg-card"
                  >
                    <option value="">{t('mergeInto')}…</option>
                    <option value="card">{tPos('methodCard')}</option>
                    {methods
                      .filter((target) => target.id !== method.id)
                      .map((target) => (
                        <option key={target.id} value={target.id}>
                          {target.name}
                        </option>
                      ))}
                  </select>
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={!mergeTargets[method.id]}
                    onClick={() => merge(method)}
                  >
                    <Merge size={14} className="me-1" />
                    {t('merge')}
                  </Button>
                </div>
              )}
            </div>
          ))}
          {canManagePaymentMethods && (
            <div className="flex gap-2">
              <input
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void add();
                }}
                placeholder={t('paymentMethodName')}
                className="flex-1 px-3 py-2 text-sm border border-border bg-background rounded-lg"
              />
              <Button onClick={add} disabled={!newName.trim()}>
                <Plus size={14} className="me-1" />
                {tCommon('add')}
              </Button>
            </div>
          )}
        </div>
      </SettingsSectionCard>

      <SettingsSectionCard
        data-setting-section="split-checks"
        className="flex items-center justify-between gap-4"
      >
        <div className="min-w-0">
          <h2 className="text-base font-semibold text-foreground">{t('splitChecks')}</h2>
          <p className="text-sm text-muted-foreground mt-1">{t('splitChecksHint')}</p>
        </div>
        <input
          type="checkbox"
          className="size-5 shrink-0 disabled:cursor-not-allowed"
          disabled={!isAdmin}
          checked={splitChecksEnabled}
          onChange={async (e) => {
            if (!isAdmin) return;
            const value = e.target.checked;
            setSplitChecksEnabled(value);
            try {
              await api.put('/settings/split_checks_enabled', { value: String(value) });
            } catch {
              setSplitChecksEnabled(!value);
              toast.error(t('saveFailed'));
            }
          }}
        />
      </SettingsSectionCard>

      <SettingsSectionCard
        data-setting-section="card-transaction-id"
        className="flex items-center justify-between gap-4"
      >
        <div className="min-w-0">
          <h2
            id="card-transaction-id-required-label"
            className="text-base font-semibold text-foreground"
          >
            {t('cardTransactionIdRequired')}
          </h2>
          <p id="card-transaction-id-required-hint" className="text-sm text-muted-foreground mt-1">
            {t('cardTransactionIdRequiredHint')}
          </p>
        </div>
        {cardTransactionSettingState === 'error' ? (
          <div className="flex items-center gap-2 shrink-0">
            <span className="text-xs text-destructive">{t('loadFailed')}</span>
            <Button variant="outline" size="sm" onClick={() => void loadCardTransactionSetting()}>
              {t('retry')}
            </Button>
          </div>
        ) : (
          <input
            id="card-transaction-id-required"
            type="checkbox"
            aria-labelledby="card-transaction-id-required-label"
            aria-describedby="card-transaction-id-required-hint"
            className="size-5 shrink-0 disabled:cursor-not-allowed"
            disabled={
              !isAdmin ||
              cardTransactionSettingState !== 'ready' ||
              isSavingCardTransactionIdRequired
            }
            checked={cardTransactionIdRequired}
            onChange={async (e) => {
              if (
                !isAdmin ||
                isSavingCardTransactionIdRequired ||
                cardTransactionSaveInFlightRef.current
              )
                return;
              const previousValue = cardTransactionIdRequired;
              const value = e.target.checked;
              cardTransactionSaveEpochRef.current += 1;
              cardTransactionSaveInFlightRef.current = true;
              setCardTransactionIdRequired(value);
              setIsSavingCardTransactionIdRequired(true);
              try {
                await api.put('/settings/card_transaction_id_required', { value: String(value) });
                setCardTransactionIdRequired(value);
                setCardTransactionSettingState('ready');
              } catch {
                setCardTransactionIdRequired(previousValue);
                toast.error(t('saveFailed'));
              } finally {
                cardTransactionSaveInFlightRef.current = false;
                setIsSavingCardTransactionIdRequired(false);
              }
            }}
          />
        )}
      </SettingsSectionCard>

      <SettingsSectionCard
        data-setting-section="require-open-shift"
        className="flex items-center justify-between gap-4"
      >
        <div className="min-w-0">
          <h2 id="require-open-shift-label" className="text-base font-semibold text-foreground">
            {t('requireOpenShift')}
          </h2>
          <p id="require-open-shift-hint" className="text-sm text-muted-foreground mt-1">
            {t('requireOpenShiftHint')}
          </p>
        </div>
        <input
          id="require-open-shift"
          type="checkbox"
          aria-labelledby="require-open-shift-label"
          aria-describedby="require-open-shift-hint"
          className="size-5 shrink-0 disabled:cursor-not-allowed"
          disabled={!isAdmin}
          checked={requireOpenShift}
          onChange={async (e) => {
            if (!isAdmin) return;
            const value = e.target.checked;
            setRequireOpenShift(value);
            try {
              await api.put('/settings/require_open_shift', { value: String(value) });
            } catch {
              setRequireOpenShift(!value);
              toast.error(t('saveFailed'));
            }
          }}
        />
      </SettingsSectionCard>

      <SettingsSectionCard
        data-setting-section="one-shift-per-staff"
        className="flex items-center justify-between gap-4"
      >
        <div className="min-w-0">
          <h2 id="one-shift-per-staff-label" className="text-base font-semibold text-foreground">
            {t('oneShiftPerStaff')}
          </h2>
          <p id="one-shift-per-staff-hint" className="text-sm text-muted-foreground mt-1">
            {t('oneShiftPerStaffHint')}
          </p>
          <p className="text-xs text-muted-foreground mt-1">{t('oneShiftPerStaffReportsHint')}</p>
          <p className="text-xs text-amber-600 dark:text-amber-400 mt-2">
            {t('oneShiftPerStaffSharedDrawerWarning')}
          </p>
        </div>
        <input
          id="one-shift-per-staff"
          type="checkbox"
          aria-labelledby="one-shift-per-staff-label"
          aria-describedby="one-shift-per-staff-hint"
          className="size-5 shrink-0 disabled:cursor-not-allowed"
          disabled={!isAdmin}
          checked={oneShiftPerStaff}
          onChange={async (e) => {
            if (!isAdmin) return;
            const value = e.target.checked;
            setOneShiftPerStaff(value);
            try {
              await api.put('/settings/one_shift_per_staff', { value: String(value) });
            } catch (err: unknown) {
              setOneShiftPerStaff(!value);
              const status = (err as { response?: { status?: number } })?.response?.status;
              if (status === 409) {
                toast.error(t('oneShiftPerStaffDisableBlocked'));
              } else {
                toast.error(t('saveFailed'));
              }
            }
          }}
        />
      </SettingsSectionCard>

      <CashVarianceSettingsCard />

      {merges.length > 0 && (
        <SettingsSectionCard>
          <SettingsSectionHeader title={t('mergeHistory')} className="mb-3" />
          <div className="space-y-2 text-sm text-muted-foreground">
            {merges.map((entry) => (
              <p key={entry.id}>
                {entry.source_name} → {entry.target_name} · {entry.affected_payments} ·{' '}
                {formatDate(entry.merged_at)}
              </p>
            ))}
          </div>
        </SettingsSectionCard>
      )}
      <RemovalDialog target={removal} onClose={() => setRemoval(null)} onDone={() => void load()} />
    </SettingsTabShell>
  );
}
