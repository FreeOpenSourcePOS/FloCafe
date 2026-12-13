/** Tier 2 confirmed operations: ids, states and the server-computed preview shown on the card. */

export const AI_CONFIRMED_TOOL_IDS = [
  'inventory.adjust',
  'orders.create',
  'orders.set_status',
  'receipts.print',
] as const;
export type AiConfirmedToolId = (typeof AI_CONFIRMED_TOOL_IDS)[number];

/** A confirmation is valid for this long after it is prepared. */
export const AI_CONFIRMATION_TTL_MS = 10 * 60 * 1000;
/** A claimed execution that never finished is reported as failed after this long. */
export const AI_CONFIRMATION_EXECUTION_STALE_MS = 2 * 60 * 1000;
/** Order lines in one `orders.create` confirmation. */
export const AI_ORDER_MAX_LINES = 25;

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

/** Money is in major units of `currency`; the renderer formats it with the store's settings. */
export type AiConfirmationPreview =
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
      kind: 'orders.set_status';
      orderNumber: string;
      from: string;
      to: AiOrderStatusTarget;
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
  /** False while the owner has the tool off or the user lost a permission it needs. */
  available: boolean;
  result: AiConfirmationResult | null;
  error: { code: string; message: string } | null;
};
