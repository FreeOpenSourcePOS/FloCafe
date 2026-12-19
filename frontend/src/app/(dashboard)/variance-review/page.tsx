'use client';

import { useCallback, useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { useTranslations } from 'use-intl';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { DatePickerInput } from '@/components/ui/date-picker-input';
import { Select } from '@/components/ui/select';
import { useFormatCurrency } from '@/hooks/useFormatCurrency';
import { useFormatDate } from '@/hooks/useFormatDate';
import api from '@/lib/api';
import type { VarianceItem } from '@/lib/cash-variance';
import { getCurrencyMinorUnitFactor } from '@/lib/countries';
import { useAuthStore } from '@/store/auth';

type ReviewFilter = 'unreviewed' | 'all';

export default function VarianceReviewPage() {
  const t = useTranslations('cashVariance');
  const tCommon = useTranslations('common');
  const tDashboard = useTranslations('dashboard');
  const tExpenses = useTranslations('expenses');
  const tOrders = useTranslations('orders');
  const fmt = useFormatCurrency();
  const { formatDateTime } = useFormatDate();
  const tenant = useAuthStore((s) => s.currentTenant);
  const minorFactor = getCurrencyMinorUnitFactor(tenant?.currency || '');

  const [filter, setFilter] = useState<ReviewFilter>('unreviewed');
  const [staffId, setStaffId] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [roster, setRoster] = useState<Array<{ id: string; name: string }>>([]);
  const [items, setItems] = useState<VarianceItem[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [notes, setNotes] = useState<Record<number, string>>({});
  const [busyId, setBusyId] = useState<number | null>(null);

  useEffect(() => {
    api
      .get('/my-reports/staff')
      .then((res) => setRoster(res.data?.staff ?? []))
      .catch(() => setRoster([]));
  }, []);

  const load = useCallback(async () => {
    try {
      const { data } = await api.get('/cash-variances', {
        params: {
          limit: 200,
          ...(filter === 'unreviewed' ? { reviewed: 'false' } : {}),
          ...(staffId ? { staff_id: staffId } : {}),
          ...(from ? { from } : {}),
          ...(to ? { to } : {}),
        },
      });
      setItems(data.items ?? []);
      setFailed(false);
    } catch {
      setItems([]);
      setFailed(true);
    }
  }, [filter, staffId, from, to]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch on filter change
    void load();
  }, [load]);

  const review = async (item: VarianceItem) => {
    setBusyId(item.id);
    try {
      await api.post(`/cash-variances/${item.id}/review`, {
        note: notes[item.id]?.trim() || undefined,
      });
      window.dispatchEvent(new CustomEvent('flo-variance-reviewed'));
      await load();
    } catch {
      toast.error(tCommon('saveFailed'));
    } finally {
      setBusyId(null);
    }
  };

  const money = (cents: number) => fmt(cents / minorFactor);

  return (
    <div className="mx-auto max-w-5xl space-y-6 p-4 md:p-6">
      <h1 className="text-2xl font-semibold">{t('title')}</h1>
      <div className="flex flex-wrap items-end gap-2">
        <Select
          aria-label={tExpenses('status')}
          className="w-44"
          value={filter}
          onChange={(e) => setFilter(e.target.value as ReviewFilter)}
        >
          <option value="unreviewed">{t('unreviewed')}</option>
          <option value="all">{tOrders('all')}</option>
        </Select>
        <Select
          aria-label={t('allStaff')}
          className="w-48"
          value={staffId}
          onChange={(e) => setStaffId(e.target.value)}
        >
          <option value="">{t('allStaff')}</option>
          {roster.map((u) => (
            <option key={u.id} value={u.id}>
              {u.name}
            </option>
          ))}
        </Select>
        <DatePickerInput
          aria-label={tExpenses('from')}
          value={from}
          max={to || undefined}
          onChange={(e) => setFrom(e.target.value)}
        />
        <DatePickerInput
          aria-label={tExpenses('to')}
          value={to}
          min={from || undefined}
          onChange={(e) => setTo(e.target.value)}
        />
      </div>

      {failed ? (
        <p className="text-destructive text-sm">{t('loadFailed')}</p>
      ) : items === null ? (
        <p className="text-muted-foreground text-sm">{tCommon('loading')}</p>
      ) : items.length === 0 ? (
        <p className="text-muted-foreground text-sm">{t('empty')}</p>
      ) : (
        <ul className="space-y-3" data-testid="variance-review-list">
          {items.map((item) => (
            <Card key={item.id} className="gap-3 px-4 py-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="text-sm font-semibold">
                    {item.staff_name ?? item.closed_by_name ?? '—'}
                    {item.z_number !== null && (
                      <span className="text-muted-foreground ms-2 tabular-nums">
                        Z{item.z_number}
                      </span>
                    )}
                  </div>
                  <div className="text-muted-foreground text-xs">{item.business_date}</div>
                </div>
                <span
                  className={
                    item.kind === 'system_closed'
                      ? 'text-muted-foreground text-xs'
                      : 'text-destructive text-xs font-semibold'
                  }
                >
                  {item.kind === 'system_closed'
                    ? t('systemClosed')
                    : t(item.variance_flag === 'over' ? 'flagOver' : 'flagShort')}
                </span>
              </div>
              <dl className="grid grid-cols-3 gap-2 text-sm">
                <div>
                  <dt className="text-muted-foreground text-xs">{tDashboard('expectedCash')}</dt>
                  <dd className="tabular-nums">{money(item.expected_cash_cents)}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground text-xs">{tDashboard('countedCash')}</dt>
                  <dd className="tabular-nums">{money(item.counted_cash_cents)}</dd>
                </div>
                <div>
                  <dt className="text-muted-foreground text-xs">{tDashboard('variance')}</dt>
                  <dd className="text-destructive tabular-nums">{money(item.variance_cents)}</dd>
                </div>
              </dl>
              {item.notes && <p className="text-sm whitespace-pre-wrap">{item.notes}</p>}
              {item.review ? (
                <p className="text-muted-foreground text-xs">
                  {t('reviewedBy', { name: item.review.reviewed_by_name ?? '—' })} ·{' '}
                  {formatDateTime(item.review.reviewed_at)}
                  {item.review.note ? ` · ${item.review.note}` : ''}
                </p>
              ) : (
                <div className="flex flex-wrap items-end gap-2">
                  <input
                    aria-label={t('reviewNote')}
                    placeholder={t('reviewNote')}
                    maxLength={500}
                    value={notes[item.id] ?? ''}
                    onChange={(e) => setNotes((prev) => ({ ...prev, [item.id]: e.target.value }))}
                    className="min-w-0 flex-1 rounded-lg border border-border bg-card px-3 py-2 text-sm"
                  />
                  <Button size="sm" disabled={busyId === item.id} onClick={() => void review(item)}>
                    {t('markReviewed')}
                  </Button>
                </div>
              )}
            </Card>
          ))}
        </ul>
      )}
    </div>
  );
}
