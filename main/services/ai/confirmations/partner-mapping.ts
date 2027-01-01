import type { AiConfirmationPreview } from '../../../../shared/ai-confirmations';
import { getDatabase } from '../../../db';
import { AiError } from '../../ai-error';
import { lacksSize, listPendingMappings } from '../../partners/inbound';
import type { ConfirmedOperation } from '../tools/types';
import { callStaffRoute } from './dispatch';

type Args = { pending_id: string; external_id: string; product_id: string; variant_id?: string };

/** Matches one held partner item to a POS product through the existing mapping route. */
export const partnersMapItem: ConfirmedOperation<Args> = {
  prepare(args) {
    const db = getDatabase();
    const pending = listPendingMappings(db).find((p) => p.id === String(args.pending_id));
    if (!pending) throw new AiError(404, 'No held partner order with that id needs mapping');
    const waiting = pending.unmapped;
    const ref = waiting.find(
      (u) => u.kind === 'item' && u.external_id === String(args.external_id),
    );
    if (!ref) throw new AiError(404, 'That partner item is not waiting for a match');
    const product = db
      .prepare('SELECT name FROM products WHERE id = ? AND deleted_at IS NULL AND is_active = 1')
      .get(String(args.product_id)) as { name: string } | undefined;
    if (!product) throw new AiError(404, 'Product not found');
    // Refused here, so nobody is asked to approve a match the route would turn down.
    if (lacksSize(db, args.product_id, args.variant_id)) {
      throw new AiError(400, 'This product has variants; name the one it matches');
    }
    let variantName: string | null = null;
    if (args.variant_id) {
      const variant = db
        .prepare(
          'SELECT name FROM product_variants WHERE id = ? AND product_id = ? AND is_active = 1',
        )
        .get(String(args.variant_id), String(args.product_id)) as { name: string } | undefined;
      if (!variant) throw new AiError(400, 'That size is not available on this product');
      variantName = variant.name;
    }
    return {
      preview: {
        kind: 'partners.map_item',
        provider: pending.provider,
        partnerItem: ref.name,
        productName: product.name,
        variantName,
        otherUnmapped: waiting.length - 1,
      },
    };
  },
  async execute({ userId }, args, preview) {
    const p = preview as Extract<AiConfirmationPreview, { kind: 'partners.map_item' }>;
    const { partnerRoutes } = await import('../../../routes/partners');
    const body = await callStaffRoute({
      userId,
      router: partnerRoutes,
      method: 'post',
      path: '/mappings/pending/:id/resolve',
      params: { id: String(args.pending_id) },
      body: {
        mappings: [
          {
            kind: 'item',
            external_id: String(args.external_id),
            product_id: String(args.product_id),
            variant_id: args.variant_id ? String(args.variant_id) : null,
          },
        ],
      },
    });
    return {
      partnerItem: p.partnerItem,
      product: p.productName,
      orderReleased: body.result?.state === 'received',
    };
  },
};
