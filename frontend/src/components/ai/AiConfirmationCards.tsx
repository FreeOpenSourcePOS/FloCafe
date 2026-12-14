'use client';

import { Check, CircleAlert, ExternalLink, Printer, ShieldCheck, X } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useLocale, useTranslations } from 'use-intl';
import type {
  AiConfirmationPreview,
  AiConfirmationResult,
  AiConfirmationView,
} from '@shared/ai-confirmations';
import { Button } from '@/components/ui/button';
import { useFormatCurrency } from '@/hooks/useFormatCurrency';
import { useFormatDate } from '@/hooks/useFormatDate';
import { useFormatNumber } from '@/hooks/useFormatNumber';
import { cn } from '@/lib/utils';
import toast from 'react-hot-toast';
import type { AiGeneratedAssetView } from '@shared/ai-images';
import { AiImageCard } from './AiImageCard';
import { InventoryProposalBody } from './AiInventoryProposal';
import { preparedScreenHref } from '@/lib/prepared-search';
import { downloadInvoiceExport, invoiceExportRange } from './invoice-download';

type Props = {
  items: readonly AiConfirmationView[];
  busyId: string | null;
  /** True while the reply is still streaming: a card cannot be confirmed before the turn is saved. */
  replying: boolean;
  onConfirm: (id: string) => void;
  onCancel: (id: string) => void;
  onRegenerate?: (asset: AiGeneratedAssetView) => void;
  onProposed: () => void;
};

const STATUS_KEYS = {
  pending: 'preparing',
  preparing: 'preparing',
  ready: 'ready',
  served: 'served',
  completed: 'completed',
  cancelled: 'cancelled',
} as const;

function useStatusLabel() {
  const tOrders = useTranslations('orders');
  return (status: string) =>
    status in STATUS_KEYS ? tOrders(STATUS_KEYS[status as keyof typeof STATUS_KEYS]) : status;
}

const PREPARED_TITLE = {
  refund: 'preparedRefund',
  cancel_order: 'preparedCancelOrder',
  cancel_item: 'preparedCancelItem',
  void_item: 'preparedVoidItem',
  discount: 'preparedDiscount',
  price_change: 'preparedPriceChange',
  delete_product: 'preparedDeleteProduct',
  delete_category: 'preparedDeleteCategory',
  delete_customer: 'preparedDeleteCustomer',
} as const;

type PreparedPreview = Extract<AiConfirmationPreview, { kind: 'action.prepared' }>;

/** Where a prepared card sends the person; the screen pre-fills its search from the query. */
export function preparedHref(preview: PreparedPreview): string {
  return preparedScreenHref(preview.screen, preview.search, Date.now());
}

function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className={cn('flex items-baseline justify-between gap-3', strong && 'font-semibold')}>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="text-end tabular-nums">{value}</dd>
    </div>
  );
}

function PreparedBody({ preview }: { preview: PreparedPreview }) {
  const t = useTranslations('ai');
  const tCommon = useTranslations('common');
  const tInventory = useTranslations('inventory');
  const money = useFormatCurrency();
  const number = useFormatNumber();
  return (
    <>
      <p className="font-medium">
        {t(PREPARED_TITLE[preview.action], { subject: preview.subject, item: preview.item ?? '' })}
      </p>
      <dl>
        {preview.amount !== null && (
          <Row
            label={preview.action === 'price_change' ? t('preparedCurrent') : tCommon('total')}
            value={money(preview.amount)}
          />
        )}
        {preview.requested !== null && (
          <Row
            label={t('preparedRequested')}
            value={
              preview.requestedUnit === 'percent'
                ? `${number(preview.requested)}%`
                : money(preview.requested)
            }
          />
        )}
        {preview.reason && <Row label={tInventory('reason')} value={preview.reason} />}
      </dl>
    </>
  );
}

