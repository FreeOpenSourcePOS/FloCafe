'use client';

import { useCallback, useEffect, useState, type FormEvent } from 'react';
import axios from 'axios';
import toast from 'react-hot-toast';
import { useLocale, useTranslations } from 'use-intl';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { useCouponOffer } from '@/hooks/useCouponOffer';
import api from '@/lib/api';
import { copyTextToClipboard } from '@/lib/error-boundary';
import { escapeHtml, printHtmlInHiddenFrame } from '@/lib/printer/web-print';
import { useAuthStore } from '@/store/auth';
import { COUPON_BATCH_MAX, type Coupon, type IssuedCouponCode } from '@shared/coupons';

const PAGE = 50;

export function CouponCodesDialog({ coupon, onClose }: { coupon: Coupon; onClose: () => void }) {
  const t = useTranslations('coupons');
  const tCommon = useTranslations('common');
  const locale = useLocale();
  const store =
    useAuthStore((s) => s.currentTenant?.business_name) || tCommon('businessNameFallback');
  const { offer, conditions } = useCouponOffer();
  const [phones, setPhones] = useState('');
  const [batch, setBatch] = useState('');
  const [search, setSearch] = useState('');
  const [codes, setCodes] = useState<IssuedCouponCode[]>([]);
  const [total, setTotal] = useState(0);
  const [fresh, setFresh] = useState<IssuedCouponCode[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(
    async (offset: number) => {
      try {
        const { data } = await api.get<{ codes: IssuedCouponCode[]; total: number }>(
          `/coupons/${coupon.id}/codes`,
          { params: { search, limit: PAGE, offset } },
        );
        setCodes((current) => (offset === 0 ? data.codes : [...current, ...data.codes]));
        setTotal(data.total);
      } catch {
        toast.error(tCommon('somethingWrong'));
      }
    },
    [coupon.id, search, tCommon],
  );

  useEffect(() => {
    const timer = setTimeout(() => void load(0), search ? 250 : 0);
    return () => clearTimeout(timer);
  }, [load, search]);

  const messageFor = (code: string) =>
    [t('message', { store, offer: offer(coupon), code }), ...conditions(coupon)].join('\n');

  const copy = async (text: string) => {
    if (await copyTextToClipboard(text)) toast.success(t('copied'));
  };

  const issue = async (event: FormEvent, body: { phones: string[] } | { count: number }) => {
    event.preventDefault();
    event.stopPropagation();
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const { data } = await api.post<{ codes: IssuedCouponCode[]; skipped: number }>(
        `/coupons/${coupon.id}/codes`,
        body,
      );
      setFresh(data.codes);
      setNotice(
        [
          t('codesCreated', { count: data.codes.length }),
          ...(data.skipped > 0 ? [t('alreadyHaveOne', { count: data.skipped })] : []),
        ].join(' '),
      );
      setPhones('');
      setBatch('');
      await load(0);
    } catch (err) {
      const response = axios.isAxiosError(err) ? err.response?.data : null;
      setError(
        Array.isArray(response?.invalid)
          ? t('invalidNumbers', { numbers: response.invalid.join(', ') })
          : response?.code === 'invalid_count'
            ? t('batchLimit', { max: COUPON_BATCH_MAX })
            : tCommon('failedToSave'),
      );
    } finally {
      setBusy(false);
    }
  };

  const withdraw = async (code: IssuedCouponCode) => {
    setBusy(true);
    try {
      await api.delete(`/coupons/${coupon.id}/codes/${code.id}`);
      setFresh((current) => current.filter((entry) => entry.id !== code.id));
      await load(0);
    } catch {
      toast.error(tCommon('failedToSave'));
    } finally {
      setBusy(false);
    }
  };

  const print = () => {
    const terms = conditions(coupon).map(escapeHtml).join('<br>');
    const cards = fresh
      .map(
        (entry) => `<div class="card"><strong>${escapeHtml(store)}</strong><br>
          ${escapeHtml(offer(coupon))}<p>${escapeHtml(entry.code)}</p><small>${terms}</small></div>`,
      )
      .join('');
    void printHtmlInHiddenFrame(`<!DOCTYPE html><html lang="${locale}"><head><meta charset="utf-8">
      <style>body{font-family:sans-serif;display:grid;grid-template-columns:repeat(auto-fill,minmax(56mm,1fr));gap:4mm;margin:4mm}
      .card{border:1px dashed black;padding:4mm;text-align:center;break-inside:avoid}
      p{font:bold 16pt monospace;margin:3mm 0}</style></head><body>${cards}</body></html>`).catch(
      () => toast.error(tCommon('somethingWrong')),
    );
  };

  const numbers = phones
    .split(/[\n,;]+/)
    .map((phone) => phone.trim())
    .filter(Boolean);

  const statusLabel = {
    unused: t('statusUnused'),
    used: t('statusUsed'),
    withdrawn: t('statusWithdrawn'),
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="max-h-[90dvh] overflow-y-auto sm:max-w-2xl"
        aria-describedby={undefined}
      >
        <DialogTitle>{t('codesTitle', { name: coupon.name })}</DialogTitle>
        <div className="grid gap-4 sm:grid-cols-2">
          <form className="space-y-2" onSubmit={(event) => void issue(event, { phones: numbers })}>
            <label className="block text-sm">
              <span className="mb-1 block font-medium text-foreground">{t('forCustomers')}</span>
              <textarea
                rows={3}
                value={phones}
                onChange={(e) => setPhones(e.target.value)}
                placeholder={t('onePhonePerLine')}
                className="w-full rounded-md border border-input bg-transparent px-3 py-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50"
              />
            </label>
            <Button type="submit" size="sm" disabled={busy || numbers.length === 0}>
              {t('createCodes')}
            </Button>
          </form>
          <form
            className="space-y-2"
            onSubmit={(event) => void issue(event, { count: Number(batch) })}
          >
            <label className="block text-sm">
              <span className="mb-1 block font-medium text-foreground">{t('forAnyone')}</span>
              <Input
                type="number"
                min={1}
                max={COUPON_BATCH_MAX}
                step={1}
                value={batch}
                onChange={(e) => setBatch(e.target.value)}
                placeholder={t('numberOfCodes')}
              />
            </label>
            <p className="text-xs text-muted-foreground">{t('forAnyoneHint')}</p>
            <Button type="submit" size="sm" disabled={busy || !batch}>
              {t('createCodes')}
            </Button>
          </form>
        </div>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        {notice && (
          <div role="status" className="flex flex-wrap items-center gap-2 text-sm text-foreground">
            <span className="flex-1">{notice}</span>
            {fresh.length > 0 && (
              <>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => void copy(fresh.map((entry) => entry.code).join('\n'))}
                >
                  {t('copyCodes')}
                </Button>
                <Button type="button" size="sm" variant="outline" onClick={print}>
                  {tCommon('print')}
                </Button>
              </>
            )}
          </div>
        )}
        <Input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder={t('searchCodes')}
          aria-label={t('searchCodes')}
        />
        <ul className="divide-y divide-border">
          {codes.map((entry) => (
            <li key={entry.id} className="flex flex-wrap items-center gap-2 py-2 text-sm">
              <div className="min-w-40 flex-1">
                <p className="font-mono font-medium text-foreground">{entry.code}</p>
                <p className="text-xs text-muted-foreground">
                  {[
                    statusLabel[entry.status],
                    entry.customer_name,
                    entry.phone,
                    ...(entry.customer_name && !entry.marketing_consent ? [t('noConsent')] : []),
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </p>
              </div>
              {entry.status === 'unused' && (
                <>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => void copy(messageFor(entry.code))}
                  >
                    {t('copyMessage')}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => void withdraw(entry)}
                  >
                    {t('withdraw')}
                  </Button>
                </>
              )}
            </li>
          ))}
        </ul>
        {codes.length < total && (
          <Button type="button" variant="outline" onClick={() => void load(codes.length)}>
            {tCommon('loadMore')}
          </Button>
        )}
      </DialogContent>
    </Dialog>
  );
}
