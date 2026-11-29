'use client';

import { useEffect, useState } from 'react';
import { useFormatter, useTranslations } from 'use-intl';
import {
  MERCHANT_TEMPLATE_BLOCK_KINDS,
  MERCHANT_TEMPLATE_FORMAT,
  MERCHANT_TEMPLATE_LABEL_FIELDS,
  MERCHANT_TEMPLATE_SCHEMA_VERSION,
  type MerchantPrintTemplatePayload,
  type MerchantTemplateBlockKind,
  type MerchantTemplateBlockSpec,
} from '@print/merchant-template';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog';
import api from '@/lib/api';

export type InvoiceDesign = {
  id: string;
  name: string;
  origin: 'created' | 'imported' | 'cloned';
  status: 'draft' | 'active' | 'archived';
};

type BlockKind = MerchantTemplateBlockKind;

const BLOCK_LABELS = {
  'business-header': 'settings.businessName',
  'document-meta': 'print.invoiceTitle',
  customer: 'print.customerDetails',
  'item-table': 'receipt.item',
  totals: 'receipt.grandTotal',
  'tax-breakdown': 'receipt.taxDetails',
  payments: 'receipt.payments',
  message: 'settings.footerMessage',
} as const satisfies Record<BlockKind, string>;

const LABEL_KEYS = {
  title: 'print.invoiceTitle',
  invoiceNumber: 'print.invoiceNumber',
  item: 'receipt.item',
  quantity: 'receipt.qty',
  amount: 'receipt.amount',
  note: 'print.note',
  subtotal: 'common.subtotal',
  discount: 'common.discount',
  tax: 'common.tax',
  grandTotal: 'receipt.grandTotal',
  pointsRedeemed: 'print.pointsRedeemed',
  pointsEarned: 'print.pointsEarned',
  pointsBalance: 'print.pointsBalance',
  reprintBanner: 'receipt.reprint',
  onlineOrderBanner: 'receipt.onlineOrder',
  thankYou: 'receipt.thankYou',
} as const;

function labelKey(key: string) {
  return LABEL_KEYS[key as keyof typeof LABEL_KEYS];
}

const REQUIRED_BLOCKS: readonly BlockKind[] = [
  'business-header',
  'document-meta',
  'item-table',
  'totals',
  'tax-breakdown',
];

const INITIAL_BLOCKS: readonly MerchantTemplateBlockSpec[] = [
  'business-header',
  'document-meta',
  'customer',
  'item-table',
  'tax-breakdown',
  'totals',
  'payments',
  'message',
].map((kind) => ({ kind: kind as BlockKind }));

function editableBlocks(blocks: readonly MerchantTemplateBlockSpec[]) {
  const existing = new Set(blocks.map(({ kind }) => kind));
  return [
    ...blocks.map((block) =>
      REQUIRED_BLOCKS.includes(block.kind) ? { ...block, visible: true } : block,
    ),
    ...MERCHANT_TEMPLATE_BLOCK_KINDS.filter((kind) => !existing.has(kind)).map((kind) => ({
      kind,
      visible: REQUIRED_BLOCKS.includes(kind),
    })),
  ];
}

