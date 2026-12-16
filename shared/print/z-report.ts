import type { DirectionalText, SemanticLabel } from './document';
import { directionalText } from './document';
import { resolveDirectionSpec, type DirectionSpec } from './direction';
import type { LabelConceptId, LabelResolver } from './document';
import type { PrintLanguageCode, ResolvedPrintLanguages, TextDirection } from './types';

export interface ZReportPaymentSnapshot {
  readonly method: string;
  readonly count: number;
  readonly totalCents?: number;
  readonly total?: number;
}

export interface ZReportTaxSnapshot {
  readonly title?: string;
  readonly label?: string;
  readonly amount: number;
}

export interface ZReportStaffSnapshot {
  readonly name?: string;
  readonly userId?: string;
  readonly orderCount?: number;
  readonly orders?: number;
  readonly revenueCents?: number;
  readonly revenue?: number;
}

export interface ZReportExtrasSnapshot {
  readonly discountCents: number;
  readonly voidCount: number;
  readonly voidedCents: number;
  readonly cancellationCount: number;
  readonly cancelledCents: number;
  readonly salesByOrderType: readonly { type: string; count: number; totalCents: number }[];
  readonly partnerSales?: readonly ZReportPartnerSnapshot[];
}

export interface ZReportPartnerSnapshot {
  readonly name: string;
  readonly orders: number;
  readonly salesCents: number;
  readonly commissionCents: number;
  readonly deliveryCostCents: number;
  readonly riderCashCents: number;
  readonly netCents: number;
  readonly payoutCents: number;
}

/** Stored cash-closure truth normalized for the print document builder. */
export interface ZReportPrintData {
  readonly zNumber: string | number;
  readonly businessDate: string;
  readonly periodStart: string;
  readonly periodEnd: string;
  readonly openingFloatCents: number;
  readonly payInCents: number;
  readonly payOutCents: number;
  readonly safeDropCents: number;
  readonly paymentMethods: readonly ZReportPaymentSnapshot[];
  readonly refundCount: number;
  readonly refundedCents: number;
  readonly taxComponents: readonly ZReportTaxSnapshot[];
  readonly staffSales: readonly ZReportStaffSnapshot[];
  readonly expectedCashCents: number;
  readonly countedCashCents: number;
  readonly varianceCents: number;
  readonly closedByName: string;
  readonly businessName: string;
  readonly businessAddress: string;
  readonly taxRegistrationNumber: string;
  readonly isReprint: boolean;
  /** 'x' prints the interim live report; default 'z' prints the stored day close. */
  readonly kind?: 'x' | 'z';
  readonly extras?: ZReportExtrasSnapshot | null;
  readonly openExposure?: { readonly orderCount: number; readonly amountCents: number } | null;
}

export interface ZReportContext {
  readonly languages: ResolvedPrintLanguages;
  readonly baseDirection: TextDirection;
  readonly resolveLabel: LabelResolver;
}

export interface ZReportPeriodRow {
  readonly label: SemanticLabel;
  readonly value: DirectionalText;
}

export interface ZReportPaymentRow {
  readonly method: string;
  readonly label: SemanticLabel;
  readonly countLabel: SemanticLabel;
  readonly count: number;
  readonly totalCents: number;
}

export interface ZReportAmountRow {
  readonly label: SemanticLabel;
  readonly amount: number;
}

export interface ZReportCountAmountBlock {
  readonly heading: SemanticLabel;
  readonly countLabel: SemanticLabel;
  readonly count: number;
  readonly totalLabel: SemanticLabel;
  readonly totalCents: number;
}

export interface ZReportSection<T> {
  readonly heading: SemanticLabel;
  readonly none: SemanticLabel;
  readonly rows: readonly T[];
}

export interface ZReportExtrasRow {
  readonly label: SemanticLabel;
  readonly count: number | null;
  readonly cents: number;
}

