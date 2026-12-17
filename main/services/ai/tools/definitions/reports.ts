import { AI_TOOL_MAX_ROWS } from '../../../../../shared/ai';
import {
  executeMenuPerformance,
  executeSalesSummary,
  executeShiftsSummary,
} from '../../../ai-tools-reports';
import { applyPeriodArgs, withContract } from '../../reads/common';
import type { AiTool, ToolContext } from '../types';
import { MAJOR_UNITS, periodProperty } from './read-support';

/** Accepts `period` and adds the shared period, as-of and basis fields to the result. */
function contracted(
  run: (ctx: ToolContext, args: Record<string, unknown>) => { data: Record<string, unknown> },
) {
  return (ctx: ToolContext, args: Record<string, unknown>) => {
    const out = run(ctx, applyPeriodArgs(args));
    return { ...out, data: withContract(out.data) };
  };
}

export const REPORT_TOOLS: readonly AiTool[] = [
  {
    id: 'reports.sales_summary',
    family: 'reports.read',
    tier: 0,
    permissions: ['ai.use', 'reports.view'],
    contexts: ['general', 'sales'],
    description:
      'Read aggregated store sales metrics (revenue, order count, average ticket, discounts, refunds, taxes, payment method, channel, and daily/hourly breakdown) for a bounded business-date range up to 90 days. Contains no customer or staff PII.' +
      MAJOR_UNITS,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        period: periodProperty,
        start_date: {
          type: 'string',
          description: 'Inclusive store business date in YYYY-MM-DD format (defaults to today).',
        },
        end_date: {
          type: 'string',
          description:
            'Inclusive store business date in YYYY-MM-DD format (defaults to start_date).',
        },
        group_by: {
          type: 'string',
          enum: ['none', 'day', 'hour'],
          description: 'Optional time-series breakdown grouping (default: day).',
        },
      },
    },
    run: contracted(executeSalesSummary as never),
  },
  {
    id: 'reports.menu_performance',
    family: 'reports.read',
    tier: 0,
    permissions: ['ai.use', 'reports.view'],
    contexts: ['general', 'sales', 'products'],
    description:
      'Read menu performance over a bounded business-date range up to 90 days: top sellers, slow movers, zero-sale active items, and category totals (excluding cancelled orders and voided/refunded items). Revenue is item subtotals, not margin.' +
      MAJOR_UNITS,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        period: periodProperty,
        start_date: {
          type: 'string',
          description: 'Inclusive store business date in YYYY-MM-DD format (defaults to today).',
        },
        end_date: {
          type: 'string',
          description:
            'Inclusive store business date in YYYY-MM-DD format (defaults to start_date).',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: AI_TOOL_MAX_ROWS,
          description: 'Maximum rows per list (1-50, default 10).',
        },
        category_id: {
          type: 'string',
          description: 'Optional category ID filter.',
        },
        include_zero_sales: {
          type: 'boolean',
          description: 'Include active menu items with zero sales in the range (default true).',
        },
      },
    },
    run: contracted(executeMenuPerformance as never),
  },
  {
    id: 'shifts.summary',
    family: 'reports.read',
    tier: 0,
    permissions: ['ai.use', 'reports.view', 'cash.day-close'],
    optionalPermissions: ['cash.shifts.view'],
    contexts: ['general', 'sales'],
    description:
      'Read shift and day-close cash summaries: expected vs counted cash, variance, open sessions, and void/refund counts and totals over a bounded date range up to 90 days (no staff PII or PINs).' +
      MAJOR_UNITS,
    inputSchema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        period: periodProperty,
        start_date: {
          type: 'string',
          description: 'Inclusive business date in YYYY-MM-DD format (defaults to 7-day window).',
        },
        end_date: {
          type: 'string',
          description: 'Inclusive business date in YYYY-MM-DD format (defaults to today).',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: AI_TOOL_MAX_ROWS,
          description: 'Maximum closures to return (1-50, default 20).',
        },
      },
    },
    run: contracted(executeShiftsSummary as never),
  },
];
