'use client';

import { useState } from 'react';
import { useTranslations } from 'use-intl';
import {
  ORDER_TYPES,
  orderTypeIcons,
  orderTypeLabelKeys,
  type OrderType,
} from '@/lib/pos-order-types';
import { serviceModelFor, type DineInPay } from '@/lib/setup-service-model';
import { cn } from '@/lib/utils';

const PAY_OPTIONS = [
  { value: 'first', label: 'dineInPayFirst', desc: 'dineInPayFirstDesc' },
  { value: 'after', label: 'dineInPayAfter', desc: 'dineInPayAfterDesc' },
] as const;

/** Held by the wizard page, so Back and forward keep the answers. */
export function useOrderTypeAnswers() {
  const [enabled, setEnabled] = useState<OrderType[]>(['dine_in', 'takeaway']);
  const [preferred, setPreferred] = useState<OrderType>('dine_in');
  const [dineInPay, setDineInPay] = useState<DineInPay>('first');

  const toggle = (type: OrderType, on: boolean) => {
    const next = ORDER_TYPES.filter((o) => (o === type ? on : enabled.includes(o)));
    if (next.length === 0) return;
    setEnabled(next);
    if (!next.includes(preferred)) setPreferred(next[0]);
  };

  return {
    orderTypes: { enabled, default: preferred },
    serviceModel: serviceModelFor(enabled, dineInPay),
    dineInPay,
    setDineInPay,
    setDefault: setPreferred,
    toggle,
  };
}

const choiceClass = (selected: boolean) =>
  cn(
    'flex min-h-11 cursor-pointer items-center gap-3 rounded-xl border-2 px-4 py-2 text-start focus-within:ring-2 focus-within:ring-brand',
    selected ? 'border-brand bg-brand/5' : 'border-border',
  );

export function OrderTypesStep({ answers }: { answers: ReturnType<typeof useOrderTypeAnswers> }) {
  const t = useTranslations('setup');
  const tPos = useTranslations('pos');
  const tSettings = useTranslations('settings');
  const { enabled, default: defaultType } = answers.orderTypes;

  return (
    <div className="space-y-6" data-testid="setup-order-types">
      <fieldset className="min-w-0 space-y-4">
        <legend className="w-full text-center">
          <h2 className="text-xl font-semibold">{t('flowTitle')}</h2>
        </legend>
        <p className="text-center text-sm text-muted-foreground">{t('flowSubtitle')}</p>
        <div className="grid gap-2 sm:grid-cols-2">
          {ORDER_TYPES.map((type) => {
            const Icon = orderTypeIcons[type];
            const on = enabled.includes(type);
            return (
              <label key={type} className={choiceClass(on)}>
                <input
                  type="checkbox"
                  data-testid={`setup-order-type-${type}`}
                  checked={on}
                  // The POS always needs one type.
                  disabled={on && enabled.length === 1}
                  onChange={(e) => answers.toggle(type, e.target.checked)}
                  className="size-5 shrink-0 accent-brand"
                />
                <Icon className="size-5 shrink-0 text-muted-foreground" aria-hidden="true" />
                <span className="min-w-0 font-medium">{tPos(orderTypeLabelKeys[type])}</span>
              </label>
            );
          })}
        </div>
      </fieldset>

      {enabled.includes('dine_in') && (
        <fieldset className="min-w-0 space-y-2">
          <legend className="mb-2 text-sm font-medium">{t('dineInPayTitle')}</legend>
          {PAY_OPTIONS.map((option) => (
            <label key={option.value} className={choiceClass(answers.dineInPay === option.value)}>
              <input
                type="radio"
                name="setup-dine-in-pay"
                data-testid={`setup-dine-in-pay-${option.value}`}
                checked={answers.dineInPay === option.value}
                onChange={() => answers.setDineInPay(option.value)}
                className="size-5 shrink-0 accent-brand"
              />
              <span className="min-w-0">
                <span className="block font-medium">{t(option.label)}</span>
                <span className="block text-xs text-muted-foreground">{t(option.desc)}</span>
              </span>
            </label>
          ))}
          {answers.dineInPay === 'after' && enabled.length > 1 && (
            <p className="text-xs text-muted-foreground">{t('dineInPayAfterOthers')}</p>
          )}
        </fieldset>
      )}

      {enabled.length > 1 && (
        <div className="space-y-2">
          <label htmlFor="setup-default-order-type" className="block text-sm font-medium">
            {tSettings('defaultOrderType')}
          </label>
          <select
            id="setup-default-order-type"
            data-testid="setup-default-order-type"
            value={defaultType}
            onChange={(e) => answers.setDefault(e.target.value as OrderType)}
            className="min-h-11 w-full rounded-lg border border-border bg-card px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-brand"
          >
            {enabled.map((type) => (
              <option key={type} value={type}>
                {tPos(orderTypeLabelKeys[type])}
              </option>
            ))}
          </select>
        </div>
      )}
    </div>
  );
}