export interface ZReportDocument {
  readonly version: 1;
  readonly kind: 'x' | 'z';
  /** Interim vs day-closed stamp printed under the title. */
  readonly stamp: SemanticLabel;
  readonly extras: {
    readonly rows: readonly ZReportExtrasRow[];
    readonly orderTypes: ZReportSection<ZReportPaymentRow>;
    /** Per partner: a sales row (count = orders) followed by its fee, net and payout rows. */
    readonly partners: {
      readonly heading: SemanticLabel;
      readonly rows: readonly ZReportExtrasRow[];
    };
  } | null;
  readonly direction: DirectionSpec;
  readonly languages: ResolvedPrintLanguages;
  readonly header: {
    readonly title: SemanticLabel;
    readonly zNumber: DirectionalText;
    readonly reprintMarker: SemanticLabel | null;
    readonly businessName: DirectionalText | null;
    readonly businessAddress: DirectionalText | null;
    readonly taxRegistrationNumber: DirectionalText | null;
  };
  readonly period: readonly ZReportPeriodRow[];
  readonly openingFloat: { readonly label: SemanticLabel; readonly cents: number };
  readonly cashMovements: {
    readonly heading: SemanticLabel;
    readonly payIn: { readonly label: SemanticLabel; readonly cents: number };
    readonly payOut: { readonly label: SemanticLabel; readonly cents: number };
    readonly safeDrop: { readonly label: SemanticLabel; readonly cents: number };
  };
  readonly payments: ZReportSection<ZReportPaymentRow>;
  readonly refunds: ZReportCountAmountBlock;
  readonly tax: ZReportSection<ZReportAmountRow>;
  readonly staff: ZReportSection<ZReportPaymentRow>;
  readonly cash: {
    readonly expected: { readonly label: SemanticLabel; readonly cents: number };
    readonly counted: { readonly label: SemanticLabel; readonly cents: number };
    readonly variance: { readonly label: SemanticLabel; readonly cents: number };
  };
  readonly operator: {
    readonly label: SemanticLabel;
    readonly name: DirectionalText | null;
    readonly signatureLabel: SemanticLabel;
  };
  readonly footer: SemanticLabel;
}

const ORDER_TYPE_CONCEPTS: Readonly<Record<string, LabelConceptId>> = Object.freeze({
  dine_in: 'pos.orderTypeDineIn',
  delivery: 'pos.orderTypeDelivery',
  online: 'pos.orderTypeOnline',
  takeaway: 'pos.orderTypeTakeaway',
  drive_through: 'pos.orderTypeDriveThrough',
});

const PAYMENT_METHOD_CONCEPTS: Readonly<Record<string, LabelConceptId>> = Object.freeze({
  cash: 'pos.methodCash',
  card: 'pos.methodCard',
  wallet: 'pos.methodWallet',
});

function label(context: ZReportContext, conceptId: LabelConceptId): SemanticLabel {
  const primary = context.languages[0] as PrintLanguageCode;
  const secondary = context.languages[1] as PrintLanguageCode | undefined;
  return Object.freeze({
    conceptId,
    primary: context.resolveLabel(conceptId, primary),
    ...(secondary ? { secondary: context.resolveLabel(conceptId, secondary) } : {}),
  });
}

function literalLabel(value: string): SemanticLabel {
  return Object.freeze({ primary: value });
}

function optionalValue(value: string, direction: TextDirection): DirectionalText | null {
  return value.length > 0 ? directionalText(value, direction) : null;
}

function paymentLabel(context: ZReportContext, method: string): SemanticLabel {
  const concept = PAYMENT_METHOD_CONCEPTS[method.toLowerCase()];
  return concept ? label(context, concept) : literalLabel(method);
}

function numberOrZero(value: unknown): number {
  const number = Number(value);
  return Number.isFinite(number) ? number : 0;
}

