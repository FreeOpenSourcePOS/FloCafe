/** Tier 2 confirmed operations: ids, states and the server-computed preview shown on the card. */

export const AI_CONFIRMED_TOOL_IDS = [
  'inventory.adjust',
  'inventory.propose',
  'orders.create',
  'orders.set_status',
  'receipts.print',
  'invoices.export',
  'partners.map_item',
  'actions.prepare',
  'images.generate',
  'images.edit',
  'images.remove_background',
  'menu.import.propose',
] as const;
export type AiConfirmedToolId = (typeof AI_CONFIRMED_TOOL_IDS)[number];

/** A confirmation is valid for this long after it is prepared. */
export const AI_CONFIRMATION_TTL_MS = 10 * 60 * 1000;
/** A claimed execution that never finished is reported as failed after this long. */
export const AI_CONFIRMATION_EXECUTION_STALE_MS = 2 * 60 * 1000;
/** Order lines in one `orders.create` confirmation. */
export const AI_ORDER_MAX_LINES = 25;
/** Items in one `menu.import.propose` draft; the draft CSV must stay under the import body limit. */
export const AI_MENU_IMPORT_MAX_ITEMS = 120;
/** Supplies, recipes and lines per recipe in one `inventory.propose` confirmation. */
export const AI_INVENTORY_PROPOSE_MAX = 25;

export const AI_CONFIRMATION_STATUSES = [
  'pending',
  'executing',
  'executed',
  'failed',
  'cancelled',
  'expired',
] as const;
export type AiConfirmationStatus = (typeof AI_CONFIRMATION_STATUSES)[number];

export const AI_ORDER_STATUS_TARGETS = ['preparing', 'ready', 'served', 'completed'] as const;
export type AiOrderStatusTarget = (typeof AI_ORDER_STATUS_TARGETS)[number];

/** Tier 3 actions the assistant may only prepare; a person finishes them on the normal screen. */
export const AI_PREPARED_ACTIONS = [
  'refund',
  'cancel_order',
  'cancel_item',
  'void_item',
  'discount',
  'price_change',
  'delete_product',
  'delete_category',
  'delete_customer',
] as const;
export type AiPreparedAction = (typeof AI_PREPARED_ACTIONS)[number];
/** Screens a prepared card can open; the renderer maps each to its own route. */
export type AiPreparedScreen = 'orders' | 'products' | 'categories' | 'customers';

/** Money is in major units of `currency`; the renderer formats it with the store's settings. */
export type AiConfirmationPreview =
  | {
      kind: 'action.prepared';
      action: AiPreparedAction;
      /** Order number, product, category or customer name, as shown on the screen. */
      subject: string;
      /** Item name for a cancelled or voided line. */
      item: string | null;
      /** Server figure: the order total to refund, or the current price. */
      amount: number | null;
      /** What the user asked for (discount value, new price); never computed by the model. */
      requested: number | null;
      requestedUnit: 'percent' | 'amount' | null;
      currency: string;
      reason: string | null;
      screen: AiPreparedScreen;
      /** Text the opened screen's search box is pre-filled with. */
      search: string;
    }
  | {
      kind: 'inventory.adjust';
      itemType: 'product' | 'supply';
      itemName: string;
      variantName: string | null;
      mode: 'set' | 'increase' | 'decrease';
      before: number;
      after: number;
      delta: number;
      unit: string | null;
      reason: string;
    }
  | {
      kind: 'inventory.propose';
      /** New supplies created on their own; stock is never set, so each starts at zero. */
      supplies: {
        name: string;
        baseUnit: string;
        /** Null is left blank. A number is always the assistant's suggestion. */
        lowStockThreshold: number | null;
      }[];
      recipes: {
        product: string;
        yield: number;
        lines: {
          supply: string;
          unit: string;
          /** Null: unknown, left blank, and the line is not imported. */
          quantity: number | null;
          /** The quantity is the assistant's suggestion, not a figure the user gave. */
          suggested: boolean;
          /** The supply does not exist yet and is created with the recipe. */
          newSupply: boolean;
        }[];
      }[];
      /** Names that already have a recipe or supply and are left untouched. */
      skippedExisting: string[];
    }
  | {
      kind: 'orders.create';
      orderType: 'dine_in' | 'takeaway';
      tableName: string | null;
      customerName: string | null;
      lines: {
        name: string;
        variantName: string | null;
        quantity: number;
        unitPrice: number;
        lineTotal: number;
      }[];
      subtotal: number;
      tax: number;
      charges: number;
      total: number;
      currency: string;
      taxesIncludedInPrices: boolean;
      notes: string | null;
    }
  | {
      kind: 'menu.import';
      /** First items of the draft, as read from the source; a null price was unreadable. */
      items: { name: string; category: string; price: number | null }[];
      itemCount: number;
      categories: string[];
      /** Items with no readable price: the import review skips them. */
      missingPrice: number;
    }
  | {
      kind: 'orders.set_status';
      orderNumber: string;
      from: string;
      to: AiOrderStatusTarget;
    }
  | {
      kind: 'partners.map_item';
      provider: string;
      partnerItem: string;
      productName: string;
      variantName: string | null;
      /** Other items of the same held order that still need a match. */
      otherUnmapped: number;
    }
  | {
      kind: 'invoices.export';
      fromDate: string;
      toDate: string;
      invoiceCount: number;
      grossSales: number;
      currency: string;
    }
  | {
      kind: 'images.generate';
      operation: 'generate' | 'edit' | 'remove_background';
      prompt: string;
      count: number;
      aspect: string | null;
      /** The product whose photo is changed, or whose facts the prompt was checked against. */
      productName: string | null;
      provider: string;
      model: string;
      /** Millionths of USD, an estimate; null when the provider publishes no image price. */
      estimatedCostMicros: number | null;
    }
  | {
      kind: 'receipts.print';
      orderNumber: string;
      billNumber: string | null;
      total: number;
      currency: string;
      printerName: string | null;
    };

export type AiConfirmationResult = Record<string, string | number | boolean | null>;

export type AiConfirmationView = {
  id: string;
  toolId: AiConfirmedToolId;
  status: AiConfirmationStatus;
  conversationId: string | null;
  messageId: string | null;
  createdAt: string;
  expiresAt: string;
  decidedAt: string | null;
  preview: AiConfirmationPreview | null;
  /** Tier 3: the card only opens a screen; it can never be confirmed. */
  prepareOnly: boolean;
  /** False while the owner has the tool off or the user lost a permission it needs. */
  available: boolean;
  result: AiConfirmationResult | null;
  error: { code: string; message: string } | null;
};
