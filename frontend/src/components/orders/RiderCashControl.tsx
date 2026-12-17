'use client';

import { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import { Banknote } from 'lucide-react';
import { useTranslations } from 'use-intl';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useCurrencyUnitAdapter } from '@/hooks/useCurrencyUnitAdapter';
import { useFormatCurrency } from '@/hooks/useFormatCurrency';
import api from '@/lib/api';
import { getCurrencyMinorUnitFactor } from '@/lib/countries';
import { displayAmountToCents } from '@/lib/money';
import { useAuthStore } from '@/store/auth';

interface RiderCash {
  eligible: boolean;
  amount_minor: number;
  paid_cash_minor: number;
  drawer_minor: number;
  recorded_only: boolean;
}

/** Cash a rider brought back for a delivery order; the backend moves the drawer by the difference. */
export default function RiderCashControl({ orderId }: { orderId: number }) {
  const t = useTranslations('partners');
  const tCommon = useTranslations('common');
  const formatCurrency = useFormatCurrency();
  const unitAdapter = useCurrencyUnitAdapter();
  const currency = useAuthStore((s) => s.currentTenant?.currency ?? '');
  const factor = getCurrencyMinorUnitFactor(currency);
  const [state, setState] = useState<RiderCash | null>(null);
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let alive = true;
    api
      .get(`/partners/orders/${orderId}/rider-cash`)
      .then(({ data }) => alive && setState(data))
      .catch(() => alive && setState(null));
    return () => {
      alive = false;
    };
  }, [orderId, open]);

  if (!state?.eligible) return null;
  const money = (minor: number) => formatCurrency(minor / factor);
  const cents = displayAmountToCents(amount, unitAdapter, factor);

  const toggle = () => {
    setAmount(state.amount_minor ? String(unitAdapter.toDisplay(state.amount_minor / factor)) : '');
    setOpen(!open);
  };

  const save = async () => {
    if (cents === null) return;
    setSaving(true);
    try {
      const { data } = await api.put(`/partners/orders/${orderId}/rider-cash`, {
        amount_minor: cents,
      });
      setState(data);
      setOpen(false);
      toast.success(t('riderCashInDrawer', { amount: money(data.drawer_minor) }));
    } catch (error) {
      const code = (error as { response?: { data?: { code?: string } } }).response?.data?.code;
      toast.error(
        t(
          code === 'cash_session_required'
            ? 'riderCashNoShift'
            : code === 'day_already_closed'
              ? 'riderCashDayClosed'
              : 'failed',
        ),
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <span className="inline-flex flex-wrap items-center gap-2" data-testid="rider-cash">
      <Button size="sm" variant="outline" onClick={toggle} aria-expanded={open}>
        <Banknote size={14} aria-hidden /> {t('riderCash')}
        {state.amount_minor > 0 ? ` · ${money(state.amount_minor)}` : ''}
      </Button>
      {open && (
        <form
          className="w-full space-y-2 rounded-lg border border-border bg-card p-2 text-xs"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <label className="flex flex-wrap items-center gap-2">
            {t('riderCashAmount')}
            <Input
              type="number"
              inputMode="decimal"
              min="0"
              step="any"
              className="h-11 w-32"
              value={amount}
              onChange={(event) => setAmount(event.target.value)}
            />
          </label>
          {state.paid_cash_minor > 0 && (
            <p className="text-muted-foreground">
              {t('riderCashAlreadyPaid', { amount: money(state.paid_cash_minor) })}
            </p>
          )}
          <p className="text-muted-foreground">
            {state.recorded_only
              ? t('riderCashNotPosted')
              : t('riderCashInDrawer', { amount: money(state.drawer_minor) })}
          </p>
          <Button type="submit" size="sm" disabled={saving || cents === null}>
            {tCommon('save')}
          </Button>
        </form>
      )}
    </span>
  );
}