/** Build a typed, localized Z-report document from stored closure truth. */
export function buildZReportDocument(
  data: ZReportPrintData,
  context: ZReportContext,
): ZReportDocument {
  const direction = context.baseDirection;
  const periodLabel = (conceptId: LabelConceptId, value: string): ZReportPeriodRow =>
    Object.freeze({
      label: label(context, conceptId),
      value: directionalText(value, direction),
    });
  const paymentRows = data.paymentMethods.map((row) =>
    Object.freeze({
      method: row.method,
      label: paymentLabel(context, row.method),
      countLabel: label(context, 'print.zReport.paymentCount'),
      count: numberOrZero(row.count),
      totalCents: numberOrZero(row.totalCents ?? row.total),
    }),
  );
  const taxRows = data.taxComponents.map((row) =>
    Object.freeze({
      label: literalLabel(String(row.title ?? row.label ?? '')),
      amount: numberOrZero(row.amount),
    }),
  );
  const staffRows = data.staffSales.map((row) =>
    Object.freeze({
      method: String(row.name ?? row.userId ?? ''),
      label: literalLabel(String(row.name ?? row.userId ?? '')),
      countLabel: label(context, 'print.zReport.paymentCount'),
      count: numberOrZero(row.orderCount ?? row.orders),
      totalCents: numberOrZero(row.revenueCents ?? row.revenue),
    }),
  );

  const isX = data.kind === 'x';
  const extrasRows: ZReportExtrasRow[] = [];
  if (isX && data.openExposure) {
    extrasRows.push({
      label: label(context, 'dashboard.reportOpenOrders'),
      count: numberOrZero(data.openExposure.orderCount),
      cents: numberOrZero(data.openExposure.amountCents),
    });
  }
  if (data.extras) {
    extrasRows.push(
      {
        label: label(context, 'dashboard.reportDiscounts'),
        count: null,
        cents: numberOrZero(data.extras.discountCents),
      },
      {
        label: label(context, 'dashboard.reportVoids'),
        count: numberOrZero(data.extras.voidCount),
        cents: numberOrZero(data.extras.voidedCents),
      },
      {
        label: label(context, 'dashboard.reportCancellations'),
        count: numberOrZero(data.extras.cancellationCount),
        cents: numberOrZero(data.extras.cancelledCents),
      },
    );
  }
  const orderTypeRows = (data.extras?.salesByOrderType ?? []).map((row) => {
    const concept = ORDER_TYPE_CONCEPTS[row.type];
    return Object.freeze({
      method: row.type,
      label: concept ? label(context, concept) : literalLabel(row.type),
      countLabel: label(context, 'print.zReport.paymentCount'),
      count: numberOrZero(row.count),
      totalCents: numberOrZero(row.totalCents),
    });
  });

  const partnerFigures = [
    ['dashboard.partnerCommission', 'commissionCents'],
    ['dashboard.partnerDeliveryCost', 'deliveryCostCents'],
    ['dashboard.partnerRiderCash', 'riderCashCents'],
    ['dashboard.partnerNet', 'netCents'],
    ['dashboard.partnerPayout', 'payoutCents'],
  ] as const;
  const partnerRows = (data.extras?.partnerSales ?? []).flatMap((partner) => [
    Object.freeze({
      label: literalLabel(partner.name),
      count: numberOrZero(partner.orders),
      cents: numberOrZero(partner.salesCents),
    }),
    ...partnerFigures.map(([concept, field]) =>
      Object.freeze({
        label: label(context, concept),
        count: null,
        cents: numberOrZero(partner[field]),
      }),
    ),
  ]);

  return Object.freeze({
    version: 1 as const,
    kind: isX ? ('x' as const) : ('z' as const),
    stamp: label(context, isX ? 'dashboard.reportInterimNote' : 'dashboard.reportDayClosedNote'),
    extras:
      extrasRows.length > 0 || orderTypeRows.length > 0
        ? Object.freeze({
            rows: Object.freeze(extrasRows),
            orderTypes: Object.freeze({
              heading: label(context, 'dashboard.reportSalesByOrderType'),
              none: label(context, 'print.zReport.none'),
              rows: Object.freeze(orderTypeRows),
            }),
            partners: Object.freeze({
              heading: label(context, 'dashboard.reportPartnerSales'),
              rows: Object.freeze(partnerRows),
            }),
          })
        : null,
    direction: resolveDirectionSpec(direction),
    languages: context.languages,
    header: Object.freeze({
      title: isX ? label(context, 'dashboard.xReport') : label(context, 'print.zReport.title'),
      zNumber: directionalText(isX ? '' : String(data.zNumber), direction),
      reprintMarker: data.isReprint ? label(context, 'receipt.reprint') : null,
      businessName: optionalValue(data.businessName, direction),
      businessAddress: optionalValue(data.businessAddress, direction),
      taxRegistrationNumber: optionalValue(data.taxRegistrationNumber, direction),
    }),
    period: Object.freeze([
      periodLabel('print.zReport.businessDate', data.businessDate),
      periodLabel('print.zReport.periodStart', data.periodStart),
      periodLabel('print.zReport.periodEnd', data.periodEnd),
    ]),
    openingFloat: Object.freeze({
      label: label(context, 'print.zReport.openingFloat'),
      cents: numberOrZero(data.openingFloatCents),
    }),
    cashMovements: Object.freeze({
      heading: label(context, 'print.zReport.cashMovements'),
      payIn: Object.freeze({
        label: label(context, 'print.zReport.payIn'),
        cents: numberOrZero(data.payInCents),
      }),
      payOut: Object.freeze({
        label: label(context, 'print.zReport.payOut'),
        cents: numberOrZero(data.payOutCents),
      }),
      safeDrop: Object.freeze({
        label: label(context, 'print.zReport.safeDrop'),
        cents: numberOrZero(data.safeDropCents),
      }),
    }),
    payments: Object.freeze({
      heading: label(context, 'print.zReport.payments'),
      none: label(context, 'print.zReport.none'),
      rows: Object.freeze(paymentRows),
    }),
    refunds: Object.freeze({
      heading: label(context, 'print.zReport.refunds'),
      countLabel: label(context, 'print.zReport.count'),
      count: numberOrZero(data.refundCount),
      totalLabel: label(context, 'print.zReport.amount'),
      totalCents: numberOrZero(data.refundedCents),
    }),
    tax: Object.freeze({
      heading: label(context, 'print.zReport.tax'),
      none: label(context, 'print.zReport.none'),
      rows: Object.freeze(taxRows),
    }),
    staff: Object.freeze({
      heading: label(context, 'print.zReport.staff'),
      none: label(context, 'print.zReport.none'),
      rows: Object.freeze(staffRows),
    }),
    cash: Object.freeze({
      expected: Object.freeze({
        label: label(context, 'print.zReport.expectedCash'),
        cents: numberOrZero(data.expectedCashCents),
      }),
      counted: Object.freeze({
        label: label(context, 'print.zReport.countedCash'),
        cents: numberOrZero(data.countedCashCents),
      }),
      variance: Object.freeze({
        label: label(context, 'print.zReport.variance'),
        cents: numberOrZero(data.varianceCents),
      }),
    }),
    operator: Object.freeze({
      label: label(context, 'print.zReport.closedBy'),
      name: optionalValue(data.closedByName, direction),
      signatureLabel: label(context, 'print.zReport.operatorSignature'),
    }),
    footer: label(context, 'print.zReport.footer'),
  });
}

