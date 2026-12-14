import { buildDailySummaryData } from '../../daily-summary';
import type { AiTool } from '../types';
import { MAJOR_UNITS, objectSchema, readTool } from './read-support';

export const READ_DAILY_SUMMARY_TOOLS: readonly AiTool[] = [
  readTool({
    id: 'reports.daily_summary',
    permissions: ['ai.use', 'reports.view'],
    contexts: ['general', 'sales'],
    description:
      "The store's end-of-day summary for one business day (default today): orders, paid bills, net collected, refunds, tax, discounts, average ticket, payment methods, top five items and the change against the previous day. Every figure is computed by the store; contains no customer or staff details and no payment references." +
      MAJOR_UNITS,
    inputSchema: objectSchema({
      date: { type: 'string', description: 'Store business date, YYYY-MM-DD (defaults to today).' },
    }),
    run: (_ctx, args) => {
      const { data } = buildDailySummaryData(args as { date?: unknown });
      return { data };
    },
  }),
];
