import { AI_PREPARED_ACTIONS } from '../../../../../shared/ai-confirmations';
import { preparedAction, preparedPermissions } from '../../confirmations/prepared';
import { prepareConfirmation } from '../../confirmations/service';
import { hasToolPermission } from '../../../ai-tools-shared';
import { AiError } from '../../../ai-error';
import type { AiTool } from '../types';

const ID_KEYS = [
  'action',
  'order_id',
  'item_id',
  'product_id',
  'category_id',
  'customer_id',
  'discount_type',
  'value',
] as const;

/**
 * Tier 3: refunds, cancellations, voids, discounts, price changes and deletions. The tool only
 * leaves a card with a server-built summary and a button that opens the normal screen. It has no
 * execute step, never asks for or sees an approval PIN, and calls no write endpoint.
 */
const actionsPrepare: AiTool = {
  id: 'actions.prepare',
  family: 'actions.prepare',
  tier: 3,
  chatOnly: true,
  switchable: true,
  permissions: ['ai.use'],
  contexts: ['general', 'inventory', 'sales', 'customers', 'products'],
  confirm: preparedAction,
  description:
    'Prepare a refund, an order or item cancellation or void, a discount, a price change, or the deletion of a product, category or customer. The assistant cannot do any of these: this only leaves a card that opens the normal screen, where a person completes it with the usual approval. Never ask for, accept or repeat a PIN. Tell the user to finish it on the screen and never say it is done. Give ids from lookups, and the value exactly as the user stated it.',
  argsSummary: (args) =>
    Object.fromEntries(ID_KEYS.filter((key) => args[key] !== undefined).map((k) => [k, args[k]])),
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    required: ['action'],
    properties: {
      action: { type: 'string', enum: [...AI_PREPARED_ACTIONS] },
      order_id: { type: ['string', 'integer'], description: 'Order id, for order actions.' },
      item_id: { type: 'integer', description: 'Order line id, for cancel_item and void_item.' },
      product_id: { type: 'string', description: 'For price_change and delete_product.' },
      category_id: { type: 'string', description: 'For delete_category.' },
      customer_id: { type: 'string', description: 'For delete_customer.' },
      discount_type: { type: 'string', enum: ['percent', 'amount'] },
      value: {
        type: 'number',
        minimum: 0,
        description: 'The discount or the new price, as the user stated it.',
      },
      reason: { type: 'string', description: 'Short reason, as the user stated it.' },
    },
  },
  run(ctx, args) {
    if (!preparedPermissions(args.action).every((perm) => hasToolPermission(ctx, perm))) {
      throw new AiError(403, 'You do not have permission for that action');
    }
    const { confirmationId } = prepareConfirmation(ctx, actionsPrepare, args);
    return {
      confirmationId,
      data: {
        status: 'prepared_for_the_user',
        confirmationId,
        note: 'A card with an Open button is waiting for the user. The assistant cannot do this itself and nothing has been done. Tell the user to finish it on that screen with the normal approval.',
      },
    };
  },
};

export const PREPARED_ACTION_TOOLS: readonly AiTool[] = [actionsPrepare];
