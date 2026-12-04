import type { Language } from '@/lib/i18n';
import type { CurrencyDisplay, DigitMode, CalendarMode } from '@/lib/countries';
import type { PermissionId } from '../../../shared/permissions';
import type { FelPrintSnapshot } from '@print/document';

export interface User {
  id: number;
  name: string;
  email: string;
  has_pin?: boolean;
  phone: string | null;
  country_code: string;
  is_active: boolean;
}

export interface Tenant {
  id: number;
  business_name: string;
  slug: string;
  database_name: string;
  business_type: 'restaurant';
  service_model?: 'qsr' | 'finedine' | 'hybrid';
  country: string;
  currency: string;
  timezone: string;
  business_day_start_time?: string;
  plan: string;
  status: string;
  role?: string;
  permission_ids?: PermissionId[];
  authorization_revision?: string;
  language?: Language;
  /** Raw backend-authoritative print policies included in auth bootstrap. */
  bill_language_policy?: string | null;
  kot_language_policy?: string | null;
  // Iran locale display preferences (Batch G, Refs #241). Display-only —
  // stored amounts stay in the tenant currency (IRR/Rial for Iran).
  currency_display?: CurrencyDisplay;
  number_digits?: DigitMode;
  calendar?: CalendarMode;
  // Regional snapshot fields (docs/architecture/regional-settings.md) — derived from
  // country + currency by resolveRegionalSnapshot(), not independent state.
  currency_symbol?: string;
  currency_position?: 'prefix' | 'suffix';
  currency_fraction_digits?: number;
  decimal_separator?: string;
  group_separator?: string;
}

export interface Category {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  parent_id: string | null;
  sort_order: number;
  is_active: boolean;
  color: string | null;
  icon: string | null;
  addon_group_ids?: string[];
  children?: Category[];
  products?: Product[];
}

export interface LoyaltyLedger {
  id: number;
  customer_id: number;
  bill_id: number | null;
  type: 'credit' | 'debit';
  amount: number;
  description: string | null;
  expires_at: string | null;
  created_at: string;
}

export interface ProductVariant {
  id: string;
  product_id: string;
  name: string;
  sku: string | null;
  barcode: string | null;
  price: number;
  online_price: number | null;
  cost_price: number | null;
  track_inventory: boolean;
  stock_quantity: number;
  low_stock_threshold: number | null;
  inventory_product_id: string | null;
  inventory_deduction_quantity: number | null;
  /** Portions of the product's own ingredient recipe this variant consumes. */
  recipe_multiplier: number;
  is_active: boolean;
  sort_order: number;
}

export interface Product {
  id: string;
  category_id: string | null;
  name: string;
  sku: string | null;
  barcode: string | null;
  sale_unit: 'each' | 'kg' | 'g' | 'lb' | 'ml' | 'cl' | 'l' | 'fl oz' | 'oz';
  allow_fractional_quantity: boolean;
  /** False for ready-made items that never reach the kitchen. Absent on older payloads, meaning true. */
  requires_kitchen?: boolean;
  weight_precision: number;
  inventory_product_id?: string | null;
  inventory_deduction_quantity?: number | null;
  description: string | null;
  price: number;
  cost: number | null;
  cb_percent?: number | null;
  tax_type: 'none' | 'inclusive' | 'exclusive';
  tax_rate: number;
  tax_category_id?: string | null;
  tax_behavior?: 'country_default' | 'inclusive' | 'exclusive' | 'exempt';
  track_inventory: boolean;
  stock_quantity: number;
  low_stock_threshold: number | null;
  is_active: boolean;
  available_online: boolean;
  has_image: boolean;
  updated_at: string;
  tags: string[] | null;
  dietary_tags?: string[] | null;
  variants?: ProductVariant[] | null;
  modifiers: Record<string, unknown>[] | null;
  sort_order: number;
  category?: Category;
  addon_groups?: AddonGroup[];
  addon_group_ids?: string[];
}

export interface AddonGroup {
  id: string;
  name: string;
  description: string | null;
  is_required: boolean;
  min_selection: number;
  max_selection: number;
  allow_multiple_quantities?: boolean;
  sort_order: number;
  is_active: boolean;
  addons?: Addon[];
}

export interface Addon {
  id: string;
  addon_group_id: string;
  name: string;
  price: number;
  quantity?: number;
  // Always emitted by the addon serializer: never null, never absent.
  track_inventory: boolean;
  stock_quantity: number;
  low_stock_threshold: number;
  is_active: boolean;
  sort_order: number;
  tax_category_id?: string | null;
  tax_behavior?: Product['tax_behavior'];
  inherit_parent_tax_category?: boolean;
}

