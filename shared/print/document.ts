/**
 * Renderer-independent PrintDocument v1 (#442, epic #438).
 *
 * A PrintDocument is the authoritative SEMANTIC representation of a printed
 * receipt: an ordered list of blocks (business header, document meta,
 * customer, item table, tax breakdown, totals, payments, messages). It is
 * produced by pure builders from caller-supplied normalized snapshots and
 * consumed by renderers that choose physical layout (ESC/POS token lines,
 * HTML, …). No transport APIs and no byte tokens (`{CENTER}` etc.) exist in
 * this model.
 *
 * PURITY RULES (same contract as the rest of `shared/print/`, see README.md):
 *   - Types + pure functions only. No Electron, DOM, Node built-ins, DB,
 *     filesystem, network, or transport IO of any kind.
 *   - Builders perform NO database IO and NO financial recomputation. Tax
 *     components, totals and payment amounts arrive as printed truth inside
 *     {@link PrintData}; builders only apply presence/show decisions.
 *   - Labels are carried as concept references plus already-resolved strings
 *     (resolved through the injected {@link PrintContext.resolveLabel}
 *     catalog lookup) or explicit bilingual pairs — never pre-concatenated
 *     `"A / B"` strings.
 *   - Every block carries its resolved base direction; embedded values are
 *     annotated via the direction kernel so LTR islands (invoice numbers,
 *     phone numbers, amounts) stay distinguishable inside RTL documents.
 *
 * First consumer: the classic thermal receipt rendered through the backend
 * preview pipeline (#442). Merchant template schemas (#447/#448) and other
 * renderers adopt this model in later issues; schema documentation is owned
 * by #449.
 */

import { formatInstagramHandle } from '../instagram';
import type { BilingualLabel } from './bilingual';
import type { DirectionSpec } from './direction';
import { resolveDirectionSpec, resolveValueDirection } from './direction';
import { graphemeSegments } from './width';
import type { PrintLanguageCode, ResolvedPrintLanguages, TextDirection } from './types';

// ---------------------------------------------------------------------------
// Label & value primitives
// ---------------------------------------------------------------------------

/**
 * Stable concept identifier from a print catalog (kernel C, #440).
 * The shared catalog type is used by generated locale views, while semantic
 * documents remain structural so legacy/browser-only concepts can cross the
 * same boundary without a second untyped catalog.
 */
export type LabelConceptId = string;

/**
 * A semantic label: a concept reference plus its already-resolved renderings.
 * `primary` is the primary receipt language string (fallbacks already
 * applied by the injected resolver); `secondary` is the optional second
 * receipt language rendering of the SAME concept. Renderers decide how the
 * two variants share a line — the model never pre-concatenates them.
 */
export interface SemanticLabel {
  /** Catalog concept this label resolves from, when it has one. */
  readonly conceptId?: LabelConceptId;
  /** Resolved primary-language text. */
  readonly primary: string;
  /** Resolved secondary-language text of the same concept, when configured. */
  readonly secondary?: string;
}

/** Build a {@link SemanticLabel} from an explicit bilingual pair. */
export function bilingualLabel(text: BilingualLabel, conceptId?: LabelConceptId): SemanticLabel {
  return Object.freeze({
    ...(conceptId !== undefined ? { conceptId } : {}),
    ...(text.secondary !== undefined ? { secondary: text.secondary } : {}),
    primary: text.primary,
  });
}

/**
 * A text value annotated with its resolved direction. Values classified as
 * confident LTR islands (see `resolveValueDirection`) carry `'ltr'` even in
 * RTL documents so renderers can embed them without bidi ambiguity.
 */
export interface DirectionalText {
  readonly text: string;
  readonly direction: TextDirection;
}

/** Annotate `text` with its value-scope direction for a document base direction. */
export function directionalText(text: string, base: TextDirection): DirectionalText {
  return Object.freeze({ text, direction: resolveValueDirection(text, base) });
}

// ---------------------------------------------------------------------------
// Snapshots (PrintData) — normalized authoritative values, no live rows
// ---------------------------------------------------------------------------

/** One add-on line; price is the extended printed amount (0 = unpriced). */
export interface ItemAddonSnapshot {
  readonly name: string;
  readonly price: number;
  /** Addon unit quantity as printed truth, when the surface displays it. */
  readonly quantity?: number;
}

/** One item row as printed truth. */
export interface OrderItemSnapshot {
  readonly productName: string;
  readonly quantity: number;
  readonly unitPrice: number;
  readonly total: number;
  readonly addons: readonly ItemAddonSnapshot[];
  readonly specialInstructions: string;
}

/** The order behind the bill, as printed truth. */
export interface OrderSnapshot {
  readonly orderNumber: string;
  /** Canonical stored timestamp; renderers localize for presentation. */
  readonly createdAt: string;
  readonly tableName: string;
  /** Aggregator/web-order platform name (#284), e.g. "Swiggy". Empty when not an online order. */
  readonly onlinePlatform: string;
  /** The platform's own order id (#284), printed alongside the online-order banner. */
  readonly externalOrderId: string;
  /** Address confirmed for this delivery; empty on every order that is not a delivery. */
  readonly deliveryAddress: string;
  readonly items: readonly OrderItemSnapshot[];
}

/** One captured payment line. */
export interface PaymentSnapshot {
  readonly method: string;
  readonly amount: number;
  /** Cash handed over, when the persisted payment carries it (cash tenders only). */
  readonly tendered?: number;
  /** Change handed back, when the persisted payment carries it (cash tenders only). */
  readonly change?: number;
}

/** One display tax component (already reconciled by the caller). */
export interface TaxComponentSnapshot {
  readonly title: string;
  readonly rate: number | null;
  readonly amount: number;
}

/** Legal FEL text for a receipt, composed in Spanish by the backend; never translated. */
export interface FelPrintSnapshot {
  mode: 'certified' | 'contingency' | 'external';
  title: string;
  emitter: { nombreComercial: string; razonSocial: string; nit: string; direccion: string };
  rows: { label: string; value: string }[];
  phrases: string[];
  legend: string | null;
  tipNote: string | null;
}

/** The bill's financial truth. Amounts are never recomputed by builders. */
export interface BillSnapshot {
  readonly billNumber: string;
  readonly subtotal: number;
  readonly discountAmount: number;
  readonly taxAmount: number;
  readonly total: number;
  /** Flat service charge, when the server-persisted bill carries one. */
  readonly serviceCharge?: number;
  /** Flat delivery charge, when the bill carries one (frontend bills). */
  readonly deliveryCharge?: number;
  /** Flat packaging charge, when the bill carries one. */
  readonly packagingCharge?: number;
  /** Itemised charges JSON from the unified charges engine, when present. */
  readonly chargesBreakdown?: string | null;
  readonly taxComponents: readonly TaxComponentSnapshot[];
  readonly payments: readonly PaymentSnapshot[];
  readonly pointsEarned: number;
  readonly pointsRedeemed: number;
  readonly pointsBalance: number | null;
  /** Legal FEL text composed by the backend; absent when the bill has no FEL document. */
  readonly fel?: FelPrintSnapshot;
}

/**
 * Merchant/business snapshot incl. the receipt show-flags. Builders apply
 * these flags while composing blocks so renderers receive final content.
 */
export interface BusinessSnapshot {
  readonly name: string;
  readonly address: string;
  readonly phone: string;
  readonly taxRegistrationNumber: string;
  /** Country-profile tax ID label (e.g. "GSTIN"), resolved by the caller. */
  readonly taxIdLabel: string;
  readonly instagramHandle: string;
  readonly footerNote: string;
  readonly customerName: string;
  readonly customerPhone: string;
  readonly showName: boolean;
  readonly showAddress: boolean;
  readonly showPhone: boolean;
  /**
   * Tri-state legacy flag: `'force'` prints the tax ID whenever a number
   * exists, `'never'` suppresses it, `'auto'` prints it when the bill
   * carries applicable tax.
   */
  readonly showTaxId: 'force' | 'never' | 'auto';
  readonly showTaxBreakdown: boolean;
  readonly showTableNumber: boolean;
  readonly showCustomerName: boolean;
  readonly showCustomerPhone: boolean;
  readonly showLargeOrderNumber?: boolean;
  readonly showLogo?: boolean;
  readonly receiptLogo?: string;
  readonly receiptLogoRaster?: string;
}

/**
 * Normalized authoritative values passed in by callers. Renderers and
 * builders perform no DB IO — everything printed must be present here.
 */
export interface PrintData {
  readonly bill: BillSnapshot;
  readonly order: OrderSnapshot;
  readonly business: BusinessSnapshot;
  readonly isReprint: boolean;
}

// ---------------------------------------------------------------------------
// PrintContext — environment/capability facts, all caller-resolved
// ---------------------------------------------------------------------------

/** Injected, pure label-catalog lookup (kernel C view at the call site). */
export type LabelResolver = (conceptId: LabelConceptId, language: PrintLanguageCode) => string;

/**
 * Rendering environment for one document: paper geometry, resolved language
 * policy (kernel C), base direction (caller-injected registry fact), and
 * locale-formatting preferences derived from existing regionalization
 * helpers at the call site.
 */
export interface PrintContext {
  /** Printable paper columns (32…48 for thermal receipts today). */
  readonly columns: number;
  /** Ordered resolved languages, primary first (max 2 in v1). */
  readonly languages: ResolvedPrintLanguages;
  /** Base document direction for the primary language. */
  readonly baseDirection: TextDirection;
  /** BCP-47 locale used for date/number formatting (e.g. `en-IN`). */
  readonly locale: string;
  /** Canonical three-letter tenant currency code used for formatting. KOT rendering does not read this field. */
  readonly currency: string;
  /** Currency symbol as configured for the business. KOT rendering does not read this field. */
  readonly currencySymbol: string;
  /** Whether trailing `.00` decimals are trimmed on amounts. */
  readonly trimDecimals: boolean;
  /** Optional IANA timezone for business-local date presentation. */
  readonly timezone?: string;
  /** Pure label lookup injected from the generated print-label catalog. */
  readonly resolveLabel: LabelResolver;
}

