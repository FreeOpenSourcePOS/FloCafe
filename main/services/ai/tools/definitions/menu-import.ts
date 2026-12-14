import { AI_MENU_IMPORT_MAX_ITEMS } from '../../../../../shared/ai-confirmations';
import { menuImportDraft } from '../../confirmations/menu-import';
import { prepareConfirmation } from '../../confirmations/service';
import type { AiTool } from '../types';

const menuImportPropose: AiTool = {
  id: 'menu.import.propose',
  family: 'menu.import.propose',
  tier: 3,
  chatOnly: true,
  switchable: true,
  permissions: ['ai.use', 'catalog.import-export'],
  contexts: ['general', 'products'],
  confirm: menuImportDraft,
  description:
    'Turn a menu photo, PDF, spreadsheet or text the user attached into a draft menu import. This writes nothing: it leaves a card whose button opens the products import review, where the person checks every row and confirms through the normal import. Transcribe only what is legible. When a price or category is unreadable or absent, leave it out: never guess or default it. Items without a price are skipped by the review and listed there.',
  argsSummary: (args) => ({ items: Array.isArray(args.items) ? args.items.length : 0 }),
  inputSchema: {
    type: 'object',
    additionalProperties: false,
    required: ['items'],
    properties: {
      items: {
        type: 'array',
        minItems: 1,
        maxItems: AI_MENU_IMPORT_MAX_ITEMS,
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['name'],
          properties: {
            name: { type: 'string', description: 'Item name as written (up to 120 characters).' },
            category: { type: 'string', description: 'Section or category heading, if shown.' },
            category_parent: { type: 'string', description: 'Parent heading, only if shown.' },
            price: {
              type: ['number', 'null'],
              minimum: 0,
              description:
                'Price exactly as written, without a currency symbol; omit if unreadable.',
            },
            description: { type: ['string', 'null'], description: 'Description as written.' },
            tags: {
              type: 'array',
              items: { type: 'string' },
              description: 'Only tags printed on the menu.',
            },
          },
        },
      },
    },
  },
  run(ctx, args) {
    const { confirmationId } = prepareConfirmation(ctx, menuImportPropose, args);
    return {
      confirmationId,
      data: {
        status: 'draft_ready_for_review',
        confirmationId,
        note: 'A card with a Review import button is waiting for the user. Nothing has been imported. Tell the user to review it on that screen, and name any items you could not read a price for.',
      },
    };
  },
};

export const MENU_IMPORT_TOOLS: readonly AiTool[] = [menuImportPropose];