function PreviewBody({ preview }: { preview: AiConfirmationPreview }) {
  const t = useTranslations('ai');
  const tPos = useTranslations('pos');
  const tCommon = useTranslations('common');
  const tInventory = useTranslations('inventory');
  const tProducts = useTranslations('products');
  const money = useFormatCurrency();
  const number = useFormatNumber();
  const statusLabel = useStatusLabel();
  const locale = useLocale();
  const { formatDate } = useFormatDate();
  const formatDay = (day: string) => formatDate(`${day} 12:00:00`);
  switch (preview.kind) {
    case 'action.prepared':
      return <PreparedBody preview={preview} />;
    case 'menu.import':
      return (
        <>
          <p className="font-medium">{t('menuImportTitle', { count: preview.itemCount })}</p>
          <ul className="list-disc ps-4">
            {preview.items.map((item, index) => (
              <li key={`${item.name}-${index}`}>
                {item.name}
                {item.price !== null && ` · ${money(item.price)}`}
              </li>
            ))}
          </ul>
          {preview.missingPrice > 0 && (
            <p className="text-destructive">
              {t('menuImportMissingPrice', { count: preview.missingPrice })}
            </p>
          )}
        </>
      );
    case 'inventory.adjust': {
      const item = preview.variantName
        ? `${preview.itemName} (${preview.variantName})`
        : preview.itemName;
      const unit = preview.unit ? ` ${preview.unit}` : '';
      return (
        <>
          <p className="font-medium">{t('confirmInventory', { item })}</p>
          <p className="tabular-nums">
            {t('confirmStockChange', {
              before: `${number(preview.before)}${unit}`,
              after: `${number(preview.after)}${unit}`,
            })}
          </p>
          <dl>
            <Row label={tInventory('reason')} value={preview.reason} />
          </dl>
        </>
      );
    }
    case 'inventory.propose':
      return <InventoryProposalBody preview={preview} />;
    case 'orders.create':
      return (
        <>
          <p className="font-medium">
            {t('confirmOrder', {
              type:
                preview.orderType === 'dine_in'
                  ? tPos('orderTypeDineIn')
                  : tPos('orderTypeTakeaway'),
            })}
            {preview.tableName ? ` · ${t('confirmTable', { table: preview.tableName })}` : ''}
          </p>
          {preview.customerName && (
            <p className="text-muted-foreground">
              {tPos('customer')}: {preview.customerName}
            </p>
          )}
          <ul className="space-y-0.5">
            {preview.lines.map((line, index) => (
              <li key={index} className="flex items-baseline justify-between gap-3">
                <span className="min-w-0 truncate">
                  {number(line.quantity)} × {line.name}
                  {line.variantName ? ` (${line.variantName})` : ''}
                </span>
                <span className="tabular-nums">{money(line.lineTotal)}</span>
              </li>
            ))}
          </ul>
          <dl className="border-t border-border pt-1">
            <Row label={tCommon('subtotal')} value={money(preview.subtotal)} />
            {preview.tax > 0 && <Row label={tCommon('tax')} value={money(preview.tax)} />}
            {preview.charges > 0 && (
              <Row label={t('confirmCharges')} value={money(preview.charges)} />
            )}
            <Row label={tCommon('total')} value={money(preview.total)} strong />
          </dl>
          {preview.taxesIncludedInPrices && (
            <p className="text-muted-foreground">{t('confirmTaxIncluded')}</p>
          )}
          {preview.notes && <p className="text-muted-foreground">{preview.notes}</p>}
        </>
      );
    case 'partners.map_item':
      return (
        <>
          <p className="font-medium" dir="auto">
            {t('confirmMapItem', {
              item: preview.partnerItem,
              product: preview.variantName
                ? `${preview.productName} (${preview.variantName})`
                : preview.productName,
            })}
          </p>
          <p className="text-muted-foreground">
            {preview.otherUnmapped > 0
              ? t('confirmMapRemaining', { count: preview.otherUnmapped })
              : t('confirmMapReleases')}
          </p>
        </>
      );
    case 'invoices.export':
      return (
        <>
          <p className="font-medium">
            {t('confirmInvoices', {
              from: formatDay(preview.fromDate),
              to: formatDay(preview.toDate),
            })}
          </p>
          <dl>
            <Row label={t('confirmInvoiceCount')} value={number(preview.invoiceCount)} />
          </dl>
        </>
      );
    case 'orders.set_status':
      return (
        <p className="font-medium">
          {t('confirmStatusMove', {
            order: preview.orderNumber,
            from: statusLabel(preview.from),
            to: statusLabel(preview.to),
          })}
        </p>
      );
    case 'images.generate':
      return (
        <>
          <p className="font-medium" dir="auto">
            {preview.prompt}
          </p>
          <p className="text-muted-foreground" dir="auto">
            {[preview.productName, `${preview.provider} · ${preview.model}`]
              .filter(Boolean)
              .join(' · ')}
          </p>
          {preview.estimatedCostMicros === null ? (
            <p className="text-amber-700 dark:text-amber-400">{t('costUnknown')}</p>
          ) : (
            <p className="text-muted-foreground">
              {t('costEstimated', {
                cost: new Intl.NumberFormat(locale, {
                  style: 'currency',
                  currency: 'USD',
                  maximumFractionDigits: 4,
                }).format(preview.estimatedCostMicros / 1_000_000),
              })}
            </p>
          )}
        </>
      );
    case 'receipts.print':
      return (
        <>
          <p className="flex items-center gap-1.5 font-medium">
            <Printer size={14} aria-hidden />
            {t('confirmPrint', { order: preview.orderNumber })}
          </p>
          <dl>
            <Row label={tCommon('total')} value={money(preview.total)} />
            {preview.printerName && (
              <Row label={tProducts('printerDestination')} value={preview.printerName} />
            )}
          </dl>
        </>
      );
  }
}