// ---------------------------------------------------------------------------
// Document blocks v1
// ---------------------------------------------------------------------------

/** Business identity: big header name plus contact/tax facts used in footers. */
export interface BusinessHeaderBlock {
  readonly kind: 'business-header';
  readonly direction: TextDirection;
  readonly name: DirectionalText | null;
  readonly address: DirectionalText | null;
  readonly phone: DirectionalText | null;
  readonly instagramHandle: DirectionalText | null;
  /** Tax registration line, present per merchant flag + tax applicability. */
  readonly taxId: { readonly label: SemanticLabel; readonly value: DirectionalText } | null;
  /** Label used when the business phone renders as a labeled contact line. */
  readonly phoneLabel: SemanticLabel | null;
  readonly logo?: string | null;
  readonly logoRaster?: string | null;
}

/** Invoice identity: title concept, number, canonical timestamp, table. */
export interface DocumentMetaBlock {
  readonly kind: 'document-meta';
  readonly direction: TextDirection;
  /** Tax-invoice vs plain-invoice title, chosen by tax applicability. */
  readonly title: SemanticLabel;
  /** Label rendered alongside the invoice/order number. */
  readonly invoiceNumberLabel: SemanticLabel;
  /** Alternate bill-number label; layouts that head the receipt with "Bill #". */
  readonly billNumberLabel: SemanticLabel;
  /** Date label for layouts that print a labeled date line (e.g. compact). */
  readonly dateLabel: SemanticLabel;
  readonly invoiceNumber: DirectionalText;
  /** Underlying order number preserved even when billNumber is a distinct INV-... sequence. */
  readonly orderNumber?: DirectionalText | null;
  /** Whether the customer receipt should render a large bold order number callout banner. */
  readonly showLargeOrderNumber?: boolean;
  /** Canonical stored timestamp; presentation formatting is a renderer duty. */
  readonly timestamp: DirectionalText;
  /** Table reference with its (uninterpolated) label concept. */
  readonly table: { readonly label: SemanticLabel; readonly name: DirectionalText } | null;
}

/** Customer identity lines (name / number / delivery address), when present and shown. */
export interface CustomerBlock {
  readonly kind: 'customer';
  readonly direction: TextDirection;
  /** Section heading, present only for a delivery block, so it reads as the customer's details. */
  readonly heading: SemanticLabel | null;
  readonly name: DirectionalText | null;
  readonly phone: DirectionalText | null;
  /** The order's delivery address, the only address a customer block prints. */
  readonly address: DirectionalText | null;
  /** Labels for layouts that render labeled customer lines (compact). */
  readonly nameLabel: SemanticLabel;
  readonly phoneLabel: SemanticLabel;
  readonly addressLabel: SemanticLabel;
}

/** One add-on under an item row; price is its extended printed amount. */
export interface ItemAddonValue {
  readonly name: DirectionalText;
  readonly price: number;
  /** Addon unit quantity as printed truth, when the snapshot carries one. */
  readonly quantity?: number;
}

/** One item row: semantic fields only — no layout widths, no byte tokens. */
export interface ItemTableRow {
  readonly direction: TextDirection;
  readonly name: DirectionalText;
  readonly quantity: number;
  /** Per-unit price as printed truth, when the surface prints a rate column. */
  readonly unitPrice?: number;
  /** Line total as printed truth. */
  readonly amount: number;
  readonly addons: readonly ItemAddonValue[];
  readonly specialInstructions: DirectionalText | null;
}

/** Column-header labels for the item table (concepts + resolved strings). */
export interface ItemTableHeaderLabels {
  readonly item: SemanticLabel;
  readonly quantity: SemanticLabel;
  readonly rate: SemanticLabel;
  readonly amount: SemanticLabel;
}

/** Ordered item rows including addons and special instructions. */
export interface ItemTableBlock {
  readonly kind: 'item-table';
  readonly direction: TextDirection;
  readonly header: ItemTableHeaderLabels;
  /** Label rendered before an item's special instruction text. */
  readonly noteLabel: SemanticLabel;
  readonly rows: readonly ItemTableRow[];
}

/**
 * Per-component tax lines (only when the merchant shows the breakdown).
 * Component titles are printed truth from the caller's tax resolution.
 */
export interface TaxBreakdownBlock {
  readonly kind: 'tax-breakdown';
  readonly direction: TextDirection;
  readonly heading: SemanticLabel;
  readonly lines: readonly {
    readonly label: SemanticLabel;
    readonly rate: number | null;
    readonly amount: number;
  }[];
}

/**
 * Financial summary. All labels are semantic (bilingual pairs allowed);
 * sign/points suffixes ("−", "pts") are presentation choices renderers make.
 */
export interface TotalsBlock {
  readonly kind: 'totals';
  readonly direction: TextDirection;
  readonly subtotal: { readonly label: SemanticLabel; readonly amount: number };
  readonly discount: { readonly label: SemanticLabel; readonly amount: number } | null;
  /** Flat tax line, present only when no breakdown lines are emitted. */
  readonly tax: { readonly label: SemanticLabel; readonly amount: number } | null;
  /** Flat service-charge line, present when the server snapshot carries a nonzero charge. */
  readonly serviceCharge: { readonly label: SemanticLabel; readonly amount: number } | null;
  /** Flat delivery-charge line, present when the snapshot carries a nonzero charge. */
  readonly deliveryCharge: { readonly label: SemanticLabel; readonly amount: number } | null;
  /** Flat packaging-charge line, present when the snapshot carries a nonzero charge. */
  readonly packagingCharge: { readonly label: SemanticLabel; readonly amount: number } | null;
  /**
   * Itemised engine charges, passed through verbatim for the renderers that
   * print merchant-named surcharges the semantic-label catalog cannot name.
   */
  readonly chargesBreakdown: string | null;
  readonly grandTotal: { readonly label: SemanticLabel; readonly amount: number };
  readonly pointsRedeemed: { readonly label: SemanticLabel; readonly points: number } | null;
  readonly pointsEarned: { readonly label: SemanticLabel; readonly points: number } | null;
  readonly pointsBalance: { readonly label: SemanticLabel; readonly points: number } | null;
}

/** Captured payment lines; unknown methods keep their raw code as literal. */
export interface PaymentsBlock {
  readonly kind: 'payments';
  readonly direction: TextDirection;
  readonly heading: SemanticLabel;
  readonly lines: readonly {
    /** Raw payment-method code (e.g. `cash`). */
    readonly method: string;
    readonly label: SemanticLabel;
    readonly amount: number;
    /** Cash received row, present only when the payment was over-tendered. */
    readonly tendered?: { readonly label: SemanticLabel; readonly amount: number };
    /** Change row, present only when the persisted change is positive. */
    readonly change?: { readonly label: SemanticLabel; readonly amount: number };
  }[];
}

/**
 * Banner/footer/thank-you messaging. Designed so future banners (e.g. the
 * online-order banner, #284) become additional semantic entries rather than
 * ad-hoc renderer strings; the reprint banner lives here today.
 */
export interface MessageBlock {
  readonly kind: 'message';
  readonly direction: TextDirection;
  readonly reprintBanner: SemanticLabel | null;
  /** Online-order banner (#284): present whenever the order carries a platform/external id. */
  readonly onlineOrderBanner: {
    readonly label: SemanticLabel;
    readonly platform: DirectionalText;
    readonly externalOrderId: DirectionalText;
  } | null;
  readonly footerNote: DirectionalText | null;
  readonly thankYou: SemanticLabel | null;
  readonly taxIncluded: SemanticLabel;
}

/** Legal FEL (Guatemala) block: Spanish text composed by the backend, never translated. */
export interface FelBlock {
  readonly kind: 'fel';
  readonly direction: TextDirection;
  readonly snapshot: FelPrintSnapshot;
}

/** Ordered union of every PrintDocument v1 block kind. */
export type PrintDocumentBlock =
  | BusinessHeaderBlock
  | DocumentMetaBlock
  | CustomerBlock
  | ItemTableBlock
  | TaxBreakdownBlock
  | TotalsBlock
  | PaymentsBlock
  | MessageBlock
  | FelBlock;

/**
 * Renderer-independent semantic receipt document, version 1. Blocks appear
 * in canonical document order; each carries its resolved direction.
 */
export interface PrintDocument {
  readonly version: 1;
  /** Per-scope direction spec for the whole document (direction kernel). */
  readonly direction: DirectionSpec;
  /** Ordered resolved languages the document's labels were resolved in. */
  readonly languages: ResolvedPrintLanguages;
  readonly blocks: readonly PrintDocumentBlock[];
}

/** Typed accessor for one block kind within a document. */
export function getBlock<K extends PrintDocumentBlock['kind']>(
  document: PrintDocument,
  kind: K,
): Extract<PrintDocumentBlock, { kind: K }> | undefined {
  return document.blocks.find(
    (block): block is Extract<PrintDocumentBlock, { kind: K }> => block.kind === kind,
  );
}

// ---------------------------------------------------------------------------
// Builder
// ---------------------------------------------------------------------------

interface LabelContext {
  readonly ctx: PrintContext;
  readonly primary: PrintLanguageCode;
  readonly secondary?: PrintLanguageCode;
}

/** Concept ids for known payment methods; unknown methods stay literal. */
const PAYMENT_METHOD_CONCEPTS: Readonly<Record<string, LabelConceptId>> = Object.freeze({
  cash: 'pos.methodCash',
  card: 'pos.methodCard',
  wallet: 'pos.methodWallet',
});

const KOT_ORDER_TYPE_CONCEPTS: Readonly<Record<string, LabelConceptId>> = Object.freeze({
  dine_in: 'pos.orderTypeDineIn',
  delivery: 'pos.orderTypeDelivery',
  online: 'pos.orderTypeOnline',
  takeaway: 'pos.orderTypeTakeaway',
});

