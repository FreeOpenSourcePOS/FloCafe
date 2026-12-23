'use client';

import { useEffect, useState, type KeyboardEvent } from 'react';
import axios from 'axios';
import { Ticket } from 'lucide-react';
import { useTranslations } from 'use-intl';
import { Button } from '@/components/ui/button';
import { useCouponOffer } from '@/hooks/useCouponOffer';
import { useDiscountMessages } from '@/hooks/useDiscountMessages';
import { useFormatCurrency } from '@/hooks/useFormatCurrency';
import api from '@/lib/api';
import { normalizeCouponCode, type AvailableCoupon, type CouponRefusal } from '@shared/coupons';

/** A refusal decided on this screen, handled like one from the backend. */
export class CouponRefused extends Error {
  constructor(readonly refusal: CouponRefusal) {
    super(refusal);
  }
}

type Refusal = { code: string | null; shortfall: number | null };

function readRefusal(error: unknown): Refusal {
  if (error instanceof CouponRefused) return { code: error.refusal, shortfall: null };
  const body = axios.isAxiosError(error) ? error.response?.data : null;
  return { code: body?.display_code ?? null, shortfall: body?.coupon?.shortfall ?? null };
}

const looksLikePhone = (value: string) =>
  /^\+?[\d\s().-]+$/.test(value) && value.replace(/\D/g, '').length >= 6;

const INPUT_CLASS =
  'min-h-11 w-full min-w-0 flex-1 rounded-xl border border-border bg-card px-3 py-2 text-sm text-foreground outline-none transition-colors focus:border-brand focus:ring-2 focus:ring-brand/20 disabled:cursor-not-allowed disabled:bg-muted dark:border-white/10';

interface Props {
  applied: { code: string; amount: number } | null;
  /** The order's saved customer; their phone decides which coupons they may use. */
  customerId: number | string | null;
  subtotal: number;
  orderId?: number;
  disabled: boolean;
  /** Rejects with the refusal. `replace` confirms giving up a manual discount. */
  onApply: (code: string, phone: string | undefined, replace: boolean) => Promise<void>;
  onRemove: () => Promise<void> | void;
}

