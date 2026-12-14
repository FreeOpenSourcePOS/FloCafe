import {
  AI_IMAGE_ASPECTS,
  AI_IMAGE_MAX_COUNT,
  AI_IMAGE_STYLES,
} from '../../../../../shared/ai-images';
import { imageOperation } from '../../confirmations/images';
import type { AiTool, JsonSchema } from '../types';
import { confirmedTool } from './operations';

const NOTE =
  'This only prepares the job: the person sees the estimated cost and presses Confirm before anything is sent to the image provider. Nothing is attached to a product; the picture is saved as a generated image the person can download or attach. Never say it is done.';

const common: Record<string, JsonSchema> = {
  aspect: { type: 'string', enum: [...AI_IMAGE_ASPECTS], description: 'Shape of the picture.' },
  product_id: {
    type: 'string',
    description: 'Product id from catalog.search, if it is about one product.',
  },
};
const style: JsonSchema = { type: 'string', enum: [...AI_IMAGE_STYLES] };
const source = {
  asset_id: { type: 'string', description: 'A generated image id to change.' },
};

const summary = (args: Record<string, unknown>) => ({
  ...(args.product_id ? { product_id: args.product_id } : {}),
  ...(args.asset_id ? { asset_id: args.asset_id } : {}),
  ...(args.count ? { count: args.count } : {}),
});

const base = {
  permissions: ['ai.use', 'catalog.manage'],
  contexts: ['general', 'products'],
  argsSummary: summary,
  rateLimitPerMinute: 3,
} as const;

export const IMAGE_TOOLS: readonly AiTool[] = [
  confirmedTool({
    ...base,
    id: 'images.generate',
    family: 'images.generate',
    confirm: imageOperation('generate'),
    description: `Prepare a new picture (product photo, poster, banner, social graphic or category artwork) on the image model. Needs a prompt; never put dietary, allergen or nutrition claims in it that the product record does not state. ${NOTE}`,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['prompt'],
      properties: {
        prompt: { type: 'string', description: 'What the picture shows, at most 2000 characters.' },
        count: { type: 'integer', minimum: 1, maximum: AI_IMAGE_MAX_COUNT },
        style,
        ...common,
      },
    },
  }),
  confirmedTool({
    ...base,
    id: 'images.edit',
    family: 'images.edit',
    confirm: imageOperation('edit'),
    description: `Prepare changing an existing photo (a product's photo via product_id, or a generated image via asset_id) as the prompt describes. Only offered by providers that support editing. ${NOTE}`,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['prompt'],
      properties: { prompt: { type: 'string' }, ...source, style, ...common },
    },
  }),
  confirmedTool({
    ...base,
    id: 'images.remove_background',
    family: 'images.remove_background',
    confirm: imageOperation('remove_background'),
    description: `Prepare removing the background of a photo (product_id or asset_id). Only providers that really support it can run it; others return an error instead. ${NOTE}`,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: { ...source, product_id: common.product_id },
    },
  }),
];
