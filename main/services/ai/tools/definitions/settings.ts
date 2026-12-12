import { executeSettingsTextPropose } from '../../../ai-tools-catalog';
import type { AiTool } from '../types';

export const SETTINGS_TOOLS: readonly AiTool[] = [
  {
    id: 'settings.text_propose',
    family: 'settings.text.propose',
    tier: 1,
    permissions: ['ai.use', 'settings.manage'],
    description:
      'Create a pending human-reviewed proposal to update store receipt footer or QR table card text. Never mutates settings directly.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      required: ['field', 'value'],
      properties: {
        field: {
          type: 'string',
          enum: ['receipt_footer', 'qr_card_text'],
          description: 'Allowed text setting to propose changing.',
        },
        value: {
          type: 'string',
          description: 'Proposed text value.',
        },
      },
    },
    run: executeSettingsTextPropose,
  },
];