function resultText(
  t: ReturnType<typeof useTranslations<'ai'>>,
  view: AiConfirmationView,
  result: AiConfirmationResult,
  statusLabel: (status: string) => string,
  number: (n: number) => string,
): string {
  switch (view.toolId) {
    case 'actions.prepare':
    case 'images.generate':
    case 'images.edit':
    case 'images.remove_background':
    case 'menu.import.propose':
      return '';
    case 'invoices.export':
      return t('resultInvoices');
    case 'partners.map_item':
      return result.orderReleased ? t('resultMapReleased') : t('resultMapped');
    case 'inventory.adjust':
      return t('resultStock', { qty: number(Number(result.stockAfter)) });
    case 'inventory.propose':
      if (result.recipesRefused === true) {
        return t('resultProposePartial', { supplies: number(Number(result.suppliesCreated)) });
      }
      return t('resultPropose', {
        recipes: number(Number(result.recipesSaved)),
        supplies: number(Number(result.suppliesCreated)),
      });
    case 'orders.create':
      return t('resultOrder', { order: String(result.orderNumber ?? '') });
    case 'orders.set_status':
      return t('resultStatus', {
        order: String(result.orderNumber ?? ''),
        status: statusLabel(String(result.status ?? '')),
      });
    case 'receipts.print':
      return t('resultPrint', { printer: String(result.printer ?? '') });
  }
}

function generatedAssetIds(view: AiConfirmationView): string[] {
  if (view.status !== 'executed' || !view.toolId.startsWith('images.')) return [];
  const ids = view.result?.assetIds;
  return typeof ids === 'string' ? ids.split(',').filter(Boolean) : [];
}

