import { ROLE_KEYS } from '../../../../../shared/role-permissions';
import {
  AI_READABLE_SETTING_KEYS,
  businessInfo,
  opsSummary,
  settingsGet,
  staffDirectory,
} from '../../reads/business';
import type { AiTool } from '../types';
import { MAJOR_UNITS, limitProperty, objectSchema, readTool } from './read-support';

export const READ_BUSINESS_TOOLS: readonly AiTool[] = [
  readTool({
    id: 'business.info',
    permissions: ['ai.use', 'settings.view'],
    description:
      "Read the store profile: name, country, currency, timezone, business-day start, service model and today's business date. Contains no address, phone or tax number.",
    inputSchema: objectSchema(),
    run: businessInfo,
  }),
  readTool({
    id: 'settings.get',
    permissions: ['ai.use', 'settings.view'],
    description:
      'Read a fixed list of non-secret store settings (regional, billing, numbering and feature switches). Anything else, including keys, tokens, contact details and integrations, cannot be read.',
    inputSchema: objectSchema({
      keys: {
        type: 'array',
        minItems: 1,
        maxItems: AI_READABLE_SETTING_KEYS.length,
        items: { type: 'string', enum: AI_READABLE_SETTING_KEYS },
        description: 'Setting names to read (default: all readable settings).',
      },
    }),
    run: settingsGet,
  }),
  readTool({
    id: 'staff.directory',
    permissions: ['ai.use', 'staff.view'],
    description:
      'List staff by name and role. Contact details, PINs, passwords and hashes are never included.',
    inputSchema: objectSchema({
      role: { type: 'string', enum: [...ROLE_KEYS], description: 'Only this role.' },
      active_only: { type: 'boolean', description: 'Only active staff (default true).' },
      limit: limitProperty(50),
    }),
    run: staffDirectory,
  }),
  readTool({
    id: 'ops.summary',
    permissions: ['ai.use', 'dashboard.view'],
    contexts: ['general', 'sales'],
    description:
      'A snapshot of the store today: sales so far, orders by status, unpaid bills, tables in use, whether a cash shift is open, and low-stock counts.' +
      MAJOR_UNITS,
    inputSchema: objectSchema(),
    run: opsSummary,
  }),
];
