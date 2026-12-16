'use client';

import { useTranslations } from 'use-intl';
import { Ltr } from '@/components/layout/Ltr';
import { ORDER_TYPE_LABEL_KEYS, type OrderType } from '@/lib/order-types';

export interface CashReportExtrasData {
  discountCents: number;
  voidCount: number;
  voidedCents: number;
  cancellationCount: number;
  cancelledCents: number;
  salesByOrderType: { type: string; count: number; total_cents: number }[];
  partnerSales?: ChannelMoneyRow[];
}

export interface ChannelMoneyRow {
  channel: string;
  provider: string | null;
  orders: number;
  sales_minor: number;
  commission_minor: number;
  delivery_cost_minor: number;
  rider_cash_returned_minor: number;
  net_minor: number;
  payout_expected_minor: number;
}

type Fmt = (cents: number) => string;

/** Names which report is on screen: X is interim and safe any time, Z is the closed day. */
export function ReportStamp({ kind, zNumber }: { kind: 'x' | 'z'; zNumber?: number }) {
  const t = useTranslations('dashboard');
  const label =
    kind === 'x'
      ? `${t('xReport')} — ${t('reportInterimNote')}`
      : `${t('zReport')} #${zNumber ?? ''} — ${t('reportDayClosedNote')}`;
  const tone =
    kind === 'x'
      ? 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-500/30 dark:bg-amber-950/35 dark:text-amber-200'
      : 'border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-500/30 dark:bg-emerald-950/35 dark:text-emerald-200';
  return (
    <div
      data-testid={`report-stamp-${kind}`}
      className={`rounded-lg border px-3 py-2 text-center text-xs font-semibold uppercase tracking-wide ${tone}`}
    >
      {label}
    </div>
  );
}

const CHANNEL_FIGURES = [
  ['partnerCommission', 'commission_minor'],
  ['partnerDeliveryCost', 'delivery_cost_minor'],
  ['partnerRiderCash', 'rider_cash_returned_minor'],
  ['partnerNet', 'net_minor'],
  ['partnerPayout', 'payout_expected_minor'],
] as const;

/** Sales and fees per channel; amounts are integer minor units. */
export function ChannelMoneyList({ rows, fmtCents }: { rows: ChannelMoneyRow[]; fmtCents: Fmt }) {
  const t = useTranslations('dashboard');
  return (
    <ul className="divide-y divide-border rounded-lg border border-border">
      {rows.map((row) => (
        <li key={row.channel} className="space-y-1 px-3 py-2 text-sm">
          <div className="flex items-center justify-between gap-2">
            <span className="text-foreground" dir="auto">
              {row.provider ?? row.channel}
              <span className="ms-2 text-[11px] text-muted-foreground">x{row.orders}</span>
            </span>
            <Ltr>
              <span className="tabular-nums text-foreground">{fmtCents(row.sales_minor)}</span>
            </Ltr>
          </div>
          <dl className="grid gap-x-4 text-xs text-muted-foreground sm:grid-cols-2">
            {CHANNEL_FIGURES.map(([key, field]) => (
              <div key={key} className="flex justify-between gap-2">
                <dt>{t(key)}</dt>
                <dd className="tabular-nums">
                  <Ltr>{fmtCents(row[field])}</Ltr>
                </dd>
              </div>
            ))}
          </dl>
        </li>
      ))}
    </ul>
  );
}

/** Open-order exposure (X only) and the Z sections: discounts, voids, cancellations, order types. */
export function CashReportExtrasSection({
  extras,
  openExposure,
  fmtCents,
}: {
  extras?: CashReportExtrasData | null;
  openExposure?: { orderCount: number; amountCents: number } | null;
  fmtCents: Fmt;
}) {
  const t = useTranslations('dashboard');
  const tOrders = useTranslations('orders');
  if (!extras && !openExposure) return null;

  const rows: { key: string; label: string; value: string }[] = [];
  if (openExposure) {
    rows.push({
      key: 'open',
      label: t('reportOpenOrders'),
      value: t('reportOpenOrdersDetail', {
        count: openExposure.orderCount,
        amount: fmtCents(openExposure.amountCents),
      }),
    });
  }
  if (extras) {
    rows.push(
      { key: 'discounts', label: t('reportDiscounts'), value: fmtCents(extras.discountCents) },
      {
        key: 'voids',
        label: `${t('reportVoids')} (${extras.voidCount})`,
        value: fmtCents(extras.voidedCents),
      },
      {
        key: 'cancellations',
        label: `${t('reportCancellations')} (${extras.cancellationCount})`,
        value: fmtCents(extras.cancelledCents),
      },
    );
  }
  const typeRows = extras?.salesByOrderType ?? [];
  const partnerRows = extras?.partnerSales ?? [];
  const typeLabel = (type: string) =>
    type in ORDER_TYPE_LABEL_KEYS ? tOrders(ORDER_TYPE_LABEL_KEYS[type as OrderType]) : type;

  return (
    <div className="space-y-3" data-testid="cash-report-extras">
      <ul className="divide-y divide-border rounded-lg border border-border">
        {rows.map((row) => (
          <li key={row.key} className="flex items-center justify-between px-3 py-2 text-sm">
            <span className="text-foreground">{row.label}</span>
            <Ltr>
              <span className="text-muted-foreground">{row.value}</span>
            </Ltr>
          </li>
        ))}
      </ul>
      {typeRows.length > 0 && (
        <div>
          <p className="mb-1 text-xs font-medium text-muted-foreground">
            {t('reportSalesByOrderType')}
          </p>
          <ul className="divide-y divide-border rounded-lg border border-border">
            {typeRows.map((row) => (
              <li key={row.type} className="flex items-center justify-between px-3 py-2 text-sm">
                <span className="text-foreground">{typeLabel(row.type)}</span>
                <span className="text-muted-foreground">
                  <Ltr>{fmtCents(row.total_cents)}</Ltr>
                  <span className="ms-2 text-[11px]">x{row.count}</span>
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {partnerRows.length > 0 && (
        <div>
          <p className="mb-1 text-xs font-medium text-muted-foreground">
            {t('reportPartnerSales')}
          </p>
          <ChannelMoneyList rows={partnerRows} fmtCents={fmtCents} />
        </div>
      )}
    </div>
  );
}