function Card({
  view,
  busy,
  replying,
  onConfirm,
  onCancel,
  onRegenerate,
  onProposed,
}: {
  view: AiConfirmationView;
  busy: boolean;
  replying: boolean;
  onConfirm: () => void;
  onCancel: () => void;
  onRegenerate?: (asset: AiGeneratedAssetView) => void;
  onProposed: () => void;
}) {
  const t = useTranslations('ai');
  const tCommon = useTranslations('common');
  const tSettings = useTranslations('settings');
  const tChannel = useTranslations('channelOrders');
  const tNav = useTranslations('nav');
  const tDashboard = useTranslations('dashboard');
  const router = useRouter();
  const { formatTime } = useFormatDate();
  const number = useFormatNumber();
  const statusLabel = useStatusLabel();
  const pending = view.status === 'pending';
  const titleId = `ai-confirmation-${view.id}`;
  const outcome =
    view.status === 'executed'
      ? tCommon('done')
      : view.status === 'failed'
        ? t('toolFailed')
        : view.status === 'cancelled'
          ? tCommon('cancel')
          : view.status === 'expired'
            ? tChannel('statusExpired')
            : null;

  return (
    <section
      role="group"
      aria-labelledby={titleId}
      data-testid="ai-confirmation-card"
      data-status={view.status}
      className="space-y-2 rounded-xl border border-border bg-background p-3 text-xs"
    >
      <h3 id={titleId} className="flex items-center gap-1.5 font-semibold">
        <ShieldCheck size={14} className="text-brand" aria-hidden />
        {t('confirmTitle')}
        {outcome && (
          <span
            className={cn(
              'ms-auto rounded-full px-2 py-0.5 text-[11px] font-medium',
              view.status === 'executed'
                ? 'bg-brand/10 text-brand'
                : 'bg-muted text-muted-foreground',
              view.status === 'failed' && 'bg-destructive/10 text-destructive',
            )}
          >
            {outcome}
          </span>
        )}
      </h3>
      {view.preview ? <PreviewBody preview={view.preview} /> : null}

      {view.status === 'executed' && view.result && (
        <p role="status" className="flex items-start gap-1.5 font-medium text-brand">
          <Check size={14} className="mt-0.5 shrink-0" aria-hidden />
          <span>
            {resultText(t, view, view.result, statusLabel, number)}
            {view.result.matchedQuote === false && ` ${t('confirmQuoteMismatch')}`}
          </span>
        </p>
      )}
      {generatedAssetIds(view).map((assetId) => (
        <AiImageCard
          key={assetId}
          assetId={assetId}
          onRegenerate={onRegenerate}
          onProposed={onProposed}
        />
      ))}
      {invoiceExportRange(view) && (
        <Button
          type="button"
          size="sm"
          variant="outline"
          data-testid="ai-invoices-download"
          onClick={() => {
            const range = invoiceExportRange(view);
            if (range)
              downloadInvoiceExport(range).catch(() => toast.error(tCommon('downloadFailed')));
          }}
        >
          {tDashboard('exportInvoicesPdf')}
        </Button>
      )}
      {(view.status === 'failed' || (view.status === 'expired' && view.error)) && (
        <p role="alert" className="flex items-start gap-1.5 text-destructive">
          <CircleAlert size={14} className="mt-0.5 shrink-0" aria-hidden />
          <span>
            {view.error?.code === 'stale' ? t('confirmErrorStale') : t('confirmErrorGeneric')}
            {view.error?.message && view.error.code !== 'stale' ? ` ${view.error.message}` : ''}
          </span>
        </p>
      )}
      {pending && !view.available && (
        <p role="alert" className="text-destructive">
          {t('confirmUnavailable')}
        </p>
      )}
      {pending && view.prepareOnly && view.preview?.kind === 'action.prepared' && (
        <>
          <p className="text-muted-foreground">{t('preparedHint')}</p>
          <div className="flex gap-2 pt-1">
            <Button
              type="button"
              size="sm"
              disabled={busy || !view.available}
              onClick={() => router.push(preparedHref(view.preview as PreparedPreview))}
              data-testid="ai-prepared-open"
            >
              <ExternalLink size={14} className="me-1 rtl-flip" aria-hidden />
              {t('preparedOpen', {
                screen: tNav(
                  view.preview.screen === 'customers'
                    ? 'customers'
                    : view.preview.screen === 'orders'
                      ? 'orders'
                      : 'products',
                ),
              })}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={onCancel}
              data-testid="ai-confirmation-cancel"
            >
              <X size={14} className="me-1" aria-hidden />
              {tSettings('cancel')}
            </Button>
          </div>
        </>
      )}
      {pending && view.prepareOnly && view.preview?.kind === 'menu.import' && (
        <>
          <p className="text-muted-foreground">{t('menuImportHint')}</p>
          <div className="flex gap-2 pt-1">
            <Button
              type="button"
              size="sm"
              disabled={busy || !view.available}
              onClick={() => router.push(`/products?aiMenuDraft=${encodeURIComponent(view.id)}`)}
              data-testid="ai-menu-import-open"
            >
              <ExternalLink size={14} className="me-1 rtl-flip" aria-hidden />
              {t('menuImportOpen')}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={onCancel}
              data-testid="ai-confirmation-cancel"
            >
              <X size={14} className="me-1" aria-hidden />
              {tSettings('cancel')}
            </Button>
          </div>
        </>
      )}
      {pending && !view.prepareOnly && (
        <>
          <p className="text-muted-foreground">
            {replying
              ? t('confirmWaitingReply')
              : t('confirmExpires', { time: formatTime(view.expiresAt) })}
          </p>
          <div className="flex gap-2 pt-1">
            <Button
              type="button"
              size="sm"
              disabled={busy || replying || !view.available}
              onClick={onConfirm}
              data-testid="ai-confirmation-confirm"
            >
              <Check size={14} className="me-1" aria-hidden />
              {tCommon('confirm')}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={onCancel}
              data-testid="ai-confirmation-cancel"
            >
              <X size={14} className="me-1" aria-hidden />
              {tSettings('cancel')}
            </Button>
          </div>
        </>
      )}
    </section>
  );
}

export function AiConfirmationCards({
  items,
  busyId,
  replying,
  onConfirm,
  onCancel,
  onRegenerate,
  onProposed,
}: Props) {
  return (
    <>
      {items.map((view) => (
        <Card
          key={view.id}
          view={view}
          busy={busyId === view.id}
          replying={replying}
          onConfirm={() => onConfirm(view.id)}
          onCancel={() => onCancel(view.id)}
          onRegenerate={onRegenerate}
          onProposed={onProposed}
        />
      ))}
    </>
  );
}