/** Normalizes a stored or live extras object (snake or camel money keys) for the print document. */
export function zExtrasSnapshot(raw: unknown): ZReportExtrasSnapshot | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  return Object.freeze({
    discountCents: numberOrZero(r.discountCents),
    voidCount: numberOrZero(r.voidCount),
    voidedCents: numberOrZero(r.voidedCents),
    cancellationCount: numberOrZero(r.cancellationCount),
    cancelledCents: numberOrZero(r.cancelledCents),
    salesByOrderType: Object.freeze(
      (Array.isArray(r.salesByOrderType) ? r.salesByOrderType : []).map(
        (row: Record<string, unknown> | null) =>
          Object.freeze({
            type: String(row?.type ?? ''),
            count: numberOrZero(row?.count),
            totalCents: numberOrZero(row?.total_cents ?? row?.totalCents),
          }),
      ),
    ),
    partnerSales: Object.freeze(
      (Array.isArray(r.partnerSales) ? r.partnerSales : []).map(
        (row: Record<string, unknown> | null) =>
          Object.freeze({
            name: String(row?.provider ?? row?.channel ?? ''),
            orders: numberOrZero(row?.orders),
            salesCents: numberOrZero(row?.sales_minor),
            commissionCents: numberOrZero(row?.commission_minor),
            deliveryCostCents: numberOrZero(row?.delivery_cost_minor),
            riderCashCents: numberOrZero(row?.rider_cash_returned_minor),
            netCents: numberOrZero(row?.net_minor),
            payoutCents: numberOrZero(row?.payout_expected_minor),
          }),
      ),
    ),
  });
}
