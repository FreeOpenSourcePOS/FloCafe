'use client';

import { useState, type FormEvent, type ReactNode } from 'react';
import axios from 'axios';
import { useTranslations } from 'use-intl';
import { Button } from '@/components/ui/button';
import CurrencyAmountInput from '@/components/ui/CurrencyAmountInput';
import { DatePickerInput } from '@/components/ui/date-picker-input';
import { Dialog, DialogContent, DialogFooter, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { useAmountFormat } from '@/hooks/useAmountFormat';
import api from '@/lib/api';
import { COUPON_CODE_MAX, normalizeCouponCode, type Coupon } from '@shared/coupons';

const FIELD_CLASS =
  'h-9 w-full rounded-md border border-input bg-transparent px-3 py-1 text-sm outline-none focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/50';

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="block text-sm">
      <span className="mb-1 block font-medium text-foreground">{label}</span>
      {children}
    </label>
  );
}

const count = (value: string) => (value.trim() === '' ? null : Number(value));

export function CouponFormDialog({
  coupon,
  onClose,
  onSaved,
}: {
  coupon: Coupon | null;
  onClose: () => void;
  /** `openCodes` is set for a new coupon that still needs codes to hand out. */
  onSaved: (coupon: Coupon, openCodes: boolean) => void;
}) {
  const t = useTranslations('coupons');
  const tCommon = useTranslations('common');
  const tPos = useTranslations('pos');
  const format = useAmountFormat();
  const [name, setName] = useState(coupon?.name ?? '');
  const [type, setType] = useState(coupon?.discount_type ?? 'percentage');
  const [value, setValue] = useState<number | ''>(coupon?.value ?? '');
  const [maxDiscount, setMaxDiscount] = useState<number | ''>(coupon?.max_discount ?? '');
  const [minSubtotal, setMinSubtotal] = useState<number | ''>(coupon?.min_subtotal || '');
  const [startsOn, setStartsOn] = useState(coupon?.starts_on ?? '');
  const [endsOn, setEndsOn] = useState(coupon?.ends_on ?? '');
  const [totalLimit, setTotalLimit] = useState(String(coupon?.total_limit ?? ''));
  const [customerLimit, setCustomerLimit] = useState(String(coupon?.per_customer_limit ?? ''));
  const [shared, setShared] = useState(false);
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const save = async (event: FormEvent) => {
    event.preventDefault();
    // The settings page is itself a form; this one must not submit it.
    event.stopPropagation();
    if (saving) return;
    setSaving(true);
    setError(null);
    const body = {
      name,
      discount_type: type,
      value: value === '' ? null : value,
      max_discount: type === 'percentage' && maxDiscount !== '' ? maxDiscount : null,
      min_subtotal: minSubtotal === '' ? 0 : minSubtotal,
      starts_on: startsOn || null,
      ends_on: endsOn || null,
      total_limit: count(totalLimit),
      per_customer_limit: count(customerLimit),
    };
    try {
      const { data } = coupon
        ? await api.put<Coupon>(`/coupons/${coupon.id}`, body)
        : await api.post<Coupon>('/coupons', { ...body, shared, code });
      onSaved(data, !coupon && !shared);
    } catch (err) {
      const reason = axios.isAxiosError(err) ? err.response?.data?.code : null;
      setError(
        reason === 'code_taken'
          ? t('codeTaken')
          : reason === 'invalid_code'
            ? t('codeInvalid')
            : axios.isAxiosError(err) && err.response?.status === 400
              ? t('checkDetails')
              : tCommon('failedToSave'),
      );
      setSaving(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="max-h-[90dvh] overflow-y-auto sm:max-w-xl"
        aria-describedby={undefined}
      >
        <DialogTitle>{coupon ? t('edit') : t('new')}</DialogTitle>
        <form onSubmit={(event) => void save(event)} className="space-y-4">
          <Field label={t('name')}>
            <Input
              value={name}
              required
              maxLength={80}
              autoFocus
              onChange={(e) => setName(e.target.value)}
            />
          </Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={t('discountType')}>
              <select
                value={type}
                onChange={(e) => {
                  setType(e.target.value as typeof type);
                  setValue('');
                }}
                className={FIELD_CLASS}
              >
                <option value="percentage">{tPos('percentage')}</option>
                <option value="amount">{tPos('flatAmount')}</option>
              </select>
            </Field>
            {type === 'percentage' ? (
              <>
                <Field label={t('percent')}>
                  <Input
                    type="number"
                    required
                    min={0.01}
                    max={100}
                    step="any"
                    value={value}
                    onChange={(e) => setValue(e.target.value === '' ? '' : Number(e.target.value))}
                  />
                </Field>
                <Field label={t('maxDiscount')}>
                  <CurrencyAmountInput
                    value={maxDiscount}
                    onValueChange={setMaxDiscount}
                    format={format}
                    className={FIELD_CLASS}
                  />
                </Field>
              </>
            ) : (
              <Field label={tCommon('amount')}>
                <CurrencyAmountInput
                  value={value}
                  onValueChange={setValue}
                  format={format}
                  required
                  className={FIELD_CLASS}
                />
              </Field>
            )}
            <Field label={t('minSubtotal')}>
              <CurrencyAmountInput
                value={minSubtotal}
                onValueChange={setMinSubtotal}
                format={format}
                className={FIELD_CLASS}
              />
            </Field>
            <Field label={t('startsOn')}>
              <DatePickerInput value={startsOn} onChange={(e) => setStartsOn(e.target.value)} />
            </Field>
            <Field label={t('endsOn')}>
              <DatePickerInput
                value={endsOn}
                min={startsOn || undefined}
                onChange={(e) => setEndsOn(e.target.value)}
              />
            </Field>
            <Field label={t('totalLimit')}>
              <Input
                type="number"
                min={1}
                step={1}
                value={totalLimit}
                onChange={(e) => setTotalLimit(e.target.value)}
              />
            </Field>
            <Field label={t('customerLimit')}>
              <Input
                type="number"
                min={1}
                step={1}
                value={customerLimit}
                onChange={(e) => setCustomerLimit(e.target.value)}
              />
            </Field>
          </div>
          <p className="text-xs text-muted-foreground">{t('emptyMeansNoLimit')}</p>
          {!coupon && (
            <fieldset className="space-y-2 text-sm">
              <legend className="mb-1 font-medium text-foreground">{t('whoCanUse')}</legend>
              <label className="flex items-center gap-2">
                <input
                  type="radio"
                  name="coupon-codes"
                  checked={!shared}
                  onChange={() => setShared(false)}
                />
                {t('separateCodes')}
              </label>
              <label className="flex items-center gap-2">
                <input
                  type="radio"
                  name="coupon-codes"
                  checked={shared}
                  onChange={() => setShared(true)}
                />
                {t('oneCode')}
              </label>
              {shared && (
                <Input
                  value={code}
                  maxLength={COUPON_CODE_MAX}
                  aria-label={t('code')}
                  placeholder={t('codeGenerated')}
                  onChange={(e) => setCode(normalizeCouponCode(e.target.value))}
                />
              )}
            </fieldset>
          )}
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              {tCommon('cancel')}
            </Button>
            <Button type="submit" disabled={saving}>
              {saving ? tCommon('saving') : tCommon('save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