function resolveSemanticLabel(labels: LabelContext, conceptId: LabelConceptId): SemanticLabel {
  return Object.freeze({
    conceptId,
    primary: labels.ctx.resolveLabel(conceptId, labels.primary),
    ...(labels.secondary !== undefined
      ? { secondary: labels.ctx.resolveLabel(conceptId, labels.secondary) }
      : {}),
  });
}

function literalLabel(primary: string): SemanticLabel {
  return Object.freeze({ primary });
}

function paymentLabel(labels: LabelContext, method: string): SemanticLabel {
  const conceptId = PAYMENT_METHOD_CONCEPTS[method.toLowerCase()];
  return conceptId !== undefined ? resolveSemanticLabel(labels, conceptId) : literalLabel(method);
}

function kotOrderTypeValue(labels: LabelContext, value: string): string {
  const conceptId = KOT_ORDER_TYPE_CONCEPTS[value];
  if (conceptId === undefined) return value.replace(/_/g, ' ').trim().toUpperCase();
  return resolveSemanticLabel(labels, conceptId).primary;
}

function toTruncatedCount(value: unknown): number {
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric > 0 ? Math.floor(numeric) : 0;
}

function optionalDirectional(
  text: string | undefined | null,
  base: TextDirection,
): DirectionalText | null {
  if (text === undefined || text === null || String(text).length === 0) return null;
  return directionalText(String(text), base);
}

function toFiniteNumber(value: unknown): number {
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : 0;
}

/** Coerce a persisted optional payment amount; absent or invalid values stay undefined. */
export function optionalPaymentAmount(value: unknown): number | undefined {
  if ((typeof value !== 'number' && typeof value !== 'string') || String(value).trim() === '')
    return undefined;
  const numeric = Number(value);
  return Number.isFinite(numeric) ? numeric : undefined;
}

/** Cash receipt rows beyond the applied payment amount. */
export interface CashTenderProjection {
  /** Cash received: the persisted tendered amount, falling back to the applied amount. */
  readonly tendered: number;
  /** Change handed back; zero keeps the change row off the receipt. */
  readonly change: number;
}

/**
 * Project the optional tender fields of one cash payment. Rows print only when
 * the tender exceeded the applied amount or the persisted change is positive,
 * so exact payments and legacy records without the optional fields keep their
 * existing output and never show derived change.
 */
export function projectCashTender(payment: {
  readonly method: string;
  readonly amount: number;
  readonly tendered?: number;
  readonly change?: number;
}): CashTenderProjection | null {
  if (payment.method.toLowerCase() !== 'cash') return null;
  const tendered = optionalPaymentAmount(payment.tendered);
  const change = optionalPaymentAmount(payment.change);
  const overTendered = tendered !== undefined && tendered > payment.amount;
  const positiveChange = change !== undefined && change > 0 ? change : 0;
  if (!overTendered && positiveChange === 0) return null;
  return { tendered: tendered ?? payment.amount, change: positiveChange };
}

/**
 * Rows to print for one payment line: the applied amount first, then the
 * cash-received and change rows when the payment projects them. Every
 * renderer walks this list so the row order stays identical across surfaces.
 */
export function paymentDisplayRows(line: PaymentsBlock['lines'][number]): readonly {
  readonly label: SemanticLabel;
  readonly amount: number;
}[] {
  return [
    { label: line.label, amount: line.amount },
    ...(line.tendered ? [line.tendered] : []),
    ...(line.change ? [line.change] : []),
  ];
}

/**
 * Build a PrintDocument v1 from normalized print data. Pure: reads only its
 * arguments; performs no IO and no financial recomputation (totals, taxes
 * and payments are copied verbatim from `printData.bill`).
 */
export function buildBillDocument(printData: PrintData, printContext: PrintContext): PrintDocument {
  const { bill, order, business } = printData;
  const base = printContext.baseDirection;

  const labels: LabelContext = {
    ctx: printContext,
    primary: printContext.languages[0],
    ...(printContext.languages.length > 1 ? { secondary: printContext.languages[1] } : {}),
  };

  const taxComponents = bill.taxComponents.filter(
    (component) => toFiniteNumber(component.amount) !== 0,
  );
  const hasTax = toFiniteNumber(bill.taxAmount) !== 0 || taxComponents.length > 0;

  const showBreakdown = business.showTaxBreakdown && taxComponents.length > 0;
  const showTaxIdLine =
    business.taxRegistrationNumber.length > 0 &&
    (business.showTaxId === 'force' || (business.showTaxId === 'auto' && hasTax));

  const header: BusinessHeaderBlock = Object.freeze({
    kind: 'business-header',
    direction: base,
    logo: business.showLogo && business.receiptLogo ? business.receiptLogo : null,
    logoRaster: business.showLogo && business.receiptLogoRaster ? business.receiptLogoRaster : null,
    name: business.showName ? optionalDirectional(business.name, base) : null,
    address: business.showAddress ? optionalDirectional(business.address, base) : null,
    phone: business.showPhone ? optionalDirectional(business.phone, base) : null,
    instagramHandle: optionalDirectional(formatInstagramHandle(business.instagramHandle), base),
    taxId: showTaxIdLine
      ? Object.freeze({
          label: literalLabel(business.taxIdLabel.length > 0 ? business.taxIdLabel : 'Tax ID'),
          value: directionalText(business.taxRegistrationNumber, base),
        })
      : null,
    phoneLabel:
      business.showPhone && business.phone.length > 0
        ? resolveSemanticLabel(labels, 'receipt.phone')
        : null,
  });

  const rawOrderNumber = order.orderNumber.trim();
  const meta: DocumentMetaBlock = Object.freeze({
    kind: 'document-meta',
    direction: base,
    title: resolveSemanticLabel(labels, hasTax ? 'print.taxInvoiceTitle' : 'print.invoiceTitle'),
    invoiceNumberLabel: resolveSemanticLabel(labels, 'print.invoiceNumber'),
    billNumberLabel: resolveSemanticLabel(labels, 'receipt.billNumber'),
    dateLabel: resolveSemanticLabel(labels, 'receipt.date'),
    invoiceNumber: directionalText(
      bill.billNumber.length > 0 ? bill.billNumber : order.orderNumber,
      base,
    ),
    orderNumber: rawOrderNumber.length > 0 ? directionalText(rawOrderNumber, base) : null,
    showLargeOrderNumber: business.showLargeOrderNumber === true,
    timestamp: directionalText(order.createdAt, base),
    table:
      business.showTableNumber && order.tableName.length > 0
        ? Object.freeze({
            label: resolveSemanticLabel(labels, 'pos.tableLabel'),
            name: directionalText(order.tableName, base),
          })
        : null,
  });

  // A delivery address is what makes this a customer-details block, so it drives the heading too.
  const deliveryAddress = order.deliveryAddress.trim();
  const customer: CustomerBlock = Object.freeze({
    kind: 'customer',
    direction: base,
    heading:
      deliveryAddress.length > 0 ? resolveSemanticLabel(labels, 'print.customerDetails') : null,
    name: business.showCustomerName ? optionalDirectional(business.customerName, base) : null,
    phone: business.showCustomerPhone ? optionalDirectional(business.customerPhone, base) : null,
    address: deliveryAddress.length > 0 ? directionalText(deliveryAddress, base) : null,
    nameLabel: resolveSemanticLabel(labels, 'pos.customer'),
    phoneLabel: resolveSemanticLabel(labels, 'print.numberShort'),
    addressLabel: resolveSemanticLabel(labels, 'print.deliverySlip.address'),
  });

  const items: ItemTableBlock = Object.freeze({
    kind: 'item-table',
    direction: base,
    header: Object.freeze({
      item: resolveSemanticLabel(labels, 'receipt.item'),
      quantity: resolveSemanticLabel(labels, 'receipt.qty'),
      rate: resolveSemanticLabel(labels, 'receipt.rate'),
      amount: resolveSemanticLabel(labels, 'receipt.amount'),
    }),
    noteLabel: resolveSemanticLabel(labels, 'print.note'),
    rows: Object.freeze(
      order.items.map((item) =>
        Object.freeze({
          direction: base,
          name: directionalText(item.productName, base),
          quantity: item.quantity,
          unitPrice: item.unitPrice,
          amount: item.total,
          addons: Object.freeze(
            item.addons.map((addon) =>
              Object.freeze({
                name: directionalText(addon.name, base),
                price: addon.price,
                quantity: addon.quantity,
              }),
            ),
          ),
          specialInstructions: optionalDirectional(item.specialInstructions, base),
        }),
      ),
    ),
  });

  const breakdown: TaxBreakdownBlock = Object.freeze({
    kind: 'tax-breakdown',
    direction: base,
    heading: resolveSemanticLabel(labels, 'receipt.taxDetails'),
    lines: Object.freeze(
      (showBreakdown ? taxComponents : []).map((component) =>
        Object.freeze({
          label: literalLabel(component.title),
          rate: component.rate,
          amount: component.amount,
        }),
      ),
    ),
  });

  const totals: TotalsBlock = Object.freeze({
    kind: 'totals',
    direction: base,
    subtotal: Object.freeze({
      label: resolveSemanticLabel(labels, 'pos.subtotal'),
      amount: bill.subtotal,
    }),
    discount:
      bill.discountAmount > 0
        ? Object.freeze({
            label: resolveSemanticLabel(labels, 'pos.discount'),
            amount: bill.discountAmount,
          })
        : null,
    tax:
      !showBreakdown && toFiniteNumber(bill.taxAmount) !== 0
        ? Object.freeze({
            label: resolveSemanticLabel(labels, 'pos.tax'),
            amount: bill.taxAmount,
          })
        : null,
    serviceCharge:
      toFiniteNumber(bill.serviceCharge) !== 0
        ? Object.freeze({
            label: resolveSemanticLabel(labels, 'receipt.serviceCharge'),
            amount: toFiniteNumber(bill.serviceCharge),
          })
        : null,
    deliveryCharge:
      toFiniteNumber(bill.deliveryCharge) !== 0
        ? Object.freeze({
            label: resolveSemanticLabel(labels, 'pos.delivery'),
            amount: toFiniteNumber(bill.deliveryCharge),
          })
        : null,
    packagingCharge:
      toFiniteNumber(bill.packagingCharge) !== 0
        ? Object.freeze({
            label: resolveSemanticLabel(labels, 'pos.packaging'),
            amount: toFiniteNumber(bill.packagingCharge),
          })
        : null,
    chargesBreakdown: typeof bill.chargesBreakdown === 'string' ? bill.chargesBreakdown : null,
    grandTotal: Object.freeze({
      label: resolveSemanticLabel(labels, 'print.grandTotal'),
      amount: bill.total,
    }),
    pointsRedeemed:
      bill.pointsRedeemed > 0
        ? Object.freeze({
            label: resolveSemanticLabel(labels, 'print.pointsRedeemed'),
            points: bill.pointsRedeemed,
          })
        : null,
    pointsEarned:
      bill.pointsEarned > 0
        ? Object.freeze({
            label: resolveSemanticLabel(labels, 'print.pointsEarned'),
            points: bill.pointsEarned,
          })
        : null,
    pointsBalance:
      bill.pointsBalance !== null && bill.pointsBalance !== 0
        ? Object.freeze({
            label: resolveSemanticLabel(labels, 'print.pointsBalance'),
            points: bill.pointsBalance,
          })
        : null,
  });

  const felBlock: FelBlock | null = bill.fel
    ? Object.freeze({ kind: 'fel', direction: base, snapshot: bill.fel })
    : null;

  const payments: PaymentsBlock = Object.freeze({
    kind: 'payments',
    direction: base,
    heading: resolveSemanticLabel(labels, 'receipt.payments'),
    lines: Object.freeze(
      bill.payments
        .filter((payment) => payment.method.length > 0)
        .map((payment): PaymentsBlock['lines'][number] => {
          const line = {
            method: payment.method,
            label: paymentLabel(labels, payment.method),
            amount: payment.amount,
          };
          const tender = projectCashTender(payment);
          if (tender === null) return Object.freeze(line);
          return Object.freeze({
            ...line,
            tendered: Object.freeze({
              label: resolveSemanticLabel(labels, 'receipt.cashReceived'),
              amount: tender.tendered,
            }),
            ...(tender.change > 0
              ? {
                  change: Object.freeze({
                    label: resolveSemanticLabel(labels, 'pos.changeReturned'),
                    amount: tender.change,
                  }),
                }
              : {}),
          });
        }),
    ),
  });

  const hasOnlineOrderInfo = order.onlinePlatform.length > 0 || order.externalOrderId.length > 0;
  const messages: MessageBlock = Object.freeze({
    kind: 'message',
    direction: base,
    reprintBanner: printData.isReprint ? resolveSemanticLabel(labels, 'receipt.reprint') : null,
    onlineOrderBanner: hasOnlineOrderInfo
      ? Object.freeze({
          label: resolveSemanticLabel(labels, 'receipt.onlineOrder'),
          platform: directionalText(order.onlinePlatform, base),
          externalOrderId: directionalText(order.externalOrderId, base),
        })
      : null,
    footerNote: business.footerNote.length > 0 ? directionalText(business.footerNote, base) : null,
    thankYou: resolveSemanticLabel(labels, 'print.thankYouShort'),
    taxIncluded: resolveSemanticLabel(labels, 'receipt.taxIncluded'),
  });

  return Object.freeze({
    version: 1 as const,
    direction: resolveDirectionSpec(base),
    languages: printContext.languages,
    blocks: Object.freeze([
      header,
      customer,
      meta,
      items,
      totals,
      breakdown,
      ...(felBlock ? [felBlock] : []),
      payments,
      messages,
    ] as readonly PrintDocumentBlock[]),
  });
}

