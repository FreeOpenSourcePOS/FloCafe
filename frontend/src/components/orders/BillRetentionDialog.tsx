'use client';

import { useEffect, useState, type FormEvent } from 'react';
import { useFormatter, useTranslations } from 'use-intl';
import { BILL_RETENTION_IMPACT_KEYS, type BillRetentionImpact } from '@shared/bill-retention';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import api from '@/lib/api';
import type { Bill } from '@/lib/types';

const PAGE_SIZE = 15;
type BillRow = Pick<Bill, 'id' | 'order_id' | 'bill_number' | 'total'>;
type Action = 'archive' | 'restore' | 'delete';

export function BillRetentionDialog({
  currency,
  onClose,
  onChanged,
}: {
  currency: string;
  onClose: () => void;
  onChanged: (orderId: number) => void;
}) {
  const t = useTranslations('orders');
  const common = useTranslations('common');
  const all = useTranslations();
  const format = useFormatter();
  const [archived, setArchived] = useState(false);
  const [number, setNumber] = useState('');
  const [query, setQuery] = useState('');
  const [offset, setOffset] = useState(0);
  const [version, setVersion] = useState(0);
  const [bills, setBills] = useState<BillRow[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [selected, setSelected] = useState<BillRow | null>(null);
  const [impact, setImpact] = useState<BillRetentionImpact | null>(null);
  const [action, setAction] = useState<Action>('archive');
  const [confirmation, setConfirmation] = useState('');
  const [reversePoints, setReversePoints] = useState(false);
  const [deactivateCustomer, setDeactivateCustomer] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    api
      .get('/bills', {
        params: { archived, number: query, offset, limit: PAGE_SIZE },
        signal: controller.signal,
      })
      .then(({ data }) => {
        setBills(data.bills);
        setHasMore(data.pagination.has_more);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [archived, query, offset, version]);

  useEffect(() => {
    if (!selected) return;
    const controller = new AbortController();
    api
      .get<BillRetentionImpact>(`/bills/${selected.id}/retention`, {
        signal: controller.signal,
      })
      .then(({ data }) => {
        setImpact(data);
        setAction(data.archived ? 'restore' : 'archive');
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      });
    return () => controller.abort();
  }, [selected]);

  function resetList(nextArchived: boolean, nextQuery: string, nextOffset: number) {
    if (archived === nextArchived && query === nextQuery && offset === nextOffset) return;
    setArchived(nextArchived);
    setQuery(nextQuery);
    setOffset(nextOffset);
    setLoading(true);
    setFailed(false);
  }

  function selectBill(bill: BillRow | null) {
    setSelected(bill);
    setImpact(null);
    setConfirmation('');
    setReversePoints(false);
    setDeactivateCustomer(false);
    setFailed(false);
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selected || !impact || saving) return;
    setSaving(true);
    setFailed(false);
    try {
      await api.post(`/bills/${selected.id}/retention`, {
        action,
        confirmation,
        reversePoints: action === 'archive' && reversePoints,
        deactivateCustomer: action !== 'restore' && deactivateCustomer,
      });
      onChanged(selected.order_id);
      selectBill(null);
      setOffset(0);
      setLoading(true);
      setVersion((previous) => previous + 1);
    } catch {
      setFailed(true);
    } finally {
      setSaving(false);
    }
  }

  const impactLabels = {
    billItems: all('receipt.item'),
    payments: all('receipt.payments'),
    refunds: all('dashboard.refunds'),
    loyalty: all('customer.loyalty'),
    prints: t('printHistory'),
    whatsApp: all('nav.whatsapp'),
    inventory: all('nav.inventory'),
    supplies: all('inventory.tabSupplies'),
  };
  const actionAllowed =
    impact &&
    (action === 'restore'
      ? impact.archived
      : action === 'archive'
        ? impact.canArchive
        : impact.canDelete && confirmation === selected?.bill_number);
  const canDeactivate =
    impact?.customer?.canDeactivate ||
    (action === 'archive' && reversePoints && impact?.customer?.canDeactivateAfterReversal);

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !saving) onClose();
      }}
    >
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-xl">
        <DialogTitle>{selected?.bill_number ?? t('manageBills')}</DialogTitle>
        <DialogDescription>
          {selected ? t('billRetentionHint') : t('manageBills')}
        </DialogDescription>
        {!selected ? (
          <div className="space-y-3">
            <div className="flex gap-2">
              <Button
                variant={archived ? 'outline' : 'default'}
                onClick={() => resetList(false, query, 0)}
              >
                {common('active')}
              </Button>
              <Button
                variant={archived ? 'default' : 'outline'}
                onClick={() => resetList(true, query, 0)}
              >
                {t('archivedBills')}
              </Button>
            </div>
            <form
              className="flex gap-2"
              onSubmit={(event) => {
                event.preventDefault();
                resetList(archived, number.trim(), 0);
              }}
            >
              <input
                className="min-w-0 flex-1 rounded-md border bg-background px-3"
                value={number}
                aria-label={all('receipt.billNumber')}
                placeholder={all('receipt.billNumber')}
                onChange={(event) => setNumber(event.target.value)}
              />
              <Button type="submit" variant="outline">
                {common('search')}
              </Button>
            </form>
            {loading ? (
              <p>{common('loading')}</p>
            ) : (
              <ul className="divide-y divide-border">
                {!bills.length && !failed && <li className="py-3">{common('noResults')}</li>}
                {bills.map((bill) => (
                  <li key={bill.id} className="py-0.5">
                    <button
                      className="flex w-full justify-between gap-3 rounded-md px-2.5 py-2 text-start hover:bg-muted transition-colors"
                      type="button"
                      onClick={() => selectBill(bill)}
                    >
                      <bdi>{bill.bill_number}</bdi>
                      <bdi>{format.number(bill.total, { style: 'currency', currency })}</bdi>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <div className="flex justify-between gap-2">
              {offset > 0 && (
                <Button
                  variant="outline"
                  onClick={() => resetList(archived, query, offset - PAGE_SIZE)}
                >
                  {common('back')}
                </Button>
              )}
              {hasMore && (
                <Button
                  variant="outline"
                  onClick={() => resetList(archived, query, offset + PAGE_SIZE)}
                >
                  {common('loadMore')}
                </Button>
              )}
            </div>
          </div>
        ) : (
          <form className="space-y-4" onSubmit={save}>
            {impact ? (
              <>
                <dl className="grid grid-cols-2 gap-x-4 gap-y-2 text-sm sm:grid-cols-4">
                  {BILL_RETENTION_IMPACT_KEYS.map((key) => (
                    <div key={key}>
                      <dt>{impactLabels[key]}</dt>
                      <dd className="font-semibold">{impact.counts[key]}</dd>
                    </div>
                  ))}
                </dl>
                <fieldset className="space-y-2">
                  {impact.archived && (
                    <label className="flex gap-2">
                      <input
                        type="radio"
                        checked={action === 'restore'}
                        onChange={() => setAction('restore')}
                      />
                      {common('restore')}
                    </label>
                  )}
                  {!impact.archived && (
                    <label className="flex gap-2">
                      <input
                        type="radio"
                        checked={action === 'archive'}
                        disabled={!impact.canArchive}
                        onChange={() => setAction('archive')}
                      />
                      {t('archiveBill')}
                    </label>
                  )}
                  <label className="flex gap-2">
                    <input
                      type="radio"
                      checked={action === 'delete'}
                      disabled={!impact.canDelete}
                      onChange={() => {
                        setAction('delete');
                        setDeactivateCustomer(false);
                      }}
                    />
                    {common('delete')}
                  </label>
                  <p className="text-sm text-muted-foreground">{t('deleteBillHint')}</p>
                </fieldset>
                <fieldset className="space-y-2" disabled={saving || action === 'restore'}>
                  {action === 'archive' && impact.reversiblePoints > 0 && (
                    <label className="flex gap-2">
                      <input
                        type="checkbox"
                        checked={reversePoints}
                        onChange={(event) => {
                          setReversePoints(event.target.checked);
                          if (!event.target.checked && !impact.customer?.canDeactivate)
                            setDeactivateCustomer(false);
                        }}
                      />
                      {common('remove')} · {all('print.pointsEarned')} ({impact.reversiblePoints})
                    </label>
                  )}
                  {impact.customer && (
                    <label className="flex gap-2">
                      <input
                        type="checkbox"
                        checked={deactivateCustomer}
                        disabled={!canDeactivate}
                        onChange={(event) => setDeactivateCustomer(event.target.checked)}
                      />
                      {all('staff.deactivate')} · {impact.customer.name}
                    </label>
                  )}
                </fieldset>
                {action === 'delete' && (
                  <label className="block space-y-1 text-sm">
                    <span>
                      {common('confirm')} · {all('receipt.billNumber')}
                    </span>
                    <input
                      className="w-full rounded-md border bg-background px-3 py-2"
                      dir="ltr"
                      placeholder={selected.bill_number}
                      value={confirmation}
                      onChange={(event) => setConfirmation(event.target.value)}
                    />
                  </label>
                )}
              </>
            ) : (
              !failed && <p>{common('loading')}</p>
            )}
            <div className="flex justify-between gap-2">
              <Button
                variant="outline"
                type="button"
                disabled={saving}
                onClick={() => selectBill(null)}
              >
                {common('back')}
              </Button>
              <Button
                type="submit"
                variant={action === 'delete' ? 'destructive' : 'default'}
                disabled={saving || !actionAllowed}
              >
                {action === 'delete'
                  ? common('delete')
                  : action === 'restore'
                    ? common('restore')
                    : t('archiveBill')}
              </Button>
            </div>
          </form>
        )}
        {failed && (
          <p role="alert" className="text-sm text-destructive">
            {common('failedToSave')}
          </p>
        )}
      </DialogContent>
    </Dialog>
  );
}