export function InvoiceDesigner({
  businessName,
  currency,
  onClose,
  onChanged,
}: {
  businessName: string;
  currency: string;
  onClose: () => void;
  onChanged: (template: InvoiceDesign) => void;
}) {
  const t = useTranslations();
  const format = useFormatter();
  const [templates, setTemplates] = useState<InvoiceDesign[]>([]);
  const [selected, setSelected] = useState<InvoiceDesign | null>(null);
  const [name, setName] = useState('');
  const [blocks, setBlocks] = useState(INITIAL_BLOCKS);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    api
      .get<{ templates: InvoiceDesign[] }>('/print-templates', {
        signal: controller.signal,
        timeout: 10_000,
      })
      .then(({ data }) => {
        setTemplates((current) => {
          const currentIds = new Set(current.map(({ id }) => id));
          return [...data.templates.filter(({ id }) => !currentIds.has(id)), ...current];
        });
      })
      .catch(() => {
        if (!controller.signal.aborted) setFailed(true);
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, []);

  async function load(id: string) {
    const template = templates.find((row) => row.id === id);
    setFailed(false);
    if (!template) {
      setSelected(null);
      setName('');
      setBlocks(INITIAL_BLOCKS);
      return;
    }
    setBusy(true);
    try {
      const { data } = await api.get<{ payload: MerchantPrintTemplatePayload }>(
        `/print-templates/${template.id}/payload`,
      );
      setSelected(template);
      setName(template.name);
      setBlocks(editableBlocks(data.payload.blocks));
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  function updateBlocks(next: readonly MerchantTemplateBlockSpec[]) {
    setBlocks(next);
    setDirty(true);
  }

  function updateBlock(index: number, next: MerchantTemplateBlockSpec) {
    updateBlocks(blocks.map((block, i) => (i === index ? next : block)));
  }

  function move(index: number, difference: -1 | 1) {
    const next = [...blocks];
    const destination = index + difference;
    [next[index], next[destination]] = [next[destination], next[index]];
    updateBlocks(next);
  }

  async function save(activate = false) {
    setBusy(true);
    setFailed(false);
    try {
      const payload: MerchantPrintTemplatePayload = {
        format: MERCHANT_TEMPLATE_FORMAT,
        schemaVersion: MERCHANT_TEMPLATE_SCHEMA_VERSION,
        documentType: 'receipt',
        blocks,
      };
      const { data } =
        activate && selected
          ? await api.post<{ template: InvoiceDesign }>(`/print-templates/${selected.id}/activate`)
          : selected
            ? await api.put<{ template: InvoiceDesign }>(`/print-templates/${selected.id}`, {
                name,
                payload,
              })
            : await api.post<{ template: InvoiceDesign }>('/print-templates', { name, payload });
      const template = data.template;
      setSelected(template);
      setName(template.name);
      setDirty(false);
      setTemplates((rows) => [...rows.filter((row) => row.id !== template.id), template]);
      onChanged(template);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  const price = (amount: number) => format.number(amount, { style: 'currency', currency });
  function preview(block: MerchantTemplateBlockSpec) {
    const label = (key: string) => block.labels?.[key] || t(labelKey(key));
    const row = (title: string, value: string) => (
      <div className="flex justify-between gap-2">
        <span>{title}</span>
        <bdi>{value}</bdi>
      </div>
    );
    switch (block.kind) {
      case 'business-header':
        return (
          <p className="text-center font-bold">
            {businessName || t('common.businessNameFallback')}
          </p>
        );
      case 'document-meta':
        return (
          <>
            <p className="text-center font-bold">{label('title')}</p>
            {row(label('invoiceNumber'), 'INV-0001')}
          </>
        );
      case 'customer':
        return row(t('print.customerShort'), 'Avery Lee');
      case 'item-table':
        return (
          <>
            {row(`${label('item')} × ${label('quantity')}`, label('amount'))}
            {row('Coffee × 2', price(10))}
          </>
        );
      case 'tax-breakdown':
        return row(t('receipt.totalTax'), price(1));
      case 'totals':
        return (
          <>
            {row(label('subtotal'), price(10))}
            {row(label('tax'), price(1))}
            <strong>{row(label('grandTotal'), price(11))}</strong>
          </>
        );
      case 'payments':
        return row(t('receipt.payments'), price(11));
      case 'message':
        return <p className="text-center">{label('thankYou')}</p>;
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose();
      }}
    >
      <DialogContent className="max-h-[90dvh] overflow-y-auto sm:max-w-4xl">
        <DialogTitle>{t('settings.invoiceDesigner')}</DialogTitle>
        <DialogDescription>{t('settings.invoiceDesignerHint')}</DialogDescription>
        <div className="grid gap-5 md:grid-cols-[1fr_15rem]">
          <div className="space-y-3">
            <label className="block text-sm">
              {t('settings.billTemplate')}
              <select
                className="mt-1 w-full rounded-md border bg-background px-2 py-2"
                value={selected?.id ?? ''}
                disabled={loading || busy || dirty}
                onChange={(event) => void load(event.target.value)}
              >
                <option value="">{t('common.create')}</option>
                {templates
                  .filter(({ status }) => status !== 'archived')
                  .map((template) => (
                    <option key={template.id} value={template.id}>
                      {template.name}
                    </option>
                  ))}
              </select>
            </label>
            <label className="block text-sm">
              {t('settings.name')}
              <input
                className="mt-1 w-full rounded-md border bg-background px-2 py-2"
                value={name}
                maxLength={80}
                disabled={busy}
                onChange={(event) => {
                  setName(event.target.value);
                  setDirty(true);
                }}
              />
            </label>
            <ol className="space-y-2">
              {blocks.map((block, index) => {
                const title = t(BLOCK_LABELS[block.kind]);
                return (
                  <li key={block.kind} className="space-y-2 rounded-md border p-3">
                    <div className="flex items-center gap-2">
                      <label className="flex flex-1 items-center gap-2 font-semibold">
                        <input
                          type="checkbox"
                          checked={block.visible !== false}
                          disabled={busy || REQUIRED_BLOCKS.includes(block.kind)}
                          onChange={(event) =>
                            updateBlock(index, { ...block, visible: event.target.checked })
                          }
                        />
                        {title}
                      </label>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        aria-label={`${title} ↑`}
                        disabled={busy || index === 0}
                        onClick={() => move(index, -1)}
                      >
                        ↑
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        aria-label={`${title} ↓`}
                        disabled={busy || index === blocks.length - 1}
                        onClick={() => move(index, 1)}
                      >
                        ↓
                      </Button>
                    </div>
                    {block.visible !== false &&
                      MERCHANT_TEMPLATE_LABEL_FIELDS[block.kind].length > 0 && (
                        <div className="grid gap-2 sm:grid-cols-2">
                          {MERCHANT_TEMPLATE_LABEL_FIELDS[block.kind].map((key) => (
                            <label className="text-xs" key={key}>
                              {t(labelKey(key))}
                              <input
                                className="mt-1 w-full rounded border bg-background px-2 py-1"
                                value={block.labels?.[key] ?? ''}
                                disabled={busy}
                                maxLength={120}
                                onChange={(event) => {
                                  const labels = { ...block.labels };
                                  const value = event.target.value;
                                  if (value.trim()) labels[key] = value;
                                  else delete labels[key];
                                  updateBlock(index, { ...block, labels });
                                }}
                              />
                            </label>
                          ))}
                        </div>
                      )}
                  </li>
                );
              })}
            </ol>
          </div>
          <aside className="self-start rounded-md border bg-muted p-3 md:sticky md:top-0">
            <h3 className="mb-3 text-sm font-semibold">{t('whatsapp.automation.previewTitle')}</h3>
            <div className="divide-y divide-gray-300 whitespace-pre-wrap bg-white p-3 font-mono text-xs text-gray-950">
              {blocks
                .filter((block) => block.visible !== false)
                .map((block) => (
                  <div key={block.kind} className="break-words py-2">
                    {preview(block)}
                  </div>
                ))}
            </div>
          </aside>
        </div>
        {failed && (
          <p role="alert" className="text-sm text-destructive">
            {t('common.failedToSave')}
          </p>
        )}
        <div className="sticky bottom-0 flex flex-wrap justify-end gap-2 border-t bg-background pt-3">
          <Button variant="outline" disabled={busy} onClick={onClose}>
            {t('common.close')}
          </Button>
          <Button disabled={busy || !name.trim() || !dirty} onClick={() => void save()}>
            {t('common.save')}
          </Button>
          {selected?.status === 'draft' && (
            <Button disabled={busy || dirty} onClick={() => void save(true)}>
              {t('settings.activateInvoiceDesign')}
            </Button>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