// ---------------------------------------------------------------------------
// KOT document variant (kitchen order ticket) — #443
// ---------------------------------------------------------------------------

/** Whether an order item belongs on a new kitchen ticket. */
export function isKotItemPending(status: unknown): boolean {
  return status !== 'served' && status !== 'ready';
}

/** One add-on under a KOT item row; quantity is display-only kitchen truth. */
export interface KotAddonSnapshot {
  readonly name: string;
  /** Add-on unit quantity, when greater than the default of one. */
  readonly quantity?: number;
}
/** One item on the kitchen ticket, as printed truth. */
export interface KotItemSnapshot {
  readonly productName: string;
  readonly quantity: number;
  readonly addons: readonly KotAddonSnapshot[];
  readonly specialInstructions: string;
  /** Guest seat the line is billed to, when the table orders per guest. */
  readonly guestNumber?: number | null;
}

/** The order behind the ticket (order number, canonical timestamp, table, type, optional customer). */
export interface KotOrderSnapshot {
  readonly orderNumber: string;
  readonly createdAt: string;
  readonly tableName: string;
  readonly orderType: string;
  /** Customer display name, when the order carries one. */
  readonly customerName?: string;
  /** Order-level notes (allergy alerts, packing instructions), when present. */
  readonly orderNotes?: string;
}

/**
 * Normalized authoritative values for one kitchen ticket. Pure snapshot —
 * no live rows; callers normalize before building.
 */
export interface KotPrintData {
  readonly stationName: string;
  readonly order: KotOrderSnapshot;
  readonly items: readonly KotItemSnapshot[];
  readonly showLargeOrderNumber?: boolean;
}

/** Ticket header: banner, station, order number, table, type, optional customer, time. */
export interface KotHeaderBlock {
  readonly kind: 'kot-header';
  readonly direction: TextDirection;
  readonly banner: SemanticLabel;
  readonly stationLabel: SemanticLabel;
  readonly stationName: DirectionalText;
  readonly orderNumberLabel: SemanticLabel;
  readonly orderNumber: DirectionalText;
  /** Whether the KOT header should render a large bold order number callout banner. */
  readonly showLargeOrderNumber?: boolean;
  /** Table reference with its (uninterpolated) label concept. */
  readonly table: { readonly label: SemanticLabel; readonly name: DirectionalText } | null;
  readonly orderType: {
    readonly label: SemanticLabel;
    readonly value: DirectionalText;
    readonly code: string;
  } | null;
  readonly customer: { readonly label: SemanticLabel; readonly name: DirectionalText } | null;
  readonly timeLabel: SemanticLabel;
  /** Canonical stored timestamp; presentation formatting is a renderer duty. */
  readonly timestamp: DirectionalText;
  /** Order-level notes rendered as a highlighted banner above the items. */
  readonly orderNotes?: { readonly label: SemanticLabel; readonly text: DirectionalText } | null;
}

/** Ordered kitchen item rows with addons and preparation instructions. */
export interface KotAddonValue extends DirectionalText {
  /** Add-on unit quantity, when greater than the default of one. */
  readonly quantity?: number;
}

export interface KotItemsBlock {
  readonly kind: 'kot-items';
  readonly direction: TextDirection;
  readonly rows: readonly {
    readonly quantity: number;
    readonly name: DirectionalText;
    readonly addons: readonly KotAddonValue[];
    readonly specialInstructions: DirectionalText | null;
    readonly guest?: { readonly label: SemanticLabel; readonly number: number };
  }[];
}

/** Ordered union of KOT v1 block kinds. */
export type KotDocumentBlock = KotHeaderBlock | KotItemsBlock;

/**
 * Renderer-independent semantic kitchen-ticket document, version 1.
 * KOT language policy is single-primary (v1): exactly one resolved language.
 */
export interface KotDocument {
  readonly version: 1;
  readonly direction: DirectionSpec;
  readonly languages: ResolvedPrintLanguages;
  readonly blocks: readonly KotDocumentBlock[];
}

// ---------------------------------------------------------------------------
// Delivery slip document v1
// ---------------------------------------------------------------------------

export type DeliverySlipAddressSource = 'order' | 'customer';

/** Inputs to the customer-number visibility rule, all caller-resolved. */
export interface CustomerNumberVisibility {
  /** The merchant's `bill_show_customer_phone` setting. */
  readonly showOnReceipts: boolean;
  /** The merchant's `bill_delivery_show_customer_phone_always` override. */
  readonly alwaysForDeliveryOrders: boolean;
  /** The order type being printed, e.g. `delivery`. */
  readonly orderType: string;
}

export function shouldShowCustomerNumber(visibility: CustomerNumberVisibility): boolean {
  if (visibility.showOnReceipts) return true;
  return visibility.alwaysForDeliveryOrders && visibility.orderType.trim() === 'delivery';
}

export interface DeliverySlipContactBlock {
  readonly kind: 'delivery-slip-contact';
  readonly direction: TextDirection;
  readonly name: DirectionalText | null;
  /** Always the full number. The slip is the one document where it is the point. */
  readonly phone: DirectionalText | null;
  readonly address: DirectionalText | null;
  /** Which record the printed address came from, when an address is present. */
  readonly addressSource: DeliverySlipAddressSource | null;
  readonly addressTruncatedChars: number;
  readonly nameLabel: SemanticLabel;
  readonly phoneLabel: SemanticLabel;
  readonly addressLabel: SemanticLabel;
}

export interface DeliverySlipItemRow {
  readonly direction: TextDirection;
  readonly name: DirectionalText;
  readonly quantity: number;
  readonly addons: readonly DeliverySlipItemAddon[];
  readonly specialInstructions: DirectionalText | null;
}

export interface DeliverySlipItemAddon extends DirectionalText {
  readonly quantity?: number;
}

export interface DeliverySlipItemsBlock {
  readonly kind: 'delivery-slip-items';
  readonly direction: TextDirection;
  readonly rows: readonly DeliverySlipItemRow[];
}