/** Takes a typed or scanned code, or a phone number to find the customer's own coupons. */
export function CouponEntry({
  applied,
  customerId,
  subtotal,
  orderId,
  disabled,
  onApply,
  onRemove,
}: Props) {
  const t = useTranslations('coupons');
  const tCommon = useTranslations('common');
  const messages = useDiscountMessages();
  const money = useFormatCurrency();
  const { offer, conditions } = useCouponOffer();
  const [entry, setEntry] = useState('');
  const [phone, setPhone] = useState('');
  const [phoneFor, setPhoneFor] = useState<string | null>(null);
  const [replaceWith, setReplaceWith] = useState<{ code: string; phone?: string } | null>(null);
  const [found, setFound] = useState<AvailableCoupon[]>([]);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const locked = disabled || busy;

  const describe = ({ code, shortfall }: Refusal): string => {
    if (code === 'coupon_minimum' && shortfall) {
      return t('addMore', { amount: money(shortfall) });
    }
    return (code && messages[code]) || tCommon('somethingWrong');
  };

  const lookUp = async (typed?: string): Promise<AvailableCoupon[]> => {
    const { data } = await api.post<{ coupons: AvailableCoupon[] }>('/coupons/available', {
      customer_id: customerId,
      phone: typed,
      subtotal,
      order_id: orderId,
    });
    return data?.coupons ?? [];
  };

  const showOwn = Boolean(customerId) && !applied;
  useEffect(() => {
    if (!showOwn) return;
    let cancelled = false;
    lookUp()
      .then((coupons) => {
        if (!cancelled) setFound(coupons);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- lookUp reads only these values
  }, [showOwn, customerId, orderId, subtotal]);

  const reset = () => {
    setEntry('');
    setPhone('');
    setPhoneFor(null);
    setReplaceWith(null);
    setFound([]);
    setMessage(null);
  };

  const apply = async (code: string, typedPhone?: string, replace = false) => {
    if (locked) return;
    setBusy(true);
    setMessage(null);
    try {
      await onApply(code, typedPhone, replace);
      reset();
    } catch (error) {
      const refusal = readRefusal(error);
      setReplaceWith(null);
      if (refusal.code === 'coupon_replaces_discount') {
        setReplaceWith({ code, phone: typedPhone });
      } else if (refusal.code === 'coupon_customer_required') {
        setPhoneFor(code);
      } else if (refusal.code === 'coupon_not_found' && looksLikePhone(code) && !customerId) {
        await lookUp(code)
          .then((coupons) => {
            setFound(coupons);
            setPhone(code);
            if (coupons.length === 0) setMessage(t('noneForPhone'));
          })
          .catch(() => setMessage(tCommon('somethingWrong')));
      } else {
        setMessage(describe(refusal));
      }
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    setBusy(true);
    setMessage(null);
    try {
      await onRemove();
    } catch (error) {
      setMessage(describe(readRefusal(error)));
    } finally {
      setBusy(false);
    }
  };

  const onEnter = (run: () => void) => (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
    event.preventDefault();
    if (!event.repeat) run();
  };

  const submitEntry = () => {
    const typed = entry.trim();
    if (typed) void apply(looksLikePhone(typed) ? typed : normalizeCouponCode(typed));
  };
  const submitPhone = () => {
    if (phoneFor && phone.trim()) void apply(phoneFor, phone.trim());
  };

  return (
    <section
      aria-label={t('title')}
      data-testid="coupon-entry"
      className="space-y-2 rounded-xl border border-border bg-muted/35 p-2.5 dark:border-white/10"
    >
      {applied ? (
        <>
          <div className="flex items-center gap-2 text-sm">
            <Ticket className="size-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
            <span className="min-w-0 flex-1 truncate font-semibold text-foreground">
              {applied.code}
            </span>
            <span className="font-semibold tabular-nums text-emerald-600 dark:text-emerald-400">
              − {money(applied.amount)}
            </span>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={locked}
              onClick={() => void remove()}
            >
              {tCommon('remove')}
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">{t('cannotCombine')}</p>
        </>
      ) : (
        <>
          <div className="flex gap-2">
            <input
              type="text"
              value={entry}
              disabled={locked}
              autoComplete="off"
              autoCapitalize="characters"
              spellCheck={false}
              onChange={(event) => setEntry(event.target.value)}
              onKeyDown={onEnter(submitEntry)}
              placeholder={customerId ? t('codeLabel') : t('codeOrPhone')}
              aria-label={customerId ? t('codeLabel') : t('codeOrPhone')}
              className={INPUT_CLASS}
            />
            <Button
              type="button"
              variant="outline"
              className="min-h-11 rounded-xl"
              disabled={locked || !entry.trim()}
              onClick={submitEntry}
            >
              {t('apply')}
            </Button>
          </div>
          {phoneFor && (
            <div className="space-y-1.5">
              <p className="text-xs text-foreground">{messages.coupon_customer_required}</p>
              <div className="flex gap-2">
                <input
                  type="tel"
                  value={phone}
                  disabled={locked}
                  autoFocus
                  onChange={(event) => setPhone(event.target.value)}
                  onKeyDown={onEnter(submitPhone)}
                  placeholder={t('customerPhone')}
                  aria-label={t('customerPhone')}
                  className={INPUT_CLASS}
                />
                <Button
                  type="button"
                  variant="outline"
                  className="min-h-11 rounded-xl"
                  disabled={locked || !phone.trim()}
                  onClick={submitPhone}
                >
                  {tCommon('continue')}
                </Button>
              </div>
            </div>
          )}
          {replaceWith && (
            <div
              role="alert"
              className="space-y-2 rounded-lg border border-amber-500/40 bg-amber-500/10 p-2 text-sm"
            >
              <p>{t('replaceManual', { code: replaceWith.code })}</p>
              <div className="flex gap-2">
                <Button
                  type="button"
                  size="sm"
                  disabled={locked}
                  onClick={() => void apply(replaceWith.code, replaceWith.phone, true)}
                >
                  {t('replace')}
                </Button>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => setReplaceWith(null)}
                >
                  {tCommon('cancel')}
                </Button>
              </div>
            </div>
          )}
          {found.length > 0 && (
            <ul aria-label={t('customerCoupons')} className="space-y-1.5">
              {found.map((coupon) => (
                <li
                  key={coupon.code}
                  className="flex items-center gap-2 rounded-lg border border-border bg-card px-2.5 py-1.5 text-xs dark:border-white/10"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block font-semibold text-foreground">
                      {coupon.name} · {offer(coupon)}
                    </span>
                    <span className="block text-muted-foreground">
                      {coupon.refusal
                        ? describe({ code: coupon.refusal, shortfall: coupon.shortfall })
                        : [coupon.code, ...conditions(coupon)].join(' · ')}
                    </span>
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    disabled={locked || coupon.refusal !== null}
                    aria-label={`${t('apply')} ${coupon.code}`}
                    onClick={() => void apply(coupon.code, phone.trim() || undefined)}
                  >
                    {t('apply')}
                  </Button>
                </li>
              ))}
            </ul>
          )}
          {message && (
            <p role="alert" className="text-xs font-medium text-destructive">
              {message}
            </p>
          )}
        </>
      )}
    </section>
  );
}
