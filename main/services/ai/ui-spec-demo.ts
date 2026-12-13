import type { AiUiToolResult } from './ui-spec';

/** Sample figures the demo assistant binds to; nothing here comes from a store. */
export const DEMO_TOOL_RESULT: AiUiToolResult = {
  id: 'demo-sales',
  name: 'demo_sales',
  data: {
    totals: { netCollected: 1842.5, orderCount: 61, averageTicket: 30.2 },
    breakdown: [
      { date: 'Mon', revenue: 240.5 },
      { date: 'Tue', revenue: 310 },
      { date: 'Wed', revenue: 275.25 },
      { date: 'Thu', revenue: 402.75 },
      { date: 'Fri', revenue: 614 },
    ],
  },
};

const DEMO_SPEC = {
  root: 'main',
  elements: {
    main: { type: 'stack', props: {}, children: ['kpi', 'orders', 'chart', 'table'] },
    kpi: {
      type: 'stat',
      props: {
        label: 'Net sales (sample)',
        value: { $tool: 'demo_sales', path: 'totals.netCollected', format: 'money' },
      },
      actions: [{ type: 'open', label: 'Open reports', page: 'reports' }],
    },
    orders: {
      type: 'keyValue',
      props: {
        items: [
          {
            label: 'Orders',
            value: { $tool: 'demo_sales', path: 'totals.orderCount', format: 'number' },
          },
          {
            label: 'Average ticket',
            value: { $tool: 'demo_sales', path: 'totals.averageTicket', format: 'money' },
          },
        ],
      },
    },
    chart: {
      type: 'barChart',
      props: {
        title: 'Sales by day (sample)',
        source: {
          $tool: 'demo_sales',
          path: 'breakdown',
          labelKey: 'date',
          valueKey: 'revenue',
          format: 'money',
        },
      },
    },
    table: {
      type: 'table',
      props: {
        columns: [
          { key: 'date', label: 'Day' },
          { key: 'revenue', label: 'Revenue', format: 'money' },
        ],
        source: { $tool: 'demo_sales', path: 'breakdown' },
      },
    },
  },
};

export const DEMO_RICH_PROMPT = /\b(chart|table|rich)\b/i;

export const DEMO_RICH_REPLY = `Here is a sample rich answer built from demo data.\n\n\`\`\`flo-ui\n${JSON.stringify(DEMO_SPEC)}\n\`\`\``;