export interface DeliverySlipHeaderBlock {
  readonly kind: 'delivery-slip-header';
  readonly direction: TextDirection;
  readonly banner: SemanticLabel;
  readonly title: SemanticLabel;
  readonly orderNumberLabel: SemanticLabel;
  readonly orderNumber: DirectionalText;
  readonly orderType: {
    readonly label: SemanticLabel;
    readonly value: DirectionalText;
    readonly code: string;
  } | null;
  readonly timeLabel: SemanticLabel;
  readonly timestamp: DirectionalText;
}

/**
 * The order-level note, printed once for the whole delivery. Distinct from an
 * item's `specialInstructions`: a courier instruction ("do not ring the
 * doorbell") belongs to the order, and printing it per line would repeat it.
 */
export interface DeliverySlipNotesBlock {
  readonly kind: 'delivery-slip-notes';
  readonly direction: TextDirection;
  readonly note: DirectionalText | null;
  readonly label: SemanticLabel;
  /** Characters dropped from an over-long note, 0 when it printed whole. */
  readonly noteTruncatedChars: number;
  /** Courier-only note; unlike `note`, it never reaches a kitchen ticket or receipt. */
  readonly deliveryNote: DirectionalText | null;
  readonly deliveryNoteLabel: SemanticLabel;
  readonly deliveryNoteTruncatedChars: number;
}

/** Payment or collection status for the courier. */
export interface DeliverySlipPaymentBlock {
  readonly kind: 'delivery-slip-payment';
  readonly direction: TextDirection;
  readonly status: DeliverySlipPaymentSummary['status'];
  readonly label: SemanticLabel;
  readonly methodLabel?: SemanticLabel;
  readonly methodName?: DirectionalText;
  readonly amountText: DirectionalText;
  readonly detailsText?: DirectionalText;
}

/**
 * The order note is bounded on the way in by `max_order_notes_length` (a tenant
 * setting, 200 by default), so a raised setting or a legacy row can carry more than
 * a slip should spend. The address clamps for the same reason: an unbounded field
 * turns a courier sheet into a roll, and text that ends without saying so reads as
 * the whole instruction.
 *
 * Declared here, not in a renderer, because the slip renders three ways — the
 * backend ESC/POS pipeline, the browser WebUSB encoder, and the browser web-print
 * fragment. All three import this number, so a merchant gets the same courier sheet
 * whichever printer they own.
 */
export const MAX_DELIVERY_SLIP_NOTE_CHARS = 200;

/**
 * Clamp free text to a print budget, walking whole grapheme clusters so a cut never
 * lands inside a surrogate pair or a combining sequence.
 *
 * This lives beside the budget rather than in a renderer because the slip has three
 * of them. When each clamped for itself they disagreed: the backend counted UTF-16
 * units, the browser paths counted code points, and any note containing an emoji
 * printed twice as long on the browser while a truncation marker claimed otherwise.
 * The number and the algorithm that applies it have to travel together.
 */
export function clampDeliverySlipText(
  text: string,
  maxChars: number = MAX_DELIVERY_SLIP_NOTE_CHARS,
): { text: string; truncatedChars: number } {
  if (text.length <= maxChars) return { text, truncatedChars: 0 };
  const kept: string[] = [];
  let units = 0;
  for (const cluster of graphemeSegments(text)) {
    const size = cluster.length;
    if (units + size > maxChars) break;
    kept.push(cluster);
    units += size;
  }
  const keptText = kept.join('');
  return { text: keptText, truncatedChars: text.length - keptText.length };
}

/** Keep custom payment names bounded and safe for printer command parsers. */
export function sanitizeDeliverySlipPaymentMethod(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value
    .replace(/[\u0000-\u001f\u007f{}]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60);
}

/**
 * Expected collection method for an unpaid balance, rendered identically across all slip paths.
 */
export function deliverySlipExpectedPaymentText(
  expectedMethod: unknown,
  resolveLabel: (conceptId: LabelConceptId) => string,
  expectedMethodIsCustom = false,
): string {
  const method = sanitizeDeliverySlipPaymentMethod(expectedMethod);
  // A configured method named "Pending" or "Unknown" was recorded as its own
  // identity, so its historical name prints literally instead of collapsing
  // into the localized sentinel for that word.
  if (expectedMethodIsCustom) {
    return `${resolveLabel('print.deliverySlip.expectedPayment')}: ${method || resolveLabel('common.unknown')}`;
  }
  const normalized = method.toLowerCase();
  if (normalized === 'cash') return resolveLabel('print.deliverySlip.cashOnDelivery');
  const methodConcept = PAYMENT_METHOD_CONCEPTS[normalized];
  const value = !method
    ? resolveLabel('common.unknown')
    : normalized === 'pending'
      ? resolveLabel('orders.pending')
      : methodConcept !== undefined
        ? resolveLabel(methodConcept)
        : method;
  return `${resolveLabel('print.deliverySlip.expectedPayment')}: ${value}`;
}

export interface DeliverySlipPaymentSummary {
  readonly status: 'paid' | 'unpaid' | 'refunded' | 'partially_refunded';
  readonly method?: string;
  readonly methods?: readonly string[];
  readonly amount: number;
  readonly amountDue: number;
}

export interface DeliverySlipPaymentBill {
  readonly split_group_id?: unknown;
  readonly payment_status?: unknown;
  readonly total?: unknown;
  readonly balance?: unknown;
  readonly payment_method?: unknown;
  readonly payment_details?: unknown;
}

export function resolveDeliverySlipPaymentSummary(
  orderTotal: unknown,
  billOrBills?: DeliverySlipPaymentBill | readonly DeliverySlipPaymentBill[] | null,
  minorUnitFactor = 100,
): DeliverySlipPaymentSummary | undefined {
  const bills = Array.isArray(billOrBills) ? billOrBills : billOrBills ? [billOrBills] : [];
  const factor =
    Number.isSafeInteger(minorUnitFactor) && minorUnitFactor > 0 ? minorUnitFactor : 100;
  const closedStatuses = new Set(['paid', 'refunded', 'partially_refunded']);
  const refundBills = bills.filter(
    (bill) => bill.payment_status === 'refunded' || bill.payment_status === 'partially_refunded',
  );
  const allPaid = bills.length > 0 && bills.every((bill) => bill.payment_status === 'paid');
  const allRefunded = bills.length > 0 && bills.every((bill) => bill.payment_status === 'refunded');

  const toMinorUnits = (value: unknown): number | undefined => {
    const amount = optionalPaymentAmount(value);
    return amount === undefined || amount < 0 ? undefined : Math.round(amount * factor);
  };
  const sumAmounts = (values: unknown[]): number | undefined => {
    const minors = values.map(toMinorUnits);
    return minors.some((amount) => amount === undefined)
      ? undefined
      : (minors as number[]).reduce((sum, amount) => sum + amount, 0) / factor;
  };

  const balances = bills.map((bill) => {
    const paymentStatus = String(bill.payment_status ?? '');
    return (
      bill.balance ??
      (closedStatuses.has(paymentStatus) ? 0 : bills.length === 1 ? orderTotal : undefined)
    );
  });
  const orderTotalMinorUnits = bills.length === 0 ? toMinorUnits(orderTotal) : undefined;
  const amountDue =
    bills.length > 0
      ? sumAmounts(balances)
      : orderTotalMinorUnits === undefined
        ? undefined
        : orderTotalMinorUnits / factor;

  let status: DeliverySlipPaymentSummary['status'];
  let paymentAmount: number | undefined;
  if (allRefunded) {
    status = 'refunded';
    paymentAmount = 0;
  } else if (refundBills.length > 0) {
    status = 'partially_refunded';
    paymentAmount = 0;
  } else if (allPaid) {
    status = 'paid';
    paymentAmount = sumAmounts(
      bills.map((bill) => bill.total ?? (bills.length === 1 ? orderTotal : undefined)),
    );
  } else {
    status = 'unpaid';
    paymentAmount = amountDue;
  }

  if (paymentAmount === undefined || paymentAmount < 0 || amountDue === undefined) return undefined;

  const paymentMethods: string[] = [];
  if (status === 'paid') {
    for (const bill of bills) {
      const existingMethodCount = paymentMethods.length;
      let paymentDetails = bill.payment_details;
      if (typeof paymentDetails === 'string') {
        try {
          paymentDetails = JSON.parse(paymentDetails);
        } catch {
          paymentDetails = null;
        }
      }
      const paymentLines = Array.isArray(paymentDetails)
        ? paymentDetails
        : paymentDetails && typeof paymentDetails === 'object'
          ? [paymentDetails]
          : [];
      for (const line of paymentLines) {
        if (!line || typeof line !== 'object') continue;
        const method = sanitizeDeliverySlipPaymentMethod((line as { method?: unknown }).method);
        if (
          method &&
          !paymentMethods.some((existing) => existing.toLowerCase() === method.toLowerCase())
        ) {
          paymentMethods.push(method);
        }
      }
      const billMethod = sanitizeDeliverySlipPaymentMethod(bill.payment_method);
      if (
        paymentMethods.length === existingMethodCount &&
        billMethod &&
        !paymentMethods.some((existing) => existing.toLowerCase() === billMethod.toLowerCase())
      ) {
        paymentMethods.push(billMethod);
      }
    }
  }

  return Object.freeze({
    status,
    ...(status === 'paid' && paymentMethods.length > 1
      ? { methods: Object.freeze(paymentMethods) }
      : status === 'paid' && paymentMethods.length === 1
        ? { method: paymentMethods[0] }
        : {}),
    amount: paymentAmount,
    amountDue,
  });
}

export type DeliverySlipBlockKind = DeliverySlipDocumentBlock['kind'];

export type DeliverySlipDocumentBlock =
  | DeliverySlipHeaderBlock
  | DeliverySlipContactBlock
  | DeliverySlipNotesBlock
  | DeliverySlipPaymentBlock
  | DeliverySlipItemsBlock;

