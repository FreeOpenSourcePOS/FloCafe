import { AI_TOOL_MAX_ROWS } from '../../../../../shared/ai';
import { executeAuditFilter } from '../../../ai-tools-audit';
import type { AiTool } from '../types';

export const AUDIT_TOOLS: readonly AiTool[] = [
  {
    id: 'audit.filter',
    family: 'audit.filter',
    tier: 0,
    permissions: ['ai.use', 'audit.view'],
    optionalPermissions: ['audit.security.view'],
    description:
      'Read PII-scrubbed store audit events filtered by bounded date range (max 90 days), entity type, action, category, or outcome.',
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        start_date: {
          type: 'string',
          description: 'Inclusive business date in YYYY-MM-DD format (defaults to last 7 days).',
        },
        end_date: {
          type: 'string',
          description: 'Inclusive business date in YYYY-MM-DD format (defaults to today).',
        },
        entity_type: {
          type: 'string',
          description: 'Optional entity type filter (e.g. product, order, settings).',
        },
        entity_id: {
          type: 'string',
          description: 'Optional entity ID filter (used together with entity_type).',
        },
        action: {
          type: 'string',
          description: 'Optional exact audit action filter (e.g. product.updated).',
        },
        category: {
          type: 'string',
          description: 'Optional audit category filter.',
        },
        outcome: {
          type: 'string',
          enum: ['success', 'failure', 'denied', 'rate_limited'],
          description: 'Optional audit outcome filter.',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: AI_TOOL_MAX_ROWS,
          description: 'Maximum events to return (1-50, default 25).',
        },
      },
    },
    run: executeAuditFilter,
  },
];
