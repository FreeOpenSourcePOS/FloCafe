import type { AiConfirmationPreview } from '../../../../shared/ai-confirmations';
import type { ConfirmedOperation } from '../tools/types';
import { previewImageJob, runImageJob, type ImageJobInput } from '../image-service';

type Args = Record<string, unknown>;

const toJob = (
  operation: 'generate' | 'edit' | 'remove_background',
  args: Args,
): ImageJobInput => ({
  operation,
  prompt: args.prompt,
  count: args.count,
  aspect: args.aspect,
  style: args.style,
  productId: args.product_id,
  assetId: args.asset_id,
});

/** Generating is paid for by the store, so the model only prepares it; a person confirms. */
export function imageOperation(
  operation: 'generate' | 'edit' | 'remove_background',
): ConfirmedOperation<Args> {
  return {
    prepare(args) {
      const { job, estimate, productName } = previewImageJob(toJob(operation, args));
      const preview: AiConfirmationPreview = {
        kind: 'images.generate',
        operation,
        prompt: job.prompt,
        count: job.count,
        aspect: job.aspect,
        productName,
        provider: estimate.provider,
        model: estimate.model,
        estimatedCostMicros: estimate.costMicros,
      };
      return { preview };
    },
    async execute({ userId }, args) {
      const result = await runImageJob(
        userId,
        // Confirming a card that states the unknown cost is the acknowledgement.
        { ...toJob(operation, args), acknowledgeUnknownCost: true },
        AbortSignal.timeout(200_000),
      );
      return {
        count: result.assets.length,
        assetId: result.assets[0]?.id ?? null,
        assetIds: result.assets.map((asset) => asset.id).join(','),
      };
    },
  };
}