export interface DeliverySlipPrintData {
  readonly order: {
    readonly orderNumber: string;
    readonly createdAt: string;
    readonly orderType: string;
  };
  /** Order-level note. Absent or blank means the slip prints exactly as before. */
  readonly note?: string;
  /** Characters dropped from a legacy or over-long note, 0 when it printed whole. */
  readonly noteTruncatedChars?: number;
  /** Courier-only note for this delivery. Absent or blank prints nothing. */
  readonly deliveryNote?: string;
  readonly deliveryNoteTruncatedChars?: number;
  readonly contact: {
    readonly name: string;
    /** Full number, country code already prefixed by the caller. */
    readonly phone: string;
    readonly address: string;
    readonly addressSource: DeliverySlipAddressSource | null;
    /** Characters dropped from a legacy over-long address, 0 when it printed whole. */
    readonly addressTruncatedChars?: number;
  };
  readonly payment?: {
    readonly status: DeliverySlipPaymentSummary['status'];
    readonly method?: string;
    readonly methods?: readonly string[];
    readonly amount: number;
    readonly amountDue: number;
    readonly formattedAmount: string;
    readonly formattedAmountDue?: string;
    /** Method expected at handover, separate from any captured payment; absent is unknown. */
    readonly expectedMethod?: string;
    /** True when `expectedMethod` is a configured method's stored name, so it prints literally. */
    readonly expectedMethodIsCustom?: boolean;
  };
  readonly items: readonly {
    readonly productName: string;
    readonly quantity: number;
    readonly addons: readonly { readonly name: string; readonly quantity?: number }[];
    readonly specialInstructions: string;
  }[];
}

/**
 * Renderer-independent semantic delivery slip, version 1. Single-primary
 * language like the KOT: a courier reads one sheet, not a bilingual receipt.
 */
