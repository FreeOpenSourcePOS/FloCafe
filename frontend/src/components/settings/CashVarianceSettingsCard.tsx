'use client';

import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { Button } from '@/components/ui/button';
import { useFormatCurrency } from '@/hooks/useFormatCurrency';
import api from '@/lib/api';
import { getCurrencyMinorUnitFactor } from '@/lib/countries';
import { useAuthStore } from '@/store/auth';
import {
  SettingsControlRow,
  SettingsSectionCard,
  SettingsSectionHeader,
} from './SettingsSectionCard';

type Notice = { enabled: boolean; onlyFlagged: boolean; recipientPhone: string };

/** Owner-only: variance tolerance and the shift-close message to the owner. */
export function CashVarianceSettingsCard() {
  const tenant = useAuthStore((st) => st.currentTenant);
  const minorFactor = getCurrencyMinorUnitFactor(tenant?.currency || '');
  const isOwner = tenant?.role === 'owner';
  const t = useTranslations('cashVariance');
  const tCommon = useTranslations('common');
  const fmt = useFormatCurrency();
  const [tolerance, setTolerance] = useState('');
  const [notice, setNotice] = useState<Notice | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!isOwner) return;
    let cancelled = false;
    api
      .get('/cash-variances/settings')
      .then(({ data }) => {
        if (cancelled) return;
        setTolerance(
          data.tolerance_cents === null ? '' : String(data.tolerance_cents / minorFactor),
        );
        setNotice(data.shift_notice as Notice);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [minorFactor, isOwner]);

  const save = async (body: {
    tolerance_cents?: number | null;
    shift_notice?: Partial<Notice>;
  }) => {
    setBusy(true);
    try {
      const { data } = await api.put('/cash-variances/settings', body);
      setNotice(data.shift_notice as Notice);
      toast.success(t('saved'));
    } catch (err: unknown) {
      const message = (err as { response?: { data?: { error?: unknown } } })?.response?.data?.error;
      toast.error(typeof message === 'string' ? message : tCommon('saveFailed'));
    } finally {
      setBusy(false);
    }
  };

  if (!notice) return null;
  const parsed = tolerance.trim() === '' ? null : Math.round(Number(tolerance) * minorFactor);
  const invalid = parsed !== null && (!Number.isFinite(parsed) || parsed < 0);

  return (
    <SettingsSectionCard data-setting-section="cash-variance" className="space-y-4">
      <SettingsSectionHeader title={t('tolerance')} description={t('toleranceHint')} />
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          if (!invalid) void save({ tolerance_cents: parsed });
        }}
      >
        <input
          type="number"
          min="0"
          step="any"
          inputMode="decimal"
          data-testid="cash-variance-tolerance"
          aria-label={t('tolerance')}
          value={tolerance}
          onChange={(event) => setTolerance(event.target.value)}
          className="w-40 rounded-lg border border-border bg-card px-3 py-2 text-foreground"
        />
        <Button type="submit" size="sm" disabled={busy || invalid}>
          {tCommon('save')}
        </Button>
        {parsed !== null && !invalid && (
          <span className="text-xs text-muted-foreground">{fmt(parsed / minorFactor)}</span>
        )}
      </form>
      <SettingsControlRow
        title={t('noticeEnabled')}
        description={t('noticeHint')}
        control={
          <input
            type="checkbox"
            className="h-5 w-5"
            aria-label={t('noticeEnabled')}
            disabled={busy || (!notice.enabled && !notice.recipientPhone)}
            checked={notice.enabled}
            onChange={(event) => void save({ shift_notice: { enabled: event.target.checked } })}
          />
        }
      />
      <SettingsControlRow
        title={t('noticeOnlyFlagged')}
        control={
          <input
            type="checkbox"
            className="h-5 w-5"
            aria-label={t('noticeOnlyFlagged')}
            disabled={busy || !notice.enabled}
            checked={notice.onlyFlagged}
            onChange={(event) => void save({ shift_notice: { onlyFlagged: event.target.checked } })}
          />
        }
      />
      <form
        className="flex flex-wrap items-end gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          const phone = String(new FormData(event.currentTarget).get('phone') ?? '').trim();
          void save({ shift_notice: { recipientPhone: phone } });
        }}
      >
        <label className="text-sm text-muted-foreground" htmlFor="shift-notice-phone">
          {t('noticeRecipient')}
        </label>
        <input
          id="shift-notice-phone"
          name="phone"
          type="tel"
          key={notice.recipientPhone}
          defaultValue={notice.recipientPhone}
          placeholder="+919876543210"
          className="w-56 rounded-lg border border-border bg-card px-3 py-2 text-foreground"
        />
        <Button type="submit" size="sm" disabled={busy}>
          {tCommon('save')}
        </Button>
      </form>
    </SettingsSectionCard>
  );
}
