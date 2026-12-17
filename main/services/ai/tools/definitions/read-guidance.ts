import { marketingDraft, setupChecklist } from '../../reads/guidance';
import type { AiTool } from '../types';
import { objectSchema, readTool } from './read-support';

export const READ_GUIDANCE_TOOLS: readonly AiTool[] = [
  readTool({
    id: 'marketing.draft',
    permissions: ['ai.use', 'whatsapp.manage'],
    contexts: ['general', 'customers', 'products'],
    description:
      'Check a marketing message you wrote (a promotion, a birthday greeting, a win-back note, an announcement) before showing it. Write it with placeholders such as {customer_name} and {store_name}, never a real customer name, phone or e-mail. The check rejects unknown placeholders, contact details, customer names and dietary, allergen or health claims no product record supports, and lists the figures for the user to confirm. It sends and saves nothing. Never invent prices, percentages or dates.',
    inputSchema: objectSchema(
      {
        kind: { type: 'string', enum: ['promotion', 'birthday', 'winback', 'announcement'] },
        channel: { type: 'string', enum: ['whatsapp', 'sms', 'social', 'print'] },
        text: { type: 'string', description: 'The draft, at most 1200 characters.' },
        product_ids: {
          type: 'array',
          maxItems: 10,
          items: { type: 'string' },
          description: 'Products the draft mentions; their records are the only source for claims.',
        },
      },
      ['kind', 'text'],
    ),
    run: marketingDraft,
  }),
  readTool({
    id: 'setup.checklist',
    permissions: ['ai.use', 'settings.view'],
    contexts: ['general'],
    description:
      'First-run guidance: whether tax, charges, the receipt footer and printers are set up, and which Settings screen finishes each. Reads settings only and changes nothing.',
    inputSchema: objectSchema(),
    run: setupChecklist,
  }),
];