export interface DeliverySlipDocument {
  readonly version: 1;
  readonly direction: DirectionSpec;
  readonly languages: ResolvedPrintLanguages;
  readonly blocks: readonly DeliverySlipDocumentBlock[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object';
}

function isDirection(value: unknown): value is TextDirection {
  return value === 'ltr' || value === 'rtl';
}

function isDirectionSpec(value: unknown): value is DirectionSpec {
  return (
    isRecord(value) &&
    isDirection(value.base) &&
    isDirection(value.document) &&
    isDirection(value.block) &&
    isDirection(value.value)
  );
}

function isLanguages(value: unknown): value is ResolvedPrintLanguages {
  return (
    Array.isArray(value) &&
    (value.length === 1 || value.length === 2) &&
    value.every((language) => typeof language === 'string' && language.length > 0)
  );
}

function isSemanticLabel(value: unknown): value is SemanticLabel {
  return (
    isRecord(value) &&
    typeof value.primary === 'string' &&
    (value.conceptId === undefined || typeof value.conceptId === 'string') &&
    (value.secondary === undefined || typeof value.secondary === 'string')
  );
}

function isDirectionalText(value: unknown): value is DirectionalText {
  return isRecord(value) && typeof value.text === 'string' && isDirection(value.direction);
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function isOptionalDirectionalText(value: unknown): value is DirectionalText | null {
  return value === null || isDirectionalText(value);
}

function isPrintDocumentBlock(value: unknown): value is PrintDocumentBlock {
  if (!isRecord(value) || !isDirection(value.direction) || typeof value.kind !== 'string')
    return false;
  switch (value.kind) {
    case 'business-header':
      return (
        isOptionalDirectionalText(value.name) &&
        isOptionalDirectionalText(value.address) &&
        isOptionalDirectionalText(value.phone) &&
        isOptionalDirectionalText(value.instagramHandle) &&
        (value.taxId === null ||
          (isRecord(value.taxId) &&
            isSemanticLabel(value.taxId.label) &&
            isDirectionalText(value.taxId.value))) &&
        (value.phoneLabel === null || isSemanticLabel(value.phoneLabel))
      );
    case 'document-meta':
      return (
        isSemanticLabel(value.title) &&
        isSemanticLabel(value.invoiceNumberLabel) &&
        isSemanticLabel(value.billNumberLabel) &&
        isSemanticLabel(value.dateLabel) &&
        isDirectionalText(value.invoiceNumber) &&
        (value.orderNumber === undefined || isOptionalDirectionalText(value.orderNumber)) &&
        (value.showLargeOrderNumber === undefined ||
          typeof value.showLargeOrderNumber === 'boolean') &&
        isDirectionalText(value.timestamp) &&
        (value.table === null ||
          (isRecord(value.table) &&
            isSemanticLabel(value.table.label) &&
            isDirectionalText(value.table.name)))
      );
    case 'customer':
      return (
        (value.heading === null || isSemanticLabel(value.heading)) &&
        isOptionalDirectionalText(value.name) &&
        isOptionalDirectionalText(value.phone) &&
        isOptionalDirectionalText(value.address) &&
        isSemanticLabel(value.nameLabel) &&
        isSemanticLabel(value.phoneLabel) &&
        isSemanticLabel(value.addressLabel)
      );
    case 'item-table':
      return (
        isRecord(value.header) &&
        isSemanticLabel(value.header.item) &&
        isSemanticLabel(value.header.quantity) &&
        isSemanticLabel(value.header.rate) &&
        isSemanticLabel(value.header.amount) &&
        isSemanticLabel(value.noteLabel) &&
        Array.isArray(value.rows) &&
        value.rows.every(
          (row) =>
            isRecord(row) &&
            isDirection(row.direction) &&
            isDirectionalText(row.name) &&
            isFiniteNumber(row.quantity) &&
            (row.unitPrice === undefined || isFiniteNumber(row.unitPrice)) &&
            isFiniteNumber(row.amount) &&
            Array.isArray(row.addons) &&
            row.addons.every(
              (addon) =>
                isRecord(addon) &&
                isDirectionalText(addon.name) &&
                isFiniteNumber(addon.price) &&
                (addon.quantity === undefined || isFiniteNumber(addon.quantity)),
            ) &&
            isOptionalDirectionalText(row.specialInstructions),
        )
      );
    case 'tax-breakdown':
      return (
        isSemanticLabel(value.heading) &&
        Array.isArray(value.lines) &&
        value.lines.every(
          (line) =>
            isRecord(line) &&
            isSemanticLabel(line.label) &&
            (line.rate === null || isFiniteNumber(line.rate)) &&
            isFiniteNumber(line.amount),
        )
      );
    case 'totals':
      return (
        ['subtotal', 'grandTotal'].every(
          (key) =>
            isRecord(value[key]) &&
            isSemanticLabel(value[key].label) &&
            isFiniteNumber(value[key].amount),
        ) &&
        ['discount', 'tax', 'serviceCharge', 'deliveryCharge', 'packagingCharge'].every(
          (key) =>
            value[key] === null ||
            (isRecord(value[key]) &&
              isSemanticLabel(value[key].label) &&
              isFiniteNumber(value[key].amount)),
        ) &&
        (value.chargesBreakdown === null || typeof value.chargesBreakdown === 'string') &&
        ['pointsRedeemed', 'pointsEarned', 'pointsBalance'].every(
          (key) =>
            value[key] === null ||
            (isRecord(value[key]) &&
              isSemanticLabel(value[key].label) &&
              isFiniteNumber(value[key].points)),
        )
      );
    case 'payments':
      return (
        isSemanticLabel(value.heading) &&
        Array.isArray(value.lines) &&
        value.lines.every(
          (line) =>
            isRecord(line) &&
            typeof line.method === 'string' &&
            isSemanticLabel(line.label) &&
            isFiniteNumber(line.amount) &&
            (line.tendered === undefined ||
              (isRecord(line.tendered) &&
                isSemanticLabel(line.tendered.label) &&
                isFiniteNumber(line.tendered.amount))) &&
            (line.change === undefined ||
              (isRecord(line.change) &&
                isSemanticLabel(line.change.label) &&
                isFiniteNumber(line.change.amount))),
        )
      );
    case 'message':
      return (
        (value.reprintBanner === null || isSemanticLabel(value.reprintBanner)) &&
        (value.onlineOrderBanner === null ||
          (isRecord(value.onlineOrderBanner) &&
            isSemanticLabel(value.onlineOrderBanner.label) &&
            isDirectionalText(value.onlineOrderBanner.platform) &&
            isDirectionalText(value.onlineOrderBanner.externalOrderId))) &&
        isOptionalDirectionalText(value.footerNote) &&
        (value.thankYou === null || isSemanticLabel(value.thankYou)) &&
        isSemanticLabel(value.taxIncluded)
      );
    case 'fel':
      return isFelPrintSnapshot(value.snapshot);
    default:
      return false;
  }
}

function isFelPrintSnapshot(value: unknown): value is FelPrintSnapshot {
  return (
    isRecord(value) &&
    (value.mode === 'certified' || value.mode === 'contingency' || value.mode === 'external') &&
    typeof value.title === 'string' &&
    isRecord(value.emitter) &&
    ['nombreComercial', 'razonSocial', 'nit', 'direccion'].every(
      (key) => typeof (value.emitter as Record<string, unknown>)[key] === 'string',
    ) &&
    Array.isArray(value.rows) &&
    value.rows.every(
      (row) => isRecord(row) && typeof row.label === 'string' && typeof row.value === 'string',
    ) &&
    Array.isArray(value.phrases) &&
    value.phrases.every((phrase) => typeof phrase === 'string') &&
    (value.legend === null || typeof value.legend === 'string') &&
    (value.tipNote === null || typeof value.tipNote === 'string')
  );
}

export function isPrintDocument(value: unknown): value is PrintDocument {
  const blockKinds = new Set([
    'business-header',
    'document-meta',
    'customer',
    'item-table',
    'tax-breakdown',
    'totals',
    'payments',
    'message',
  ]);
  if (
    isRecord(value) &&
    Array.isArray(value.blocks) &&
    value.blocks.some((block) => isRecord(block) && block.kind === 'fel')
  ) {
    blockKinds.add('fel');
  }
  return (
    isRecord(value) &&
    value.version === 1 &&
    isDirectionSpec(value.direction) &&
    isLanguages(value.languages) &&
    Array.isArray(value.blocks) &&
    value.blocks.length === blockKinds.size &&
    value.blocks.every(isPrintDocumentBlock) &&
    value.blocks.every((block) => isRecord(block) && blockKinds.has(block.kind)) &&
    new Set(value.blocks.map((block) => (isRecord(block) ? block.kind : undefined))).size ===
      value.blocks.length
  );
}

function isKotDocumentBlock(value: unknown): value is KotDocumentBlock {
  if (!isRecord(value) || !isDirection(value.direction) || typeof value.kind !== 'string')
    return false;
  if (value.kind === 'kot-header') {
    return (
      isSemanticLabel(value.banner) &&
      isSemanticLabel(value.stationLabel) &&
      isDirectionalText(value.stationName) &&
      isSemanticLabel(value.orderNumberLabel) &&
      isDirectionalText(value.orderNumber) &&
      (value.showLargeOrderNumber === undefined ||
        typeof value.showLargeOrderNumber === 'boolean') &&
      (value.table === null ||
        (isRecord(value.table) &&
          isSemanticLabel(value.table.label) &&
          isDirectionalText(value.table.name))) &&
      (value.orderType === null ||
        (isRecord(value.orderType) &&
          isSemanticLabel(value.orderType.label) &&
          isDirectionalText(value.orderType.value) &&
          typeof value.orderType.code === 'string')) &&
      (value.customer === null ||
        (isRecord(value.customer) &&
          isSemanticLabel(value.customer.label) &&
          isDirectionalText(value.customer.name))) &&
      isSemanticLabel(value.timeLabel) &&
      isDirectionalText(value.timestamp) &&
      (value.orderNotes === undefined ||
        value.orderNotes === null ||
        (isRecord(value.orderNotes) &&
          isSemanticLabel(value.orderNotes.label) &&
          isDirectionalText(value.orderNotes.text)))
    );
  }
  if (value.kind !== 'kot-items' || !Array.isArray(value.rows)) return false;
  return value.rows.every(
    (row) =>
      isRecord(row) &&
      isFiniteNumber(row.quantity) &&
      isDirectionalText(row.name) &&
      Array.isArray(row.addons) &&
      row.addons.every(
        (addon) =>
          isRecord(addon) &&
          isDirectionalText(addon) &&
          (addon.quantity === undefined || isFiniteNumber(addon.quantity)),
      ) &&
      isOptionalDirectionalText(row.specialInstructions) &&
      (row.guest === undefined ||
        (isRecord(row.guest) &&
          isSemanticLabel(row.guest.label) &&
          isFiniteNumber(row.guest.number))),
  );
}

export function isKotDocument(value: unknown): value is KotDocument {
  return (
    isRecord(value) &&
    value.version === 1 &&
    isDirectionSpec(value.direction) &&
    isLanguages(value.languages) &&
    value.languages.length === 1 &&
    Array.isArray(value.blocks) &&
    value.blocks.length === 2 &&
    isRecord(value.blocks[0]) &&
    value.blocks[0].kind === 'kot-header' &&
    isRecord(value.blocks[1]) &&
    value.blocks[1].kind === 'kot-items' &&
    value.blocks.filter((block) => isRecord(block) && block.kind === 'kot-header').length === 1 &&
    value.blocks.filter((block) => isRecord(block) && block.kind === 'kot-items').length === 1 &&
    value.blocks.every(isKotDocumentBlock)
  );
}

/**
 * Build a KotDocument v1 from normalized kitchen-ticket data. Pure: reads
 * only its arguments and performs no IO or recomputation.
 */
export function buildKotDocument(printData: KotPrintData, printContext: PrintContext): KotDocument {
  const base = printContext.baseDirection;
  const primary = printContext.languages[0];

  const labels: LabelContext = { ctx: printContext, primary };

  const header: KotHeaderBlock = Object.freeze({
    kind: 'kot-header',
    direction: base,
    banner: resolveSemanticLabel(labels, 'print.kot.banner'),
    stationLabel: resolveSemanticLabel(labels, 'print.kot.station'),
    stationName: directionalText(String(printData.stationName ?? ''), base),
    orderNumberLabel: resolveSemanticLabel(labels, 'pos.orderNumber'),
    orderNumber: directionalText(String(printData.order?.orderNumber ?? ''), base),
    ...(typeof printData.showLargeOrderNumber === 'boolean'
      ? { showLargeOrderNumber: printData.showLargeOrderNumber }
      : {}),
    table:
      typeof printData.order?.tableName === 'string' && printData.order.tableName.length > 0
        ? Object.freeze({
            label: resolveSemanticLabel(labels, 'pos.tableLabel'),
            name: directionalText(printData.order.tableName, base),
          })
        : null,
    orderType:
      typeof printData.order?.orderType === 'string' && printData.order.orderType.length > 0
        ? Object.freeze({
            label: resolveSemanticLabel(labels, 'print.kot.type'),
            value: directionalText(kotOrderTypeValue(labels, printData.order.orderType), base),
            code: printData.order.orderType,
          })
        : null,
    customer:
      typeof printData.order?.customerName === 'string' && printData.order.customerName.length > 0
        ? Object.freeze({
            label: resolveSemanticLabel(labels, 'pos.customer'),
            name: directionalText(printData.order.customerName, base),
          })
        : null,
    timeLabel: resolveSemanticLabel(labels, 'print.time'),
    timestamp: directionalText(String(printData.order?.createdAt ?? ''), base),
    orderNotes:
      typeof printData.order?.orderNotes === 'string' &&
      printData.order.orderNotes.trim().length > 0
        ? Object.freeze({
            label: resolveSemanticLabel(labels, 'print.note'),
            text: directionalText(printData.order.orderNotes.trim(), base),
          })
        : null,
  });

  const items: KotItemsBlock = Object.freeze({
    kind: 'kot-items',
    direction: base,
    rows: Object.freeze(
      (Array.isArray(printData.items) ? printData.items : []).map((item) =>
        Object.freeze({
          quantity: Number(item?.quantity) || 0,
          name: directionalText(String(item?.productName ?? ''), base),
          addons: Object.freeze(
            (item?.addons ?? new Array<KotAddonSnapshot>())
              .filter(
                (addon: KotAddonSnapshot) =>
                  typeof addon?.name === 'string' && addon.name.length > 0,
              )
              .map((addon: KotAddonSnapshot) =>
                Object.freeze({
                  ...directionalText(String(addon.name), base),
                  ...(typeof addon.quantity === 'number' &&
                  Number.isFinite(addon.quantity) &&
                  addon.quantity > 0
                    ? { quantity: addon.quantity }
                    : {}),
                }),
              ),
          ),
          specialInstructions: optionalDirectional(item?.specialInstructions, base),
          ...(Number.isInteger(item?.guestNumber) && Number(item?.guestNumber) > 0
            ? {
                guest: Object.freeze({
                  label: resolveSemanticLabel(labels, 'print.kot.guest'),
                  number: Number(item.guestNumber),
                }),
              }
            : {}),
        }),
      ),
    ),
  });

  return Object.freeze({
    version: 1 as const,
    direction: resolveDirectionSpec(base),
    languages: printContext.languages,
    blocks: Object.freeze([header, items] as readonly KotDocumentBlock[]),
  });
}

function isDeliverySlipDocumentBlock(value: unknown): value is DeliverySlipDocumentBlock {
  if (!isRecord(value) || !isDirection(value.direction) || typeof value.kind !== 'string')
    return false;
  if (value.kind === 'delivery-slip-contact') {
    return (
      (value.name === null || isDirectionalText(value.name)) &&
      (value.phone === null || isDirectionalText(value.phone)) &&
      (value.address === null || isDirectionalText(value.address)) &&
      (value.addressSource === null ||
        value.addressSource === 'order' ||
        value.addressSource === 'customer') &&
      isFiniteNumber(value.addressTruncatedChars) &&
      isSemanticLabel(value.nameLabel) &&
      isSemanticLabel(value.phoneLabel) &&
      isSemanticLabel(value.addressLabel)
    );
  }
  if (value.kind === 'delivery-slip-header') {
    return (
      isSemanticLabel(value.banner) &&
      isSemanticLabel(value.title) &&
      isSemanticLabel(value.orderNumberLabel) &&
      isDirectionalText(value.orderNumber) &&
      (value.orderType === null ||
        (isRecord(value.orderType) &&
          isSemanticLabel(value.orderType.label) &&
          isDirectionalText(value.orderType.value) &&
          typeof value.orderType.code === 'string')) &&
      isSemanticLabel(value.timeLabel) &&
      isDirectionalText(value.timestamp)
    );
  }
  if (value.kind === 'delivery-slip-notes') {
    return (
      isOptionalDirectionalText(value.note) &&
      isSemanticLabel(value.label) &&
      isFiniteNumber(value.noteTruncatedChars) &&
      isOptionalDirectionalText(value.deliveryNote) &&
      isSemanticLabel(value.deliveryNoteLabel) &&
      isFiniteNumber(value.deliveryNoteTruncatedChars)
    );
  }
  if (value.kind === 'delivery-slip-payment') {
    return (
      (value.status === 'paid' ||
        value.status === 'unpaid' ||
        value.status === 'refunded' ||
        value.status === 'partially_refunded') &&
      isSemanticLabel(value.label) &&
      (value.methodLabel === undefined || isSemanticLabel(value.methodLabel)) &&
      (value.methodName === undefined || isDirectionalText(value.methodName)) &&
      isDirectionalText(value.amountText) &&
      (value.detailsText === undefined || isDirectionalText(value.detailsText))
    );
  }
  if (value.kind !== 'delivery-slip-items' || !Array.isArray(value.rows)) return false;
  return value.rows.every(
    (row) =>
      isRecord(row) &&
      isDirectionalText(row.name) &&
      isFiniteNumber(row.quantity) &&
      Array.isArray(row.addons) &&
      row.addons.every(
        (addon) =>
          isRecord(addon) &&
          isDirectionalText(addon) &&
          (addon.quantity === undefined || isFiniteNumber(addon.quantity)),
      ) &&
      isOptionalDirectionalText(row.specialInstructions),
  );
}

export function isDeliverySlipDocument(value: unknown): value is DeliverySlipDocument {
  if (
    !isRecord(value) ||
    value.version !== 1 ||
    !isDirectionSpec(value.direction) ||
    !isLanguages(value.languages) ||
    value.languages.length !== 1 ||
    !Array.isArray(value.blocks) ||
    !value.blocks.every(isDeliverySlipDocumentBlock)
  )
    return false;

  // Header first, exactly one contact, optional notes and payment, items last.
  const kinds = value.blocks.map((block) => (block as { kind: string }).kind);
  const count = (kind: DeliverySlipBlockKind): number =>
    kinds.filter((entry) => entry === kind).length;
  const at = (kind: DeliverySlipBlockKind): number => kinds.indexOf(kind);
  if (
    count('delivery-slip-header') !== 1 ||
    count('delivery-slip-contact') !== 1 ||
    count('delivery-slip-items') !== 1
  ) {
    return false;
  }
  if (count('delivery-slip-notes') > 1) return false;
  if (count('delivery-slip-payment') > 1) return false;
  if (at('delivery-slip-header') !== 0 || at('delivery-slip-items') !== kinds.length - 1)
    return false;
  if (at('delivery-slip-contact') > at('delivery-slip-items')) return false;
  const notesAt = at('delivery-slip-notes');
  const paymentAt = at('delivery-slip-payment');
  if (
    notesAt !== -1 &&
    !(at('delivery-slip-contact') < notesAt && notesAt < at('delivery-slip-items'))
  )
    return false;
  if (
    paymentAt !== -1 &&
    !(at('delivery-slip-contact') < paymentAt && paymentAt < at('delivery-slip-items'))
  )
    return false;
  return notesAt === -1 || paymentAt === -1 || notesAt < paymentAt;
}

export function buildDeliverySlipDocument(
  printData: DeliverySlipPrintData,
  printContext: PrintContext,
): DeliverySlipDocument {
  const base = printContext.baseDirection;
  const labels: LabelContext = { ctx: printContext, primary: printContext.languages[0] };

  const orderTypeCode = String(printData.order?.orderType ?? '').trim();

  const header: DeliverySlipHeaderBlock = Object.freeze({
    kind: 'delivery-slip-header',
    direction: base,
    banner: resolveSemanticLabel(labels, 'print.deliverySlip.banner'),
    title: resolveSemanticLabel(labels, 'print.deliverySlip.title'),
    orderNumberLabel: resolveSemanticLabel(labels, 'pos.orderNumber'),
    orderNumber: directionalText(String(printData.order?.orderNumber ?? ''), base),
    orderType:
      orderTypeCode.length > 0
        ? Object.freeze({
            label: resolveSemanticLabel(labels, 'print.kot.type'),
            value: directionalText(kotOrderTypeValue(labels, orderTypeCode), base),
            code: orderTypeCode,
          })
        : null,
    timeLabel: resolveSemanticLabel(labels, 'print.time'),
    timestamp: directionalText(String(printData.order?.createdAt ?? ''), base),
  });

  const address = String(printData.contact?.address ?? '');

  const contact: DeliverySlipContactBlock = Object.freeze({
    kind: 'delivery-slip-contact',
    direction: base,
    name: optionalDirectional(printData.contact?.name, base),
    phone: optionalDirectional(printData.contact?.phone, base),
    address: optionalDirectional(address, base),
    addressSource: address.length > 0 ? (printData.contact?.addressSource ?? 'customer') : null,
    addressTruncatedChars:
      address.length > 0 ? toTruncatedCount(printData.contact?.addressTruncatedChars) : 0,
    nameLabel: resolveSemanticLabel(labels, 'pos.customer'),
    phoneLabel: resolveSemanticLabel(labels, 'print.numberShort'),
    addressLabel: resolveSemanticLabel(labels, 'print.deliverySlip.address'),
  });

  const note = String(printData.note ?? '').trim();
  const deliveryNote = String(printData.deliveryNote ?? '').trim();
  const notes: DeliverySlipNotesBlock = Object.freeze({
    kind: 'delivery-slip-notes',
    direction: base,
    note: optionalDirectional(note, base),
    label: resolveSemanticLabel(labels, 'print.note'),
    noteTruncatedChars: toTruncatedCount(printData.noteTruncatedChars),
    deliveryNote: optionalDirectional(deliveryNote, base),
    deliveryNoteLabel: resolveSemanticLabel(labels, 'print.deliverySlip.deliveryNote'),
    deliveryNoteTruncatedChars: toTruncatedCount(printData.deliveryNoteTruncatedChars),
  });

  const paymentData = printData.payment;
  const paymentMethods = (paymentData?.methods ?? [])
    .map(sanitizeDeliverySlipPaymentMethod)
    .filter(Boolean);
  const hasMultiplePaymentMethods = paymentMethods.length > 1;
  const paymentMethod = sanitizeDeliverySlipPaymentMethod(paymentData?.method ?? paymentMethods[0]);
  const paymentStatusLabel =
    paymentData?.status === 'paid'
      ? 'print.deliverySlip.paid'
      : paymentData?.status === 'refunded'
        ? 'print.deliverySlip.refunded'
        : paymentData?.status === 'partially_refunded'
          ? 'print.deliverySlip.partiallyRefunded'
          : paymentData?.amount === 0
            ? 'print.deliverySlip.amountDue'
            : 'print.deliverySlip.toCollect';
  const paymentBlock: DeliverySlipPaymentBlock | null =
    paymentData &&
    (paymentData.status === 'paid' ||
      paymentData.status === 'unpaid' ||
      paymentData.status === 'refunded' ||
      paymentData.status === 'partially_refunded') &&
    Number.isFinite(paymentData.amount) &&
    paymentData.amount >= 0 &&
    typeof paymentData.formattedAmount === 'string'
      ? Object.freeze({
          kind: 'delivery-slip-payment',
          direction: base,
          status: paymentData.status,
          label: resolveSemanticLabel(labels, paymentStatusLabel),
          ...(paymentData.status === 'paid' && hasMultiplePaymentMethods
            ? {
                methodLabel: resolveSemanticLabel(
                  labels,
                  'print.deliverySlip.multiplePaymentMethods',
                ),
              }
            : paymentData.status === 'paid' && paymentMethod
              ? { methodLabel: paymentLabel(labels, paymentMethod) }
              : {}),
          ...(paymentData.status === 'paid' && paymentMethod
            ? { methodName: directionalText(paymentMethod, base) }
            : {}),
          amountText: directionalText(
            paymentData.status === 'refunded' || paymentData.status === 'partially_refunded'
              ? ''
              : paymentData.formattedAmount,
            base,
          ),
          ...(paymentData.status === 'paid' && typeof paymentData.formattedAmountDue === 'string'
            ? {
                detailsText: directionalText(
                  `${resolveSemanticLabel(labels, 'print.deliverySlip.amountDue').primary}: ${paymentData.formattedAmountDue}`,
                  base,
                ),
              }
            : paymentData.status === 'unpaid' && paymentData.amount > 0
              ? {
                  detailsText: directionalText(
                    deliverySlipExpectedPaymentText(
                      paymentData.expectedMethod,
                      (conceptId) => resolveSemanticLabel(labels, conceptId).primary,
                      paymentData.expectedMethodIsCustom === true,
                    ),
                    base,
                  ),
                }
              : paymentData.status === 'refunded' || paymentData.status === 'partially_refunded'
                ? {
                    detailsText: directionalText(
                      `${resolveSemanticLabel(labels, 'print.deliverySlip.amountDue').primary}: ${paymentData.formattedAmountDue ?? ''}`,
                      base,
                    ),
                  }
                : {}),
        })
      : null;

  const items: DeliverySlipItemsBlock = Object.freeze({
    kind: 'delivery-slip-items',
    direction: base,
    rows: Object.freeze(
      (Array.isArray(printData.items) ? printData.items : []).map((item) =>
        Object.freeze({
          direction: base,
          name: directionalText(String(item?.productName ?? ''), base),
          quantity: Number(item?.quantity) || 0,
          addons: Object.freeze(
            (item?.addons ?? [])
              .filter(
                (addon: { readonly name?: string } | undefined) =>
                  typeof addon?.name === 'string' && addon.name.length > 0,
              )
              .map((addon: { readonly name: string; readonly quantity?: number }) =>
                Object.freeze({
                  ...directionalText(String(addon.name), base),
                  ...(typeof addon.quantity === 'number' &&
                  Number.isFinite(addon.quantity) &&
                  addon.quantity > 0
                    ? { quantity: addon.quantity }
                    : {}),
                }),
              ),
          ),
          specialInstructions: optionalDirectional(item?.specialInstructions, base),
        }),
      ),
    ),
  });

  const blocks: DeliverySlipDocumentBlock[] = [header, contact];
  if (
    note.length > 0 ||
    notes.noteTruncatedChars > 0 ||
    deliveryNote.length > 0 ||
    notes.deliveryNoteTruncatedChars > 0
  ) {
    blocks.push(notes);
  }
  if (paymentBlock) blocks.push(paymentBlock);
  blocks.push(items);

  return Object.freeze({
    version: 1 as const,
    direction: resolveDirectionSpec(base),
    languages: printContext.languages,
    blocks: Object.freeze(blocks),
  });
}
