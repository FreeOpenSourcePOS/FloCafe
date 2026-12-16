import type { AiCapability, AiModelInfo, AiSupport } from '../../../../shared/ai';
import type { CreditsCatalog, CreditsCapability } from '../../../../shared/credits-protocol';

const MAP: Partial<Record<AiCapability, CreditsCapability>> = {
  chat: 'chat',
  image_generation: 'images',
  embedding: 'embeddings',
};

/** The gateway catalogue as provider models. Credit prices stay in the catalogue cache, not in USD fields. */
export function creditsCatalogToModels(catalog: CreditsCatalog): AiModelInfo[] {
  return catalog.models.map((model) => {
    const has = (capability: CreditsCapability): AiSupport =>
      model.capabilities.includes(capability) ? 'supported' : 'unsupported';
    const capabilities = Object.fromEntries(
      (['chat', 'reasoning', 'vision', 'image_generation', 'embedding'] as const).map((name) => {
        const mapped = MAP[name];
        return [name, mapped ? has(mapped) : 'unverified'];
      }),
    ) as Record<AiCapability, AiSupport>;
    return {
      id: model.id,
      name: model.display_name,
      description: null,
      contextLength: model.limits.context_tokens,
      inputPrice: null,
      outputPrice: null,
      capabilities,
      tools: has('chat') === 'supported' ? 'unverified' : 'unsupported',
      structuredOutput: 'unverified',
      evidence: 'metadata',
    };
  });
}