export interface Table {
  id: string;
  name: string;
  capacity: number;
  status: 'available' | 'occupied' | 'reserved' | 'cleaning' | 'held';
  kitchen_station_id: number | null;
  floor: string | null;
  section: string | null;
  position_x: number | null;
  position_y: number | null;
  is_active: boolean;
  activeOrder?: Order | null;
  current_order?: Order | null;
  seated_at?: string | null;
  reservation_customer_id?: string | null;
  reservation_customer_name?: string | null;
  reservation_customer_phone?: string | null;
}

export interface Customer {
  id: string | number;
  phone: string;
  phone_digits?: string | null;
  country_code: string;
  name: string;
  email: string | null;
  visits_count?: number;
  total_spent?: number;
  last_visit_at?: string | null;
  wallet_balance?: number;
  global_customer_id?: number | null;
  dietary_preferences?: string[] | null;
  favourite_dishes?: string[] | null;
  tag_counts?: Record<string, number> | null;
  address?: string | null;
  notes?: string | null;
}

export interface Order {
  id: number;
  order_number: string;
  table_id: string | null;
  customer_id: number | string | null;
  /** Address confirmed for this delivery; printed in full on the courier slip. */
  delivery_address?: string | null;
  /** Method the courier expects to collect; null is unknown. Not a payment record. */
  expected_payment_method?: string | null;
  /** Historical configured-method identity; null for built-ins, sentinels, and legacy orders. */
  expected_payment_method_id?: number | null;
  /** Courier-only note, printed on the delivery slip. */
  delivery_note?: string | null;
  type: 'dine_in' | 'takeaway' | 'delivery' | 'online';
  status: 'pending' | 'preparing' | 'ready' | 'served' | 'completed' | 'cancelled';
  subtotal: number;
  tax_amount: number;
  discount_amount: number;
  delivery_charge: number;
  packaging_charge?: number;
  /** Server-validated explicit per-order amount; Settings only configures tax treatment. */
  service_charge: number;
  charges_breakdown?: string | null;
  round_off?: number;
  tax_breakdown?: { title: string; rate: number; amount: number }[] | null;
  tax_snapshot?: TaxSnapshot[] | TaxSnapshot | null;
  total: number;
  guest_count: number | null;
  special_instructions: string | null;
  online_platform?: string | null;
  external_order_id?: string | null;
  created_by: number;
  created_at: string;
  scheduled_for?: string | null;
  release_status?: 'scheduled' | 'released' | 'blocked';
  released_at?: string | null;
  release_blocked_reason?: string | null;
  checkout_stage?: 'building' | 'awaiting_payment' | 'paid';
  dispatch_policy?: 'immediate' | 'on_payment';
  cancelled_at?: string | null;
  cancellation_reason?: string | null;
  items?: OrderItem[];
  table?: Table;
  customer?: Customer;
  bill?: Bill;
  bills?: Bill[];
  whatsapp_receipt_status?: 'sent' | 'partial' | 'pending' | 'failed' | null;
}

export interface OrderItem {
  id: number;
  order_id: number;
  product_id: string;
  product_name: string;
  product_sku: string | null;
  variant_id?: string | null;
  variant_selection?: { id: string; name: string; price: number; sku?: string | null } | null;
  unit_price: number;
  quantity: number;
  subtotal: number;
  tax_amount: number;
  total: number;
  refundable_amount?: number;
  refundable_amount_cents?: number;
  tax_breakdown?: { title: string; rate: number; amount: number }[] | null;
  tax_snapshot?: TaxSnapshot | null;
  addons: { id?: number | string | null; name: string; price?: number; quantity?: number }[] | null;
  special_instructions: string | null;
  guest_number?: number | null;
  status: 'pending' | 'preparing' | 'ready' | 'served' | 'cancelled' | 'voided' | 'void_adjustment';
  superseded?: boolean;
  edit_version?: number;
  price_overridden?: number | boolean;
  requires_kitchen?: number | boolean;
  original_unit_price?: number | null;
  price_override_reason?: string | null;
}

export interface FelBillView {
  status:
    | 'none'
    | 'not_required'
    | 'external'
    | 'pending'
    | 'certifying'
    | 'certified'
    | 'rejected'
    | 'voiding'
    | 'voided'
    | 'void_rejected';
  documentId: number | null;
  serie: string | null;
  preimpreso: string | null;
  autorizacion: string | null;
  certifiedAt: string | null;
  numeroAcceso: number | null;
  receptorNit: string | null;
  receptorNombre: string | null;
  lastError: string | null;
  needsReview: boolean;
  contingencyAgeHours: number | null;
  print: FelPrintSnapshot | null;
}

