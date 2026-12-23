'use client';

import { useState, type FormEvent } from 'react';
import { useTranslations } from 'use-intl';
import toast from 'react-hot-toast';
import api from '@/lib/api';
import { Button } from '@/components/ui/button';
import type { AiModelPrice } from '@shared/ai-usage';

const KINDS = ['openrouter', 'openai', 'openai-compatible', 'gemini', 'cloudflare', 'local'];
const EMPTY = {
  providerKind: 'openrouter',
  modelId: '',
  inputPerMillion: '',
  outputPerMillion: '',
  cachedInputPerMillion: '',
  imagePrice: '',
};

const show = (value: number | null, unknown: string) => (value === null ? unknown : String(value));

/** Prices in US dollars; provider-published prices are listed, an entered price overrides them. */
export function AiPriceEditor({
  prices,
  onChanged,
}: {
  prices: AiModelPrice[];
  onChanged: () => Promise<void>;
}) {
  const t = useTranslations('ai');
  const tCommon = useTranslations('common');
  const [form, setForm] = useState(EMPTY);
  const [busy, setBusy] = useState(false);
  const unknown = t('usageUnknown');

  const edit = (price: AiModelPrice) =>
    setForm({
      providerKind: price.providerKind,
      modelId: price.modelId,
      inputPerMillion: price.inputPerMillion === null ? '' : String(price.inputPerMillion),
      outputPerMillion: price.outputPerMillion === null ? '' : String(price.outputPerMillion),
      cachedInputPerMillion:
        price.cachedInputPerMillion === null ? '' : String(price.cachedInputPerMillion),
      imagePrice: price.imagePrice === null ? '' : String(price.imagePrice),
    });

  const save = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    try {
      await api.put('/ai/pricing', form);
      setForm(EMPTY);
      toast.success(t('usagePriceSaved'));
      await onChanged();
    } catch {
      toast.error(tCommon('saveFailed'));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (price: AiModelPrice) => {
    setBusy(true);
    try {
      await api.delete('/ai/pricing', {
        params: { providerKind: price.providerKind, modelId: price.modelId },
      });
      await onChanged();
    } catch {
      toast.error(tCommon('saveFailed'));
    } finally {
      setBusy(false);
    }
  };

  const field = (key: keyof typeof EMPTY, label: string) => (
    <label className="flex flex-col gap-1 text-xs text-muted-foreground">
      {label}
      <input
        data-testid={`ai-price-${key}`}
        className="min-h-11 rounded-lg border border-border bg-background px-3 text-sm text-foreground"
        inputMode="decimal"
        value={form[key]}
        onChange={(event) => setForm({ ...form, [key]: event.target.value })}
      />
    </label>
  );

  return (
    <div className="space-y-3 border-t border-border pt-4" data-testid="ai-price-editor">
      <div>
        <p className="text-sm font-medium text-foreground">{t('usagePricesTitle')}</p>
        <p className="text-xs text-muted-foreground">{t('usagePricesHint')}</p>
      </div>
      {prices.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t('usagePriceEmpty')}</p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-sm" data-testid="ai-price-table">
            <thead>
              <tr className="border-b border-border text-xs text-muted-foreground">
                <th className="py-2 pe-3 text-start font-medium">{t('usageByModel')}</th>
                <th className="px-3 text-end font-medium">{t('usagePriceInput')}</th>
                <th className="px-3 text-end font-medium">{t('usagePriceOutput')}</th>
                <th className="px-3 text-end font-medium">{t('usagePriceCached')}</th>
                <th className="px-3 text-end font-medium">{t('usagePriceImage')}</th>
                <th className="px-3 text-start font-medium">{t('usageSource')}</th>
                <th className="ps-3" />
              </tr>
            </thead>
            <tbody>
              {prices.map((price) => (
                <tr
                  key={`${price.providerKind}/${price.modelId}/${price.source}`}
                  className="border-b border-border/60"
                >
                  <td className="py-2 pe-3">{`${price.providerKind} / ${price.modelId}`}</td>
                  <td className="px-3 text-end tabular-nums">
                    {show(price.inputPerMillion, unknown)}
                  </td>
                  <td className="px-3 text-end tabular-nums">
                    {show(price.outputPerMillion, unknown)}
                  </td>
                  <td className="px-3 text-end tabular-nums">
                    {show(price.cachedInputPerMillion, unknown)}
                  </td>
                  <td className="px-3 text-end tabular-nums">{show(price.imagePrice, unknown)}</td>
                  <td className="px-3">
                    {price.source === 'manual' ? t('usageSourceManual') : t('usageSourceCatalogue')}
                  </td>
                  <td className="ps-3 text-end">
                    <Button
                      type="button"
                      variant="outline"
                      className="min-h-11"
                      disabled={busy}
                      onClick={() => edit(price)}
                    >
                      {t('usagePriceEdit')}
                    </Button>
                    {price.source === 'manual' && (
                      <Button
                        type="button"
                        variant="outline"
                        className="ms-2 min-h-11"
                        disabled={busy}
                        onClick={() => void remove(price)}
                      >
                        {t('usagePriceRemove')}
                      </Button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <form onSubmit={save} className="grid grid-cols-2 gap-3 md:grid-cols-6">
        <label className="flex flex-col gap-1 text-xs text-muted-foreground">
          {t('usageByProvider')}
          <select
            data-testid="ai-price-providerKind"
            className="min-h-11 rounded-lg border border-border bg-background px-3 text-sm text-foreground"
            value={form.providerKind}
            onChange={(event) => setForm({ ...form, providerKind: event.target.value })}
          >
            {KINDS.map((kind) => (
              <option key={kind} value={kind}>
                {kind}
              </option>
            ))}
          </select>
        </label>
        {field('modelId', t('usageByModel'))}
        {field('inputPerMillion', t('usagePriceInput'))}
        {field('outputPerMillion', t('usagePriceOutput'))}
        {field('cachedInputPerMillion', t('usagePriceCached'))}
        {field('imagePrice', t('usagePriceImage'))}
        <Button
          type="submit"
          className="min-h-11 md:col-span-2"
          disabled={busy || !form.modelId.trim()}
        >
          {t('usagePriceSave')}
        </Button>
      </form>
    </div>
  );
}