export interface Bill {
  id: number;
  bill_number: string;
  order_id: number;
  customer_id?: number | string | null;
  subtotal: number;
  tax_amount: number;
  discount_amount: number;
  discount_type?: string | null;
  discount_value?: number | null;
  discount_reason?: string | null;
  service_charge: number;
  delivery_charge: number;
  packaging_charge?: number;
  round_off?: number;
  total: number;
  paid_amount: number;
  balance: number;
  payment_status:
    | 'unpaid'
    | 'partial'
    | 'partially_paid'
    | 'paid'
    | 'refunded'
    | 'partially_refunded';
  payment_details:
    | {
        method: string;
        payment_method_id?: number;
        amount: number;
        timestamp: string;
        tendered_amount?: number;
        change_amount?: number;
        transaction_id?: string;
      }[]
    | null;
  payment_method_correction?: {
    correctable: boolean;
    reason: string | null;
    lines: Array<{ index: number; correctable: boolean; reason: string | null }>;
  };
  split_group_id?: string | null;
  split_label?: string | null;
  /** Itemised unified engine charges; null on bills created before the engine. */
  charges_breakdown?: string | null;
  tax_breakdown?: { title: string; rate: number; amount: number }[] | null;
  tax_snapshot?: TaxSnapshot[] | TaxSnapshot | null;
  order?: Order;
  /** FEL (Guatemala) view from GET /api/bills/:id; receipts read `print`. */
  fel?: FelBillView | null;
  /** Loyalty points credited for this bill when supplied by a bill/order API. */
  points_earned?: number;
  /** Loyalty points debited for this bill when supplied by a bill/order API. */
  points_redeemed?: number;
  /** Running loyalty balance when supplied by a print/order API. */
  points_balance?: number | null;
}

export interface TaxSnapshot {
  lines: Array<{
    lineId?: string;
    components: Array<{
      ruleId?: string;
      label?: string;
      title?: string;
      type?: string;
      rate?: string | number;
      amount: string | number;
    }>;
  }>;
  [key: string]: unknown;
}

export interface Staff {
  id: string;
  name: string;
  email: string | null;
  role: string;
  has_pin?: boolean | number;
  is_active: number;
  created_at: string;
  updated_at: string;
}

export interface KitchenStation {
  id: number;
  name: string;
  description: string | null;
  category_ids: number[] | null;
  is_active: boolean;
  printer_ip: string | null;
  sort_order: number;
}

// ── Expenses ─────────────────────────────────────────────────────────────────
// Mirrors main/services/expenses.ts. Amounts are integer minor units in each
// record's own currency_code; the UI never converts between currencies.

export type ExpenseStatus = 'active' | 'voided' | 'replaced';
export type ExpenseStatusFilter = ExpenseStatus | 'all';
export type ExpensePaymentMethod = 'cash' | 'card' | 'bank_transfer' | 'other';

export interface ExpenseCategory {
  id: string;
  name: string;
  is_active: number;
  created_at: string;
  updated_at: string;
}

export interface ExpenseRecord {
  id: string;
  category_id: string;
  category_name: string;
  description: string;
  payee: string | null;
  notes: string | null;
  amount_minor: number | null;
  currency_code: string;
  incurred_on: string;
  created_by: string;
  created_at: string;
  replaces_expense_id: string | null;
  voided_at: string | null;
  voided_by: string | null;
  void_reason: string | null;
  status: ExpenseStatus;
  paid_minor: number;
  due_minor: number | null;
}

export interface ExpensePaymentRecord {
  id: string;
  expense_id: string;
  amount_minor: number;
  method: ExpensePaymentMethod;
  business_date: string;
  reversal_of: string | null;
  reason: string | null;
  reference: string | null;
  cash_movement_id: number | null;
  created_by: string;
  created_at: string;
}

export interface ExpenseSummaryGroup {
  currency_code: string;
  category_id: string;
  category_name: string;
  expense_count: number;
  incurred_minor: number;
  net_paid_minor: number;
  due_minor: number;
}

export interface ExpenseSummaryTotals {
  currency_code: string;
  expense_count: number;
  incurred_minor: number;
  net_paid_minor: number;
  due_minor: number;
}

export interface ExpenseSummary {
  basis: 'active_expenses_incurred_in_range_paid_to_date';
  filters: {
    from: string | null;
    to: string | null;
    category_id: string | null;
    currency_code: string | null;
    status: 'active';
  };
  groups: ExpenseSummaryGroup[];
  totals: ExpenseSummaryTotals[];
}

export interface ExpenseContext {
  currency_code: string;
  business_date: string;
  cash_session_open: boolean;
}

export interface ExpenseDetail extends ExpenseRecord {
  payments: ExpensePaymentRecord[];
  paymentsNextCursor: string | null;
}

// Cart types for POS
export interface CartItem {
  id: string;
  product: Product;
  quantity: number;
  addons: Addon[];
  special_instructions: string;
  variant?: ProductVariant | null;
  /** Owner-set selling price for this line, sent to the server when the order is placed. */
  price_override?: { price: number; reason: string } | null;
  /** Guest seat this line is billed to; absent for a whole-table line. */
  guest_number?: number | null;
}

export interface Counter {
  id: string;
  name: string;
  role: 'ordering' | 'payment' | 'combined';
  is_active: number | boolean;
  sort_order: number;
  created_at?: string;
  updated_at?: string;
}
